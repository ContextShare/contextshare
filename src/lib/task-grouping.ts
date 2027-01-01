import { randomUUID } from 'node:crypto';
import { sha256Hex } from './server-digest';
import { sql, type SQL } from 'drizzle-orm';
import { redactSecrets } from './ingest-export';
import { oidcMember } from './oidc-access';
import type { Connection } from './plugin-auth';
import type { LifecycleTx } from './session-writer-lock';

export type TaskGroup = { label: string; parentId: string; isDefault: boolean };
type Rule = { id: string; revision: number };
type Parent = { id: string; topicId: string | null };
type Mapping = { version: string | null; rule: Rule | null; groups: TaskGroup[] };
export type TaskGrouping = Mapping & {
  rules: (Rule & { title: string })[];
  parents: (Parent & { title: string })[];
};

export function ruleDeliveryEnabled(owner: string): boolean {
  const mode = process.env.PCP_RULES_DELIVERY;
  return !!owner && (mode === 'true' || mode === 'owner-sha256:' + sha256Hex(owner));
}

const key = (value: string) => value.trim().normalize('NFC').toLowerCase();

// Grouping requires an unrestricted account rule. A project association
// can expose a file condition for later evaluation by the L1 path resolver.
// Drafts leave the last published or retired revision in effect.
function publications(owner: string, scope = sql`n.project_id IS NULL AND n.repository='pcp:global' AND v.paths='[]'::jsonb`) {
  return sql`SELECT n.id,v.revision,v.title FROM rule_nodes n
    JOIN LATERAL (
      SELECT revision,title,state,paths,applicability,digest FROM rule_revisions
      WHERE owner_id=n.owner_id AND node_id=n.id AND state<>'draft' ORDER BY revision DESC LIMIT 1
    ) v ON v.state='published'
    JOIN rule_bodies b ON b.owner_id=n.owner_id AND b.digest=v.digest
    WHERE n.owner_id=${owner} AND n.kind='addition' AND n.task_id IS NULL
      AND ${scope} AND v.applicability ~ '[^[:space:]]'
      AND b.body ~ '[^[:space:]]' AND encode(sha256(convert_to(b.body,'UTF8')),'hex')=b.digest`;
}

// An authorized device must not inherit a different project, a sharing
// boundary or another account's topic just because a label matched.
export function allowedParent(owner: string) {
  return sql`t.owner_user_id=${owner} AND t.parent_id IS NULL AND NOT t.completed
    AND (t.topic_id IS NULL OR EXISTS (SELECT FROM topics c WHERE c.id=t.topic_id AND NOT c.archived
      AND c.owner_user_id=${owner}))
    AND NOT EXISTS (SELECT FROM task_context_policies p WHERE p.task_id=t.id)
    AND NOT EXISTS (SELECT FROM task_projects p WHERE p.task_id=t.id)
    AND NOT EXISTS (SELECT FROM rule_task_projects p WHERE p.task_id=t.id)
    AND NOT EXISTS (SELECT FROM sessions s WHERE s.task_id=t.id AND (s.project_id IS NOT NULL
      OR s.owner_user_id IS DISTINCT FROM ${owner} OR s.public OR s.class='group' OR s.mode='locked'))`;
}

// The library route supplies an authenticated, CSRF-checked owner and
// serializes writes with the same advisory lock used for rule publication.
export async function readTaskGrouping(tx: LifecycleTx, owner: string): Promise<TaskGrouping> {
  const rules = await tx.execute<Rule & {title:string}>(sql`${publications(owner)} ORDER BY v.title,n.id`);
  const parents = await tx.execute<Parent & {title:string}>(sql`
    SELECT t.id,t.topic_id AS "topicId",t.title FROM tasks t WHERE ${allowedParent(owner)}
    ORDER BY lower(t.title),t.id`);
  const rows = await tx.execute<TaskGroup & Rule & {version:string}>(sql`
    SELECT version,node_id AS id,revision,label,parent_id AS "parentId",is_default AS "isDefault"
    FROM rule_task_grouping WHERE owner_id=${owner} ORDER BY label_key`);
  const current = rows[0];
  return {
    version:current?.version ?? null,
    rule:current ? {id:current.id,revision:current.revision} : null,
    groups:rows.map(({label,parentId,isDefault})=>({label,parentId,isDefault})),
    rules:Array.from(rules), parents:Array.from(parents),
  };
}

