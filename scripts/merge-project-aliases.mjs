#!/usr/bin/env node
/**
 * Operator-only maintenance in a deployed application container. Feed the
 * same private JSON on stdin to both commands, after a database backup.
 *   {"owner":"<user id>","pairs":[{"source":"<name id>","target":"<git id>"}]}
 *   node scripts/merge-project-aliases.mjs --plan
 *   node scripts/merge-project-aliases.mjs --apply <fingerprint>
 *
 * Only counts and the fingerprint leave the process. The transaction keeps
 * the archive, prior alias and exact membership changes in the database.
 */
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';

class Refusal extends Error {}
function check(ok, reason) {
  if (!ok) throw new Refusal(reason);
}

const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

function persistentWorkspace(directory) {
  const path = directory.replaceAll('\\','/');
  return /^(?:[a-z]:)?\/.+/i.test(path) && path === path.trim()
    && !/(?:^|\/)\.{1,2}(?:\/|$)|[\u0000-\u001f\u007f]/.test(path)
    && !/\/(?:\.codex\/worktrees|\.local\/share\/opencode\/session-manager\/projects)\//i.test(path);
}

function validate(input) {
  check(input && Object.keys(input).length === 2 && validId(input.owner)
    && Array.isArray(input.pairs) && input.pairs.length > 0 && input.pairs.length <= 20, 'invalid request');
  const ids = new Set();
  for (const pair of input.pairs) {
    check(pair && Object.keys(pair).length === 2 && validId(pair.source) && validId(pair.target), 'invalid pair');
    for (const id of [pair.source,pair.target]) {
      check(!ids.has(id), 'overlapping pairs');
      ids.add(id);
    }
  }
}

async function definition(tx, owner, source, target) {
  const projects = await tx`SELECT id,canonical_key,display_name,description,owner_user_id,archived,
      git_remotes_json,sync_clock_json,maintenance_device_id,created_at::text,updated_at::text
    FROM projects WHERE id IN (${source},${target}) ORDER BY id`;
  const from = projects.find(p => p.id === source);
  const to = projects.find(p => p.id === target);
  check(from && to && projects.every(p => !p.archived && !p.maintenance_device_id), 'project unavailable');
  check(from.owner_user_id === to.owner_user_id && (from.owner_user_id === owner || from.owner_user_id === null),
    'project ownership');
  const key = from.canonical_key;
  const archive = 'archived:' + source;
  check(from.display_name === to.display_name && from.display_name.trim()
    && key === 'name:' + from.display_name.trim().toLowerCase(), 'different project names');
  check(!from.description || from.description === to.description, 'distinct project description');
  check(Array.isArray(from.git_remotes_json) && !from.git_remotes_json.length
    && Array.isArray(to.git_remotes_json) && to.git_remotes_json.length
    && to.git_remotes_json.every(v => typeof v === 'string' && /^[a-z0-9][a-z0-9.-]*(?:\/[a-z0-9_+.-]+)+$/i.test(v)
      && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(v)), 'missing or conflicting origin');
  const remotes = to.git_remotes_json.map(remote => 'git:' + remote.toLowerCase());
  check(remotes.includes(to.canonical_key), 'unregistered origin');

  const keys = [key,archive.toLowerCase(),...remotes];
  const aliases = await tx`SELECT alias_key,project_id,source,created_at::text FROM project_aliases
    WHERE project_id IN (${source},${target}) OR lower(alias_key) IN ${tx(keys)} ORDER BY alias_key`;
  for (const alias of aliases) {
    check(alias.project_id === target || (alias.project_id === source && alias.alias_key === key), 'alias conflict');
    check(alias.alias_key.toLowerCase() !== archive.toLowerCase(), 'archive key collision');
  }
  const [other] = await tx`SELECT 1 FROM projects p WHERE p.id NOT IN (${source},${target}) AND (
    lower(p.canonical_key) IN ${tx(keys)} OR (NOT p.archived AND (
      lower(btrim(p.display_name)) = lower(btrim(${from.display_name})) OR
      EXISTS (SELECT FROM jsonb_array_elements_text(p.git_remotes_json) r(remote)
        WHERE 'git:' || lower(r.remote) IN ${tx(remotes)})))) LIMIT 1`;
  check(!other, 'ambiguous name, archive key or remote');

  const workspaces = await tx`SELECT id,project_id,device_id,device_kind,directory,device_label,default_branch
    FROM project_workspaces WHERE project_id IN (${source},${target}) ORDER BY id`;
  const originals = workspaces.filter(w => w.project_id === source);
  check(originals.length && originals.every(w => w.device_id.trim() && persistentWorkspace(w.directory)
    && workspaces.some(d => d.project_id === target && d.device_id === w.device_id
      && d.device_kind === w.device_kind && d.directory === w.directory
      && (!w.default_branch || w.default_branch === d.default_branch))), 'workspace mismatch');
  const [ambiguous] = await tx`SELECT 1 FROM project_workspaces w
    JOIN project_workspaces x ON w.device_id=x.device_id AND x.project_id NOT IN (${source},${target})
    JOIN projects p ON p.id=x.project_id AND NOT p.archived
    WHERE w.project_id=${source} AND lower(replace(w.directory,chr(92),'/'))=lower(replace(x.directory,chr(92),'/'))
    LIMIT 1`;
  check(!ambiguous, 'ambiguous workspace');
  return {from,to,archive,aliases,workspaces};
}

