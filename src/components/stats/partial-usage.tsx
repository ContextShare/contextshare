import type { PartialUsage } from '@/lib/stats-overview';
import { count } from './display';

const descriptions: Record<keyof PartialUsage, string> = {
  missing_total: 'without a reported or calculable total',
  total_without_pair: 'with a total and an incomplete input/output breakdown',
  input_without_output: 'with input and no output count',
  output_without_input: 'with output and no input count',
  cached_without_input: 'with cached tokens and no input count',
  reasoning_without_output: 'with reasoning tokens and no output count',
};

export function PartialTokenCoverage({ partial }: { partial: PartialUsage }) {
  const gaps = (Object.keys(descriptions) as Array<keyof PartialUsage>).filter(key => partial[key] > 0);
  if (!gaps.length) return null;
  return <div role="note" aria-label="Partial token coverage"
    className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-950 dark:bg-amber-950/50 dark:text-amber-100">
    <p className="font-semibold">Partial token coverage</p>
    <p>Each count uses only the events that reported it. One event can have several gaps.</p>
    <ul className="list-disc pl-4 tabular-nums">
      {gaps.map(key => <li key={key}>{count(partial[key])} {partial[key] === 1 ? 'event' : 'events'} {descriptions[key]}</li>)}
    </ul>
  </div>;
}
