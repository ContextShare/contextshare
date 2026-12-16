import { sql } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { artifactAccessCurrent } from '@/lib/artifact-access';
import { storageMap } from '@/lib/artifact-storage';
import { artifactSorts, filePageSize, folderPageSize, type ArtifactListing } from '@/lib/artifacts';
import { db } from '@/lib/db';
import { visibleSessionsFilter } from '@/lib/session-access';
import { authenticateUi, type UiActor } from '@/lib/ui-auth';

export const dynamic = 'force-dynamic';

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: {'Cache-Control': 'private, no-store'} });
}

const inputs = new Set(['order','page','folder_page','session','q']);
function parse(query: URLSearchParams) {
  for (const key of query.keys()) if (!inputs.has(key) || query.getAll(key).length !== 1) return;
  const order = query.get('order') ?? 'recent';
  const page = query.get('page') ?? '1';
  const folder = query.get('folder_page') ?? '1';
  const session = query.get('session');
  const q = query.get('q') ?? '';
  if (!artifactSorts.some(value => value === order) ||
      ![page, folder].every(n => /^[1-9]\d{0,8}$/.test(n)) ||
      (session !== null && (!session.length || session.length > 256 || /[\x00-\x1f]/.test(session))) ||
      q.length > 160 || /[\x00-\x1f]/.test(q)) return;
  return { order, page: Number(page), folder: Number(folder), session, q: q.trim() };
}

// Treat the database as the entire catalogue. There is no path parameter,
// underlying directory listing, raw blob lookup, or access to orphaned files.
async function list(actor: UiActor, query: NonNullable<ReturnType<typeof parse>>) {
  const order = query.order === 'name' ? sql`lower(name), id` :
    query.order === 'size' ? sql`size DESC, id` : sql`created_at DESC, id`;
  const [row] = await db.execute<{listing: Omit<ArtifactListing, 'storage'>}>(sql`
    WITH visible AS (
      SELECT a.id, a.filename AS name, a.session_id, sessions.title AS session_title,
        a.message_id, m.ordinal, a.mime_type AS mime, a.size_bytes AS size,
        a.created_at, a.blob_sha256 AS sha256
      FROM attachments a JOIN messages m ON m.id=a.message_id AND m.session_id=a.session_id
      JOIN sessions ON sessions.id=a.session_id
      WHERE NOT sessions.archived AND (${visibleSessionsFilter(actor) ?? sql`true`})
    ), folders AS (
      SELECT session_id AS id, session_title AS title, count(*) AS count, max(created_at) AS latest
      FROM visible GROUP BY session_id, session_title
    ), filtered AS (
      SELECT * FROM visible
      WHERE ${query.session ? sql`session_id=${query.session}` : sql`true`}
        AND ${query.q ? sql`(strpos(lower(name),lower(${query.q}))>0 OR
          strpos(lower(session_title),lower(${query.q}))>0)` : sql`true`}
    ), counts AS (
      SELECT count(*) AS files, count(DISTINCT sha256) AS objects, coalesce(sum(size),0) AS bytes,
        (SELECT count(*) FROM folders) AS sessions, (SELECT count(*) FROM filtered) AS total
      FROM visible
    ), bounds AS (
      SELECT *, least(${query.page}::int, greatest(1,ceil(total::numeric/${filePageSize})))::int AS page,
        least(${query.folder}::int, greatest(1,ceil(sessions::numeric/${folderPageSize})))::int AS folder_page FROM counts
    ), folder_page AS (
      SELECT * FROM folders ORDER BY latest DESC,id LIMIT ${folderPageSize}
      OFFSET (SELECT (folder_page-1)::bigint*${folderPageSize} FROM bounds)
    ), file_page AS (
      SELECT * FROM filtered ORDER BY ${order} LIMIT ${filePageSize}
      OFFSET (SELECT (page-1)::bigint*${filePageSize} FROM bounds)
    )
    SELECT jsonb_build_object(
      'references', files, 'objects', objects, 'sessions', sessions, 'bytes', bytes,
      'total', total, 'page', page, 'limit', ${filePageSize}::int,
      'folder_total', sessions, 'folder_page', folder_page,
      'selected_folder', (SELECT jsonb_build_object('id',id,'title',title,'count',count)
        FROM folders WHERE id=${query.session}::text),
      'folders', coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'title',title,'count',count)
         ORDER BY latest DESC,id) FROM folder_page),'[]'),
      'files', coalesce((SELECT jsonb_agg(f ORDER BY ${order}) FROM file_page f),'[]')
    ) AS listing FROM bounds`);
  return row.listing;
}

export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return reply({code: auth.code}, auth.status);
    const forbidden = () => reply({code: 'ARTIFACTS_DISABLED'}, 403);
    if (!await artifactAccessCurrent(request, auth.actor, 'explorer')) return forbidden();
    const query = parse(request.nextUrl.searchParams);
    if (!query) return reply({code: 'INVALID_FILTER'}, 400);
    // Take the catalogue snapshot after the storage probe so a session
    // unlinked or archived during filesystem I/O cannot leave a stale title.
    const storage = await storageMap(auth.actor.kind === 'user' && auth.actor.isAdmin);
    const listing = await list(auth.actor, query);
    if (!await artifactAccessCurrent(request, auth.actor, 'explorer', listing.selected_folder?.id)) return forbidden();
    return reply({...listing, storage});
  } catch {
    return reply({code: 'ARTIFACTS_UNAVAILABLE'}, 503);
  }
}