// Current workspace imports and legacy local imports used different generated
// metadata. Reproduce the importer UUID (contextrules guard.mjs draftId) and
// check the entire generated shape before comparing these two formats.
function importedDraft(row, workspace) {
  const {title,rationale,applicability,citation,...content} = row.version;
  const origin = workspace ? 'workspace' : 'local';
  const match = /^Review imported (workspace|local) file (.+) against base commit ([0-9a-f]{40}(?:[0-9a-f]{24})?)\.$/.exec(rationale);
  if (!match || match[1] !== origin || content.source !== null) return null;
  const [, , path, commit] = match;
  if (!/^(?:[a-z0-9_.+-]+\/)+AGENTS\.md$/i.test(path) || /(?:^|\/)\.{1,2}\//.test(path)
      || title !== origin + ' · ' + path.slice(-80)) return null;
  const folder = path.slice(0,path.lastIndexOf('/'));
  if (content.paths.length !== 1 || content.paths[0] !== folder + '/**') return null;
  const key = ['pcp-draft-v1',row.owner_id,row.project_id,row.repository,path,content.digest];
  if (workspace) {
    if (applicability !== 'When changing files under ' + folder + '.' || !citation?.workspaceId
        || citation.repository !== row.repository || citation.path !== path || citation.digest !== content.digest
        || citation.parentCommit !== commit || citation.lines !== row.lines || citation.workspace !== true
        || Object.keys(citation).length !== 7) return null;
    key.push(citation.workspaceId);
  } else if (citation !== null || applicability !== 'When the task changes files matching the listed paths.') {
    return null;
  }
  const hex = fingerprint(key);
  const variant = (8 | (parseInt(hex[16],16) & 3)).toString(16);
  const id = [hex.slice(0,8),hex.slice(8,12),'8'+hex.slice(13,16),variant+hex.slice(17,20),hex.slice(20,32)].join('-');
  return id === row.id ? fingerprint([path,commit,content]) : null;
}

