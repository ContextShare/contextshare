/** Stage reviewed, private instructions as new, inactive project additions only. */
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { z } from 'zod';
import { ruleHash, ruleTextIssue, validFile } from '../src/lib/rules/guard.mjs';
import { identify, projectIdentity, Refusal, repo, requireSafe } from './import-rules.mjs';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const copilotPaths = new Set(['.github/instructions/copilot.instructions.md', '.github/copilot-instructions.md']);
const bundle = z.object({
  ownerTask: z.string().min(1).max(256),
  drafts: z.array(z.object({
    repository: repo,
    path: z.string().max(400).refine(p => validFile(p)),
    origin: z.enum(['local', 'checkout', 'copilot']),
    commit: z.string().regex(/^[a-f0-9]{40}$/),
    text: z.string().max(65536),
    digest: hash,
    paths: z.array(z.string().refine(p => validFile(p, true))).max(16),
  }).strict()).min(1).max(512),
}).strict();

function validate(snapshot) {
  const parsed = bundle.safeParse(snapshot);
  requireSafe(parsed.success, 'INVALID_BUNDLE');
  const projects = new Map();
  const seen = new Set();
  for (const d of parsed.data.drafts) {
    requireSafe(d.origin === 'copilot' ? copilotPaths.has(d.path) : /(^|\/)agents\.md$/i.test(d.path), 'UNSUPPORTED_SOURCE');
    const issue = ruleTextIssue(d.text) ?? ruleTextIssue(d.text.replace(/^\uFEFF+/, ''));
    requireSafe(!issue, issue);
    requireSafe(ruleHash(d.text) === d.digest, 'DIGEST_MISMATCH');
    const title = d.origin + ' · ' + d.path.slice(-80).replace(/^[\uDC00-\uDFFF]/, '');
    const rationale = 'Review imported ' + d.origin + ' file ' + d.path + ' against base commit ' + d.commit + '.';
    requireSafe(![d.path, title, rationale, ...d.paths].some(s => ruleTextIssue(s)), 'UNSAFE_SOURCE');
    const key = JSON.stringify([d.repository, d.path, d.digest]);
    requireSafe(!seen.has(key), 'DUPLICATE_DRAFT');
    seen.add(key);
    if (!projects.has(d.repository)) projects.set(d.repository, []);
    projects.get(d.repository).push({ ...d, title, rationale, paths: [...new Set(d.paths)].sort() });
  }
  return { input: parsed.data, projects };
}

// A namespaced version 8 UUID keeps a replay independent of current revisions.
// A changed file creates a separate draft and leaves the earlier one intact.
function draftId(owner, project, d) {
  const hex = ruleHash(JSON.stringify(['pcp-draft-v1', owner, project, d.repository, d.path, d.digest]));
  const variant = (8 | (parseInt(hex[16], 16) & 3)).toString(16);
  return [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16), variant + hex.slice(17, 20), hex.slice(20, 32)].join('-');
}

async function maxInherited(tx, owner, project, repository) {
  // Each branch sees its own rules and its ancestors' up to the nearest
  // policy. Sibling branches never consume each other's preview capacity.
  const [row] = await tx`WITH RECURSIVE local_counts AS (
    SELECT task_id,count(*)::int AS amount FROM rule_nodes
    WHERE owner_id=${owner} AND project_id=${project} AND repository=${repository}
      AND task_id IS NOT NULL GROUP BY task_id
  ), branches AS (
    SELECT t.id,t.parent_id,1 AS depth,c.amount FROM local_counts c
      JOIN tasks t ON t.id=c.task_id AND t.owner_user_id=${owner}
    UNION ALL
    SELECT t.id,t.parent_id,b.depth+1,b.amount+coalesce(c.amount,0)
      FROM branches b JOIN tasks t ON t.id=b.parent_id AND t.owner_user_id=${owner}
      LEFT JOIN local_counts c ON c.task_id=t.id
      LEFT JOIN task_context_policies p ON p.task_id=b.id
      WHERE b.depth<32 AND p.task_id IS NULL
  ) SELECT coalesce(max(amount),0) AS total FROM branches`;
  return row.total;
}

