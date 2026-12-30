'use client';

import { useCopyFeedback } from '@/components/use-copy-feedback';
import { Check, Clipboard } from 'lucide-react';
import { Modal } from '@/components/modal';

interface TokenDisplayProps {
  content: string;
  current: () => boolean;
  onClose: () => void;
}

/** Modal overlay showing the generated token + instruction block for copying. */
export function TokenDisplay({ content, current, onClose }: TokenDisplayProps) {
  const { copied, copy } = useCopyFeedback();

  const copyButton = (
    <button
      className={`inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm transition-colors ${
        copied
          ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
          : 'border-amber-200 bg-white text-amber-900 hover:bg-amber-100 dark:border-amber-900/60 dark:bg-slate-950 dark:text-amber-200'
      }`}
      onClick={() => { if (current()) void copy(content); }}
      type="button"
      data-autofocus
    >
      {copied ? <><Check size={15} /> Copied</> : <><Clipboard size={15} /> Copy</>}
    </button>
  );

  return (
    <Modal
      title="Private MCP prompt. It will not be shown again."
      onClose={onClose}
      actions={copyButton}
      widthClass="max-w-2xl"
      panelClass="border-amber-200 dark:border-amber-900/60"
      headerClass="border-amber-200 bg-amber-50 dark:border-amber-900/60 dark:bg-amber-950/40"
    >
      <p role="status" className="px-4 pt-4 text-sm">The browser blocked the first copy. Use Copy or select the prompt and copy it manually.</p>
      <pre className="select-all whitespace-pre-wrap break-words bg-white p-4 text-xs text-slate-800 dark:bg-slate-950 dark:text-slate-200">{content}</pre>
    </Modal>
  );
}
