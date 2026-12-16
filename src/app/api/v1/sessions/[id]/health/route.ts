import type { NextRequest } from 'next/server';
import { healthRequest } from '@/lib/session-health/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const handle = (request: NextRequest, {params}: {params: {id: string}}) => healthRequest(request, params.id);
export {handle as GET, handle as PUT};
