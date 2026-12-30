import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Keep the metadata and browser code out of the compiler. Both sources are
// checked in, and the installed script has no external runtime dependencies.
export function assembleUserscript(directory) {
  const read = name=>readFileSync(join(directory,name),'utf8').replace(/\r\n?/g,'\n');
  const marker = '  // Insert rendered message helpers here.';
  const parts = read('main.js').split(marker);
  if (parts.length!==2) throw new Error('Cannot assemble the ChatGPT userscript because its insertion marker is missing or duplicated.');
  return parts[0]+read('messages.js').replace(/\n$/,'')+parts[1];
}