async function ruleHistory(tx, owner, {from, to, workspaces}) {
  const rows = await tx`SELECT n.id,n.kind,n.owner_id,n.repository,n.task_id,n.project_id,n.source_key,
      v.revision,v.created_at::text, to_jsonb(v)-'created_at'-'node_id' AS version,
      length(b.body)-length(replace(b.body,chr(10),''))+
        CASE WHEN right(b.body,1)=chr(10) THEN 0 ELSE 1 END AS lines,
      encode(sha256(convert_to(b.body,'UTF8')),'hex')=v.digest AS verified
    FROM rule_nodes n LEFT JOIN rule_revisions v ON v.owner_id=n.owner_id AND v.node_id=n.id
      LEFT JOIN rule_bodies b ON b.owner_id=v.owner_id AND b.digest=v.digest
    WHERE n.project_id IN (${from.id},${to.id}) ORDER BY n.id,v.revision`;

  // Compare every authored revision, including selectors, condition, rationale,
  // provenance, and any new revision fields. Keep original citations untouched.
  const histories = new Map();
  for (const row of rows) {
    const project = row.project_id === from.id ? from : to;
    check(row.owner_id === owner && !row.task_id && row.repository === project.canonical_key, 'private rule scope');
    check(row.verified, 'invalid rule body');
    if (row.kind !== 'addition') {
      check(row.version.state === 'mirror', 'unexpected mirror history');
      continue;
    }
    check(row.version.state === 'draft', 'non-draft rule');
    const versions = histories.get(row.id) ?? [];
    check(row.revision === versions.length + 1, 'incomplete rule history');
    const version = structuredClone(row.version);
    const citation = version.citation;
    if (citation) {
      check(citation.repository === undefined || typeof citation.repository === 'string', 'invalid draft citation');
      if (citation.repository === project.canonical_key) citation.repository = {project: true};
      if (citation.workspaceId !== undefined) {
        const ws = workspaces.find(w => w.id === citation.workspaceId && w.project_id === project.id);
        check(ws, 'invalid draft workspace');
        citation.workspaceId = [ws.device_id,ws.device_kind,ws.directory];
      }
    }
    versions.push(version);
    histories.set(row.id,versions);
  }
  const signatures = project => rows.filter(r => r.project_id === project.id && r.kind === 'addition' && r.revision === 1)
    .map(r => {
      const versions = histories.get(r.id);
      return {exact:fingerprint(versions),imported:versions.length === 1 ? importedDraft(r,project === from) : null};
    });
  const drafts = signatures(from);
  const existing = signatures(to);
  const claimed = new Set();
  for (const signature of drafts) {
    const matches = existing.filter(d => d.exact === signature.exact
      || (signature.imported && d.imported === signature.imported));
    check(matches.length === 1 && !claimed.has(matches[0]), 'missing, ambiguous or different draft history');
    claimed.add(matches[0]);
  }
  const [bound] = await tx`SELECT 1 WHERE
    EXISTS (SELECT FROM rule_task_projects WHERE project_id=${from.id})
    OR EXISTS (SELECT FROM rule_deliveries WHERE project_id=${from.id})
    OR EXISTS (SELECT FROM rule_task_decisions d JOIN rule_nodes n ON n.id=d.node_id WHERE n.project_id=${from.id})
    OR EXISTS (SELECT FROM rule_source_scans WHERE project_id=${from.id} AND owner_id<>${owner})`;
  check(!bound, 'rule binding or delivery');
  return {rows,drafts:drafts.length};
}

