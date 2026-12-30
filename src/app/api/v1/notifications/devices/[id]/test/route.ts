import { sendDeviceTest } from '@/lib/notification-devices';
import { personalDevice } from '@/lib/notifications/access';

export const POST = personalDevice(sendDeviceTest);
