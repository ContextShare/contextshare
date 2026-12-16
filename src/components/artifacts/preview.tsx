import { useEffect, useState } from 'react';
import { Download, ExternalLink, X } from 'lucide-react';
import Link from 'next/link';
import type { AttachmentFile } from '@/lib/artifacts';
import { uiAuthHeaders } from '@/lib/client-auth';
import { bytes, button, primary, panel, subtle } from './display';

type Source = {url: string; type: string};
const images = new Set(['image/webp', 'image/jpeg', 'image/png', 'image/gif']);
const audio = new Set(['audio/wav', 'audio/mpeg', 'audio/ogg']);
const video = new Set(['video/mp4', 'video/webm']);

function Content({source, file}: {source: Source; file: AttachmentFile}) {
  if (images.has(source.type)) return <img src={source.url} className="mx-auto max-h-64 max-w-full rounded" alt={file.name} />;
  if (audio.has(source.type)) return <audio src={source.url} aria-label={file.name} controls className="w-full" />;
  if (video.has(source.type)) return <video src={source.url} aria-label={file.name} controls className="max-h-64 w-full" />;
  return <div className="p-3 text-sm">Preview unavailable for this file type.</div>;
}

export function Preview({ file, close }: { file: AttachmentFile; close: () => void }) {
  const [source, setSource] = useState<Source | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    let active = true;
    const timeout = window.setTimeout(() => controller.abort(), 30000);
    async function load() {
      const response = await fetch('/api/v1/attachments/' + encodeURIComponent(file.id) + '/content', {
        headers: uiAuthHeaders(), cache: 'no-store', redirect: 'error', signal: controller.signal,
      });
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (blob.size !== file.size) throw new Error();
      if (active) {
        url = URL.createObjectURL(blob);
        setSource({url, type: blob.type.toLowerCase().split(';')[0]});
      }
    }
    void load().catch(() => { if (active) setFailed(true); }).finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timeout);
      if (url) URL.revokeObjectURL(url);
    };
  }, [attempt, file.id, file.size]);

  return <section aria-label="File details" className={panel + ' space-y-4 p-4 text-sm'}>
    <header className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <h2 className="break-all font-semibold">{file.name}</h2>
        <p className={'mt-1 break-all text-xs ' + subtle}>{file.mime} · {bytes(file.size)} · Read-only</p>
      </div>
      <button type="button" aria-label="Close file details" className={button} onClick={close}><X size={15} aria-hidden /></button>
    </header>
    <div className="grid min-h-24 place-items-center rounded-lg bg-slate-100 p-2 dark:bg-slate-950">
      {source ? <Content source={source} file={file} /> : failed ? <div role="alert">
        <p>Unable to load this attachment.</p>
        <button type="button" className="underline" onClick={() => {setFailed(false); setAttempt(n => n+1);}}>Retry download</button>
      </div> : <span role="status">Loading file…</span>}
    </div>
    <div className="flex flex-wrap gap-2">
      {source && <a href={source.url} download={file.name} className={primary}><Download size={15} aria-hidden />Download</a>}
      <Link prefetch={false} href={'/dashboard?session=' + encodeURIComponent(file.session_id)} className={button}>
        <ExternalLink size={15} aria-hidden />Open session
      </Link>
    </div>
    <dl className="grid gap-3 break-words">
      <div><dt className={subtle}>Session</dt><dd>{file.session_title} · Message {file.ordinal}</dd></div>
      <div><dt className={subtle}>Added</dt><dd>{new Date(file.created_at).toLocaleString()}</dd></div>
      <div><dt className={subtle}>Stored path (SHA-256)</dt>
        <dd className="mt-1 break-all font-mono text-xs">{file.sha256.slice(0,2)}/{file.sha256}</dd></div>
    </dl>
  </section>;
}