export async function saveTaskGrouping(tx: LifecycleTx, owner: string, input: Mapping) {
  const {rule,version,groups} = input;
  const [existing] = await tx.execute<{version:string}>(sql`
    SELECT version FROM rule_task_grouping WHERE owner_id=${owner} LIMIT 1 FOR UPDATE`);
  if ((existing?.version ?? null)!==version || !!rule!==!!groups.length) return false;
  if (groups.filter(g=>g.isDefault).length>1 || new Set(groups.map(g=>key(g.label))).size!==groups.length) return false;
  if (rule) {
    const [current] = await tx.execute(sql`SELECT 1 FROM (${publications(owner)}) r
      WHERE r.id=${rule.id}::uuid AND r.revision=${rule.revision}`);
    if (!current) return false;
    const ids = [...new Set(groups.map(g=>g.parentId))];
    const usable = await tx.execute(sql`SELECT t.id FROM tasks t WHERE ${allowedParent(owner)}
      AND t.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)) FOR SHARE OF t`);
    if (usable.length!==ids.length) return false;
  }
  await tx.execute(sql`DELETE FROM rule_task_grouping WHERE owner_id=${owner}`);
  if (rule) {
    const rows = groups.map(g=>({...g,label:g.label.trim(),key:key(g.label)}));
    await tx.execute(sql`INSERT INTO rule_task_grouping(owner_id,version,node_id,revision,label,label_key,parent_id,is_default)
      SELECT ${owner},${randomUUID()}::uuid,${rule.id}::uuid,${rule.revision},label,key,"parentId","isDefault"
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) g(label text,key text,"parentId" text,"isDefault" boolean)`);
  }
  return true;
}

async function rulesEnabled(tx: LifecycleTx, owner: string) {
  if (!ruleDeliveryEnabled(owner)) return false;
  const { componentEnabled } = await import('./component-settings');
  return componentEnabled('contextrules',owner,tx);
}

// Assignment already rejects stale or unrelated root keys. For a private
// link the longest local checkout must also identify this project on its
// own, even if a different project's curated remotes excluded it earlier.
async function workspaceEvidence(tx: LifecycleTx, instance: Connection, project: string, keys: string[]) {
  if (!keys.length) return 'missing';
  const {eligibleWorkspace,LOCAL_DISK,workspaceRootKey} = await import('./workspace-keys');
  const selected = new Set(keys);
  selected.delete(workspaceRootKey(instance.id,LOCAL_DISK));
  if (!selected.size) return 'missing';
  const rows = await tx.execute<{id:string; directory:string; deviceKind:string; curated:boolean}>(sql`
    SELECT p.id,w.directory,w.device_kind AS "deviceKind",p.sync_clock_json#>>'{workspaces,device}'='web' AS curated
    FROM project_workspaces w JOIN projects p ON p.id=w.project_id JOIN users u ON u.id=${instance.ownerUserId}
    WHERE w.device_id=${instance.deviceId} AND NOT p.archived
      AND (p.owner_user_id=u.id OR (u.is_admin AND p.owner_user_id IS NULL))`);
  const matches = new Set<string>();
  let longest = 0;
  for (const row of rows) {
    const path = eligibleWorkspace({...row,deviceId:instance.deviceId},row.curated);
    if (!path || path.length<longest || !selected.has(workspaceRootKey(instance.id,path))) continue;
    if (path.length>longest) matches.clear();
    longest = path.length;
    matches.add(row.id);
  }
  return matches.size===1 && matches.has(project) ? 'verified' : 'conflict';
}

