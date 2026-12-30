'use client';

import { textDigest } from '@/lib/browser-digest';
import { matchesPin, previewLink, previewSource, type PreviewSource } from '@/lib/artifact-preview';
import { usePersonalRead } from './account-snapshot';

// Fetch only this revision. Never list the folder or fall back to its latest version.
export function usePinnedArtifact(source: PreviewSource, enabled = true) {
  const key = previewLink(source);
  const {data: doc, failed, refresh} = usePersonalRead(enabled ? key : null, 30_000, async signal => {
    const target = previewSource(new URLSearchParams(key.split('?')[1]));
    if (!target) throw new Error();
    const response = await fetch(previewLink(target, true), {
      cache: 'no-store', redirect: 'error', credentials: 'same-origin', referrerPolicy: 'no-referrer', signal,
    });
    if (!response.ok) throw new Error();
    const data: unknown = await response.json();
    if (!matchesPin(data, target.pin)) throw new Error();
    // The server verifies every read. Recheck in browsers that support Web Crypto.
    if (window.crypto.subtle && await textDigest(data.content) !== target.pin.sha256) throw new Error();
    return data;
  });
  const error = failed ? 'Preview unavailable. Artifacts could not verify this revision or your access to it.' : undefined;
  return {doc, error, reload: refresh};
}
