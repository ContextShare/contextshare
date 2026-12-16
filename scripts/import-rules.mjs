/**
 * Local operator command inside the PCP runtime. Accept a reviewed, pinned
 * snapshot only on stdin. No filesystem expansion, repository checkout,
 * network retrieval, environment interpolation or untrusted code execution.
 */
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { z } from 'zod';
import { ruleHash, ruleTextIssue, validFile } from '../src/lib/rules/guard.mjs';

export class Refusal extends Error {}
export function requireSafe(value, code) {
  if (!value) throw new Refusal(code);
}
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const ref = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
export const repo = z.string().max(300).regex(/^git:[a-z0-9.-]+(?:\/[a-z0-9_.-]+){2,}$/)
  .refine(s => !s.split('/').some(p => p === '.' || p === '..'));
const entry = z.object({
  kind: z.enum(['shared','git']),
  path: z.string().max(480).refine(p => validFile(p) && (/(^|\/)agents\.md$/i.test(p) || p === 'docs/rules/root.md')),
  repository: repo, commit: ref, blob: ref, digest: hash, text: z.string().max(65536),
  paths: z.array(z.string().refine(p => validFile(p, true))).max(16),
  expected: z.object({ revision: z.number().int().positive(), digest: hash }).strict().optional(),
}).strict();
const payload = z.object({
  ownerTask: z.string().min(1).max(256),
  repositories: z.array(z.object({
    repository: repo, commit: ref, rules: z.array(entry).min(1).max(256),
    linkOwnerTask: z.boolean().optional(),
    // The operator verifies both names against GitHub's immutable numeric
    // repository ID before supplying a redirect. This is private provenance,
    // never an instruction to change a project or a launch policy.
    registration: z.object({ key:repo, githubId:z.string().regex(/^[1-9][0-9]{0,19}$/) }).strict().optional(),
  }).strict()).min(1).max(512),
}).strict();

function validate(snapshot) {
  const input = payload.parse(snapshot);
  const seen = new Set();
  for (const project of input.repositories) {
    requireSafe(!seen.has(project.repository), 'DUPLICATE_REPOSITORY');
    seen.add(project.repository);
    if (project.registration) {
      const from = project.registration.key;
      requireSafe(!seen.has(from) && /^git:github\.com\/[^/]+\/[^/]+$/.test(from)
        && /^git:github\.com\/[^/]+\/[^/]+$/.test(project.repository), 'INVALID_REGISTRATION');
      seen.add(from);
    }
    const paths = new Set();
    for (const r of project.rules) {
      const issue = ruleTextIssue(r.text);
      requireSafe(!issue, issue);
      requireSafe(!paths.has(r.path.toLowerCase()), 'DUPLICATE_SOURCE');
      paths.add(r.path.toLowerCase());
      requireSafe(r.kind === 'shared' || (r.repository === project.repository && r.commit === project.commit), 'SOURCE_MISMATCH');
      requireSafe(r.kind !== 'shared' || (r.repository !== project.repository && !r.paths.length), 'SHARED_SOURCE_MISMATCH');
      requireSafe(!ruleTextIssue(r.path) && !r.paths.some(path => ruleTextIssue(path)), 'UNSAFE_SOURCE');
      requireSafe(ruleHash(r.text) === r.digest, 'DIGEST_MISMATCH');
      const blob = createHash(r.blob.length === 64 ? 'sha256' : 'sha1')
        .update('blob ' + Buffer.byteLength(r.text) + '\0').update(r.text).digest('hex');
      requireSafe(blob === r.blob && r.commit.length === r.blob.length, 'BLOB_MISMATCH');
    }
  }
  return input;
}

export async function identify(tx, ownerTask) {
  const [actor] = await tx`SELECT u.id,u.is_admin,
    u.component_preferences->'contextrules' IS DISTINCT FROM 'false'::jsonb AS enabled,
    u.groups_json AS groups FROM tasks t JOIN users u ON u.id=t.owner_user_id
    WHERE t.id=${ownerTask} FOR SHARE OF u,t`;
  requireSafe(actor?.enabled && process.env.PCP_RULES_ENABLED !== 'false', 'OWNER_OR_COMPONENT_UNAVAILABLE');
  const group = process.env.PCP_OIDC_REQUIRED_GROUP;
  requireSafe(!group || (Array.isArray(actor.groups) && actor.groups.includes(group)), 'GROUP_REQUIRED');
  await tx`SELECT pg_advisory_xact_lock(51,hashtext(${actor.id}))`;
  return actor;
}

