import { NextResponse } from 'next/server';
import { searchEndpoint } from '@/lib/search-access';
import { searchStatus } from '@/lib/search-index';

export const dynamic = 'force-dynamic';

export const GET = searchEndpoint(async (request, actor) => {
  if (request.nextUrl.search) return NextResponse.json({error: 'Search status does not accept parameters.'}, {status: 400});
  return NextResponse.json(await searchStatus(actor));
}, true);
