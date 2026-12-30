'use client';

import { useState } from 'react';
import {
  Check, CheckCircle2, ChevronDown, FileCode2, FolderGit2, GitBranch, RotateCcw,
} from 'lucide-react';
import type { ComponentId } from '@/lib/component-contract';

const tasks = ['Trace the rounding error', 'Fix the cart total', 'Check phone checkout'];
const sessions = [
  { title: 'Identify the cause', tool: 'Codex', note: 'The cart rounds each item before adding the tax. Sum the items first.' },
  { title: 'Verify the fix', tool: 'Claude Code', note: 'The total now matches the receipt. Check the phone layout next.' },
];
const tabs = [
  { name: 'Tasks' },
  { name: 'Sessions' },
  { name: 'Rules', id: 'contextrules' },
  { name: 'Approvals', id: 'contextapproval' },
] as const;
const secondary = 'text-slate-500 dark:text-slate-400';
const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600 dark:focus-visible:outline-primary-300';
const choice = 'rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-sm font-medium hover:bg-primary-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800 ' + focus;

function Tasks({ done, change }: { done: boolean[]; change: (value: boolean[]) => void }) {
  const count = done.filter(Boolean).length;
  return <div>
    <div className="flex items-center gap-4">
      <span className="text-sm font-medium tabular-nums" role="status">{count} of {tasks.length} complete</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" aria-hidden>
        <div className="h-full rounded-full bg-primary-600 transition-all dark:bg-primary-400" style={{ width: count / tasks.length * 100 + '%' }} />
      </div>
    </div>
    <ul className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
      {tasks.map((title, index) => <li key={title}>
        <label className="flex min-h-12 cursor-pointer items-center gap-3 text-sm hover:text-primary-700 dark:hover:text-primary-300">
          <input type="checkbox" className="h-4 w-4 shrink-0 cursor-pointer rounded"
            checked={done[index]} onChange={event => change(done.map((value, i) => i === index ? event.target.checked : value))} />
          <span className={done[index] ? 'line-through ' + secondary : 'font-medium'}>{title}</span>
        </label>
      </li>)}
    </ul>
  </div>;
}