export async function projectIdentity(tx, actor, repository) {
  // Treat an alias or secondary remote as a collision, never as authority to
  // merge projects or update a registered canonical identity automatically.
  const candidates = await tx`SELECT p.id,p.owner_user_id,p.canonical_key,p.archived
    FROM projects p WHERE p.canonical_key=${repository}
      OR EXISTS (SELECT FROM project_aliases a WHERE a.alias_key=${repository} AND a.project_id=p.id)
      OR EXISTS (SELECT FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p.git_remotes_json)='array'
        THEN p.git_remotes_json ELSE '[]'::jsonb END) remote WHERE lower(remote)=${repository.slice(4)})
    FOR SHARE OF p`;
  if (!candidates.length) return null;
  const [p] = candidates;
  requireSafe(candidates.length===1 && p.canonical_key === repository && !p.archived &&
    (p.owner_user_id === actor.id || (p.owner_user_id === null && actor.is_admin)), 'PROJECT_IDENTITY_CONFLICT');
  return p.id;
}

async function planProject(tx, actor, p, ownerTask) {
  const registered = p.registration?.key ?? p.repository;
  const id = await projectIdentity(tx, actor, registered);
  if (p.registration) {
    requireSafe(id && !(await projectIdentity(tx, actor, p.repository)), 'REGISTRATION_CONFLICT');
  }
  const prior = id ? await tx`
    SELECT n.id,n.source_key,n.kind,v.digest,v.revision,v.paths,v.source,b.body
    FROM rule_nodes n JOIN LATERAL (
      SELECT revision,digest,paths,source FROM rule_revisions
      WHERE node_id=n.id AND owner_id=n.owner_id ORDER BY revision DESC LIMIT 1
    ) v ON true JOIN rule_bodies b ON b.owner_id=n.owner_id AND b.digest=v.digest
    WHERE n.owner_id=${actor.id} AND n.repository=${registered}
      AND n.project_id=${id} AND n.task_id IS NULL FOR SHARE OF n` : [];
  const rules = p.rules.map(r => {
    const old = prior.find(n => n.source_key === r.path);
    requireSafe(!old || (old.kind === r.kind && old.source.repository === r.repository &&
      old.source.path === r.path && old.source.githubId === p.registration?.githubId && ruleHash(old.body) === old.digest), 'SOURCE_CHANGED');
    const same = !!old && old.digest === r.digest && JSON.stringify(old.paths) === JSON.stringify(r.paths);
    if (!same && old) requireSafe(r.expected?.revision === old.revision && r.expected.digest === old.digest, 'REVISION_CONFLICT');
    if (!old) requireSafe(!r.expected, 'REVISION_CONFLICT');
    return { path: r.path, id: old?.id ?? null, revision: old?.revision ?? 0, digest: old?.digest ?? null, same };
  });
  requireSafe(prior.length + rules.filter(r => !r.id).length <= 256, 'TOO_MANY_RULES');
  let link = false;
  if (p.linkOwnerTask) {
    const [current] = id ? await tx`SELECT repository FROM rule_task_projects
      WHERE owner_id=${actor.id} AND task_id=${ownerTask} AND project_id=${id} FOR SHARE` : [];
    if (current) requireSafe(current.repository === registered, 'TASK_LINK_CHANGED');
    const [boundary] = await tx`WITH RECURSIVE chain AS (
      SELECT id,parent_id,1 AS depth FROM tasks WHERE id=${ownerTask} AND owner_user_id=${actor.id}
      UNION ALL SELECT t.id,t.parent_id,c.depth+1 FROM chain c JOIN tasks t ON t.id=c.parent_id
        WHERE c.depth<33 AND t.owner_user_id=${actor.id}
    ) SELECT p.launch_key,p.enabled,p.owner_user_id, p.instance_ids FROM chain c
      JOIN task_context_policies p ON p.task_id=c.id ORDER BY c.depth LIMIT 1`;
    requireSafe(!boundary || (boundary.enabled && boundary.owner_user_id===actor.id &&
      Array.isArray(boundary.instance_ids) && boundary.instance_ids.length &&
      (!boundary.launch_key || boundary.launch_key===registered)), 'TASK_POLICY_CONFLICT');
    link = !current;
  }
  return { id, registered, link, rules };
}

