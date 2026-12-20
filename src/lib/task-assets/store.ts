import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { AttachmentFile } from '../artifacts';
import { visibleSessionsFilter } from '../session-access';
import type { LifecycleTx } from '../session-writer-lock';
import type { UiActor } from '../ui-auth';
import { assetLimits, type AssetFolder, type AssetTaskListing, type TaskAsset } from './contract';
import { AssetError, type Change, quota } from './input';
import { digest, readAsset, storeAsset } from './storage';

type Owner = Extract<UiActor, {kind: 'user'}>;

function missing(): never {
  throw new AssetError(404, 'NOT_FOUND', 'The task or file is unavailable.');
}

export async function lockTask(tx: LifecycleTx, actor: Owner, task: string, write: boolean) {
  // A single writer per task covers both quota checks and filename races.
  const [found] = await tx.execute(sql`SELECT 1 FROM tasks
    WHERE id=${task} AND owner_user_id=${actor.userId} ${write ? sql`FOR UPDATE` : sql`FOR SHARE`}`);
  if (!found) missing();
}

// A board grant, admin flag or linked identity alone is never ownership.
// Both the task and its private session must belong to this account.
function references(actor: Owner) {
  return sql`
    SELECT a.id, a.filename AS name, a.session_id, sessions.title AS session_title,
      a.message_id, m.ordinal, a.mime_type AS mime, a.size_bytes AS size,
      a.created_at, a.blob_sha256 AS sha256, sessions.task_id
    FROM attachments a
    JOIN messages m ON m.id=a.message_id AND m.session_id=a.session_id
    JOIN sessions ON sessions.id=a.session_id
    JOIN tasks t ON t.id=sessions.task_id
    WHERE t.owner_user_id=${actor.userId} AND sessions.owner_user_id=${actor.userId}
      AND NOT sessions.archived AND sessions.class <> 'group'
      AND (${visibleSessionsFilter(actor) ?? sql`true`})`;
}

export async function attachment(tx: LifecycleTx, actor: Owner, task: string, id: string) {
  const [row] = await tx.execute<AttachmentFile>(sql`${references(actor)}
    AND sessions.task_id=${task} AND a.id=${id} FOR SHARE OF a,m,sessions`);
  if (!row) missing();
  return row;
}

const stats = sql`
  SELECT t.id, t.title, t.completed, coalesce(f.file_count,0) AS file_count,
    coalesce(f.bytes,0) AS bytes, coalesce(f.written_bytes,0) AS written_bytes,
    coalesce(f.changes,0) AS changes, coalesce(a.attachment_count,0) AS attachment_count,
    greatest(t.updated_at,f.latest,a.latest) AS activity
  FROM owned t
  LEFT JOIN (SELECT task_id, count(*) AS file_count, sum(size_bytes) AS bytes,
    sum(written_bytes) AS written_bytes, sum(version) AS changes, max(updated_at) AS latest
    FROM private_files GROUP BY task_id) f ON f.task_id=t.id
  LEFT JOIN (SELECT task_id, count(*) AS attachment_count, max(created_at) AS latest
    FROM media GROUP BY task_id) a ON a.task_id=t.id`;
const limit = assetLimits.page;

export async function listing(tx: LifecycleTx, actor: Owner, q: string, page: number) {
  // Apply the attachment requirement before counting and paging. Keep
  // direct folder access independent so owners can still edit private files.
  const [result] = await tx.execute<{data: Omit<AssetTaskListing, 'storage'>}>(sql`
    WITH owned AS (SELECT id,title,completed,updated_at FROM tasks WHERE owner_user_id=${actor.userId}
      ${q ? sql`AND strpos(lower(title),lower(${q}::text))>0` : sql``}),
    private_files AS (SELECT * FROM task_assets WHERE owner_user_id=${actor.userId} AND task_id IN (SELECT id FROM owned)),
    media AS (${references(actor)} AND sessions.task_id IN (SELECT id FROM owned)),
    rows AS (${stats} WHERE a.attachment_count > 0),
    bounds AS (SELECT count(*) AS total,
      least(${page}::int, greatest(1,ceil(count(*)::numeric/${limit})))::int AS page FROM rows),
    shown AS (SELECT * FROM rows ORDER BY activity DESC,id LIMIT ${limit}
      OFFSET (SELECT (page-1)::bigint*${limit} FROM bounds))
    SELECT jsonb_build_object('total', total, 'page', page, 'limit', ${limit}::int,
      'tasks', coalesce((SELECT jsonb_agg(to_jsonb(s)-'activity' ORDER BY activity DESC,id) FROM shown s),'[]'))
      AS data FROM bounds`);
  return result.data;
}

