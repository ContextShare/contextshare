import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { button, codeBlock, note } from './styles';

export function FullPrompt({ text, task, blocked = false }: {text: string; task: boolean; blocked?: boolean}) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  async function copyText() {
    try {
      await navigator.clipboard.writeText(text);
      setCopy('copied');
    } catch { setCopy('failed'); }
  }
  const title = blocked ? 'Task text without project rules' : task ? 'Full PCP task prompt' : 'Resolved project rules';
  const action = task ? 'Copy prompt' : 'Copy project rules';
  return <section aria-label={title} className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">{title}</h3>
      {!blocked && text && <button type="button" className={button} onClick={copyText} aria-label={action}>
        {copy === 'copied' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
        <span aria-live="polite">{copy === 'copied' ? 'Copied' : action}</span>
      </button>}
    </div>
    {copy === 'failed' && <p role="alert" className={note}>Clipboard access failed. Select the prompt text below to copy it.</p>}
    {text ? <pre aria-label={title} tabIndex={0} className={codeBlock}>{text}</pre>
      : <p className={note}>No active instructions match this selection.</p>}
  </section>;
}