async function applyProject(tx, owner, ownerTask, p, plan) {
  const id = plan.id ?? 'prj_' + randomUUID().replaceAll('-', '');
  if (!plan.id) {
    await tx`INSERT INTO projects(id,canonical_key,display_name,git_remotes_json,owner_user_id)
      VALUES (${id},${p.repository},${p.repository.split('/').at(-1)},${tx.json([p.repository.slice(4)])},${owner})`;
  }
  if (plan.link) await tx`INSERT INTO rule_task_projects(owner_id,task_id,project_id,repository)
    VALUES(${owner},${ownerTask},${id},${plan.registered})`;
  for (const [i,r] of p.rules.entries()) {
    const item = plan.rules[i];
    if (item.same) continue;
    const node = item.id ?? randomUUID();
    if (!item.id) await tx`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind,source_key)
      VALUES(${node},${owner},${id},${plan.registered},${r.kind},${r.path})`;
    const source = { repository:r.repository, commit:r.commit, path:r.path, parentCommit:p.commit,
      ...(p.registration ? { githubId:p.registration.githubId } : {}) };
    await tx`INSERT INTO rule_bodies(owner_id,digest,body) VALUES(${owner},${r.digest},${r.text})
      ON CONFLICT DO NOTHING`;
    const [verified] = await tx`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,source,rationale)
      SELECT ${owner},${node}::uuid,${item.revision+1},${r.path.slice(-100)},'mirror',${r.digest},
        ${tx.json(r.paths)},${tx.json(source)},'Reviewed Git snapshot. Native repository instructions remain in effect.'
      FROM rule_bodies WHERE owner_id=${owner} AND digest=${r.digest} AND body=${r.text} RETURNING 1`;
    requireSafe(verified, 'INTEGRITY_FAILURE');
  }
}

export async function importRules(db, snapshot, expectedPlan = null) {
  const input = validate(snapshot);
  if (expectedPlan !== null) requireSafe(hash.safeParse(expectedPlan).success, 'INVALID_PLAN');
  return db.begin('isolation level serializable', async tx => {
    const actor = await identify(tx, input.ownerTask);
    const plan = [];
    for (const p of input.repositories) plan.push(await planProject(tx, actor, p, input.ownerTask));
    const fingerprint = ruleHash(JSON.stringify([actor.id,input,plan]));
    if (expectedPlan !== null) {
      requireSafe(fingerprint === expectedPlan, 'STALE_PLAN');
      for (const [i,p] of input.repositories.entries()) await applyProject(tx, actor.id, input.ownerTask, p, plan[i]);
    }
    const rules = plan.flatMap(p => p.rules);
    return { applied:expectedPlan!==null, fingerprint, repositories:plan.length, projectsToCreate:plan.filter(p => !p.id).length,
      linksToAdd:plan.filter(p => p.link).length, rules:rules.length, revisionsToAdd:rules.filter(r => !r.same).length,
      unchanged:rules.filter(r => r.same).length };
  });
}

async function main() {
  const [flag, fingerprint, ...rest] = process.argv.slice(2);
  requireSafe((flag==='--plan' && fingerprint===undefined) ||
    (flag==='--apply' && fingerprint && !rest.length), 'EXPECTED_PLAN_OR_APPLY');
  let size = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    requireSafe(size <= 16*1024*1024, 'BUNDLE_TOO_LARGE');
    chunks.push(chunk);
  }
  requireSafe(!!process.env.DATABASE_URL, 'DATABASE_UNAVAILABLE');
  const db = postgres(process.env.DATABASE_URL, { max:1, connect_timeout:10, onnotice() {} });
  try {
    const input = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
    console.log(JSON.stringify(await importRules(db, input, fingerprint ?? null)));
  } finally {
    await db.end({timeout:5});
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    // Never print Markdown, identifiers, PostgreSQL details or request payloads.
    console.error('Conditional Rules import stopped. ' + (error instanceof Refusal ? error.message : 'Check input and database state.'));
    process.exitCode = 1;
  });
}