function savedOrigin(remotes: SQL, remote: string) {
  return sql`EXISTS (SELECT FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(${remotes})='array'
    THEN ${remotes} ELSE '[]'::jsonb END) AS git(value) WHERE 'git:'||lower(git.value)=${remote})`;
}

// A web edit replaces all inferred remotes, including when the owner clears
// the list. Without it, require two independent matches. An alias can reveal
// a conflicting definition but can never establish a private link.
function registeredProject(remote: string | undefined, verified: boolean) {
  if (!remote) return sql`${verified} AND p.canonical_key LIKE 'name:%'
    AND p.git_remotes_json='[]'::jsonb AND p.sync_clock_json#>>'{git_remotes,device}' IS DISTINCT FROM 'web'
    AND NOT EXISTS (SELECT FROM project_aliases a WHERE a.project_id=p.id AND a.alias_key LIKE 'git:%')`;
  return sql`${savedOrigin(sql`p.git_remotes_json`,remote)}
    AND (${verified} OR p.sync_clock_json#>>'{workspaces,device}' IS DISTINCT FROM 'web')
    AND (p.sync_clock_json#>>'{git_remotes,device}'='web' OR (${verified} AND p.canonical_key=${remote}))
    AND NOT EXISTS (
      SELECT FROM projects other WHERE other.id<>p.id AND NOT other.archived
        AND (other.owner_user_id=u.id OR (u.is_admin AND other.owner_user_id IS NULL))
        AND (${savedOrigin(sql`other.git_remotes_json`,remote)}
          OR (other.sync_clock_json#>>'{git_remotes,device}' IS DISTINCT FROM 'web'
            AND (other.canonical_key=${remote} OR EXISTS (SELECT FROM project_aliases a
              WHERE a.project_id=other.id AND a.alias_key=${remote})))))`;
}

