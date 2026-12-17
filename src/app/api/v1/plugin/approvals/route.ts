import type { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { authenticatePlugin } from '@/lib/plugin-auth';
import { pluginSchema } from '@/lib/approval/contract';
import { approvalComponent, ApprovalError } from '@/lib/approval/component';
import { ownerApproval } from '@/lib/approval/preference';
import { waiter } from '@/lib/approval/waiter';
import { reply, readBody, failure } from '@/lib/approval/http';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const instance = await authenticatePlugin(request);
    if (!instance) throw new ApprovalError('INSTANCE_CREDENTIAL_REJECTED',401);
    if (!approvalComponent().enabled) throw new ApprovalError('LOCAL_ACTION_REQUIRED',503);
    const body = pluginSchema.safeParse(await readBody(request));
    if (!body.success) {
      if (body.error.issues.some(issue => issue.path.join('.') === 'question.options' && issue.code === 'custom'))
        throw new ApprovalError('INVALID_CONFIDENCE', 400, 'Provide model confidence for every option, totaling one.');
      throw new ApprovalError('INVALID_QUESTION',400);
    }
    return reply({item: await db.transaction(async tx => {
      const {enabled} = await ownerApproval(instance.ownerUserId, tx);
      return waiter(tx, instance, body.data, enabled);
    })});
  } catch (error) { return failure(error); }
}
