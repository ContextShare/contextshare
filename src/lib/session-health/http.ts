import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { boundedText } from '../bounded-body';
import { LifecycleError } from '../session-writer-lock';
import { authenticateUi } from '../ui-auth';
import { CSRF_HEADER, SESSION_COOKIE, sha256Hex } from '../web-session';
import { healthBatchLimit, sessionOutcomes } from './contract';
import { decideHealth, readHealth } from './store';

const update = z.object({
  revision: z.string().length(64).regex(/^[a-f0-9]+$/),
  outcome: z.enum(sessionOutcomes).nullable(),
}).strict();
const validId = (id: string) => id.length > 0 && id.length <= 256 && !id.includes('\0');
const reply = (body: unknown, status = 200) => NextResponse.json(body,
  {status, headers:{'Cache-Control':'private, no-store'}});
const failure = (code: string, status: number) => reply({
  code, error: `Unable to access session health: owner review / request - ${code}`,
}, status);

export async function healthRequest(request: NextRequest, id?: string) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return failure(auth.code, auth.status);
    if (auth.actor.kind !== 'user') return failure('OWNER_SIGN_IN_REQUIRED', 403);
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    if (!cookie) return failure('SESSION_EXPIRED', 401);
    const browser = {actor:auth.actor, cookieHash:sha256Hex(cookie), csrf:request.headers.get(CSRF_HEADER)};
    const query = request.nextUrl.searchParams;
    if (id === undefined) {
      const ids = query.getAll('id');
      if (request.method !== 'GET' || !ids.length || ids.length > healthBatchLimit || ids.length !== query.size ||
          new Set(ids).size !== ids.length || !ids.every(validId)) return failure('INVALID_HEALTH_QUERY', 400);
      return reply({items:await readHealth(browser, ids)});
    }
    if (!validId(id) || query.size) return failure('INVALID_HEALTH_QUERY', 400);
    if (request.method === 'PUT') {
      const body = update.safeParse(await boundedText(request, 1024).then(JSON.parse).catch(()=>null));
      if (!body.success) return failure('INVALID_HEALTH_UPDATE', 400);
      return reply(await decideHealth(browser, id, body.data));
    }
    const displayed = request.headers.get('X-PCP-Review-Digest');
    if (displayed !== null && !/^[a-f0-9]{64}$/.test(displayed)) return failure('INVALID_HEALTH_QUERY', 400);
    const [item] = await readHealth(browser, [id], displayed);
    return item ? reply(item) : failure('NOT_FOUND', 404);
  } catch (error) {
    if (error instanceof LifecycleError) return failure(error.code, error.status);
    return failure('INTERNAL_ERROR', 500);
  }
}
