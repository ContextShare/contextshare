import type { NextRequest } from 'next/server';
import { healthRequest } from '@/lib/session-health/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const GET = (request: NextRequest) => healthRequest(request);
