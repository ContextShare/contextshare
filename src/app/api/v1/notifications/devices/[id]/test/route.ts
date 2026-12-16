import { NextRequest } from 'next/server';
import { sendDeviceTest } from '@/lib/notification-devices';
import { personal } from '@/lib/notifications/access';

export function POST(request: NextRequest, { params }: { params: { id: string } }) {
  return personal(request, account => sendDeviceTest(account, params.id));
}
