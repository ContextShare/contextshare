import { Fragment, useState, type CSSProperties } from 'react';
import { Check, Copy } from 'lucide-react';
import type { RuleProject, RuleResolution } from '@/lib/rules/library-contract';
import { Help } from './help';
import { fullPrompt, type TaskContext } from './library-model';
import { ruleSections, taskSections, type PromptSection } from './prompt-sections';
import { button, focus, note } from './styles';

const hues = {git: 215, shared: 249, project: 150, path: 42, addition: 284, context: 224};

function Section({ part, alternate }: {part: PromptSection; alternate: boolean}) {
  // Successive task briefs remain distinct up to the maximum branch depth.
  const hue = part.kind === 'brief' ? (187 + (part.index ?? 0) * 137) % 360 : hues[part.kind];
  const neutral = part.kind === 'context';
  const style = {
    '--prompt-light': 'hsl(' + hue + (neutral ? ' 22% 96%)' : alternate ? ' 80% 92%)' : ' 80% 95%)'),
    '--prompt-dark': 'hsl(' + hue + (neutral ? ' 16% 19%)' : alternate ? ' 42% 22%)' : ' 42% 18%)'),
    borderLeftColor: 'hsl(' + hue + (neutral ? ' 16% 55%)' : ' 58% 48%)'),
  } as CSSProperties;
  const label = part.label + (part.sources.length > 1 ? ' · ' + part.sources.length + ' sources' : '');
  return <span data-prompt-section={part.kind} style={style}
    className="block rounded-lg border-l-4 bg-[color:var(--prompt-light)] dark:bg-[color:var(--prompt-dark)]">
    <span className="sticky top-0 z-10 block rounded-t-md bg-inherit">
      <Help name={'Source for ' + label} label={label}>
        {part.sources.map((lines, i) => <div key={i} className="space-y-1">
          {lines.map((line, j) => <p key={j} className={j === 0 ? 'font-semibold' : ''}>{line}</p>)}
        </div>)}
      </Help>
    </span>
    <span className="block px-3 pb-3">{part.text}</span>
  </span>;
}

type Props = {task?: TaskContext; project?: RuleProject; report?: RuleResolution; blocked?: boolean};

export function FullPrompt({ task, project, report, blocked = false }: Props) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'rules' | 'failed'>('idle');
  const [diff, setDiff] = useState(false);
  if (report && (blocked || report.projectId !== project?.id)) return null;
  const text = report ? fullPrompt(report, task) : task?.text;
  if (text == null) return null;
  const rules = report && project ? ruleSections(report, project, task) : [];
  const comparable = !!report?.paths?.length && rules.every(p => p.addedByPath !== undefined);
  const changed = comparable && diff;
  const parts = changed ? rules.filter(p => p.addedByPath) : [...rules, ...(task ? taskSections(task) : [])];
  const instructions = task && !blocked ? report?.text : null;
  async function copyText(value: string, target: 'copied' | 'rules' = 'copied') {
    try {
      await navigator.clipboard.writeText(value);
      setCopy(target);
    } catch { setCopy('failed'); }
  }
  const title = changed ? 'Instructions added by selected paths' :
    blocked ? 'Task text without project rules' : task ? 'Full PCP task prompt' : 'Resolved project rules';
  const action = task ? (changed ? 'Copy full prompt' : 'Copy prompt') :
    (changed ? 'Copy all project rules' : 'Copy project rules');
  return <section aria-label={title} className="min-w-0 space-y-2">
    {comparable && <div role="group" aria-label="Prompt view" className="flex flex-wrap gap-2">
      <Help name={task ? 'Full prompt' : 'All rules'} mode={{selected: !changed, choose: () => setDiff(false)}}>
        <p>Show all matching instructions{task && ' and the task briefs from parent to child'} in copy order.</p>
      </Help>
      <Help name="Path diff" mode={{selected: changed, choose: () => setDiff(true)}}>
        <p>Compare with No changed files. Show only the instructions added by the selected paths. Copy still includes the full text.</p>
      </Help>
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">{title}</h3>
      {!blocked && text && <div className="flex flex-wrap gap-2">
        {instructions && <button type="button" className={button} aria-label="Copy Rules only"
          onClick={() => void copyText(instructions, 'rules')}>
          {copy === 'rules' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
          <span aria-live="polite">{copy === 'rules' ? 'Rules copied' : 'Copy Rules only'}</span>
        </button>}
        <button type="button" className={button} onClick={() => void copyText(text)} aria-label={action}>
          {copy === 'copied' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
          <span aria-live="polite">{copy === 'copied' ? 'Copied' : action}</span>
        </button>
      </div>}
    </div>
    {task && !blocked && <div className="flex items-center gap-1">
      <p className={note}>The full preview includes parent briefs. Automatic history starts with this task only.</p>
      <Help name="How agents load context">
        <p><strong>Rules</strong> follow this branch from root to task. Each child can add and revise its own instructions. Automatic delivery has a separate setting.</p>
        <p><strong>L1</strong> loads the task description, recent edits and same-task sessions at startup. It refreshes after changes or compaction.</p>
        <p><strong>L2</strong> lists the parent, immediate siblings and approved shortcuts on demand.</p>
        <p><strong>L3</strong> lists the same root and shared projects on demand.</p>
        <p>A task ID opens permitted history across your account. Reading it keeps this task’s Rules in effect.</p>
      </Help>
    </div>}
    {copy === 'failed' && <p role="alert" className={note}>Clipboard access failed. {changed ? 'Open the full view to select the complete text.' : 'Select the prompt text below to copy it.'}</p>}
    {changed && <p className={note}>Compared with No changed files. Copy actions include all matching Rules.</p>}
    {parts.length && text ? <>
      <p className={note}>Hover, focus or tap a section label to inspect its source.{!blocked && !changed && ' Copy includes only the original text.'}</p>
      <pre key={title} aria-label={title} tabIndex={0}
        className={'max-h-[65vh] overflow-auto whitespace-pre-wrap rounded-lg p-1 font-mono text-sm leading-6 [overflow-wrap:anywhere]' + focus}>
        {parts.map((part, i) => <Fragment key={i}>
          {i > 0 && <span aria-hidden className="block h-2 overflow-hidden text-[0px] leading-none">{'\n\n'}</span>}
          <Section part={part} alternate={i % 2 === 1} />
        </Fragment>)}
      </pre>
    </> : <p className={note}>{changed ? 'These paths add no instructions.' : 'No active instructions match this selection.'}</p>}
  </section>;
}
