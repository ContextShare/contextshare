import { NextResponse } from 'next/server';
import { boundedText } from '@/lib/bounded-body';
import { searchEndpoint } from '@/lib/search-access';
import { quickSearch } from '@/lib/search-index';

export const dynamic = 'force-dynamic';

export const POST = searchEndpoint(async (request, actor) => {
  const body = await boundedText(request, 8192).then(text => JSON.parse(text)).catch(() => null);
  const q = typeof body?.q === 'string' ? body.q.trim() : '';
  if (request.nextUrl.search || !q || q.length > 500 || q.includes('\0') || Object.keys(body).length !== 1) {
    return NextResponse.json({error: 'Enter 1–500 characters for a quick search.'}, {status: 400});
  }
  return NextResponse.json(await quickSearch(actor, q));
});
