import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Keep the metadata and browser code out of the compiler. All sources are
// checked in, and the installed script has no external runtime dependencies.
export function assembleUserscript(directory) {
  const read = name=>readFileSync(join(directory,name),'utf8').replace(/\r\n?/g,'\n');
  const marker = '  // Insert userscript helpers here.';
  const parts = read('main.js').split(marker);
  if (parts.length!==2) throw new Error('Cannot assemble the ChatGPT userscript because its insertion marker is missing or duplicated.');
  const version = parts[0].match(/^\/\/ @version +(\d+\.\d+\.\d+)$/m)?.[1];
  if (!version) throw new Error('The ChatGPT userscript needs a numeric version.');
  const helpers = ['messages.js','history.js','pairing.js','connection.js','receipts.js','controls.js'].map(name=>read(name).replace(/\n$/,''));
  return parts[0]+`  const scriptVersion = '${version}';\n\n`+helpers.join('\n\n')+parts[1];
}
