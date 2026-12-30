import type { Message } from './types';
import { formatDate } from './format';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// The review cursor and Stats use append order. Build a separate view only
// when a later import supplied evidence for a gap in the transcript.
export function transcriptOrder(messages: Message[]) {
  if (!messages.some(m=>m.provider==='chatgpt' && m.sourceJson)) return messages;
  const before = new Map<number,Message[]>();
  const stack: Message[] = [];
  for (const message of messages) {
    const {provider,ordinal,sourceJson} = message;
    let group: Message[] | undefined;
    if (provider==='chatgpt') {
      const target = record(sourceJson).chatgpt_before_ordinal;
      if (typeof target==='number' && Number.isSafeInteger(target) && target>0 && target<ordinal) {
        group = before.get(target);
      }
      before.set(ordinal,[]);
    }
    (group ?? stack).push(message);
  }
  if (stack.length===messages.length) return messages;
  // Walk newest to oldest so even deeply chained prepends need no recursion.
  const result: Message[] = [];
  while (stack.length) {
    const message = stack.pop()!;
    result.push(message);
    for (const earlier of before.get(message.ordinal) ?? []) stack.push(earlier);
  }
  return result.reverse();
}

function toolName(value: unknown) {
  return typeof value === 'string' && /^[a-zA-Z0-9_.:+ /-]{1,100}$/.test(value) ? value : null;
}

function measure(value: unknown, limit: number, unit: string) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= limit
    ? value.toLocaleString() + ' ' + unit : null;
}

function reportedTime(value: string | null | undefined) {
  return value && Number.isFinite(Date.parse(value)) ? value : null;
}

// Imported text and tool labels are transcript data. Render just the
// supplied fields, with optional measurements behind the Stats preference.
export function ChatGPTMessageInfo({message,stats}: {message:Message; stats:boolean}) {
  const meta = record(message.metadataJson);
  const fromProvider = reportedTime(message.providerTimestamp ?? message.provider_timestamp);
  const at = fromProvider ?? reportedTime(message.observedAt ?? message.observed_at);
  const model = message.BaseModel || message.base_model;
  const tool = message.role === 'tool' && toolName(meta.tool_name);
  const usage = record(meta.usage);
  const metrics = stats ? [
    measure(meta.duration_ms,2_678_400_000,'ms'),
    ...['input','output','cached','reasoning','total'].map(key =>
      measure(usage[key + '_tokens'],2_147_483_647,key + ' tokens')),
  ].filter(Boolean) : [];
  // Never render raw arguments, tool results, call IDs or parent IDs here.
  const calls = Array.isArray(meta.tool_calls) ? meta.tool_calls.slice(0,64).flatMap(value => {
    const call = record(value), name = toolName(call.name);
    if (!name) return [];
    const state = typeof call.state === 'string' && ['running','complete','failed','cancelled'].includes(call.state)
      ? call.state : null;
    return [[name,state,stats && measure(call.duration_ms,2_678_400_000,'ms')].filter(Boolean).join(' · ')];
  }) : [];
  const source = [tool,model].filter(Boolean).join(' · ');
  return <div className={`mt-2 space-y-1 text-xs ${message.role==='user' ? 'text-sky-50' : 'text-slate-500 dark:text-slate-400'}`}>
    <p>{source}{source && at && ' · '}{at && <time dateTime={at}>
      {!fromProvider && 'Imported '}{formatDate(at)}
    </time>}</p>
    {metrics.length > 0 && <p>{metrics.join(' · ')}</p>}
    {calls.length === 1 && <p>Tool call · {calls[0]}</p>}
    {calls.length > 1 && <details>
      <summary className="cursor-pointer">{calls.length} tool calls</summary>
      <ol className="ml-5 list-decimal">{calls.map((call,i) => <li key={i}>{call}</li>)}</ol>
    </details>}
  </div>;
}
