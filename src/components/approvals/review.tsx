import { useEffect, useState } from 'react';
import { ListChecks } from 'lucide-react';
import { Modal } from '@/components/modal';
import type { ApprovalItem } from '@/lib/approval/contract';
import { formatTime, type BatchResult, type Review } from './inbox';
import { LatestMessageLink, primary, quiet, secondary } from './controls';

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

export function ReviewDefaults({ preview, busy, close, confirm }: Props) {
  const { rows, scope, review: { eligible, skipped, expires_at } } = preview;
  const [expired, setExpired] = useState(Date.now() >= Date.parse(expires_at));
  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), Math.max(Date.parse(expires_at) - Date.now(), 0));
    return () => window.clearTimeout(timer);
  }, [expires_at]);
  return (
    <Modal title="Review defaults" onClose={close} icon={<ListChecks size={18} />} widthClass="max-w-2xl">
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
              <p className="font-semibold">{row.question.title}</p>
              <p className={`text-xs ${quiet}`}>{row.question.where} · {row.agent} · {row.device_id}</p>
              <p className="font-medium text-sky-800 dark:text-sky-300">{choice.label}</p>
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
          ? <p role="alert" className="text-amber-800 dark:text-amber-300">Confirmation unavailable. This Approval preview expired. Review defaults again.</p>
          : <p className={`text-xs ${quiet}`}>Review expires {formatTime(expires_at)}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button className={secondary} disabled={busy} onClick={close}>Cancel</button>
          <button className={primary} disabled={busy || !eligible.length || expired} onClick={confirm}>
            Confirm {eligible.length} {eligible.length === 1 ? 'default' : 'defaults'}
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
