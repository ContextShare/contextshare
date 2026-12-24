import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { accountDevice, type Connection } from './plugin-auth';
import { workspacePath, type ProjectDefinition } from './project-identity';
import type { LifecycleTx } from './session-writer-lock';

type Root = ProjectDefinition['workspaces'][number];

export function eligibleWorkspace(ws:Root, curated=false) {
  const path=workspacePath(ws.directory,ws.deviceKind);
  if (!path || /\/\.codex\/(?:scratch|scratchpads?|tmp|worktrees)(?:\/|$)/i.test(path)
      || /\/Documents\/Codex\/\d{4}-\d{2}-\d{2}(?:\/|$)/i.test(path)
      || /\/\.local\/share\/opencode\/session-manager\/projects(?:\/|$)/i.test(path)) return '';
  if (!curated && /^(?:\/root|\/(?:home|Users)(?:\/[^/]+)?|[a-z]:\/users(?:\/[^/]+)?)$/i.test(path)) return '';
  return path;
}

// Deliberately outside the grammar for filesystem paths. Older adapters
// ignore it and a network share never contributes this evidence.
export const LOCAL_DISK = '<local-disk>';

export function workspaceRootKey(instanceId:string,path:string) {
  return createHash('sha256').update(JSON.stringify([instanceId,path])).digest('hex');
}

// Advertise only known roots for this owner's account upload device. The
// adapter compares these locally and never sends its working directory.
export async function workspaceRoots(tx:LifecycleTx, instance:Connection) {
  if (!accountDevice(instance)) return;
  const rows = await tx.execute<{directory:string;deviceKind:string;curated:boolean}>(sql`
    SELECT DISTINCT w.directory,w.device_kind AS "deviceKind",
      p.sync_clock_json->'workspaces'->>'device'='web' AS curated
    FROM project_workspaces w JOIN projects p ON p.id=w.project_id
      JOIN users u ON u.id=${instance.ownerUserId}
    WHERE w.device_id=${instance.deviceId} AND NOT p.archived
      AND (p.owner_user_id=u.id OR (p.owner_user_id IS NULL AND u.is_admin))
    LIMIT 4097`);
  // An incomplete catalog cannot produce reliable negative evidence.
  if (rows.length>4096) return;
  const keys=new Set<string>();
  const [local] = await tx.execute(sql`SELECT 1 FROM projects WHERE owner_user_id=${instance.ownerUserId}
    AND maintenance_device_id=${instance.deviceId} AND NOT archived`);
  if (local) keys.add(workspaceRootKey(instance.id,LOCAL_DISK));
  for (const ws of rows) {
    const path=eligibleWorkspace({...ws,deviceId:instance.deviceId},ws.curated);
    if (path) keys.add(workspaceRootKey(instance.id,path));
  }
  return {version:1,keys:[...keys].sort()};
}

// Verify the intersection again inside the assignment transaction. Stale,
// unrelated or non-nested key sets cannot silently fall back to a broad root.
export function resolveWorkspaceKeys(catalog:ProjectDefinition[], instanceId:string, deviceId:string, keys:readonly string[]) {
  const expected=new Set(keys);
  const matches=new Map<string,string>();
  for (const project of catalog) for (const ws of project.workspaces) {
    if (ws.deviceId!==deviceId) continue;
    const path=eligibleWorkspace(ws,project.curatedWorkspaces);
    if (!path) continue;
    const key=workspaceRootKey(instanceId,path);
    if (expected.has(key)) matches.set(key,path);
  }
  if (matches.size!==keys.length) return null;
  const paths=[...matches.values()].sort((a,b)=>b.length-a.length);
  if (paths.some(path=>path!==paths[0] && !paths[0].startsWith(path+'/'))) return null;
  return paths[0] ?? '';
}
