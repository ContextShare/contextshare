import { and, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { groupRows } from './activity-groups';
import { db, type Tx } from './db';
import { projectAliases, projects, projectWorkspaces } from './schema';
import { audit } from './audit';
import { createId } from './auth';
import {
  canonicalKeyFor,
  activeProjectRemotes,
  curatedProjectField,
  DeviceKind,
  directoryBasename,
  mergeRemotes,
  uniqueRemotes,
  MAX_DEFINITION_REMOTES,
  matchProjectDefinition,
  nameCanonicalKey,
  normalizeDirectory,
  normalizeRemote,
  projectNameKey,
  remoteCanonicalKey,
  workspacePath,
} from './project-identity';
import { decideFieldWrite, readClock, type ClockMap } from './sync-policy';
import { eligibleWorkspace } from './workspace-keys';

/**
 * Projects, aliases and per-machine workspaces (migration 013).
 *
 * Writes here are additive: projects and workspaces are created or extended,
 * remotes and aliases are only ever added, and scalar fields follow the sync
 * conflict policy. Nothing in this module deletes a row.
 */

export type ProjectRow = typeof projects.$inferSelect;
export type WorkspaceRow = typeof projectWorkspaces.$inferSelect;

export class ProjectOwnerConflict extends Error {}
export class ProjectMatchConflict extends Error {}

export interface EnsureProjectInput {
  restrictToOwner?: string;
  /** An edit by ID must never follow a newly reassigned alias. */
  expectedProjectId?: string;
  canonicalKey?: string | null;
  displayName?: string | null;
  description?: string | null;
  remotes?: string[];
  aliases?: string[];
  ownerUserId?: string | null;
  workspace?: WorkspaceInput;
}

export interface EnsureProjectResult {
  project: ProjectRow;
  created: boolean;
  remotesAdded: string[];
  aliasesAdded: string[];
  /** Aliases already pointing at another project; never reassigned. */
  aliasConflicts: Array<{ alias: string; project_id: string }>;
  workspace?: Awaited<ReturnType<typeof registerWorkspace>>;
}

const remoteMatch = (remote: string) =>
  sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${projects.gitRemotesJson}) AS r(v) WHERE lower(r.v) = ${remote.toLowerCase()})`;

function normalizeKey(key: string) {
  const trimmed = key.trim();
  return trimmed.startsWith('name:') ? nameCanonicalKey(trimmed.slice(5)) : trimmed;
}

// Older organizers preserved folder case. A canonical key and an alias may
// also exist in different tables, so resolve distinct projects before writing.
async function keyedProjects(tx: Tx | typeof db, keys: string[]) {
  const names = keys.filter(key => key.startsWith('name:'));
  const matches = (column: typeof projects.canonicalKey | typeof projectAliases.aliasKey) =>
    or(inArray(column, keys), names.length ? inArray(sql<string>`lower(${column})`, names) : undefined);
  return tx.select().from(projects).where(or(matches(projects.canonicalKey),
    inArray(projects.id, tx.select({id:projectAliases.projectId}).from(projectAliases)
      .where(matches(projectAliases.aliasKey))))).limit(2);
}

async function projectForWrite(tx: Tx, key: string) {
  const rows = await keyedProjects(tx, [key]);
  if (rows.length > 1) throw new ProjectMatchConflict();
  return rows[0] ?? null;
}

function conflictingAliasOrigin(project: ProjectRow, key: string, saved: string[], reported: string[]) {
  return normalizeKey(project.canonicalKey) !== key && saved.length > 0 && reported.length > 0
    && !reported.some(remote => saved.some(current => current.toLowerCase() === remote.toLowerCase()));
}

/** Explicit canonical identifiers remain stable, including after a rename.
 * Discovery by remote is separate so a removed URL cannot re-bind a checkout. */
export async function findProject(input: { keys?: string[]; remotes?: string[] }, tx: Tx | typeof db = db): Promise<ProjectRow | null> {
  const keys = [...new Set((input.keys || []).map(normalizeKey).filter(Boolean))];
  if (keys.length) {
    const rows = await keyedProjects(tx, keys);
    if (rows.length) return rows.length===1 ? rows[0] : null;
  }
  if (!input.remotes?.length) return null;
  return (await lookupDefinition(tx,input)).project;
}

async function lookupDefinition(tx: Tx | typeof db, input: {remotes?:string[]; deviceId?:string|null; directory?:string|null}) {
  const remotes = mergeRemotes(input.remotes || []);
  const keys = remotes.map(remoteCanonicalKey);
  const matchingDevice = input.deviceId ? eq(projectWorkspaces.deviceId,input.deviceId) : undefined;
  const rows = await tx.select().from(projects).where(and(eq(projects.archived,false),or(
    keys.length ? inArray(projects.canonicalKey,keys) : undefined,
    keys.length ? inArray(projects.id,tx.select({id:projectAliases.projectId}).from(projectAliases).where(inArray(projectAliases.aliasKey,keys))) : undefined,
    ...remotes.map(remoteMatch),
    input.directory ? inArray(projects.id,tx.select({id:projectWorkspaces.projectId}).from(projectWorkspaces).where(matchingDevice)) : undefined,
  )));
  const ids = rows.map(r=>r.id);
  const checkouts = input.directory && ids.length ? await tx.select().from(projectWorkspaces)
    .where(and(matchingDevice,inArray(projectWorkspaces.projectId,ids))) : [];
  const aliases = keys.length && ids.length ? await tx.select().from(projectAliases).where(inArray(projectAliases.aliasKey,keys)) : [];
  const outcome = matchProjectDefinition(rows.map(row=>({
    id:row.id,
    remotes:activeProjectRemotes(row,aliases.filter(a=>a.projectId===row.id).map(a=>a.aliasKey)),
    curatedRemotes:curatedProjectField(row.syncClockJson,'git_remotes'),
    curatedWorkspaces:curatedProjectField(row.syncClockJson,'workspaces'),
    workspaces:checkouts.filter(ws=>ws.projectId===row.id),
  })),input);
  return {...outcome, project:rows.find(row=>row.id===outcome.id) ?? null};
}

function remotesOf(row: ProjectRow): string[] {
  return Array.isArray(row.gitRemotesJson) ? (row.gitRemotesJson as unknown[]).filter((r): r is string => typeof r === 'string') : [];
}

/**
 * Find or create the project for a canonical identity, then add any new
 * remotes and aliases. Idempotent: a repeat call changes nothing.
 */
export async function ensureProject(input: EnsureProjectInput, actor: string, now = new Date()): Promise<EnsureProjectResult> {
  const remotes = mergeRemotes(input.remotes || []);
  const canonicalKey = normalizeKey(input.canonicalKey || canonicalKeyFor({ remotes, name: input.displayName }));
  if (!canonicalKey) throw new Error('a project needs a git remote or a name');
  const aliases = [...new Set((input.aliases || []).map((a) => a.trim().toLowerCase()).filter((a) => a && a !== canonicalKey))];

  return db.transaction(async (tx) => {
    // Canonical keys and aliases share one namespace but separate unique
    // indexes. Lock all claims in one order, also used by organize-tasks.js.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(53, key_hash) FROM (
      SELECT DISTINCT hashtext(value) AS key_hash
      FROM jsonb_array_elements_text(${JSON.stringify([canonicalKey, ...aliases])}::jsonb)
      ORDER BY key_hash
    ) AS identities`);
    // Input aliases are claims to add, not lookup keys: matching on them could
    // silently fold two projects together.
    // Plugin reports commonly send the remote *as* the canonical key. This
    // is discovery evidence, not permission to pick one shared repository.
    const derivedKey = actor.startsWith('scoped:') && remotes.some(remote => remoteCanonicalKey(remote) === canonicalKey);
    const explicit = Boolean(input.canonicalKey && !derivedKey) || !remotes.length;
    const identity = await projectForWrite(tx, canonicalKey);
    let project = explicit ? identity : null;
    if (input.expectedProjectId && project?.id !== input.expectedProjectId) throw new ProjectMatchConflict();
    if (!project && remotes.length) {
      const found = await lookupDefinition(tx,{remotes, deviceId:input.workspace?.deviceId, directory:input.workspace?.directory});
      if (found.candidates.length > 1) throw new ProjectMatchConflict();
      // Directory-only evidence cannot add an unrelated repository during discovery.
      if (found.matchedBy === 'remote' || found.matchedBy === 'both') project = found.project;
    }
    // A removed or archived identity still reserves its key.
    if (!project && identity) throw new ProjectMatchConflict();
    let created = false;
    if (!project) {
      const displayName = (input.displayName || '').trim() || (remotes[0] ? directoryBasename(remotes[0]) : canonicalKey.replace(/^(git|name):/, ''));
      const [row] = await tx
        .insert(projects)
        .values({
          id: createId('prj'),
          canonicalKey,
          displayName: displayName.slice(0, 200),
          description: input.description?.slice(0, 4000) || null,
          gitRemotesJson: remotes,
          ownerUserId: input.ownerUserId ?? null,
          syncClockJson: {},
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: projects.canonicalKey })
        .returning();
      if (row) {
        project = row;
        created = true;
        await audit(tx, 'project.created', actor, { project_id: row.id, canonical_key: canonicalKey, remotes }, now);
      } else {
        // Lost a race with another writer for the same key.
        project = await projectForWrite(tx, canonicalKey);
        if (!project) throw new ProjectMatchConflict();
      }
    }

    // All writers acquire the project before editing its remotes, aliases or directories.
    [project] = await tx.select().from(projects).where(eq(projects.id,project.id)).for('update');
    if (!project || (input.restrictToOwner && project.ownerUserId !== input.restrictToOwner)) throw new ProjectOwnerConflict();
    if (project.archived) throw new ProjectMatchConflict();
    if (project.maintenanceDeviceId && (remotes.length || aliases.length || input.workspace)) throw new ProjectMatchConflict();
    const existing = activeProjectRemotes(project);
    if (explicit && identity && conflictingAliasOrigin(project, canonicalKey, existing, remotes)) {
      throw new ProjectMatchConflict();
    }
    if (actor.startsWith('scoped:') && curatedProjectField(project.syncClockJson,'git_remotes')
        && remotes.some(remote=>!existing.some(current=>current.toLowerCase()===remote.toLowerCase()))) throw new ProjectMatchConflict();
    const merged = uniqueRemotes(existing, remotes);
    if (merged.length > MAX_DEFINITION_REMOTES && merged.length > existing.length) throw new ProjectMatchConflict();
    const remotesAdded = merged.filter((r) => !existing.some((e) => e.toLowerCase() === r.toLowerCase()));
    if (remotesAdded.length) {
      const [row] = await tx.update(projects).set({ gitRemotesJson: merged, updatedAt: now }).where(eq(projects.id, project.id)).returning();
      project = row;
    }

    const aliasesAdded: string[] = [];
    const aliasConflicts: Array<{ alias: string; project_id: string }> = [];
    for (const alias of aliases) {
      const owner = await projectForWrite(tx, alias);
      if (owner) {
        if (owner.id !== project.id) aliasConflicts.push({ alias, project_id: owner.id });
        continue;
      }
      const [inserted] = await tx.insert(projectAliases).values({ aliasKey: alias, projectId: project.id, source: actor.slice(0, 100), createdAt: now }).onConflictDoNothing().returning();
      if (inserted) { aliasesAdded.push(alias); continue; }
      const [current] = await tx.select({ projectId: projectAliases.projectId }).from(projectAliases).where(eq(projectAliases.aliasKey, alias)).limit(1);
      if (current && current.projectId !== project.id) aliasConflicts.push({ alias, project_id: current.projectId });
    }
    if (!created && (remotesAdded.length || aliasesAdded.length)) {
      await audit(tx, 'project.extended', actor, { project_id: project.id, remotes_added: remotesAdded, aliases_added: aliasesAdded }, now);
    }
    const claim = canonicalKey.startsWith('name:') && !remotes.length ? 'name-only'
      : created ? 'new-remote' : 'existing';
    const workspace = input.workspace ? await registerWorkspace(tx,project,input.workspace,actor,now,claim) : undefined;
    return { project, created, remotesAdded, aliasesAdded, aliasConflicts, workspace };
  });
}

