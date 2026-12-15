import { sql } from 'drizzle-orm';
import { componentEnabled } from '../component-settings';
import { approvalComponent } from './component';
import type { Tx } from './store';

export async function ownerApproval(userId: string, tx?: Tx) {
  const component = approvalComponent();
  if (!component.enabled || await componentEnabled('contextapproval', userId, tx)) return component;
  return {...component, enabled: false, reason: 'Approval is off for this account. Decide on the original device.'};
}

/** Called only by the authenticated owner settings transaction, under its user
 * row lock. Never issue a choice, retract a submitted answer, or revive a
 * pending question on re-enable. Expired questions keep their original state. */
export async function localizePendingApprovals(tx: Tx, userId: string) {
  await tx.execute(sql`UPDATE approval_questions
    SET state='local', updated_at=clock_timestamp(),
      history=history || jsonb_build_array(jsonb_build_object(
        'action','local', 'actor',${'user:' + userId}::text, 'text','Approval disabled in account settings',
        'revision',revision, 'at',clock_timestamp()))
    WHERE owner_id=${userId} AND state IN ('open','clarification')
      AND decision IS NULL AND expires_at>clock_timestamp()`);
  await tx.execute(sql`DELETE FROM approval_previews WHERE owner_id=${userId}`);
}