async function membership(tx, owner, {from,to}) {
  const source = from.id, target = to.id;
  const sessions = await tx`SELECT s.id,s.task_id,s.owner_user_id,i.user_id AS linked_owner,s.class,s.mode,
      s.public,s.archived,s.project_id,s.sync_clock_json->'project_id' AS prior_clock,
      s.sync_clock_json ? 'project_id' AS had_clock,s.updated_at::text
    FROM sessions s LEFT JOIN identities i ON i.principal=s.principal
    WHERE s.project_id IN (${source},${target}) ORDER BY s.id`;
  const links = await tx`SELECT task_id,project_id,is_primary,created_at::text FROM task_projects
    WHERE project_id IN (${source},${target}) ORDER BY task_id,project_id`;
  const moving = sessions.filter(s => s.project_id === source);
  const tags = links.filter(t => t.project_id === source);
  const permitted = id => id === owner || (from.owner_user_id === null && id === null);
  check(sessions.every(s => permitted(s.owner_user_id) && (!s.linked_owner || s.linked_owner === owner)),
    'session ownership');
  check(moving.every(s => s.class !== 'group' && !s.public && s.mode !== 'locked'), 'protected session');
  check(!tags.some(t => links.some(l => l.project_id === target && t.task_id === l.task_id)), 'task link collision');

  const tasks = await tx`WITH RECURSIVE lineage AS (
      SELECT id,parent_id,owner_user_id FROM tasks WHERE id IN (
        SELECT task_id FROM task_projects WHERE project_id IN (${source},${target})
        UNION SELECT task_id FROM sessions WHERE project_id IN (${source},${target}))
      UNION
      SELECT t.id,t.parent_id,t.owner_user_id FROM tasks t JOIN lineage l ON l.parent_id=t.id
    )
    SELECT id,parent_id,owner_user_id FROM lineage ORDER BY id`;
  check(tasks.every(t => permitted(t.owner_user_id)), 'task ownership');
  const taskIds = tasks.map(t => t.id);
  const [policy] = await tx`WITH moved AS (
      SELECT id,task_id FROM sessions WHERE project_id=${source}
    ), affected AS (
      SELECT task_id FROM moved UNION SELECT task_id FROM task_projects WHERE project_id=${source}
    )
    SELECT 1 WHERE
      EXISTS (SELECT FROM task_context_policies WHERE enabled AND
        (task_id=ANY(${tx.array(taskIds)}::text[]) OR launch_key IN (${from.canonical_key},${to.canonical_key})))
      OR EXISTS (SELECT FROM task_bridges WHERE state IN ('pending','approved')
        AND lineage && ${tx.array(taskIds)}::text[])
      OR EXISTS (SELECT FROM task_context_grants WHERE session_id IN (SELECT id FROM moved))
      OR EXISTS (SELECT FROM turn_grants WHERE home_session_id IN (SELECT id FROM moved)
        AND revoked_at IS NULL AND expires_at>now())
      OR EXISTS (SELECT FROM session_writer_locks WHERE session_id IN (SELECT id FROM moved) AND expires_at>now())
      OR EXISTS (SELECT FROM rule_session_overrides WHERE session_id IN (SELECT id FROM moved)
        AND revoked_at IS NULL AND expires_at>now())
      OR EXISTS (SELECT FROM approval_questions a LEFT JOIN approval_preview_projects p ON p.approval_id=a.id
        WHERE a.state IN ('open','clarification','answered','claimed') AND (a.project_id=${source}
          OR p.project_id=${source} OR a.session_id IN (SELECT id FROM moved) OR a.task_id IN (SELECT task_id FROM affected)))
      OR EXISTS (SELECT FROM sync_conflicts WHERE status='open' AND
        ((entity_type='project' AND entity_id IN (${source},${target})) OR (entity_type='session' AND entity_id IN (SELECT id FROM moved))))
      OR EXISTS (SELECT FROM merge_tasks WHERE status='pending' AND
        ((entity_type='project' AND entity_id IN (${source},${target})) OR (entity_type='session' AND entity_id IN (SELECT id FROM moved))))`;
  check(!policy, 'pending policy, grant, writer, approval or conflict');
  return {moving,tags,sessions,links,tasks};
}

async function applyPair(tx, owner, hash, {definition, membership}) {
  const {from,to,archive,aliases} = definition;
  const {moving,tags} = membership;
  const prior = aliases.find(a => a.alias_key === from.canonical_key);
  const description = 'Archived duplicate of ' + to.id + '. Original name ' + from.display_name +
    ' (' + from.canonical_key + ').' + (from.description ? '\n' + from.description : '');
  const renamed = await tx`UPDATE projects SET archived=true,canonical_key=${archive},
      display_name=${'Archived duplicate · ' + from.id},description=${description},updated_at=now()
    WHERE id=${from.id} AND NOT archived AND canonical_key=${from.canonical_key}`;
  check(renamed.count === 1, 'archive changed');
  if (!prior) {
    await tx`INSERT INTO project_aliases(alias_key,project_id,source)
      VALUES(${from.canonical_key},${to.id},'operator:merge-project-aliases')`;
  } else if (prior.project_id === from.id) {
    await tx`UPDATE project_aliases SET project_id=${to.id}
      WHERE alias_key=${from.canonical_key} AND project_id=${from.id}`;
  }
  const [resolved] = await tx`SELECT project_id FROM project_aliases WHERE alias_key=${from.canonical_key}`;
  check(resolved?.project_id === to.id, 'alias changed');
  const assigned = await tx`UPDATE sessions SET project_id=${to.id},updated_at=now(),
    sync_clock_json=sync_clock_json || jsonb_build_object('project_id',jsonb_build_object('device','web',
      'at',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
    WHERE project_id=${from.id}`;
  const tagged = await tx`UPDATE task_projects SET project_id=${to.id} WHERE project_id=${from.id}`;
  check(assigned.count === moving.length && tagged.count === tags.length, 'membership changed');
  // Task history is generated by pcp_task_project_version_capture. Include
  // the old key, label and exact session clocks to support operator recovery.
  const details = {
    fingerprint: hash, owner, project_id: to.id, source_id: from.id, archived_key: archive,
    original_key: from.canonical_key, original_name: from.display_name, original_updated_at: from.updated_at,
    original_description_length: from.description?.length ?? null, prior_alias_project_id: prior?.project_id ?? null,
    sessions: moving.map(s => ({id:s.id,had_clock:s.had_clock,prior_clock:s.prior_clock,updated_at:s.updated_at})), tasks: tags,
  };
  await tx`INSERT INTO events(id,actor,action,details_json)
    VALUES(${'evt_' + randomUUID()},'operator','project.alias_merged',${tx.json(details)})`;
}

