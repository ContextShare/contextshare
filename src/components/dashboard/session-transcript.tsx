'use client';

import { memo, useMemo, useState } from 'react';
import { useTranscriptTools } from '@features/stats/transcript';
import type { Report } from '@features/stats/review';
import type { Message } from './types';
import { transcriptOrder } from './chatgpt-message';
import { CompactionList } from './compaction-list';
import { MessageList } from './message-list';

export type TranscriptOptions<T> = {
  sessionId: string;
  enabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  messages: Message[];
  report: T | null;
  revision: number;
  progress: number;
  busy: boolean;
  error: string;
  refresh: () => void;
};

export type TranscriptTools = {
  action?: (message: Message) => React.ReactNode;
  spotlight?: { messageId: string; detail: React.ReactNode; attributes?: Record<`data-${string}`, boolean> };
  panel?: React.ReactNode;
};

type Props = TranscriptOptions<Report> & { refreshKey: number; onChanged: () => void };

export const SessionTranscript = memo(function SessionTranscript(props: Props) {
  const { sessionId, messages, busy, error, refresh, refreshKey, onChanged } = props;
  const [compactions, setCompactions] = useState(0);
  const { action, spotlight, panel } = useTranscriptTools(props);
  const displayMessages = useMemo(()=>transcriptOrder(messages),[messages]);

  return <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div className="min-h-0 flex-1 overflow-hidden px-3 pt-2 sm:px-5 sm:pt-3">
      {error ? <div role="alert" className="text-sm text-amber-800 dark:text-amber-300">
        {error} <button type="button" className="underline" onClick={refresh}>Refresh messages</button>
      </div> : <MessageList sessionId={sessionId} messages={displayMessages} onChanged={onChanged}
        hasCompactions={compactions > 0} busyReview={busy} statsEnabled={props.enabled} spotlight={spotlight} action={action}>
        <CompactionList key={refreshKey} sessionId={sessionId} onLoaded={setCompactions} />
      </MessageList>}
    </div>
    {panel}
  </div>;
});