function Sessions() {
  const [selected, select] = useState(0);
  return <div className="space-y-2">
    {sessions.map(({title, tool, note}, index) => <div key={title}
      className="rounded-lg border border-slate-200 dark:border-slate-700">
      <button type="button" aria-expanded={selected === index} aria-controls={'sample-session-' + index}
        onClick={() => select(selected === index ? -1 : index)}
        className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium hover:bg-slate-50 dark:hover:bg-slate-800 ${focus}`}>
        <GitBranch aria-hidden size={15} className="shrink-0 text-primary-700 dark:text-primary-300" />
        {title}<span className={`ml-auto text-xs font-normal ${secondary}`}>{tool}</span>
        <ChevronDown aria-hidden size={15} className={`shrink-0 ${selected === index ? 'rotate-180' : ''}`} />
      </button>
      <p hidden={selected !== index} id={'sample-session-' + index} className="px-3 pb-3 text-sm leading-6 text-slate-600 dark:text-slate-300">{note}</p>
    </div>)}
  </div>;
}

function RuleExample() {
  const [file, setFile] = useState('src/cart/total.ts');
  const matched = file.startsWith('src/cart/');
  return <div className="space-y-3 text-sm">
    <label className="block font-medium">
      Changed file
      <select value={file} onChange={event => setFile(event.target.value)}
        className={`mt-1.5 block min-h-10 w-full rounded-lg border border-slate-300 bg-transparent px-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-900 ${focus}`}>
        <option>src/cart/total.ts</option>
        <option>docs/checkout.md</option>
      </select>
    </label>
    <div role="status" className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
      <p className="flex flex-wrap items-center gap-2 font-medium">
        <FileCode2 size={16} aria-hidden /><code>src/cart/**</code>
        <span className={matched ? 'text-emerald-700 dark:text-emerald-300' : secondary}>{matched ? 'Applies' : 'Skipped'}</span>
      </p>
      <p className="mt-1 leading-5">{matched ? 'Run the cart tests whenever pricing code changes.' : 'The documentation file is outside the cart folder.'}</p>
    </div>
  </div>;
}

function ApprovalExample() {
  const [answer, choose] = useState('');
  return <div className="space-y-3 text-sm">
    <p className="font-medium">Where should the checkout show the discount?</p>
    <div className="grid gap-2">
      {['Below the subtotal', 'Beside each item'].map(option =>
        <button type="button" key={option} aria-pressed={option === answer}
          onClick={() => choose(option)} className={`${choice} flex items-center justify-between gap-2 aria-pressed:border-primary-600 dark:aria-pressed:border-primary-300`}>
          {option}{answer === option && <Check aria-hidden size={17} />}
        </button>)}
    </div>
    <p role="status" className={`flex items-center gap-1.5 ${secondary}`}>
      {answer ? <><CheckCircle2 size={16} aria-hidden />You chose “{answer}” in this example.</> : 'Choose an answer to try this example.'}
    </p>
  </div>;
}

export function SampleProject({ enabled }: { enabled: ComponentId[] }) {
  const [tab, select] = useState<string>('Tasks');
  const [done, change] = useState([true, false, false]);
  const [key, reset] = useState(0);
  const options = tabs.filter(item => !('id' in item) || enabled.includes(item.id));
  const selected = options.some(t => t.name === tab) ? tab : 'Tasks';
  return <section aria-label="Sample project"
    className="relative isolate min-w-0 overflow-hidden rounded-3xl bg-gradient-to-br from-primary-100 via-primary-50 to-secondary-100 p-3 dark:from-primary-950 dark:via-slate-900 dark:to-secondary-950 sm:p-6 xl:p-8">
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 opacity-30 [background-image:radial-gradient(rgb(var(--pcp-primary-500))_0.75px,transparent_0.75px)] [background-size:12px_12px]" />
    <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-soft sm:p-5 dark:border-slate-700 dark:bg-slate-900">
      <div className="flex items-center gap-3">
        <span className="hidden rounded-xl bg-secondary-50 p-2.5 text-secondary-700 min-[375px]:block dark:bg-secondary-950 dark:text-secondary-300">
          <FolderGit2 size={21} aria-hidden />
        </span>
        <div className="min-w-0">
          <p className={`text-xs ${secondary}`}>Sample project</p>
          <h2 className="font-semibold tracking-tight sm:text-lg">Checkout refresh</h2>
        </div>
        <button aria-label="Reset example" title="Reset example" type="button"
          onClick={() => { change([true, false, false]); reset(key + 1); }}
          className={`ml-auto inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 ${focus}`}>
          <RotateCcw size={16} aria-hidden />
        </button>
      </div>
      <div role="group" aria-label="Sample views" className="my-4 flex flex-wrap items-center gap-0.5 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
        {options.map(({name}) => <button type="button" aria-pressed={selected === name} key={name}
          onClick={() => select(name)}
          className={`min-h-9 flex-1 rounded-lg px-1 text-xs font-medium sm:px-3 sm:text-sm ${focus} ${selected === name
            ? 'bg-white text-primary-700 shadow-sm dark:bg-slate-700 dark:text-primary-200'
            : 'text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white'}`}>{name}</button>)}
      </div>
      <div className="min-h-[11rem]" key={key}>
        <div hidden={selected !== 'Tasks'}><Tasks done={done} change={change} /></div>
        <div hidden={selected !== 'Sessions'}><Sessions /></div>
        {enabled.includes('contextrules') && <div hidden={selected !== 'Rules'}><RuleExample /></div>}
        {enabled.includes('contextapproval') && <div hidden={selected !== 'Approvals'}><ApprovalExample /></div>}
      </div>
    </div>
  </section>;
}
