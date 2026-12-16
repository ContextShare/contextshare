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

function decoder(visit) {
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

// Read a fixed extent so a busy writer cannot indefinitely extend this poll.
// Keep incomplete records out of sync and retry from the next complete file.
export async function scan(file, visit, expectedBytes) {
  const input = await open(file, 'r');
  try {
    const before = await input.stat();
    if (!before.isFile()) throw Error('TRANSCRIPT_OUTSIDE_CODEX');
    if (expectedBytes !== undefined && before.size !== expectedBytes) return;
    const hash = createHash('sha256'), rows = visit && decoder(visit);
    let offset = 0;
    while (offset < before.size) {
      const chunk = Buffer.allocUnsafe(Math.min(before.size - offset, 256 * 1024));
      const { bytesRead } = await input.read(chunk, 0, chunk.length, offset);
      if (!bytesRead) throw Error('SOURCE_CHANGED');
      const data = chunk.subarray(0, bytesRead);
      hash.update(data);
      rows?.write(data);
      offset += bytesRead;
    }
    rows?.finish();
    if (!sameFile(before, await input.stat()) || !sameFile(before, await stat(file))) throw Error('SOURCE_CHANGED');
    return { fingerprint: hash.digest('hex'), bytes: offset };
  } finally {
    await input.close();
  }
}

export async function matchesSource(cfg, hook, proof) {
  if (!proof?.fingerprint) return false;
  const file = await source(cfg, hook);
  const current = await scan(file, undefined, proof.bytes);
  return current?.fingerprint === proof.fingerprint;
}
