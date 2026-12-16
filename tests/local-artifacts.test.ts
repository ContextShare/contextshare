import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canChooseDirectory, canChooseFile, chooseDirectory, chooseFile, fromFile, listDirectory, readLocalText, textLimit,
  type LocalDirectory, type LocalEntry, type LocalFile,
} from '../src/lib/local-artifacts';

// In-memory fixtures work even on Node versions without a global File.
function fixture(content: string | Uint8Array, name = 'example.txt'): File {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  return Object.assign(new Blob([new Uint8Array(bytes).buffer], { type: 'application/octet-stream' }),
    { name, lastModified: 1234, webkitRelativePath: '' });
}
function folder(name: string, entries: LocalEntry[] = []): LocalDirectory {
  return { kind: 'directory', name, values: async function* () { yield* entries; } };
}
const privatePath = 'private/local/path.txt';

afterEach(() => { vi.unstubAllGlobals(); });

describe('local artifact selection', () => {
  it('stays unavailable on the server and outside a secure browser context', async () => {
    expect(canChooseDirectory()).toBe(false);
    expect(canChooseFile()).toBe(false);
    await expect(chooseFile()).rejects.toThrow(/unavailable/);
    await expect(chooseDirectory()).rejects.toThrow(/unavailable/);
    const picker = vi.fn();
    vi.stubGlobal('window', { isSecureContext: false, showOpenFilePicker: picker, showDirectoryPicker: picker });
    expect(canChooseDirectory()).toBe(false);
    expect(canChooseFile()).toBe(false);
    await expect(chooseFile()).rejects.toThrow(/unavailable/);
    expect(picker).not.toHaveBeenCalled();
  });

  it('detects each picker independently without invoking it and requests read access only', async () => {
    const root = folder('root');
    const file = { kind: 'file', name: 'data.txt', getFile: vi.fn(), requestPermission: vi.fn() };
    const showDirectoryPicker = vi.fn(async () => root);
    const showOpenFilePicker = vi.fn(async () => [file]);
    vi.stubGlobal('window', { isSecureContext: true, showDirectoryPicker });
    expect(canChooseDirectory()).toBe(true);
    expect(canChooseFile()).toBe(false);
    expect(showDirectoryPicker).not.toHaveBeenCalled();
    expect(await chooseDirectory()).toBe(root);
    expect(showDirectoryPicker.mock.calls).toEqual([[{ mode: 'read' }]]);
    vi.stubGlobal('window', { isSecureContext: true, showOpenFilePicker });
    expect(canChooseDirectory()).toBe(false);
    expect(canChooseFile()).toBe(true);
    expect(showOpenFilePicker).not.toHaveBeenCalled();
    expect(await chooseFile()).toBe(file);
    expect(showOpenFilePicker.mock.calls).toEqual([[{ multiple: false }]]);
    expect(file.requestPermission).not.toHaveBeenCalled();
    expect(file.getFile).not.toHaveBeenCalled();
  });

  it('distinguishes cancellation from denied access and strips native error details', async () => {
    vi.stubGlobal('window', {
      showOpenFilePicker: async () => { throw new DOMException(privatePath, 'AbortError'); },
      showDirectoryPicker: async () => { throw new DOMException(privatePath, 'NotAllowedError'); },
    });
    await expect(chooseFile()).rejects.toMatchObject({ name: 'AbortError', message: expect.not.stringContaining(privatePath) });
    await expect(chooseDirectory()).rejects.toMatchObject({
      name: 'Error', message: expect.stringMatching(/read access/),
    });
    await expect(chooseDirectory()).rejects.not.toThrow(privatePath);
    vi.stubGlobal('window', { showOpenFilePicker: async () => [] });
    await expect(chooseFile()).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('adapts the explicit file input fallback without another picker or a network request', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const file = fixture('local only');
    const handle = fromFile(file);
    expect(handle.name).toBe(file.name);
    expect(await handle.getFile()).toBe(file);
    expect((await readLocalText(handle)).text).toBe('local only');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('single-directory browsing', () => {
  it('sorts folders first in numeric order without reading children or file contents', async () => {
    const nested = folder('group 2');
    const file = fromFile(fixture('', 'a10'));
    const children = vi.spyOn(nested, 'values');
    const contents = vi.spyOn(file, 'getFile');
    const root = folder('root', [file, folder('group 10'), fromFile(fixture('', 'a2')), nested]);
    const result = await listDirectory(root);
    expect(result.entries.map(row => row.name)).toEqual(['group 2', 'group 10', 'a2', 'a10']);
    expect(result.limited).toBe(false);
    expect(children).not.toHaveBeenCalled();
    expect(contents).not.toHaveBeenCalled();
    expect(await listDirectory(folder('empty'))).toEqual({ entries: [], limited: false });
  });

  it('uses only one extra entry to distinguish exactly 10,000 from an incomplete list', async () => {
    for (const count of [10_000, 20_000]) {
      let visited = 0, closed = false;
      const root: LocalDirectory = { kind: 'directory', name: 'root', values: async function* () {
        try {
          for (let i = 0; i < count; i++) {
            visited++;
            yield folder('group ' + i);
          }
        } finally { closed = true; }
      } };
      const result = await listDirectory(root);
      expect(result.limited).toBe(count > 10_000);
      expect(result.entries.length).toBe(10_000);
      expect(visited).toBe(Math.min(count, 10_001));
      expect(closed).toBe(true);
    }
  });

  it('honors cancellation before enumeration and while waiting for a native entry', async () => {
    const aborted = new AbortController();
    aborted.abort(new Error(privatePath));
    const never = folder('never');
    const values = vi.spyOn(never, 'values');
    await expect(listDirectory(never, aborted.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(values).not.toHaveBeenCalled();

    let release!: () => void, started!: () => void;
    const pending = new Promise<void>(resolve => { started = resolve; });
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const controller = new AbortController();
    const slow: LocalDirectory = { kind: 'directory', name: 'slow', values: async function* () {
      yield folder('first');
      started();
      await waiting;
      yield folder('second');
    } };
    const result = listDirectory(slow, controller.signal);
    await pending;
    controller.abort(new Error(privatePath));
    try {
      await expect(result).rejects.toMatchObject({ name: 'AbortError', message: expect.not.stringContaining(privatePath) });
    } finally { release(); }
  });

  it('discards a partial listing and sanitizes enumeration failures', async () => {
    const interrupted: LocalDirectory = { kind: 'directory', name: 'folder', values: async function* () {
      yield folder('partial');
      throw new Error(privatePath);
    } };
    await expect(listDirectory(interrupted)).rejects.toThrow(/Unable to list/);
    await expect(listDirectory(interrupted)).rejects.not.toThrow(privatePath);
  });
});

describe('local UTF-8 text snapshots', () => {
  it('preserves exact bytes and file metadata while presenting LF-normalized Unicode text', async () => {
    for (const [raw, text, endings] of [
      ['', '', 'LF'], ['plain', 'plain', 'LF'], ['a\n\tb\n', 'a\n\tb\n', 'LF'],
      ['a\r\nb\r\n', 'a\nb\n', 'CRLF'], ['a\rb\r', 'a\nb\n', 'CR'],
      ['a\r\nb\nc\r', 'a\nb\nc\n', 'mixed'], ['a\rb\r\n', 'a\nb\n', 'mixed'],
      ['\ufeff', '', 'LF'], ['\ufeff\ufeff雪\r\n🌙', '\ufeff雪\n🌙', 'CRLF'],
    ]) {
      const snapshot = await readLocalText(fromFile(fixture(raw)));
      expect(snapshot).toEqual({ text, endings, bytes: new TextEncoder().encode(raw), bom: raw.startsWith('\ufeff'), lastModified: 1234 });
    }
  });

  it('accepts the exact byte limit and rejects larger multibyte text before reading its contents', async () => {
    expect(textLimit).toBe(2 * 1024 * 1024);
    const exact = fixture('é'.repeat(textLimit / 2));
    expect((await readLocalText(fromFile(exact))).bytes.length).toBe(textLimit);
    const tooLarge = fixture('é'.repeat(textLimit / 2) + 'x');
    const read = vi.spyOn(tooLarge, 'arrayBuffer');
    await expect(readLocalText(fromFile(tooLarge))).rejects.toThrow(/2 MiB/);
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects overlong, truncated, surrogate and non-UTF-8 sequences and binary controls', async () => {
    for (const bytes of [[0xc0, 0xaf], [0xe2, 0x82], [0xed, 0xa0, 0x80], [0xff, 0xfe]]) {
      await expect(readLocalText(fromFile(fixture(Uint8Array.from(bytes))))).rejects.toThrow(/UTF-8/);
    }
    for (const raw of ['x\0y', 'x\u0001y', '\u007f', '\u0081']) {
      await expect(readLocalText(fromFile(fixture(raw)))).rejects.toThrow(/binary/);
    }
  });

  it('sanitizes unavailable handles and changed snapshots during the read', async () => {
    const missing: LocalFile = { kind: 'file', name: 'x', getFile: async () => { throw new Error(privatePath); } };
    await expect(readLocalText(missing)).rejects.not.toThrow(privatePath);
    const bytes = fixture('data');
    const read = vi.spyOn(bytes, 'arrayBuffer').mockRejectedValueOnce(new Error(privatePath));
    await expect(readLocalText(fromFile(bytes))).rejects.not.toThrow(privatePath);
    read.mockResolvedValueOnce(new ArrayBuffer(1));
    await expect(readLocalText(fromFile(bytes))).rejects.toThrow(/changed/);
    read.mockResolvedValueOnce(new ArrayBuffer(textLimit + 1));
    await expect(readLocalText(fromFile(bytes))).rejects.toThrow(/2 MiB/);
  });
});
