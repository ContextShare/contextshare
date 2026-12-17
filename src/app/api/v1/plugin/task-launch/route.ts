import { NextResponse } from 'next/server';

// Old clients must never receive a ticket or learn anything about a task.
export async function POST() {
  return NextResponse.json({
    code: 'REMOTE_LAUNCH_RETIRED',
    error: 'Remote launch is disabled. Start your agent locally and use the task ID.',
  }, { status: 410, headers: { 'Cache-Control': 'no-store' } });
}
