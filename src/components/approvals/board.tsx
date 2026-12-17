'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, ChevronRight, History, Inbox, ListChecks, RefreshCw, X } from 'lucide-react';
import type { ApprovalItem } from '@/lib/approval/contract';
import { filterQuestions, filters, formatTime, historyTime, nextQuestion, planReview, sectionFor, unsupportedWait, type Filter, type Section } from './inbox';
import { useApprovals } from './use-approvals';
import { input, LatestMessageLink, link, quiet, secondary, Status, Uncertainty } from './controls';
import { QuestionDetail } from './question';
import { TaskHistoryAccess } from './task-history-access';
import { RecommendationAction, ReviewRecommendations, ReviewResults } from './review';

function Queue({ items, current, section, choose }: {
  items: ApprovalItem[]; current: string; section: Section; choose: (id: string) => void;
}) {
  return <ol className="divide-y divide-slate-200 dark:divide-slate-800">
    {items.map((item, i) => {
      const { id, question, uncertainty, state, device_id, agent } = item;
      const time = historyTime(item);
      const selected = current === id;
      const unscored = section === 'inbox' && uncertainty == null && (i === 0 || items[i - 1].uncertainty != null);
      return <li key={id} className={selected ? 'lg:bg-sky-50 lg:shadow-[inset_3px_0_0_#0284c7] lg:dark:bg-sky-950/50' : ''}>
        {unscored && <h3 className={`bg-slate-50 px-4 py-2 text-xs font-semibold dark:bg-slate-950 ${quiet}`}>Unmeasured</h3>}
        <button type="button" aria-current={selected ? 'true' : undefined} aria-describedby={`origin-${id}`}
          className="block w-full px-4 pb-1 pt-3.5 text-left text-sm focus-visible:outline-offset-[-3px] hover:bg-slate-50 dark:hover:bg-slate-800"
          onClick={() => choose(id)}>
          <span className="flex flex-wrap items-center justify-between gap-2">
            <Status state={state} />
            {section === 'inbox' ? <Uncertainty value={uncertainty} />
              : <time className={`text-xs ${quiet}`} dateTime={time}>{formatTime(time)}</time>}
          </span>
          <span className="mt-2 flex items-center justify-between gap-2">
            <span dir="auto" className="line-clamp-3 font-semibold [overflow-wrap:anywhere]">{question.title}</span>
            <ChevronRight size={16} className={`shrink-0 ${selected ? 'text-sky-600' : quiet}`} />
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-x-2 text-xs empty:hidden">
            {question.urgency === 'urgent' && <span className="font-medium text-rose-700 dark:text-rose-300">Urgent</span>}
            {question.impact !== 'normal' && <span className="font-medium text-amber-800 dark:text-amber-300">Individual review</span>}
            {state === 'open' && !question.recommended_id && <span className={quiet}>No recommendation</span>}
          </span>
        </button>
        <div className={`flex flex-wrap items-center justify-between gap-x-2 px-4 pb-1.5 text-xs ${quiet}`}>
          <span id={`origin-${id}`} className="min-w-0 truncate">{agent} · {device_id}</span>
          <LatestMessageLink id={id} title={question.title} />
        </div>
      </li>;
    })}
  </ol>;
}

