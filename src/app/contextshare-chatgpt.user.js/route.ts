import { join } from 'node:path';
import { assembleUserscript } from '../../../adapters/chatgpt/userscript/assemble.mjs';

export const dynamic = 'force-static';

export function GET() {
  const source = assembleUserscript(join(process.cwd(),'adapters/chatgpt/userscript'));
  return new Response(source, { headers: {
    'Content-Type': 'text/javascript; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'public, max-age=0, must-revalidate',
  }});
}
