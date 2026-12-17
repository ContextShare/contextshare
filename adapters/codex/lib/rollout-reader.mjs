import { createHash } from 'node:crypto';
import { open, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative } from 'node:path';

const maxRecordBytes = 16 * 1024 * 1024;

// A long session may contain gigabytes of tool output. Tracking and presence
// validate the path independently of the parser's per-record memory limit.
export async function source(cfg, hook) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(hook.session_id || '')) throw Error('INVALID_SESSION_ID');
  const root = await realpath(join(cfg.codexHome, 'sessions'));
  const file = await realpath(hook.transcript_path), rel = relative(root, file);
  if (rel.startsWith('..') || isAbsolute(rel) || !basename(file).endsWith(`-${hook.session_id}.jsonl`) ||
      !(await stat(file)).isFile()) throw Error('TRANSCRIPT_OUTSIDE_CODEX');
  return file;
}

function decoder(visit, signal) {
  let sequence = 0, length = 0, pending = [];
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  function part(bytes, end) {
    length += bytes.length;
    if (length > maxRecordBytes) throw Error('TRANSCRIPT_RECORD_TOO_LARGE');
    if (!end) {
      if (bytes.length) pending.push(bytes);
      return;
    }
    const row = pending.length ? Buffer.concat([...pending, bytes], length) : bytes;
    length = 0;
    pending = [];
    let record;
    try {
      const text = utf8.decode(row);
      if (!text.trim()) return;
      record = JSON.parse(text);
    } catch {
      // JSON.parse errors can include unredacted line excerpts.
      throw new SyntaxError('TRANSCRIPT_INVALID_JSON');
    }
    visit(record, sequence++);
    signal?.throwIfAborted();
  }
  return {
    write(bytes) {
      let start = 0, end;
      while ((end = bytes.indexOf(10, start)) >= 0) {
        part(bytes.subarray(start, end), true);
        start = end + 1;
      }
      part(bytes.subarray(start), false);
    },
    finish() { if (length) part(Buffer.alloc(0), true); },
  };
}

export function visitText(text, visit) {
  const rows = decoder(visit);
  rows.write(Buffer.from(text));
  rows.finish();
}

function sameFile(before, after) {
  return before.dev === after.dev && before.ino === after.ino && before.size === after.size &&
    before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
}

// Only a local observation of growth is retryable. A server error with the
// same code, a replaced file or an incomplete read must not enter this path.
export class RolloutGrew extends Error {
  #prefix;
  constructor({ file, identity, bytes, fingerprint }) {
    super('SOURCE_CHANGED');
    this.#prefix = { file, identity, bytes, fingerprint };
  }
  get prefix() { return this.#prefix; }
}

const identityOf = info => [info.dev, info.ino].join('/');

// Only a timed hook supplies a live signal. Untimed watchers and saved
// configuration do not set a limit on a scan.
export const hookSignal = cfg => cfg.hookDeadline instanceof AbortSignal ? cfg.hookDeadline : undefined;

// Read a fixed extent so a busy writer cannot indefinitely extend this poll.
// Keep incomplete records out of sync and retry from the next complete file.
export async function scan(file, visit, expectedBytes, { prefix, verify, signal } = {}) {
  signal?.throwIfAborted();
  const input = await open(file, 'r');
  try {
    const before = await input.stat();
    signal?.throwIfAborted();
    if (!before.isFile()) throw Error('TRANSCRIPT_OUTSIDE_CODEX');
    const identity = identityOf(before);
    const prior = prefix || verify;
    if (prior && (prior.file !== file || prior.identity !== identity)) throw Error('TRANSCRIPT_IDENTITY_MISMATCH');
    if (verify && before.size > verify.bytes) throw new RolloutGrew(verify);
    if (prefix && before.size <= prefix.bytes) throw Error('TRANSCRIPT_PREFIX_MISMATCH');
    if (expectedBytes !== undefined && before.size !== expectedBytes) return;
    const hash = createHash('sha256'), rows = visit && decoder(visit, signal);
    let offset = 0;
    while (offset < before.size) {
      // Validate the exact old bytes in the same pass that parses the retry.
      const end = prefix && offset < prefix.bytes ? prefix.bytes : before.size;
      const chunk = Buffer.allocUnsafe(Math.min(end - offset, 256 * 1024));
      const { bytesRead } = await input.read(chunk, 0, chunk.length, offset);
      signal?.throwIfAborted();
      if (!bytesRead) throw Error('SOURCE_CHANGED');
      const data = chunk.subarray(0, bytesRead);
      hash.update(data);
      if (prefix && offset + bytesRead === prefix.bytes && hash.copy().digest('hex') !== prefix.fingerprint) {
        throw Error('TRANSCRIPT_PREFIX_MISMATCH');
      }
      rows?.write(data);
      offset += bytesRead;
    }
    // A partial final line may already have been completed by the writer.
    // Suppress its syntax error only when we can observe concurrent growth.
    let incomplete;
    try { rows?.finish(); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      incomplete = error;
    }
    const proof = { fingerprint: hash.digest('hex'), bytes: offset, identity };
    const handle = await input.stat(), path = await stat(file);
    signal?.throwIfAborted();
    if (!sameFile(before, handle) || !sameFile(before, path)) {
      if (identityOf(handle) === identity && identityOf(path) === identity && path.size > before.size &&
          (!verify || proof.fingerprint === verify.fingerprint)) throw new RolloutGrew({ ...proof, file });
      throw Error('SOURCE_CHANGED');
    }
    if (incomplete) throw incomplete;
    return proof;
  } finally {
    await input.close();
  }
}

export async function matchesSource(cfg, hook, proof, verify) {
  if (!proof?.fingerprint) return false;
  const signal = hookSignal(cfg);
  signal?.throwIfAborted();
  const file = await source(cfg, hook);
  const current = await scan(file, undefined, proof.bytes, { verify, signal });
  signal?.throwIfAborted();
  return current?.fingerprint === proof.fingerprint;
}