export interface ResolveInput {
  remote?: string | null;
  directory?: string | null;
  deviceId?: string | null;
  name?: string | null;
}

/** Never break a tie or conflicting evidence with a name or most-recent timestamp. */
export async function resolveProject(input: ResolveInput): Promise<{ project: ProjectRow; matchedBy: 'remote' | 'workspace' | 'name' } | null> {
  if (input.remote || input.directory) {
    if (input.directory && !workspacePath(input.directory)) return null;
    if (input.remote && !normalizeRemote(input.remote)) return null;
    const found = await lookupDefinition(db,{...input,remotes:input.remote ? [input.remote] : []});
    if (found.project) return {project:found.project,matchedBy:found.matchedBy==='workspace' ? 'workspace' : 'remote'};
    if (found.candidates.length) return null;
  }
  const nameKey = nameCanonicalKey(input.name || (input.directory ? directoryBasename(input.directory) : ''));
  if (nameKey) {
    const project = await findProject({ keys: [nameKey] });
    if (project && input.remote && conflictingAliasOrigin(project,nameKey,activeProjectRemotes(project),[normalizeRemote(input.remote)])) return null;
    if (project && !project.archived && !(input.directory && curatedProjectField(project.syncClockJson,'workspaces'))
        && !(input.remote && curatedProjectField(project.syncClockJson,'git_remotes'))) return { project, matchedBy: 'name' };
  }
  return null;
}

