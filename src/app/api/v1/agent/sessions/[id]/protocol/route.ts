import type { NextRequest } from 'next/server';
import { buildDiscovery, discoveryFailure, discoveryJson } from '@/lib/agent-discovery';

export const dynamic = 'force-dynamic';

/**
 * Public protocol descriptor for a session:
 * `GET /api/v1/agent/sessions/<id>/protocol`. No token required — exposes only
 * non-secret routing so an agent can learn where to upload.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  try {
    return discoveryJson(await buildDiscovery(params.id, request.nextUrl.origin));
  } catch (error) {
    return discoveryFailure(error, 'Unable to return protocol', 'protocol endpoint');
  }
}
