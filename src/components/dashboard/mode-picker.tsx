'use client';

import { ContextHelp } from '@/components/context-help';
import type { RecordingMode } from '@/lib/agent-protocol';

const tones = {
  wild: 'bg-emerald-700', exact: 'bg-amber-700', strict: 'bg-amber-700', locked: 'bg-slate-600',
};

export function ModePicker<T extends RecordingMode | 'strict'>({ options, value, choose }: {
  options: readonly T[]; value: T; choose: (option: T) => void;
}) {
  const exporting = options.some(option => option === 'strict');
  const label = exporting ? 'Export mode' : 'Recording mode';
  const help = exporting
    ? 'Wild redacts recognized secrets. Strict copies stored text exactly, including any credentials.'
    : 'Wild lets the agent redact secrets. Exact records everything, including credentials.' +
      (options.some(option => option === 'locked') ? ' Locked makes the session read-only.' : '');
  return <div role="group" aria-label={label} className="inline-flex items-center gap-1 text-xs">
    <div className="inline-flex gap-0.5 rounded-md border border-slate-200 p-0.5 dark:border-slate-700">
      {options.map(option => <button key={option} type="button" aria-pressed={value === option}
        className={'rounded px-2 py-1 [@media(pointer:coarse)]:min-h-9 ' + (value === option
          ? tones[option] + ' text-white'
          : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800')}
        onClick={() => choose(option)}>{option[0].toUpperCase() + option.slice(1)}</button>)}
    </div>
    <ContextHelp label={label} help={help} />
  </div>;
}
