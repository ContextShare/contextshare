import Link from 'next/link';
import { useState } from 'react';
import { Check, Clock3, FileText, MessageCircleQuestion, MessageSquare, Monitor, TriangleAlert } from 'lucide-react';
import type { ApprovalItem, Question } from '@/lib/approval/contract';
import { formatTime, unsupportedWait, type ResponseAction } from './inbox';
import { input, LatestMessageLink, link, primary, quiet, secondary, Status, Uncertainty } from './controls';

type QuestionProps = {
  item: ApprovalItem;
  busy: boolean;
  respond: (action: ResponseAction) => void;
};

const stateText = {
  open: '',
  clarification: 'Waiting for the agent to answer your question and send a new revision.',
  answered: 'The decision is saved. The agent has not claimed it yet.',
  claimed: 'The agent claimed this decision. Acknowledgment is pending.',
  consumed: 'The original agent acknowledged this decision.',
  local: 'Continue on the original device. This question no longer accepts remote answers.',
  expired: 'The response window closed. Ask the agent to send a new question if needed.',
  cancelled: 'This request has been cancelled. No further response is possible.',
  offline: 'The agent is offline. Remote answers are paused until it reconnects.',
};

function Scope({ item }: { item: ApprovalItem }) {
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 text-xs ${quiet}`}>
      <span className="inline-flex min-w-0 items-center gap-1.5"><Monitor size={14} className="shrink-0" />
        <span>{item.agent} · {item.device_id}</span>
      </span>
      <Link href={`/tasks/${encodeURIComponent(item.task_id)}`} className={`${link} inline-flex items-center gap-1`}>
        <FileText size={14} /> Task
      </Link>
      <Link href={`/dashboard?session=${encodeURIComponent(item.session_id)}`} className={`${link} inline-flex items-center gap-1`}>
        <MessageSquare size={14} /> Session
      </Link>
      <LatestMessageLink id={item.id} title={item.question.title} />
      <details className="group open:w-full">
        <summary className="w-fit cursor-pointer font-medium hover:underline">Request details</summary>
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md bg-slate-50 p-3 dark:bg-slate-950">
          {[
            ['Question', item.id], ['Project', item.project_id], ['Task', item.task_id],
            ['Session', item.session_id], ['Thread', item.native_id], ['Run', item.run_id],
            ['Created', formatTime(item.created_at)], ['Updated', formatTime(item.updated_at)],
          ].map(([name, value]) => value && <div key={name} className="contents">
            <dt>{name}</dt><dd className="font-mono">{value}</dd>
          </div>)}
        </dl>
      </details>
    </div>
  );
}

function Brief({ question }: { question: Question }) {
  return (
    <dl className="grid gap-x-4 gap-y-1 text-sm leading-relaxed sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-y-2">
      {[['Where', question.where], ['Why blocked', question.why], ['How', question.how], ['Context', question.context]]
        .map(([name, value]) => <div key={name} className="contents">
          <dt className={`mt-1 font-medium sm:mt-0 ${quiet}`}>{name}</dt>
          <dd dir="auto" className="whitespace-pre-wrap">{value}</dd>
        </div>)}
      {!!question.evidence?.length && <>
        <dt className={`mt-1 font-medium sm:mt-0 ${quiet}`}>Evidence</dt>
        <dd>
          <ul className="space-y-1 font-mono text-xs leading-5">
            {question.evidence.map((text, index) => <li key={index} dir="auto">{text}</li>)}
          </ul>
        </dd>
      </>}
    </dl>
  );
}

function Option({ option, recommended }: { option: Question['options'][number]; recommended: boolean }) {
  const estimate = option.confidence;
  const valid = estimate != null && estimate >= 0 && estimate <= 1;
  return (
    <span className="block min-w-0 flex-1 text-sm">
      <span className="flex flex-wrap items-start gap-x-2 gap-y-1">
        <strong className="font-semibold" dir="auto">{option.label}</strong>
        {recommended && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
          Recommended
        </span>}
        <span className={`ml-auto text-xs leading-5 tabular-nums ${quiet}`}>
          {valid ? `Agent estimate ${Number((estimate * 100).toFixed(1))}%` : 'No valid estimate'}
        </span>
      </span>
      <span className={`mt-2 grid gap-x-5 gap-y-1.5 sm:grid-cols-2 ${quiet}`}>
        <span><span className="mr-1.5 font-medium text-emerald-800 dark:text-emerald-300">Advantage</span>
          <bdi>{option.advantage}</bdi>
        </span>
        <span><span className="mr-1.5 font-medium text-amber-800 dark:text-amber-300">Drawback</span>
          <bdi>{option.drawback}</bdi>
        </span>
      </span>
    </span>
  );
}

function Discussion({ item }: { item: ApprovalItem }) {
  if (!item.history.length) return null;
  return (
    <details open={item.revision > 1 || !!item.clarification} className="text-sm">
      <summary className="w-fit cursor-pointer font-medium">Discussion and history ({item.history.length})</summary>
      <ol className="mt-3 space-y-4 border-l-2 border-slate-200 pl-3 dark:border-slate-700">
        {item.history.map((entry, index) => <li key={index}>
          <div className={`flex flex-wrap gap-x-2 gap-y-1 text-xs ${quiet}`}>
            <strong className="capitalize">{entry.action.replaceAll('_', ' ')}</strong>
            <span>{entry.actor}</span> · <span>Revision {entry.revision}</span> ·
            <time dateTime={entry.at}>{formatTime(entry.at)}</time>
          </div>
          {entry.text && <p className="mt-1 whitespace-pre-wrap" dir="auto">{entry.text}</p>}
          {entry.question && entry.revision !== item.revision && <details className="mt-1 space-y-2">
            <summary className={`cursor-pointer ${link}`}>View revision {entry.revision}</summary>
            <p className="font-semibold">{entry.question.title}</p>
            <Brief question={entry.question} />
            {entry.question.options.map(option => <Option key={option.id} option={option}
              recommended={entry.question?.recommended_id === option.id} />)}
          </details>}
        </li>)}
      </ol>
    </details>
  );
}

export function QuestionDetail({ item, busy, respond }: QuestionProps) {
  const { id, revision, question, state, decision } = item;
  const [choice, setChoice] = useState('');
  const [reason, setReason] = useState('');
  const [clarification, setClarification] = useState('');
  const [mode, setMode] = useState<'choose' | 'clarify' | 'local'>('choose');
  const open = state === 'open';
  const choose = open && mode === 'choose';
  const chosen = decision && question.options.find(option => option.id === decision.choice_id);
  return (
    <article aria-labelledby="question-title" className="min-w-0 space-y-5 p-4 [overflow-wrap:anywhere] sm:p-6">
      <header className="space-y-3">
        <div className={`flex flex-wrap items-center gap-x-3 gap-y-2 text-xs ${quiet}`}>
          <Status state={state} />
          <span>Revision {revision}</span>
          {question.urgency === 'urgent' && <strong className="text-rose-700 dark:text-rose-300">Urgent</strong>}
          <time className="inline-flex items-center gap-1 sm:ml-auto" dateTime={item.expires_at}>
            <Clock3 size={14} /> {state === 'expired' ? 'Expired' : 'Expiry'} {formatTime(item.expires_at)}
          </time>
        </div>
        <h2 id="question-title" dir="auto" className="text-xl font-semibold leading-tight tracking-tight sm:text-2xl">
          {question.title}
        </h2>
        <Scope item={item} />
      </header>
      {!open && <div role="status" className="space-y-1 rounded-md bg-slate-100 p-3 text-sm dark:bg-slate-800">
        {chosen && <p className="font-semibold">Decision · {chosen.label}</p>}
        <p>{unsupportedWait(item)
          ? `This agent cannot wait for remote decisions. Answer on ${item.device_id} in the original session.`
          : stateText[state]}</p>
        {decision?.reason && <p className="whitespace-pre-wrap">Reason · {decision.reason}</p>}
        {item.clarification && <p className="whitespace-pre-wrap">Clarification · {item.clarification}</p>}
      </div>}
      <Brief question={question} />
      <Discussion item={item} />
      {question.impact !== 'normal' && <p className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
        <TriangleAlert size={17} className="mt-0.5 shrink-0" />
        {question.impact === 'security' ? 'Security-sensitive' : 'Destructive'} decision. Individual review required.
      </p>}
      <fieldset disabled={busy || !choose} className="min-w-0 space-y-2.5">
        <legend className="mb-1 w-full">
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">{choose ? 'Choose one option' : 'Options'}</span>
            <span className={`inline-flex items-center gap-2 text-xs ${quiet}`}>
              Uncertainty <Uncertainty value={item.uncertainty} />
            </span>
          </span>
        </legend>
        {question.options.map(option => {
          const selected = (choose ? choice : decision?.choice_id) === option.id;
          return <label key={option.id} className={`flex items-start gap-3 rounded-lg border p-3 sm:p-4
            ${choose ? 'cursor-pointer hover:border-sky-500 focus-within:ring-2 focus-within:ring-sky-600' : ''}
            ${selected ? 'border-sky-600 bg-sky-50 dark:border-sky-400 dark:bg-sky-950/40' : 'border-slate-200 dark:border-slate-700'}`}>
            {choose && <input type="radio" name="choice" value={option.id} aria-label={option.label} checked={selected}
              className="mt-0.5 h-4 w-4 shrink-0 accent-sky-700 dark:accent-sky-400" onChange={() => setChoice(option.id)} />}
            {!choose && selected && <Check size={18} aria-label="Selected" className="shrink-0 text-sky-700 dark:text-sky-300" />}
            <Option option={option} recommended={question.recommended_id === option.id} />
          </label>;
        })}
      </fieldset>
      {(open || item.can_local) && <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700">
        {mode === 'choose' && <>
          {open && <label className="block text-sm font-medium">
            Reason <span className={`font-normal ${quiet}`}>(optional)</span>
            <textarea value={reason} onChange={e => setReason(e.target.value)} maxLength={2000}
              className={`mt-1 block ${input}`} rows={2} disabled={busy} />
          </label>}
          <div className="flex flex-wrap items-center gap-2">
            {open && <button className={primary} disabled={!choice || busy}
              onClick={() => respond({ action: 'answer', id, revision, choice_id: choice, reason: reason.trim() })}>
              <Check size={17} /> Submit choice
            </button>}
            {open && item.can_clarify && <button className={secondary} disabled={busy} onClick={() => setMode('clarify')}>
              <MessageCircleQuestion size={16} /> Ask for clarification
            </button>}
            {item.can_local && <button className={`${secondary} sm:ml-auto`} disabled={busy}
              onClick={() => setMode('local')}>Decide locally</button>}
          </div>
        </>}
        {mode === 'clarify' && <label className="block text-sm font-medium">
          What should the agent clarify?
          <textarea value={clarification} onChange={e => setClarification(e.target.value)} maxLength={2000}
            className={`mt-2 block ${input}`} rows={3} disabled={busy} />
        </label>}
        {mode === 'local' && <p className="text-sm">Close this remote request without selecting an option? Continue on the original device.</p>}
        {mode !== 'choose' && <div className="flex flex-wrap gap-2">
          {mode === 'clarify'
            ? <button className={primary} disabled={busy || !clarification.trim() || !item.can_clarify}
              onClick={() => respond({ action: 'clarify', id, revision, text: clarification.trim() })}>Send clarification request</button>
            : <button className={primary} disabled={busy || !item.can_local}
              onClick={() => respond({ action: 'local', id, revision })}>Confirm local decision</button>}
          <button className={secondary} disabled={busy} onClick={() => setMode('choose')}>Cancel</button>
        </div>}
      </div>}
    </article>
  );
}
