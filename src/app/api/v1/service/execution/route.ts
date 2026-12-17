import { NextResponse, type NextRequest } from 'next/server';

// A chat grant can never authorize a command, even on a legacy installation.
export async function POST(_request: NextRequest) {
  return NextResponse.json({
    allowed: false,
    code: 'EXECUTION_DENIED',
    error: 'Remote execution is disabled for all chat grants.',
  }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
}
