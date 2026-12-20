import { NextResponse, type NextRequest } from 'next/server';
import { accountDevice, authenticatePlugin } from '@/lib/plugin-auth';
import { pluginConfigSchema, releaseInfo } from '@/lib/plugin-contract';
import { ownerApproval } from '@features/approval/server';

export const dynamic = 'force-dynamic';
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

// Discovery also runs before the first prompt has a title or a writer.
// Only the waiter may authorize a question for a particular run.
export async function GET(request: NextRequest) {
  try {
    const instance = await authenticatePlugin(request);
    if (!instance) return reply({
      code: 'INSTANCE_CREDENTIAL_REJECTED',
      error: 'Unable to discover plugin capabilities: device authentication / instance credential rejected.',
    }, 401);
    const { id, contract, enabled } = await ownerApproval(instance.ownerUserId);
    const upload = accountDevice(instance) && pluginConfigSchema.parse(instance.desiredConfig).sync_enabled;
    return reply({
      instance_id: instance.id,
      device_id: instance.deviceId,
      approval: { id, contract, enabled: upload && enabled },
      release: releaseInfo(),
    });
  } catch (error) {
    console.error('Unable to discover plugin capabilities: device lookup / account query or validation failed',
      error instanceof Error ? error.name : 'unknown');
    return reply({
      code: 'INTERNAL_ERROR',
      error: 'Unable to discover plugin capabilities: device lookup / account query or validation failed.',
    }, 500);
  }
}
