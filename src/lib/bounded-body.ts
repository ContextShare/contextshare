/** Read authenticated media requests without buffering an unbounded body. */
export async function boundedText(request: Request, limit = 12 * 1024 * 1024, options?: {strictUtf8:boolean}) {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) { await reader.cancel(); throw new Error('BODY_TOO_LARGE'); }
      chunks.push(value);
    }
    const bytes = Buffer.concat(chunks);
    // For content pinned by digest, a replacement character would change
    // the submitted bytes. Preserve the old decoding for other callers.
    return options?.strictUtf8 ? new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes) : bytes.toString('utf8');
  } finally { reader.releaseLock(); }
}

/** For routes that treat unreadable, oversized and malformed JSON as invalid input. */
export function boundedJson(request: Request, limit: number): Promise<unknown> {
  return boundedText(request, limit).then(JSON.parse).catch(() => null);
}
