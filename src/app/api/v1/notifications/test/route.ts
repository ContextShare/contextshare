import { NextRequest, NextResponse } from 'next/server';
import { sendDeviceTest } from '@/lib/notification-devices';
import { personal } from '@/lib/notifications/access';

export function POST(request: NextRequest) {
  return personal(request, async account => {
    const response = await sendDeviceTest(account, 'legacy');
    if (typeof response !== 'function' && response.status === 404) return NextResponse.json({ error: 'Save a device key first.' }, { status: 409 });
    return response;
  });
}
