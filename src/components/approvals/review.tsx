import { useEffect, useId, useState } from 'react';
import { ListChecks } from 'lucide-react';
import { Modal } from '@/components/modal';
import type { ApprovalItem } from '@/lib/approval/contract';
import { formatTime, previewLimit, type BatchResult, type Review, type ReviewPlan } from './inbox';
import { LatestMessageLink, ModelConfidence, primary, quiet, secondary, Uncertainty } from './controls';

export type Preview = {
  rows: ApprovalItem[];
  scope: string;
  review: Review;
};

type Props = {
  preview: Preview;
  busy: boolean;
  close: () => void;
  confirm: () => void;
};

export function RecommendationAction({ plan, scope, busy, open }: {
  plan: ReviewPlan;
  scope: string;
  busy: boolean;
  open: () => void;
}) {
  const description = useId();
  const reasons = new Map<string, number>();
  for (const { reason } of plan.excluded) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  return <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center sm:justify-between">
    <div id={description} className="min-w-0 space-y-1 text-sm [overflow-wrap:anywhere]">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <strong className="tabular-nums">{plan.candidates.length} of {plan.rows.length} eligible</strong>
        <span className={quiet}>Inbox · {scope}</span>
      </p>
      {!!reasons.size && <p className={`text-xs ${quiet}`}>
        {Array.from(reasons, ([reason, count]) => `${reason} (${count})`).join(' · ')}
      </p>}
      {plan.candidates.length > previewLimit
        ? <p className="text-xs text-amber-800 dark:text-amber-300">
            Narrow the inbox filters to {previewLimit} eligible questions or fewer.
          </p>
        : !!plan.requested.length && <p className={`text-xs ${quiet}`}>Review the recommended choices before confirming.</p>}
    </div>
    <button type="button" className={`${primary} min-h-11 w-full sm:w-auto sm:shrink-0`}
      aria-haspopup="dialog" aria-describedby={description} disabled={busy || !plan.requested.length} onClick={open}>
      <ListChecks size={17} aria-hidden="true" /> Approve all recommended
    </button>
  </div>;
}

// Preserve one entry per outcome, but only show details from a visible row.
function Outcome({ row, reason }: { row?: ApprovalItem; reason?: string }) {
  if (!row) return <li className={quiet}>Question no longer available</li>;
  return <li>
    <span className="font-medium">{row.question.title}</span>
    {reason && <span className={quiet}> · {reason}</span>}
    <div className={`flex flex-wrap items-center gap-x-3 text-xs ${quiet}`}>
      <span>{row.id}</span>
      <LatestMessageLink id={row.id} title={row.question.title} />
    </div>
  </li>;
}

function Exclusions({ skipped, rows }: { skipped: Review['skipped']; rows: ApprovalItem[] }) {
  return <ul className="space-y-2 text-sm">
    {skipped.map(({ id, reason }) => <Outcome key={id} row={rows.find(row => row.id === id)} reason={reason} />)}
  </ul>;
}

export function ReviewRecommendations({ preview, busy, close, confirm }: Props) {
  const { rows, scope, review: { eligible, skipped, expires_at } } = preview;
  const [expired, setExpired] = useState(Date.now() >= Date.parse(expires_at));
  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), Math.max(Date.parse(expires_at) - Date.now(), 0));
    return () => window.clearTimeout(timer);
  }, [expires_at]);
  return (
    <Modal title="Review recommendations" onClose={close} icon={<ListChecks size={18} aria-hidden="true" />} widthClass="max-w-2xl">
      <div className="space-y-4 p-5 text-sm [overflow-wrap:anywhere]">
        <div>
          <p data-autofocus tabIndex={-1} className="font-semibold">{eligible.length} eligible · {skipped.length} excluded</p>
          <p className={`mt-1 ${quiet}`}>{scope} · {rows.length} in this review</p>
        </div>
        <p>Only the recommendations below will be submitted. Changed or expired questions will be skipped. New questions stay open.</p>
        <ol className="divide-y divide-slate-200 dark:divide-slate-700">
          {eligible.map(({ id, revision, choice_id }) => {
            const row = rows.find(item => item.id === id)!;
            const choice = row.question.options.find(option => option.id === choice_id)!;
            return <li key={id} className="space-y-1.5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold">{row.question.title}</p>
                <Uncertainty value={row.uncertainty} />
              </div>
              <p className={`text-xs ${quiet}`}>{row.question.where} · {row.agent} · {row.device_id}</p>
              <p className="flex flex-wrap items-center gap-2 font-medium text-sky-800 dark:text-sky-300">
                <span>{choice.label}</span>
                <ModelConfidence value={choice.confidence} />
              </p>
              <p className={quiet}>Advantage · {choice.advantage}</p>
              <p className={quiet}>Drawback · {choice.drawback}</p>
              <div className={`flex flex-wrap items-center gap-x-3 text-xs ${quiet}`}>
                <span>{id} · Revision {revision}</span>
                <LatestMessageLink id={id} title={row.question.title} />
              </div>
            </li>;
          })}
        </ol>
        {!!skipped.length && <div className="space-y-2 rounded-md bg-slate-50 p-3 dark:bg-slate-950">
          <h3 className="font-semibold">Excluded ({skipped.length})</h3>
          <Exclusions skipped={skipped} rows={rows} />
        </div>}
        {expired
          ? <p role="alert" className="text-amber-800 dark:text-amber-300">Confirmation unavailable. This Approval preview expired. Choose Approve all recommended again.</p>
          : <p className={`text-xs ${quiet}`}>Review expires {formatTime(expires_at)}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={secondary} disabled={busy} onClick={close}>Cancel</button>
          <button type="button" className={primary} disabled={busy || !eligible.length || expired} onClick={confirm}>
            Confirm {eligible.length} {eligible.length === 1 ? 'recommendation' : 'recommendations'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function ReviewResults({ result, rows, close }: { result: BatchResult; rows: ApprovalItem[]; close: () => void }) {
  return (
    <Modal title="Review results" onClose={close} widthClass="max-w-xl">
      <div className="space-y-4 p-5 text-sm [overflow-wrap:anywhere]">
        <div>
          <h3 data-autofocus tabIndex={-1} className="mb-2 font-semibold text-emerald-800 dark:text-emerald-300">Accepted ({result.accepted.length})</h3>
          <ul className="space-y-1">
            {result.accepted.map(id => <Outcome key={id} row={rows.find(row => row.id === id)} />)}
          </ul>
        </div>
        <div>
          <h3 className="mb-2 font-semibold">Skipped ({result.skipped.length})</h3>
          <Exclusions skipped={result.skipped} rows={rows} />
        </div>
        <button className={primary} onClick={close}>Done</button>
      </div>
    </Modal>
  );
}