const fileFields = sql`id, name, version, sha256, size_bytes AS size, created_at, updated_at`;

export async function folder(tx: LifecycleTx, actor: Owner, task: string, page: number) {
  const [result] = await tx.execute<{data: Omit<AssetFolder, 'storage'>}>(sql`
    WITH owned AS (SELECT id,title,completed,updated_at FROM tasks WHERE owner_user_id=${actor.userId} AND id=${task}),
    private_files AS (SELECT * FROM task_assets WHERE owner_user_id=${actor.userId} AND task_id=${task}),
    media AS (${references(actor)} AND sessions.task_id=${task}),
    rows AS (${stats}),
    files AS (SELECT ${fileFields} FROM private_files),
    bounds AS (SELECT least(${page}::int, greatest(1,ceil(attachment_count::numeric/${limit})))::int AS page FROM rows),
    shown AS (SELECT * FROM media ORDER BY created_at DESC,id LIMIT ${limit}
      OFFSET (SELECT (page-1)::bigint*${limit} FROM bounds))
    SELECT jsonb_build_object('task', to_jsonb(r)-'activity',
      'files', coalesce((SELECT jsonb_agg(f ORDER BY lower(name),id) FROM files f),'[]'),
      'attachments', coalesce((SELECT jsonb_agg(to_jsonb(m)-'task_id' ORDER BY created_at DESC,id) FROM shown m),'[]'),
      'attachment_page', bounds.page, 'attachment_limit', ${limit}::int, 'attachment_total', r.attachment_count)
      AS data FROM rows r CROSS JOIN bounds`);
  if (!result) missing();
  return result.data;
}

export async function findFile(tx: LifecycleTx, actor: Owner, task: string, id: string) {
  const [file] = await tx.execute<TaskAsset>(sql`SELECT ${fileFields} FROM task_assets WHERE
    owner_user_id=${actor.userId} AND task_id=${task} AND id=${id}::uuid FOR SHARE`);
  if (!file) missing();
  return file;
}

function versionConflict(): never {
  throw new AssetError(409, 'VERSION_CONFLICT', 'This file has changed. Reload the saved version before editing again.');
}

function nameConflict(): never {
  throw new AssetError(409, 'NAME_CONFLICT', 'This task already has a file with that name.');
}

export async function save(tx: LifecycleTx, actor: Owner, task: string, id: string | undefined, input: Change) {
  const owner = actor.userId;
  const bytes = Buffer.from(input.content);
  const sha = digest(bytes);
  if ('name' in input) {
    const [duplicate] = await tx.execute(sql`SELECT 1 FROM task_assets
      WHERE owner_user_id=${owner} AND task_id=${task} AND lower(name)=lower(${input.name}::text)`);
    if (duplicate) nameConflict();
  } else {
    if (!id) missing();
    const file = await findFile(tx, actor, task, id);
    if (file.version !== input.version) versionConflict();
    if (file.sha256 === sha) {
      // An explicit save of unchanged text neither consumes quota nor repairs
      // damaged storage by overwriting it. Confirm the existing object first.
      await readAsset(owner, task, sha, file.size);
      return file;
    }
  }

  const [usage] = await tx.execute<{files: number; bytes: number; changes: number}>(sql`
    SELECT count(*)::int AS files, coalesce(sum(written_bytes),0)::int AS bytes,
      coalesce(sum(version),0)::int AS changes FROM task_assets
    WHERE owner_user_id=${owner} AND task_id=${task}`);
  if (('name' in input && usage.files >= assetLimits.files) || usage.bytes + bytes.length > assetLimits.writtenBytes ||
      usage.changes >= assetLimits.changes) quota();

  // No content enters Postgres. Stage the metadata transaction first. A
  // failed filesystem operation rolls it back without altering older blobs.
  const [file] = 'name' in input
    ? await tx.execute<TaskAsset>(sql`INSERT INTO task_assets(id,owner_user_id,task_id,name,sha256,size_bytes,written_bytes)
        VALUES(${randomUUID()}::uuid,${owner},${task},${input.name},${sha},${bytes.length},${bytes.length})
        ON CONFLICT DO NOTHING RETURNING ${fileFields}`)
    : await tx.execute<TaskAsset>(sql`UPDATE task_assets SET version=version+1, sha256=${sha},
        size_bytes=${bytes.length}, written_bytes=written_bytes+${bytes.length}, updated_at=clock_timestamp()
        WHERE id=${id}::uuid AND task_id=${task} AND owner_user_id=${owner} AND version=${input.version}
        RETURNING ${fileFields}`);
  if (!file) {
    if ('name' in input) nameConflict();
    versionConflict();
  }
  await storeAsset(owner, task, bytes);
  return file;
}
