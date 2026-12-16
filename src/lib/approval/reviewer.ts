import { randomUUID } from 'crypto';
import { sql } from 'drizzle-orm';
import type { UiActor } from '../ui-auth';
import type { HumanRequest, Recommendation } from './contract';
import { ApprovalError } from './component';
import { digest, humanRow, item, rows, save, type Row, type Tx } from './store';

function excluded(row: Row | undefined, revision: number) {
  if (!row) return 'No longer available to this account';
  if (row.revision !== revision) return 'Changed since review';
  const current = item(row);
  if (current.state !== 'open') return 'Unavailable for bulk review (' + current.state + ')';
  if (current.question.impact !== 'normal') return 'Individual review required';
  if (!current.question.recommended_id) return 'No recommendation';
  return null;
}

async function answer(tx: Tx, row: Row, actor: string, choice: string, reason: string, bulk = false) {
  if (item(row).state !== 'open') throw new ApprovalError('NO_LONGER_OPEN');
  if (!row.question.options.some(o => o.id === choice)) throw new ApprovalError('INVALID_CHOICE', 400);
  row.state = 'answered';
  row.decision = {id: randomUUID(), choice_id: choice, reason, at: new Date(row.now).toISOString()};
  return save(tx, row, actor, bulk ? 'bulk_answer' : 'answer', choice);
}

type Skip = {id: string; reason: string};

export async function review(tx: Tx, actor: UiActor, b: HumanRequest) {
  const owner = actor.userId;
  const by = 'user:' + owner;
  if (b.action === 'preview') {
    const selected = await rows(tx, owner, sql`q.id IN (${sql.join(b.items.map(x => sql`${x.id}`), sql`,`)})`, actor);
    const byId = new Map(selected.map(row => [row.id, row]));
    const eligible: Recommendation[] = [];
    const skipped: Skip[] = [];
    for (const {id, revision} of b.items) {
      const row = byId.get(id);
      const reason = excluded(row, revision);
      if (reason) skipped.push({id, reason});
      else eligible.push({id, revision, choice_id: row!.question.recommended_id!});
    }
    // A preview never confers permission. Bind its exact ordered list and expire it.
    await tx.execute(sql`DELETE FROM approval_previews WHERE expires_at <= clock_timestamp()`);
    const [preview] = await tx.execute<{preview_id: string; expires_at: string}>(sql`
      INSERT INTO approval_previews (id,owner_id,selection_hash)
        VALUES (${randomUUID()},${owner},${digest(eligible)}) RETURNING id AS preview_id,expires_at`);
    return {...preview, expires_at: new Date(preview.expires_at).toISOString(), eligible, skipped};
  }
  if (b.action === 'confirm') {
    const [preview] = await tx.execute(sql`DELETE FROM approval_previews
      WHERE id=${b.preview_id} AND owner_id=${owner} AND selection_hash=${digest(b.items)}
        AND expires_at>clock_timestamp() RETURNING id`);
    if (!preview) throw new ApprovalError('PREVIEW_REQUIRED', 409, 'The approval preview changed or expired. Choose Approve all recommended again.');
    const accepted: string[] = [];
    const skipped: Skip[] = [];
    // A common order prevents competing selections from locking questions in reverse.
    for (const {id,revision,choice_id} of [...b.items].sort((a,b) => a.id.localeCompare(b.id))) {
      const row = await humanRow(tx, actor, id);
      const reason = excluded(row, revision);
      if (!row || reason || row.question.recommended_id !== choice_id) {
        skipped.push({id, reason: reason ?? 'Recommendation changed'});
        continue;
      }
      try {
        await answer(tx, row, by, choice_id, '', true);
        accepted.push(id);
      } catch (e) {
        if (!(e instanceof ApprovalError)) throw e;
        skipped.push({id, reason: 'Question no longer active'});
      }
    }
    return {accepted,skipped};
  }
  const row = await humanRow(tx, actor, b.id);
  if (!row) throw new ApprovalError('NOT_FOUND', 404);
  if (row.revision !== b.revision) throw new ApprovalError('STALE_REVISION');
  const current = item(row);
  if (b.action === 'answer') return {item: await answer(tx, row, by, b.choice_id, b.reason ?? '')};
  if (b.action === 'local') {
    if (!current.can_local) throw new ApprovalError('ALREADY_HANDLED');
    row.state = 'local';
    return {item: await save(tx, row, by, 'local')};
  }
  if (!row.can_clarify || current.state !== 'open' || row.revision >= 32)
    throw new ApprovalError('CANNOT_CLARIFY');
  row.state = 'clarification';
  row.clarification = b.text;
  return {item: await save(tx, row, by, 'clarify', b.text)};
}
