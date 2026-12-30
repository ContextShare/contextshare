import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const dynamic = 'force-static';

export function GET() {
  // Importing JavaScript through the compiler can rewrite the script and its metadata.
  const source = readFileSync(join(process.cwd(),'adapters/chatgpt/contextshare-chatgpt.user.js'),'utf8');
  return new Response(source, { headers: {
    'Content-Type': 'text/javascript; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'public, max-age=0, must-revalidate',
  }});
}
