// Only the read operations used by the explorer are part of this interface.
// Keep handles in the active view. No host path is needed to list or read.
export type LocalDirectory = {
  kind: 'directory';
  name: string;
  values: () => AsyncIterable<LocalEntry>;
};
export type LocalFile = {
  kind: 'file';
  name: string;
  getFile: () => Promise<File>;
};
export type LocalEntry = LocalDirectory | LocalFile;
export type TextSnapshot = {
  text: string;
  bytes: Uint8Array;
  lastModified: number;
  bom: boolean;
  endings: 'LF' | 'CRLF' | 'CR' | 'mixed';
};

export const textLimit = 2 * 1024 * 1024;
const entryLimit = 10_000;
type Pickers = Window & {
  showDirectoryPicker?: (options: { mode: 'read' }) => Promise<LocalDirectory>;
  showOpenFilePicker?: (options: { multiple: false }) => Promise<LocalFile[]>;
};

function pickers(): Pickers | undefined {
  if (typeof window === 'undefined' || window.isSecureContext === false) return;
  return window as Pickers;
}

export const canChooseDirectory = () => typeof pickers()?.showDirectoryPicker === 'function';
export const canChooseFile = () => typeof pickers()?.showOpenFilePicker === 'function';

function canceled() {
  return new DOMException('Local file selection or listing was cancelled.', 'AbortError');
}

function pickerError(error: unknown) {
  if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') return canceled();
  return new Error('Unable to open the selection. The browser did not provide local read access. Choose it again.');
}

export async function chooseDirectory(): Promise<LocalDirectory> {
  const browser = pickers();
  if (!browser?.showDirectoryPicker) throw new Error('Folder selection is unavailable in this browser. Choose a file instead.');
  try {
    const folder = await browser.showDirectoryPicker({ mode: 'read' });
    if (folder?.kind !== 'directory' || typeof folder.values !== 'function') throw new Error();
    return folder;
  } catch (error) { throw pickerError(error); }
}

export async function chooseFile(): Promise<LocalFile> {
  const browser = pickers();
  if (!browser?.showOpenFilePicker) throw new Error('The native file picker is unavailable in this browser.');
  try {
    const [file] = await browser.showOpenFilePicker({ multiple: false });
    if (!file) throw canceled();
    if (file.kind !== 'file' || typeof file.getFile !== 'function') throw new Error();
    return file;
  } catch (error) { throw pickerError(error); }
}

export function fromFile(file: File): LocalFile {
  return { kind: 'file', name: file.name, getFile: async () => file };
}

type Listing = { entries: LocalEntry[]; limited: boolean };
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

async function collect(folder: LocalDirectory, signal?: AbortSignal): Promise<Listing> {
  const entries: LocalEntry[] = [];
  let limited = false;
  for await (const entry of folder.values()) {
    if (signal?.aborted) throw canceled();
    // Look ahead once so a folder of exactly 10,000 is still complete.
    if (entries.length === entryLimit) {
      limited = true;
      break;
    }
    entries.push(entry);
  }
  if (signal?.aborted) throw canceled();
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
    return names.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  });
  return { entries, limited };
}

export async function listDirectory(folder: LocalDirectory, signal?: AbortSignal): Promise<Listing> {
  if (signal?.aborted) throw canceled();
  let abort: (() => void) | undefined;
  try {
    if (!signal) return await collect(folder);
    // Native iteration has no signal parameter. Let the UI leave a slow
    // folder immediately and stop enumeration as soon as next() settles.
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(canceled());
      signal.addEventListener('abort', abort, { once: true });
    });
    return await Promise.race([collect(folder, signal), interrupted]);
  } catch {
    if (signal?.aborted) throw canceled();
    throw new Error('Unable to list this folder. It may have moved or lost read access. Choose it again.');
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
  }
}

function lineEndings(text: string): TextSnapshot['endings'] {
  let first: 'LF' | 'CR' | 'CRLF' | undefined;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '\n' && text[i] !== '\r') continue;
    const type = text[i] === '\n' ? 'LF' : text[i + 1] === '\n' ? 'CRLF' : 'CR';
    if (first && type !== first) return 'mixed';
    if (type === 'CRLF') i++;
    first = type;
  }
  return first ?? 'LF';
}

export async function readLocalText(handle: LocalFile): Promise<TextSnapshot> {
  const unavailable = 'Unable to read this file. It may have changed, moved or lost read access. Choose it again.';
  const tooLarge = 'Unable to open this file. The local text viewer supports files up to 2 MiB.';
  let file: File, size: number, lastModified: number;
  try {
    file = await handle.getFile();
    size = file.size;
    lastModified = file.lastModified;
  } catch { throw new Error(unavailable); }
  if (!Number.isSafeInteger(size) || size < 0 || !Number.isFinite(lastModified)) throw new Error(unavailable);
  if (size > textLimit) throw new Error(tooLarge);
  let bytes: Uint8Array;
  try { bytes = new Uint8Array(await file.arrayBuffer()); }
  catch { throw new Error(unavailable); }
  if (bytes.length > textLimit) throw new Error(tooLarge);
  if (bytes.length !== size) throw new Error(unavailable);

  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  let text: string;
  try {
    // Remove one leading signature. Further U+FEFF characters are content.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(bom ? 3 : 0));
  } catch {
    throw new Error('Unable to open this file. The local text viewer requires valid UTF-8.');
  }
  // Browser MIME types are often empty or inferred from the extension.
  // Reject binary controls but allow tabs and all supported line endings.
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 127 && code <= 159)) {
      throw new Error('Unable to open this file. The local text viewer detected binary data.');
    }
  }
  return { text: text.replace(/\r\n?/g, '\n'), bytes, lastModified, bom, endings: lineEndings(text) };
}
