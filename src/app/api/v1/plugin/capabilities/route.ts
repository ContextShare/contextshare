import type { NextRequest } from 'next/server';
import { accountDevice, authenticatePlugin } from '@/lib/plugin-auth';
import { pluginConfigSchema, releaseInfo } from '@/lib/plugin-contract';
import { ownerApproval } from '@/lib/approval/preference';
import { ApprovalError } from '@/lib/approval/component';
import { failure, reply } from '@/lib/approval/http';

export const dynamic = 'force-dynamic';

// Discovery also runs before the first prompt has a title or a writer.
// Only the waiter may authorize a question for a particular run.
export async function GET(request: NextRequest) {
  try {
    const instance = await authenticatePlugin(request);
    if (!instance) throw new ApprovalError('INSTANCE_CREDENTIAL_REJECTED', 401);
    const { id, contract, enabled } = await ownerApproval(instance.ownerUserId);
    const upload = accountDevice(instance) && pluginConfigSchema.parse(instance.desiredConfig).sync_enabled;
    return reply({
      instance_id: instance.id,
      device_id: instance.deviceId,
      approval: { id, contract, enabled: upload && enabled },
      release: releaseInfo(),
    });
  } catch (error) {
    return failure(error);
  }
}
