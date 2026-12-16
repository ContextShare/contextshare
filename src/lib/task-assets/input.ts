import { assetLimits, validAssetName } from './contract';

export class AssetError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

function invalid(): never {
  throw new AssetError(400, 'INVALID_ASSET', 'Check the filename, text and version.');
}

function tooLarge(): never {
  throw new AssetError(413, 'FILE_TOO_LARGE', 'Use at most 64 KiB of UTF-8 text.');
}

export function unavailable(): never {
  throw new AssetError(503, 'STORAGE_UNAVAILABLE', 'The stored file or its directory is unavailable.');
}

export function quota(): never {
  throw new AssetError(507, 'TASK_QUOTA', 'This task has reached its private storage limit.');
}

export function validateId(value: string, uuid = false) {
  const allowed = uuid ? /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i : /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,255}$/;
  if (!allowed.test(value)) invalid();
}

export function filters(query: URLSearchParams, ...allowed: string[]) {
  for (const key of query.keys()) {
    if (!allowed.includes(key) || query.getAll(key).length !== 1) invalid();
  }
  const page = query.get('page') ?? query.get('attachment_page') ?? '1';
  const q = query.get('q') ?? '';
  if (!/^[1-9]\d{0,8}$/.test(page) || q.length > 160 || /[\x00-\x1f\x7f]/.test(q) ||
      (query.has('download') && query.get('download') !== '1')) invalid();
  return {page: Number(page), q: q.trim(), download: query.has('download')};
}

// Even fully escaped JSON fits in this buffer. Never buffer an arbitrary stream.
const maxBody = 6 * assetLimits.bytes + 1024;
async function readBody(request: Request) {
  const type = request.headers.get('content-type');
  if (!type || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(type) ||
      request.headers.has('content-encoding') || !request.body) invalid();
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBody)) tooLarge();
  const reader = request.body.getReader();
  const buf = new Uint8Array(maxBody);
  let used = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (used + part.value.byteLength > maxBody) {
        void reader.cancel().catch(() => {});
        tooLarge();
      }
      buf.set(part.value, used);
      used += part.value.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(buf.subarray(0, used)));
  } catch (error) {
    if (error instanceof AssetError) throw error;
    invalid();
  } finally {
    reader.releaseLock();
  }
}

export type Change = {content: string} & ({name: string} | {version: number});

export async function change(request: Request): Promise<Change> {
  const item = await readBody(request);
  if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== 2 ||
      typeof item.content !== 'string' || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]/u.test(item.content)) invalid();
  if (Buffer.byteLength(item.content) > assetLimits.bytes) tooLarge();
  if (request.method === 'POST' && validAssetName(item.name)) return {name: item.name, content: item.content};
  if (request.method === 'PATCH' && Number.isSafeInteger(item.version) &&
      item.version > 0 && item.version <= assetLimits.changes) return {version: item.version, content: item.content};
  invalid();
}
