import { sha256Json } from './server-digest';
import { and, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import { createId } from './auth';
import { db } from './db';
import { events, projectAliases, projects, projectWorkspaces } from './schema';
import { activeProjectRemotes, workspacePath } from './project-identity';
import type { ProjectRow, WorkspaceRow } from './project-store';
import type { projectDefinitionSchema } from './project-validations';
import type { UiActor } from './ui-auth';
import { decideFieldWrite, readClock, type ClockMap } from './sync-policy';

type Definition = z.infer<typeof projectDefinitionSchema>;
type Directory = Definition['workspaces'][number];

function editableWorkspace(ws: WorkspaceRow): Directory {
  return {
    device_id: ws.deviceId, device_kind: ws.deviceKind, device_label: ws.deviceLabel,
    directory: ws.directory, default_branch: ws.defaultBranch,
  };
}

const workspaceKey = (ws: Directory) => ws.device_id + '\n' + workspacePath(ws.directory, ws.device_kind);

/** Last-seen heartbeats don't change a definition. Sort the checkout list by
 * identity so field comparisons are independent of table and display order. */
export function definitionRevision(row: ProjectRow, workspaces: WorkspaceRow[], aliases: string[]) {
  const values = workspaces.map(ws => JSON.stringify([ws.id, editableWorkspace(ws)])).sort();
  return sha256Json([
    row.id, row.ownerUserId, row.archived, row.canonicalKey, row.displayName, row.description,
    row.gitRemotesJson, row.syncClockJson, [...aliases].sort(), values,
  ]);
}

export class DefinitionError extends Error {
  constructor(readonly status: number, readonly code: string, cause: string) {
    super('Unable to save the project in the definition editor. ' + cause);
  }
}
function stale(): never {
  throw new DefinitionError(409, 'PROJECT_CHANGED', 'The definition changed while you were editing it. Review the latest version before saving.');
}

/** The reviewed snapshot, both lists and the field clocks are one write.
 * All plugin registrations acquire the same project lock before a checkout lock. */
export async function replaceDefinition(actor: UiActor, id: string, body: Definition) {
  return db.transaction(async tx => {
    const [row] = await tx.select().from(projects).where(eq(projects.id,id)).for('update');
    if (!row) throw new DefinitionError(404, 'NOT_FOUND', 'The project is missing.');
    if (!actor.isAdmin && actor.userId !== row.ownerUserId)
      throw new DefinitionError(403, 'FORBIDDEN', 'Only the project owner or an administrator can edit this definition.');
    if (row.archived) throw new DefinitionError(409, 'PROJECT_CHANGED', 'This project is archived. Refresh the project list.');
    const aliases = (await tx.select().from(projectAliases).where(eq(projectAliases.projectId,id))).map(r => r.aliasKey);
    const before = await tx.select().from(projectWorkspaces).where(eq(projectWorkspaces.projectId,id)).for('update');
    if (row.maintenanceDeviceId && (body.git_remotes.length || body.workspaces.length))
      throw new DefinitionError(409,'DEVICE_LOCAL_PROJECT','This maintenance project covers all local drives on one device and cannot have remotes or checkouts.');
    if (body.revision !== definitionRevision(row,before,aliases)) stale();

    const now = new Date();
    const clock: ClockMap = {...(row.syncClockJson as ClockMap)};
    const stamp = {at:now.toISOString(), device:'web'};
    const changed: string[] = [];
    const current = {display_name:row.displayName, description:row.description};
    for (const field of ['display_name','description'] as const) {
      if (current[field] === body[field]) continue;
      const prior = readClock(clock,field);
      const decision = decideFieldWrite(field,current[field],prior,
        {value:body[field],at:now,device:'web',base:prior ? new Date(prior.at) : null}, {reviewable:true,now});
      if (decision.action !== 'apply' || decision.conflict) stale();
      clock[field] = decision.clock;
      changed.push(field);
    }

    const existing = activeProjectRemotes(row,aliases);
    if (JSON.stringify(body.git_remotes) !== JSON.stringify(existing)) {
      changed.push('git_remotes');
      clock.git_remotes = stamp;
    }

    const remaining = new Map(before.map(ws => [ws.id,ws]));
    const added: Directory[] = [];
    let edited = 0;
    for (const input of body.workspaces) {
      const prior = [...remaining.values()].find(ws => workspaceKey(editableWorkspace(ws)) === workspaceKey(input));
      if (!prior) { added.push(input); continue; }
      remaining.delete(prior.id);
      const original = editableWorkspace(prior);
      const fields = (Object.keys(original) as (keyof Directory)[]).filter(key => original[key] !== input[key]);
      if (!fields.length) continue;
      const clocks = {...(prior.syncClockJson as ClockMap)};
      for (const field of fields) clocks[field] = stamp;
      await tx.update(projectWorkspaces).set({
        directory:input.directory, deviceKind:input.device_kind, deviceLabel:input.device_label,
        defaultBranch:input.default_branch, syncClockJson:clocks, updatedAt:now,
      }).where(and(eq(projectWorkspaces.projectId,id),eq(projectWorkspaces.id,prior.id)));
      edited++;
    }
    if (remaining.size) await tx.delete(projectWorkspaces).where(and(
      eq(projectWorkspaces.projectId,id), inArray(projectWorkspaces.id,[...remaining.keys()])));
    if (added.length) await tx.insert(projectWorkspaces).values(added.map(ws => ({
      id:createId('pws'), projectId:id, deviceId:ws.device_id, deviceKind:ws.device_kind,
      directory:ws.directory, deviceLabel:ws.device_label, defaultBranch:ws.default_branch,
      syncClockJson:{device_label:stamp, default_branch:stamp}, createdAt:now, updatedAt:now,
    })));
    if (remaining.size || added.length || edited) {
      clock.workspaces = stamp;
      changed.push('workspaces');
    }
    if (changed.length) {
      await tx.update(projects).set({
        displayName:body.display_name, description:body.description,
        ...(changed.includes('git_remotes') && {gitRemotesJson:body.git_remotes}),
        syncClockJson:clock, updatedAt:now,
      }).where(eq(projects.id,id));
      await tx.insert(events).values({
        id:createId('evt'), action:'project.definition_updated', actor:'human:'+actor.userId, createdAt:now,
        detailsJson:{project_id:id, fields:changed, directories_added:added.length, directories_removed:remaining.size,
          directories_edited:edited, remotes:body.git_remotes.length},
      });
    }
    return {changed};
  });
}
