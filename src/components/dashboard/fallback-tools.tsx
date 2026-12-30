'use client';

import { useEffect, useState } from 'react';
import { ContextHelp } from '@/components/context-help';
import { useCopyFeedback } from '@/components/use-copy-feedback';
import { ChevronRight, Download, FileJson, Clipboard, Lock, ShieldAlert, Shield } from 'lucide-react';
import { Message } from './types';
import { ModePicker } from './mode-picker';
import { buildIngestExport, buildCompactExport, redactSecrets, ExportCompaction } from '@/lib/ingest-export';
import { buildFallbackInstruction } from '@/lib/agent-schema';
import { messagesToTranscript, TRANSCRIPT_VERSION } from '@/lib/agent-markdown';
import { displayMode, RecordingMode } from '@/lib/agent-protocol';
import { CompactionError } from './compaction-list';

interface FallbackToolsProps {
  sessionId: string;
  sessionTitle: string;
  mode: RecordingMode;
  messages: Message[];
  compactions?: ExportCompaction[];
  retryCompactions?: () => void;
  /** Creates a token and shows the MCP/tool instruction (includes the token). */
  onCopyMcpPrompt: () => void;
}

function download(filename: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Canonical `<PCP_TRANSCRIPT>` markdown export. Round-trippable: pasting this
 * into another session's Import box (or POSTing it to ingest) reproduces the
 * messages, so this is the human-readable cross-device sync artifact.
 */
function toTranscript(messages: Message[], title: string, mode: 'wild' | 'strict'): string {
  const exported = mode === 'wild'
    ? messages.map((m) => ({ ...m, content: redactSecrets(m.content).text }))
    : messages;
  // Escape double quotes so the title attribute stays well-formed.
  const heading = mode === 'wild' ? redactSecrets(title).text : title;
  const titleAttr = heading.replace(/"/g, '&quot;');
  return [
    `# ${heading}`,
    '',
    `<PCP_TRANSCRIPT v=${TRANSCRIPT_VERSION} mode=${mode} title="${titleAttr}">`,
    messagesToTranscript(exported),
    '</PCP_TRANSCRIPT>',
    '',
  ].join('\n');
}

/**
 * Admin Import / Export panel. Exports recorded messages/compactions as PCP
 * fallback JSON (wild redacts secrets, strict reproduces stored text exactly)
 * and copies the wild/strict/MCP agent prompts. Collapsed by default.
 */
export function FallbackTools({ sessionId, sessionTitle, mode, messages, compactions, retryCompactions, onCopyMcpPrompt }: FallbackToolsProps) {
  const [open, setOpen] = useState(false);
  const [exportMode, setExportMode] = useState<'wild' | 'strict'>(mode === 'wild' ? 'wild' : 'strict');
  const badge = displayMode(mode);
  const { copied, copy, failed } = useCopyFeedback();

  useEffect(() => { setExportMode(mode === 'wild' ? 'wild' : 'strict'); }, [mode, sessionId]);

  const appUrl = typeof window !== 'undefined' ? window.location.origin : '';
  const options = { sessionId, mode: exportMode, suggestedTitle: sessionTitle };
  const ingestJson = () => JSON.stringify(buildIngestExport(messages, options), null, 2);
  const compactJson = (summary: ExportCompaction) => JSON.stringify(buildCompactExport(summary, options), null, 2);
  const latest = compactions?.[0];

  const btn = 'inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800';

  return (
    <section className="mt-5 rounded-md border border-slate-200 dark:border-slate-800">
      <button className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm font-medium text-slate-700 dark:text-slate-200" onClick={() => setOpen((o) => !o)} type="button" aria-expanded={open}>
        <ChevronRight size={15} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
        <FileJson size={16} className="text-sky-600 dark:text-sky-300" />
        Agent prompts and fallback formats
        <span className={`ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${badge === 'locked'
          ? 'bg-slate-100 dark:bg-slate-800'
          : badge === 'strict' ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
            : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'}`}>
          {badge === 'locked' ? <Lock size={12} /> : badge === 'strict' ? <ShieldAlert size={12} /> : <Shield size={12} />}
          <span className="capitalize">{badge}</span>
        </span>
      </button>

      {open && (
        <div className="space-y-4 border-t border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500 dark:text-slate-400">Export as</span>
            <ModePicker options={['wild', 'strict']} value={exportMode} choose={setExportMode} />
            {exportMode === 'strict' && <span role="status" className="text-amber-700 dark:text-amber-400">May include stored credentials.</span>}
          </div>

          <div>
            {failed && <p role="alert" className="mb-2 text-xs text-amber-700 dark:text-amber-300">Clipboard access failed. Check your browser permissions and try again.</p>}
            {retryCompactions && <CompactionError retry={retryCompactions} />}
            <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Export ({messages.length} messages{compactions && `, ${compactions.length} compactions`})
            </p>
            <div className="flex flex-wrap gap-2">
              <button className={btn} onClick={() => copy(toTranscript(messages, sessionTitle, exportMode), 'transcript')} type="button" title="Human-readable markdown transcript; paste into another session's Import box to sync"><Clipboard size={13} /> {copied === 'transcript' ? 'Copied' : 'Copy transcript (.md)'}</button>
              <button className={btn} onClick={() => download(`pcp-session-${sessionId}.md`, toTranscript(messages, sessionTitle, exportMode), 'text/markdown')} type="button"><Download size={13} /> Download .md</button>
              <button className={btn} onClick={() => copy(`<PCP_INGEST>\n${ingestJson()}\n</PCP_INGEST>`, 'ingest')} type="button"><Clipboard size={13} /> {copied === 'ingest' ? 'Copied' : 'Copy PCP_INGEST'}</button>
              <button className={btn} onClick={() => download(`pcp-ingest-${sessionId}.json`, ingestJson(), 'application/json')} type="button"><Download size={13} /> Download .json</button>
              {latest && <>
                <button className={btn} onClick={() => copy(`<PCP_COMPACT>\n${compactJson(latest)}\n</PCP_COMPACT>`, 'compact')} type="button"><Clipboard size={13} /> {copied === 'compact' ? 'Copied' : 'Copy PCP_COMPACT'}</button>
                <button className={btn} onClick={() => download(`pcp-compact-${sessionId}.json`, compactJson(latest), 'application/json')} type="button"><Download size={13} /> Download compact .json</button>
              </>}
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center gap-1">
              <span className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">Agent prompts</span>
              <ContextHelp label="Agent prompts" help="Wild asks the agent to redact secrets. Strict asks for exact text. Paste the returned Markdown transcript above. Choose MCP/tool only if the agent has a PCP tool that can upload directly." />
            </div>
            <div className="flex flex-wrap gap-2">
              <button className={btn} onClick={() => copy(buildFallbackInstruction('wild', appUrl), 'wild')} type="button"><Clipboard size={13} /> {copied === 'wild' ? 'Copied' : 'Copy prompt: Wild'}</button>
              <button className={btn} onClick={() => copy(buildFallbackInstruction('strict', appUrl), 'strict')} type="button"><Clipboard size={13} /> {copied === 'strict' ? 'Copied' : 'Copy prompt: Strict'}</button>
              <button className={btn} onClick={onCopyMcpPrompt} type="button"><Clipboard size={13} /> Copy prompt: MCP/tool</button>
            </div>
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">Strict may include secrets. MCP/tool creates a private upload token.</p>
          </div>
        </div>
      )}
    </section>
  );
}
