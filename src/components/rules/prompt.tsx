'use client';

import { useState } from 'react';
import { Check, Copy, LockKeyhole, RotateCw } from 'lucide-react';
import { sourceLabel, type TaskPrompt } from '@/lib/rules/task-prompts';
import { useRules } from './use-rules';

const small = 'text-sm leading-6 text-slate-600 dark:text-slate-300';
const action = 'inline-flex min-h-10 items-center gap-1.5 rounded-md border border-slate-300 px-3 text-sm font-medium hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-sky-500 dark:border-slate-600 dark:hover:bg-slate-800';

function PromptText({ prompt }: { prompt: Extract<TaskPrompt, { text: string }> }) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  async function copyText() {
    try {
      await navigator.clipboard.writeText(prompt.text);
      setCopy('copied');
    } catch { setCopy('failed'); }
  }
  return <div className="space-y-4">
    <div className="rounded-md bg-sky-50 px-3 py-2 dark:bg-sky-950/50">
      <p className="text-sm font-medium text-sky-950 dark:text-sky-100">
        {prompt.policy ? 'Approved connections only · policy rev ' + prompt.policy.revision : 'Account devices · default sharing'}
      </p>
      <p className={small}>
        {prompt.policy
          ? 'This preview follows the nearest configured sharing policy. It does not check whether any approved connection currently has access.'
          : 'Inheritance starts at the top of your task branch.'}
        {prompt.policy?.repositoryBound && ' This policy has a repository launch binding.'}
      </p>
    </div>
    <div>
      <h3 className="font-medium">Sources in prompt order</h3>
      <ol className="mt-2 space-y-2">
        {prompt.sources.map((source, index) => <li key={source.id} className="flex min-w-0 items-start gap-2">
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold tabular-nums dark:bg-slate-800">
            {index + 1}
          </span>
          <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <p className="text-sm font-medium">{source.title}</p>
            <p className="text-xs leading-5 text-slate-600 dark:text-slate-400">{sourceLabel(source)}</p>
          </div>
        </li>)}
      </ol>
    </div>
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Full PCP task prompt</h3>
        <button type="button" className={action} onClick={copyText} aria-label="Copy prompt">
          {copy === 'copied' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
          <span aria-live="polite">{copy === 'copied' ? 'Copied' : 'Copy prompt'}</span>
        </button>
      </div>
      {copy === 'failed' && <p role="alert" className={small}>Clipboard access failed. Select the prompt text below to copy it.</p>}
      <pre aria-label="Full PCP task prompt" tabIndex={0}
        className="max-h-[55vh] overflow-auto whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-sm leading-6 [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-sky-500 dark:border-slate-700 dark:bg-slate-950 sm:p-4">{prompt.text}</pre>
    </div>
    <p className={small}>This preview includes the complete task briefs in scope. An agent may receive a shorter version.
      Session history, repository files and private runtime instructions are outside this view.</p>
  </div>;
}

export function Prompt({ id, reload }: { id: string; reload: () => void }) {
  const { state, refresh } = useRules<TaskPrompt>('/api/v1/rules/tasks?task_id=' + encodeURIComponent(id));
  if (state.status === 'loading') return <p role="status" className={small}>Loading task prompt…</p>;
  if (state.status !== 'ready' || state.data.taskId !== id) {
    const missing = state.status === 'missing' || state.status === 'denied';
    return <div role="alert" className="space-y-3">
      <p className={small}>{missing ? 'This prompt is no longer available to your account.' : 'The Rules service could not load this prompt.'}</p>
      <button className={action} type="button" onClick={missing ? reload : refresh}>
        <RotateCw size={15} aria-hidden />{missing ? 'Reload tasks' : 'Retry prompt'}
      </button>
    </div>;
  }
  if (state.data.text === null) {
    return <div role="status" className="flex items-start gap-2 rounded-md bg-slate-100 p-4 dark:bg-slate-800">
      <LockKeyhole size={18} aria-hidden className="mt-0.5 shrink-0" />
      <p className={small}>{state.data.scope === 'disabled'
        ? 'Task sharing is off. This branch has no shared agent prompt.'
        : 'The prompt is unavailable. Check for an invalid brief, a cycle or more than 32 tasks in the branch.'}</p>
    </div>;
  }
  return <PromptText prompt={state.data} />;
}
