'use client';

import { useEffect, useMemo, useReducer, useState } from 'react';
import { browserSession, uiAuthHeaders } from '@/lib/client-auth';
import { playbackKind } from '@/lib/media-types';

const images = new Set(['image/webp', 'image/jpeg', 'image/png', 'image/gif']);
type Source = {url: string; type: string};

export async function loadAttachment(id: string, size: number, signal: AbortSignal, current: () => boolean) {
  if (signal.aborted || !current()) throw Error();
  const response = await fetch('/api/v1/attachments/' + encodeURIComponent(id) + '/content', {
    headers: uiAuthHeaders(), signal, cache: 'no-store', redirect: 'error',
  });
  if (!response.ok) throw Error();
  const blob = await response.blob();
  if (blob.size !== size || signal.aborted || !current()) throw Error();
  const url = URL.createObjectURL(blob);
  signal.addEventListener('abort', () => URL.revokeObjectURL(url), {once: true});
  return {url, type: blob.type.toLowerCase().split(';')[0].trim()};
}

export function useAttachmentSource(id: string, size: number, current?: () => boolean) {
  const [reader] = useState(browserSession);
  const [attempt, retry] = useReducer((n: number) => n + 1, 0);
  // The explorer also binds a selection to its visible listing. Playing a
  // message in the dashboard should survive a tab switch or transcript refresh.
  const scope = useMemo(() => ({id, size, attempt, valid: () =>
    !!reader?.current() && (!current || (!document.hidden && current()))}), [id, size, attempt, reader, current]);
  const [result, setResult] = useState<{scope: typeof scope; source?: Source}>();
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 30_000);
    let active = true;
    void loadAttachment(scope.id, scope.size, controller.signal, scope.valid)
      .then(source => { if (active) setResult({scope, source}); })
      .catch(() => { if (active) setResult({scope}); })
      .finally(() => window.clearTimeout(timer));
    return () => { active = false; window.clearTimeout(timer); controller.abort(); };
  }, [scope]);
  const settled = result?.scope === scope ? result : undefined;
  const source = settled && scope.valid() ? settled.source : undefined;
  return {source, failed: !!settled && !source, retry};
}

export function AttachmentMedia({source, name, inline}: {source: Source; name: string; inline?: boolean}) {
  const kind = playbackKind(source.type);
  if (kind === 'audio') {
    const audio = <audio controls preload="metadata" src={source.url} aria-label={name} className={inline ? 'max-w-full' : 'w-full'} />;
    return inline ? <div className="min-w-0"><p className="text-xs">Voice message</p>{audio}</div> : audio;
  }
  if (kind === 'video') return <video controls preload="metadata" src={source.url} aria-label={name}
    className={inline ? 'max-h-64 max-w-full rounded-lg' : 'max-h-64 w-full'} />;
  if (!images.has(source.type)) return <p className="p-3 text-sm">Preview unavailable for this file type.</p>;
  const image = <img src={source.url} alt={name} loading="lazy" className="mx-auto max-h-64 max-w-full rounded-lg" />;
  return inline ? <a href={source.url} target="_blank" rel="noreferrer" title={name}>{image}</a> : image;
}
