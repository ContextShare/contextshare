import type { NextRequest } from 'next/server';
import { buildDiscovery, discoveryFailure, discoveryJson } from '@/lib/agent-discovery';
import { parseRecordingUrl } from '@/lib/recording-url';
import { agentErrorBody } from '@/lib/agent-errors';

export const dynamic = 'force-dynamic';

/**
 * Resolve a recording URL to its protocol descriptor:
 * `GET /api/v1/agent/resolve?url=<recording-url>`. Lets an agent that was handed
 * only a URL discover the upload routes without parsing the path itself.
 */
export async function GET(request: NextRequest) {
  try {
    const parsed = parseRecordingUrl(request.nextUrl.searchParams.get('url'));

    if (!parsed) {
      return discoveryJson(agentErrorBody('NOT_FOUND', {
        message:
          'Unable to resolve recording URL: agent protocol discovery / url parameter parsing — the url query parameter was missing or not a /r/<sessionId> recording URL.',
        next_steps: ['Pass ?url=<recording-url> where the recording URL looks like https://<domain>/r/<sessionId>.'],
      }));
    }

    return discoveryJson(await buildDiscovery(parsed.sessionId, request.nextUrl.origin));
  } catch (error) {
    return discoveryFailure(
      error, 'Unable to resolve recording URL', 'resolve recording URL',
      'url parsing, session lookup, or protocol construction failed',
    );
  }
}