/**
 * @param {import('postgres').Sql} sql
 * @param {{owner:string,pairs:{source:string,target:string}[]}} input
 * @param {string | undefined} [confirmation]
 */
export async function mergeProjectAliases(sql, input, confirmation) {
  validate(input);
  const apply = confirmation !== undefined;
  check(!apply || /^[0-9a-f]{64}$/.test(confirmation), 'invalid fingerprint');
  return sql.begin(apply ? 'read write' : 'isolation level repeatable read read only', async tx => {
    await tx`SET LOCAL statement_timeout='5s'`;
    await tx`SET LOCAL lock_timeout='1s'`;
    await tx`SET LOCAL idle_in_transaction_session_timeout='5s'`;
    await tx`SET LOCAL TIME ZONE 'UTC'`;
    if (apply) {
      // A short, operator-initiated maintenance transaction. Fail immediately
      // on a concurrent writer. Cover empty key ranges as well as existing
      // rows so no new alias, grant or policy can slip past the preview.
      await tx`LOCK TABLE projects,project_aliases,project_workspaces,task_projects,tasks,sessions,
        identities,task_context_policies,task_context_grants,task_bridges,turn_grants,session_writer_locks,
        approval_questions,approval_preview_projects,sync_conflicts,merge_tasks,rule_task_projects,
        rule_nodes,rule_revisions,rule_bodies,rule_deliveries,rule_source_scans,rule_task_decisions,
        rule_session_overrides IN SHARE ROW EXCLUSIVE MODE NOWAIT`;
      await tx`SELECT set_config('pcp.actor','operator',true)`;
    }
    const [account] = await tx`SELECT id,is_admin FROM users WHERE id=${input.owner}
      ${apply ? tx`FOR SHARE` : tx``}`;
    check(account?.is_admin, 'admin owner required');
    const plans = [];
    for (const [index,pair] of input.pairs.entries()) {
      try {
        const identity = await definition(tx,account.id,pair.source,pair.target);
        const rules = await ruleHistory(tx,account.id,identity);
        const members = await membership(tx,account.id,identity);
        plans.push({definition:identity,rules,membership:members});
      } catch (error) {
        if (error instanceof Refusal) throw new Refusal('pair ' + (index+1) + ' ' + error.message);
        throw error;
      }
    }
    const hash = fingerprint(['merge-project-aliases/v1',account.id,plans]);
    if (apply) {
      check(hash === confirmation, 'preview changed');
      for (const plan of plans) await applyPair(tx,account.id,hash,plan);
    }
    return {applied:apply,fingerprint:hash,pairs:plans.map(({membership:m,rules}) => ({
      sessions:m.moving.length, task_links:m.tags.length, matching_drafts:rules.drafts,
    }))};
  });
}

async function main(args) {
  check((args.length === 1 && args[0] === '--plan') || (args.length === 2 && args[0] === '--apply'
    && /^[0-9a-f]{64}$/.test(args[1])), 'expected --plan or --apply <fingerprint>');
  check(process.env.NODE_ENV === 'production' && process.env.PCP_BUILD_COMMIT && process.env.DATABASE_URL,
    'run in deployed application environment');
  let data = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    data += chunk;
    check(data.length <= 16384, 'request too large');
  }
  let input;
  try { input = JSON.parse(data); } catch { throw new Refusal('invalid JSON'); }
  const sql = postgres(process.env.DATABASE_URL,{max:1,connect_timeout:5,onnotice() {}});
  try {
    const result = await mergeProjectAliases(sql,input,args[1]);
    console.log(JSON.stringify(result));
  } finally {
    await sql.end({timeout:5});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    // PostgreSQL exceptions may contain private keys, paths and row contents.
    const code = /^[A-Z0-9]{5}$/.test(error?.code) ? ' ' + error.code : '';
    console.error(error instanceof Refusal ? error.message : 'merge failed' + code);
    process.exitCode = 1;
  });
}