export interface WorkspaceInput {
  deviceId: string;
  deviceLabel?: string | null;
  deviceKind: DeviceKind;
  directory: string;
  defaultBranch?: string | null;
  seenAt: Date;
  device: string;
}

/**
 * Register a workspace or refresh it. `last_seen_at` only moves forward;
 * `default_branch` and `device_label` are last-writer-wins by plugin time.
 */
export async function upsertWorkspace(projectId: string, input: WorkspaceInput, actor: string, now = new Date(), owner?:string) {
  return db.transaction(async (tx) => {
    const [project] = await tx.select().from(projects).where(eq(projects.id,projectId)).for('update');
    if (!project || (owner && project.ownerUserId!==owner)) throw new ProjectOwnerConflict();
    const nameOnly = actor.startsWith('scoped:') && project.canonicalKey.startsWith('name:') && !activeProjectRemotes(project).length;
    return registerWorkspace(tx,project,input,actor,now,nameOnly ? 'name-only' : 'existing');
  });
}

async function registerWorkspace(tx: Tx, project: ProjectRow, input: WorkspaceInput, actor:string, now:Date,
  claim: 'name-only' | 'new-remote' | 'existing') {
    if (project.archived || project.maintenanceDeviceId) throw new ProjectMatchConflict();
    const projectId = project.id;
    const seenAt = new Date(Math.min(input.seenAt.getTime(), now.getTime()));
    const key = workspacePath(input.directory,input.deviceKind);
    const onDevice = await tx.select().from(projectWorkspaces).where(and(
      eq(projectWorkspaces.projectId,projectId), eq(projectWorkspaces.deviceId,input.deviceId)));
    const known = onDevice.find(ws=>workspacePath(ws.directory,ws.deviceKind)===key);
    const directory = known?.directory ?? normalizeDirectory(input.directory);
    if (actor.startsWith('scoped:') && curatedProjectField(project.syncClockJson,'workspaces')) {
      if (!known || known.deviceKind!==input.deviceKind) throw new ProjectMatchConflict();
      // The reporter may refresh presence, but cannot overwrite reviewed metadata.
      if (known.lastSeenAt && seenAt<=known.lastSeenAt) return {workspace:known,created:false,changed:[] as string[]};
      const [workspace] = await tx.update(projectWorkspaces).set({lastSeenAt:seenAt,updatedAt:now})
        .where(eq(projectWorkspaces.id,known.id)).returning();
      return {workspace,created:false,changed:[] as string[]};
    }
    // Serialize new claims for an exact persistent checkout. A name alone
    // cannot establish a second project or authorize attaching to its owner.
    // Existing overlaps, reviewed edits by ID and distinct origins remain valid.
    if (!known && eligibleWorkspace(input)) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(54, hashtext(${input.deviceId + '\n' + key}))`);
      if (claim !== 'existing') {
        // A local folder can be discovered before its Git origin. Recheck after
        // the lock so concurrent first registrations cannot both claim it.
        const localOnly = claim === 'new-remote' ? sql`
          ${projects.ownerUserId} IS NOT DISTINCT FROM ${project.ownerUserId}::text
          AND ${projects.canonicalKey} LIKE 'name:%'
          AND ${projects.gitRemotesJson}='[]'::jsonb
          AND NOT EXISTS (SELECT 1 FROM project_aliases a
            WHERE a.project_id=${projects.id} AND lower(a.alias_key) LIKE 'git:%')` : undefined;
        const occupied = await tx.select({directory:projectWorkspaces.directory, deviceKind:projectWorkspaces.deviceKind,
          name:projects.displayName})
          .from(projectWorkspaces).innerJoin(projects,eq(projects.id,projectWorkspaces.projectId))
          .where(and(eq(projectWorkspaces.deviceId,input.deviceId),ne(projects.id,projectId),eq(projects.archived,false),localOnly));
        const name = projectNameKey(project.displayName);
        if (occupied.some(ws => workspacePath(ws.directory,ws.deviceKind) === key &&
          (claim === 'name-only' || projectNameKey(ws.name) === name))) throw new ProjectMatchConflict();
      }
    }
    const [inserted] = await tx
      .insert(projectWorkspaces)
      .values({
        id: createId('pws'),
        projectId,
        deviceId: input.deviceId,
        deviceLabel: input.deviceLabel || null,
        deviceKind: input.deviceKind,
        directory,
        defaultBranch: input.defaultBranch || null,
        lastSeenAt: seenAt,
        syncClockJson: Object.fromEntries(
          (['default_branch', 'device_label'] as const).filter((f) => (f === 'default_branch' ? input.defaultBranch : input.deviceLabel)).map((f) => [f, { at: seenAt.toISOString(), device: input.device }]),
        ),
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();
    if (inserted) {
      await audit(tx, 'project.workspace_registered', actor, { project_id: projectId, workspace_id: inserted.id, device_id: input.deviceId, device_kind: input.deviceKind }, now);
      return { workspace: inserted, created: true, changed: [] as string[] };
    }
    const [current] = await tx
      .select()
      .from(projectWorkspaces)
      .where(and(eq(projectWorkspaces.projectId, projectId), eq(projectWorkspaces.deviceId, input.deviceId), eq(projectWorkspaces.directory, directory)))
      .limit(1)
      .for('update');
    const clock = { ...((current.syncClockJson as ClockMap) || {}) };
    const set: Partial<WorkspaceRow> = {};
    const changed: string[] = [];
    const fields: Array<['default_branch' | 'device_label', string | null | undefined, string | null]> = [
      ['default_branch', input.defaultBranch, current.defaultBranch],
      ['device_label', input.deviceLabel, current.deviceLabel],
    ];
    for (const [field, value, currentValue] of fields) {
      if (!value) continue;
      const decision = decideFieldWrite(field, currentValue, readClock(clock, field), { value, at: input.seenAt, device: input.device }, { reviewable: false, now });
      if (decision.action === 'keep') continue;
      clock[field] = decision.clock;
      if (decision.action === 'apply') {
        if (field === 'default_branch') set.defaultBranch = value;
        else set.deviceLabel = value;
        changed.push(field);
      }
    }
    if (!current.lastSeenAt || seenAt.getTime() > current.lastSeenAt.getTime()) set.lastSeenAt = seenAt;
    if (current.deviceKind !== input.deviceKind) {
      set.deviceKind = input.deviceKind;
      changed.push('device_kind');
    }
    if (!Object.keys(set).length) return { workspace: current, created: false, changed };
    const [row] = await tx.update(projectWorkspaces).set({ ...set, syncClockJson: clock, updatedAt: now }).where(eq(projectWorkspaces.id, current.id)).returning();
    return { workspace: row, created: false, changed };
}

export async function projectWorkspacesFor(projectIds: string[]): Promise<WorkspaceRow[]> {
  if (!projectIds.length) return [];
  return db.select().from(projectWorkspaces).where(inArray(projectWorkspaces.projectId, projectIds)).orderBy(projectWorkspaces.deviceKind, projectWorkspaces.deviceId, projectWorkspaces.directory);
}

export async function workspacesByProject(projectIds: string[]) {
  return groupRows(await projectWorkspacesFor(projectIds), row => row.projectId);
}

export async function aliasesFor(projectId: string): Promise<string[]> {
  const rows = await db.select({ alias: projectAliases.aliasKey }).from(projectAliases).where(eq(projectAliases.projectId, projectId)).orderBy(projectAliases.aliasKey);
  return rows.map((r) => r.alias);
}

export function projectJson(row: ProjectRow) {
  return {
    id: row.id,
    canonical_key: row.canonicalKey,
    maintenance_device_id: row.maintenanceDeviceId,
    display_name: row.displayName,
    description: row.description,
    git_remotes: remotesOf(row),
    owner_user_id: row.ownerUserId,
    archived: row.archived,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

export function workspaceJson(row: WorkspaceRow) {
  return {
    id: row.id,
    project_id: row.projectId,
    device_id: row.deviceId,
    device_label: row.deviceLabel,
    device_kind: row.deviceKind,
    directory: row.directory,
    default_branch: row.defaultBranch,
    last_seen_at: row.lastSeenAt,
  };
}