// Called only in the fresh lifecycle transaction after the normal assignment
// has resolved and locked the definitions. A private link contributes Rules
// without creating a board tag, context grant or launch policy.
export async function bindNewRootRules(tx: LifecycleTx, instance: Connection, session: string,
  project: string, remote?: string, workspaceKeys: string[] = []) {
  const owner=instance.ownerUserId;
  if (!await rulesEnabled(tx,owner)) return;
  const evidence=await workspaceEvidence(tx,instance,project,workspaceKeys);
  if (evidence==='conflict') return;
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(51,hashtext(${owner}))`);
  const published = publications(owner,sql`n.project_id=p.id AND n.repository=p.canonical_key`);
  await tx.execute(sql`
    INSERT INTO rule_task_projects(owner_id,task_id,project_id,repository)
    SELECT u.id,t.id,p.id,p.canonical_key FROM sessions s
      JOIN tasks t ON t.id=s.task_id AND t.owner_user_id=s.owner_user_id AND t.external_key=s.external_key
      JOIN users u ON u.id=t.owner_user_id
      JOIN projects p ON p.id=s.project_id
    WHERE s.id=${session} AND u.id=${owner} AND p.id=${project} AND ${oidcMember({strict:true})}
      AND t.parent_id IS NULL AND NOT t.completed AND NOT s.archived AND NOT s.public
      AND s.class='trusted' AND s.mode<>'locked' AND s.device_id=${instance.deviceId}
      AND NOT EXISTS (SELECT FROM sessions other WHERE other.task_id=t.id AND other.id<>s.id)
      AND NOT p.archived AND p.maintenance_device_id IS NULL
      AND (p.canonical_key ~ '^git:[a-z0-9.-]+(/[a-z0-9_+.-]+)+$' OR p.canonical_key ~ '^name:[^[:cntrl:]]+$')
      AND (p.owner_user_id=u.id OR (u.is_admin AND p.owner_user_id IS NULL))
      AND ${registeredProject(remote,evidence==='verified')}
      AND NOT EXISTS (SELECT FROM task_context_policies c WHERE c.task_id=t.id
        OR (c.owner_user_id=u.id AND c.launch_key IN (p.canonical_key,${remote ?? null})))
      AND NOT EXISTS (SELECT FROM task_projects WHERE task_id=t.id)
      AND NOT EXISTS (SELECT FROM rule_task_projects WHERE task_id=t.id)
      AND EXISTS (${published})
    ON CONFLICT DO NOTHING`);
}

function activeMappings(owner: string) {
  return sql`FROM rule_task_grouping g
    JOIN tasks t ON t.id=g.parent_id
    JOIN (${publications(owner)}) r ON r.id=g.node_id AND r.revision=g.revision
    JOIN users u ON u.id=g.owner_id
    WHERE g.owner_id=${owner} AND ${allowedParent(owner)} AND ${oidcMember({strict:true})}`;
}

// Naming precedes registration, so a task grant cannot exist yet. Offer
// only short, inert labels to the enrolling account's own upload device.
// Recheck every mapping again on creation, even after a recent check-in.
export async function taskGroupingLabels(tx: LifecycleTx, instance: Connection) {
  const owner=instance.ownerUserId;
  if (!await rulesEnabled(tx,owner)) return;
  const rows = await tx.execute<{label:string}>(sql`
    SELECT g.label ${activeMappings(owner)}
      AND EXISTS (SELECT FROM plugin_instances i WHERE i.id=${instance.id} AND i.owner_user_id=u.id
        AND i.token_hash=${instance.tokenHash} AND i.device_id=${instance.deviceId} AND NOT i.revoked
        AND i.credential_expires_at>now() AND i.purpose='upload' AND i.scope_session_id IS NULL
        AND i.client_type IN ('plugin','helper') AND i.desired_config->'sync_enabled'='true'::jsonb)
    ORDER BY g.label_key LIMIT 128`);
  const labels:string[]=[];
  let length=2;
  for (const {label} of rows) {
    if (label.length>64 || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N}._ -]*$/u.test(label) ||
        label.trim()!==label || label.includes('  ') || redactSecrets(label).redactions.length) continue;
    if (length+label.length+3>2048) break;
    labels.push(label);
    length+=label.length+3;
  }
  if (labels.length) return {version:1,labels};
}

type GroupHint = {label?: string; title?: string; topicId?: string | null};

// Call only while creating a new, unassigned task. Conversation text is
// never classified. An explicit unknown label cannot trigger the fallback.
export async function resolveTaskGroup(tx: LifecycleTx, owner: string, hints: GroupHint): Promise<Parent | null> {
  if (!await rulesEnabled(tx,owner)) return null;
  let label = hints.label;
  if (hints.topicId) {
    const [topic] = await tx.execute<{title:string}>(sql`SELECT title FROM topics WHERE id=${hints.topicId}
      AND owner_user_id=${owner} AND NOT archived FOR SHARE`);
    if (!topic) return null;
    label ??= topic.title;
  }
  if (label===undefined && hints.title) {
    const named = /^\[([^\]\r\n]+)\]\s*.+/u.exec(hints.title) ?? /^([^:\r\n]+):\s+.+/u.exec(hints.title);
    label = named?.[1];
  }
  if (label!==undefined && (!label.trim() || label.length>256)) return null;
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(51,hashtext(${owner}))`);
  const rows = await tx.execute<Parent>(sql`
    SELECT t.id,t.topic_id AS "topicId" ${activeMappings(owner)}
      AND ${label===undefined ? sql`g.is_default` : sql`g.label_key=${key(label)}`}
      ${hints.topicId ? sql`AND t.topic_id=${hints.topicId}` : sql``}
    FOR SHARE OF t,g`);
  return rows.length===1 ? rows[0] : null;
}
