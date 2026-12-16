import { sql } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { componentAvailable } from '../component-settings';
import { db } from '../db';
import type { LifecycleTx } from '../session-writer-lock';
import { authenticateUi, type UiActor } from '../ui-auth';
import { CSRF_HEADER, SESSION_COOKIE, sha256Hex } from '../web-session';
import { validAssetName } from './contract';
import { AssetError, change, filters, validateId } from './input';
import { readAsset, readAttachment, taskStorage } from './storage';
import { attachment, findFile, folder, listing, lockTask, save } from './store';

type Target = {task_id?: string; id?: string; attachment_id?: string};
const headers = {'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'};
const json = (data: unknown, status = 200) => NextResponse.json(data, {status, headers});

function download(bytes: Buffer, name: string) {
  const filename = encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16));
  return new NextResponse(new Uint8Array(bytes), {headers: {
    ...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length),
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Content-Disposition': "attachment; filename*=UTF-8''" + filename,
  }});
}

// A sender's filename is untrusted. Suggest a simple basename and an extension
// based on the server-normalized media type. Always force a download.
function mediaName(name: string, mime: string) {
  const ext = mime === 'image/webp' ? '.webp' : mime === 'audio/wav' ? '.wav' : '.bin';
  const safe = name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60);
  return 'attachment-' + Array.from(safe).filter(c => !/[\ud800-\udfff]/u.test(c)).join('') + ext;
}

function denied(): never {
  throw new AssetError(403, 'FORBIDDEN', 'Private task files are unavailable for this account.');
}

async function authorize(tx: LifecycleTx, request: NextRequest, actor: Extract<UiActor, {kind: 'user'}>, write: boolean) {
  if (!componentAvailable('contextartifacts')) denied();
  const cookie = request.cookies.get(SESSION_COOKIE)?.value;
  const csrf = request.headers.get(CSRF_HEADER);
  if (!cookie || (write && !csrf)) denied();
  const group = process.env.PCP_OIDC_REQUIRED_GROUP;
  // Recheck the exact identity, including CSRF after reading the body. The
  // user's current grants and preferences are locked through publication.
  const [allowed] = await tx.execute(sql`
    SELECT 1 FROM web_sessions w JOIN users u ON u.id=w.user_id
    WHERE w.id_hash=${sha256Hex(cookie)} AND w.user_id=${actor.userId}
      AND w.expires_at>clock_timestamp() AND u.is_admin=${actor.isAdmin}
      AND u.component_preferences->'contextartifacts' IS DISTINCT FROM 'false'::jsonb
      ${group ? sql`AND jsonb_typeof(u.groups_json)='array'
        AND u.groups_json @> ${JSON.stringify([group])}::text::jsonb` : sql``}
      ${write ? sql`AND w.csrf_hash=${sha256Hex(csrf!)}` : sql``}
    FOR SHARE OF u,w`);
  if (!allowed) denied();
}

export async function taskAssets(request: NextRequest, target: Target = {}) {
  try {
    if (request.headers.has('authorization')) return json({code: 'UNAUTHORIZED', error: 'Sign in with a browser account.'}, 401);
    const auth = await authenticateUi(request);
    if ('error' in auth) return json({code: auth.code, error: 'Verify your sign-in and reload the page.'}, auth.status);
    const actor = auth.actor;
    if (actor.kind !== 'user' || !componentAvailable('contextartifacts')) denied();
    const {task_id: task, id, attachment_id: media} = target;
    const write = request.method === 'POST' || request.method === 'PATCH';
    if (task !== undefined) validateId(task);
    if (id !== undefined) validateId(id, true);
    if (media !== undefined) validateId(media);
    const allowed = write || media ? [] : id ? ['download'] : task ? ['attachment_page'] : ['page','q'];
    const {page, q, download: asFile} = filters(request.nextUrl.searchParams,...allowed);
    const body = write ? await change(request) : undefined;

    return await db.transaction(async tx => {
      await authorize(tx, request, actor, write);
      if (task) await lockTask(tx, actor, task, write);
      let response: NextResponse;
      if (!task) {
        const {configured, mounted} = await taskStorage(false);
        response = json({...await listing(tx, actor, q, page), storage: {configured, mounted}});
      } else if (body) {
        const file = await save(tx, actor, task, id, body);
        response = json({file, content: body.content});
      } else if (media) {
        const file = await attachment(tx, actor, task, media);
        const bytes = await readAttachment(file.sha256, file.size);
        response = download(bytes, mediaName(file.name, file.mime));
      } else if (id) {
        const file = await findFile(tx, actor, task, id);
        const bytes = await readAsset(actor.userId, task, file.sha256, file.size);
        response = asFile ? download(bytes, validAssetName(file.name) ? file.name : 'note.txt')
          : json({file, content: new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes)});
      } else {
        const {configured, mounted} = await taskStorage(false);
        response = json({...await folder(tx, actor, task, page), storage: {configured, mounted}});
      }
      // Expiry can pass while waiting for another writer or the filesystem.
      await authorize(tx, request, actor, write);
      return response;
    });
  } catch (error) {
    if (error instanceof AssetError) return json({code: error.code, error: error.message}, error.status);
    return json({code: 'ASSETS_UNAVAILABLE', error: 'Private task files are temporarily unavailable.'}, 503);
  }
}