async function planProject(tx, actor, repository, drafts) {
  const owner = actor.id;
  const project = await projectIdentity(tx, actor, repository);
  requireSafe(project, 'PROJECT_NOT_REGISTERED');
  const heads = await tx`SELECT n.id,n.kind,n.task_id,n.source_key,
      v.revision,v.digest,v.state,v.paths,v.title,v.rationale,v.source
    FROM rule_nodes n LEFT JOIN LATERAL (
      SELECT revision,digest,state,paths,title,rationale,source FROM rule_revisions
      WHERE node_id=n.id AND owner_id=n.owner_id ORDER BY revision DESC LIMIT 1
    ) v ON true WHERE n.owner_id=${owner} AND n.project_id=${project} AND n.repository=${repository}
    ORDER BY n.id FOR SHARE OF n`;
  requireSafe(heads.some(n => (n.kind === 'git' || n.kind === 'shared') &&
    n.task_id === null && n.state === 'mirror' && n.source?.path === n.source_key), 'MIRROR_REQUIRED');
  requireSafe(heads.every(n => n.revision), 'MISSING_REVISION');
  const items = [];
  for (const d of drafts) {
    const id = draftId(owner, project, d);
    const [existing] = await tx`SELECT n.owner_id,n.project_id,n.repository,n.kind,n.task_id,n.source_key,
        r.state,r.digest,r.paths,r.title,r.rationale,r.source,b.body
      FROM rule_nodes n LEFT JOIN rule_revisions r
        ON r.node_id=n.id AND r.owner_id=n.owner_id AND r.revision=1 AND n.owner_id=${owner}
      LEFT JOIN rule_bodies b ON b.owner_id=r.owner_id AND b.digest=r.digest
      WHERE n.id=${id}::uuid FOR SHARE OF n`;
    if (existing) {
      requireSafe(existing.owner_id === owner && existing.project_id === project && existing.repository === repository &&
        existing.kind === 'addition' && existing.task_id === null && existing.source_key === null &&
        existing.state === 'draft' && existing.source === null && existing.digest === d.digest && existing.body === d.text &&
        existing.title === d.title && existing.rationale === d.rationale &&
        JSON.stringify(existing.paths) === JSON.stringify(d.paths), 'DRAFT_IDENTITY_CONFLICT');
    }
    items.push({ id, same: !!existing });
  }
  const inherited = heads.some(n => n.task_id !== null) ? await maxInherited(tx, owner, project, repository) : 0;
  const additions = items.filter(item => !item.same).length;
  requireSafe(heads.filter(n => n.task_id === null).length + inherited + additions <= 256, 'TOO_MANY_RULES');
  return { project, repository, heads, inherited, items };
}

async function stage(tx, owner, plan, drafts) {
  for (const [i, item] of plan.items.entries()) {
    if (item.same) continue;
    const d = drafts[i];
    await tx`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind)
      VALUES(${item.id}::uuid,${owner},${plan.project},${plan.repository},'addition')`;
    await tx`INSERT INTO rule_bodies(owner_id,digest,body)
      VALUES(${owner},${d.digest},${d.text}) ON CONFLICT DO NOTHING`;
    const [written] = await tx`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,rationale)
      SELECT ${owner},${item.id}::uuid,1,${d.title},'draft',${d.digest},${tx.json(d.paths)},${d.rationale}
      FROM rule_bodies WHERE owner_id=${owner} AND digest=${d.digest} AND body=${d.text} RETURNING 1`;
    requireSafe(written, 'INTEGRITY_FAILURE');
  }
}

export async function importDrafts(db, snapshot, expected = null) {
  requireSafe(process.env.PCP_RULES_DELIVERY === 'false', 'DELIVERY_MUST_BE_DISABLED');
  if (expected !== null) requireSafe(hash.safeParse(expected).success, 'INVALID_PLAN');
  const { input, projects } = validate(snapshot);
  return db.begin('isolation level serializable', async tx => {
    const actor = await identify(tx, input.ownerTask);
    const plan = [];
    for (const [repository, drafts] of projects) plan.push(await planProject(tx, actor, repository, drafts));
    const fingerprint = ruleHash(JSON.stringify(['pcp-draft-v1', actor.id, input, plan]));
    if (expected !== null) {
      requireSafe(fingerprint === expected, 'STALE_PLAN');
      for (const p of plan) await stage(tx, actor.id, p, projects.get(p.repository));
    }
    const unchanged = plan.flatMap(p => p.items).filter(item => item.same).length;
    return { applied: expected !== null, fingerprint, repositories: plan.length, drafts: input.drafts.length,
      revisionsToAdd: input.drafts.length - unchanged, unchanged };
  });
}

async function main() {
  const [flag, fingerprint, ...rest] = process.argv.slice(2);
  requireSafe((flag === '--plan' && fingerprint === undefined) ||
    (flag === '--apply' && fingerprint && !rest.length), 'EXPECTED_PLAN_OR_APPLY');
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    requireSafe(size <= 16 * 1024 * 1024, 'BUNDLE_TOO_LARGE');
    chunks.push(chunk);
  }
  const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  requireSafe(process.env.DATABASE_URL, 'DATABASE_UNAVAILABLE');
  const db = postgres(process.env.DATABASE_URL, { max: 1, connect_timeout: 10, onnotice() {} });
  try {
    console.log(JSON.stringify(await importDrafts(db, input, fingerprint ?? null)));
  } finally {
    await db.end({ timeout: 5 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('Conditional Rules draft import stopped. ' + (error instanceof Refusal ? error.message : 'Check input and database state.'));
    process.exitCode = 1;
  });
}