export function ApprovalBoard({ initialId }: { initialId: string }) {
  const board = useApprovals(initialId);
  const [id, setId] = useState(initialId);
  const [view, setView] = useState<Section | null>(initialId ? null : 'inbox');
  const [filter, setFilter] = useState<Filter>('all');
  const [accessRefresh, setAccessRefresh] = useState(0);
  const detail = useRef<HTMLElement>(null);
  const queue = useRef<HTMLElement>(null);
  const action = useRef<HTMLDivElement>(null);
  const items = board.inbox?.items ?? [];
  const local = items.filter(item => unsupportedWait(item) && Date.parse(item.expires_at) > Date.now());
  const pinned = items.find(item => item.id === id);
  const section = view ?? (pinned ? sectionFor(pinned) : 'inbox');
  const active = section === 'inbox';
  const count = items.filter(item => sectionFor(item) === 'inbox').length;
  const visible = filterQuestions(items, section, active ? filter : 'all');
  const plan = active && board.inbox ? planReview(visible) : null;
  const completed = active && pinned && sectionFor(pinned) === 'history' ? pinned : undefined;
  const successor = completed ? nextQuestion(visible, completed) : undefined;
  const selected = completed ? successor : id ? pinned : visible[0];
  const scope = filters[filter];

  const select = useCallback((next: string) => {
    setId(next);
    window.history.replaceState(null, '', next ? `/approvals?id=${encodeURIComponent(next)}` : '/approvals');
  }, []);

  const navigate = useCallback((next: string) => {
    select(next);
    window.requestAnimationFrame(() => {
      const panel = next ? detail.current : queue.current;
      panel?.focus({ preventScroll: true });
      // Keep the inbox-wide action and its scope in view when the phone
      // switches between the queue and a selected question.
      const target = !window.matchMedia('(min-width: 1024px)').matches && action.current ? action.current : panel;
      target?.scrollIntoView({ block: 'start' });
    });
  }, [select]);

  // A deep link chooses its section once. Keep the inbox open when the
  // selected question is answered, including from another device.
  useEffect(() => {
    if (view === null && pinned) setView(sectionFor(pinned));
    if (completed) navigate(successor?.id ?? '');
  }, [view, pinned, completed, successor, navigate]);

  function changeSection(next: Section) {
    select('');
    setView(next);
    setFilter('all');
  }

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Approvals</h1>
        <div className="flex items-center gap-2">
          <button type="button" className={secondary}
            aria-label={active ? 'Approval history' : 'Back to inbox'} title={active ? 'Approval history' : 'Back to inbox'}
            onClick={() => changeSection(active ? 'history' : 'inbox')}>
            {active ? <History size={18} aria-hidden /> : <Inbox size={18} aria-hidden />}
          </button>
          <button type="button" className={secondary} aria-label="Refresh approvals" title="Refresh approvals"
            disabled={board.busy || board.refreshing} onClick={() => { setAccessRefresh(n => n + 1); void board.refresh(true); }}>
            <RefreshCw size={16} className={board.refreshing ? 'animate-spin' : ''} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </header>
      <TaskHistoryAccess refreshKey={accessRefresh} />
      {plan && <div ref={action} className="scroll-mt-20">
        <RecommendationAction plan={plan} scope={scope} busy={board.busy}
          open={() => board.reviewRecommendations(plan, scope)} />
      </div>}
      {(board.error || board.notice) && <div role={board.error ? 'alert' : 'status'}
        className={`sticky top-20 z-10 flex items-center gap-3 rounded-md border px-4 py-3 text-sm shadow-sm [overflow-wrap:anywhere] ${board.error
          ? 'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100'
          : 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-100'}`}>
        {!board.error && <CheckCircle2 size={18} className="shrink-0" />}
        <span className="flex-1">{board.error || board.notice}</span>
        {board.inbox && <button type="button" className="rounded p-1" aria-label="Dismiss" onClick={board.dismiss}><X size={16} /></button>}
      </div>}
      {!board.inbox && !board.error && <p role="status" className={quiet}>Loading approvals…</p>}
      {board.inbox && <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(19rem,32%)_minmax(0,1fr)] lg:gap-5">
        <aside ref={queue} tabIndex={-1} aria-label="Questions" className={`min-w-0 scroll-mt-24 rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:sticky lg:top-24 lg:flex lg:max-h-[calc(100dvh-7rem)] lg:flex-col ${id ? 'hidden' : ''}`}>
          <div className="space-y-3 border-b border-slate-200 p-4 dark:border-slate-800">
            <h2 className="flex items-center justify-between text-sm font-semibold">
              {active ? 'Inbox' : 'History'}
              <span className={`text-xs tabular-nums ${quiet}`}>{active ? count : items.length - count}</span>
            </h2>
            {active && <select className={input} aria-label="Question type" value={filter}
              onChange={e => { select(''); setFilter(e.target.value as Filter); }}>
              {Object.entries(filters).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>}
            <div className={`text-xs ${quiet}`}>
              {active ? <details>
                <summary className="w-fit cursor-pointer hover:underline">Least certain first</summary>
                <p className="mt-2 leading-5">Uncertainty uses normalized entropy across the model confidence estimates. It ranges from 0 for a single clear choice to 1 for equally likely options. Older questions without usable estimates appear last.</p>
              </details> : 'Most recent decision first'}
            </div>
            {active && !!local.length && <button type="button" className="flex w-full items-center justify-between rounded-md bg-amber-50 p-2 text-left text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"
              onClick={() => { setView('history'); setFilter('all'); navigate(local[0].id); }}>
              <span>Local action required ({local.length}) · History</span>
              <ChevronRight size={16} className="shrink-0" />
            </button>}
          </div>
          <div className="min-h-0 overflow-y-auto">
            <Queue items={visible} current={selected?.id ?? ''} section={section} choose={navigate} />
            {!visible.length && <div className={`p-6 text-center text-sm ${quiet}`}>
              <Inbox className="mx-auto mb-2" size={22} />
              {active && filter !== 'all' ? <>No matching questions.
                <button className={`mx-auto mt-2 block ${link}`} onClick={() => changeSection(section)}>Clear filters</button></>
                : active ? 'No open questions.' : 'No recent decisions.'}
            </div>}
          </div>
        </aside>
        <section ref={detail} tabIndex={-1} aria-label="Question details" className={`min-w-0 scroll-mt-24 rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 ${id ? '' : 'hidden lg:block'}`}>
          {id && <button onClick={() => navigate('')} className={`inline-flex items-center gap-1 px-4 pt-4 text-sm ${link} lg:hidden`}>
            <ArrowLeft size={16} /> Back to questions
          </button>}
          {selected ? <div onFocusCapture={() => { if (!id && !completed) select(selected.id); }}>
            <QuestionDetail key={`${selected.id}:${selected.revision}:${selected.state}`} item={selected}
              busy={board.busy} respond={board.respond} />
          </div> : <div className={`flex min-h-64 flex-col items-center justify-center gap-3 px-5 text-center text-sm ${quiet}`}>
            <ListChecks size={30} />
            {id && !completed ? <>
              <p role="alert">This question is unavailable. It may be outside your visible Approval history.</p>
              <button type="button" className={link} onClick={() => changeSection('inbox')}>Show inbox</button>
            </> : <p>{active ? 'Questions from your waiting agents will appear here.' : 'Review past decisions and agent acknowledgments here.'}</p>}
          </div>}
        </section>
      </div>}
      {board.preview && <ReviewRecommendations preview={board.preview} busy={board.busy} close={board.close} confirm={board.confirm} />}
      {board.result && <ReviewResults result={board.result} rows={items} close={board.close} />}
    </div>
  );
}
