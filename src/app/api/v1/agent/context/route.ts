import { NextRequest } from 'next/server';
import { resolveContextGrant, contextManifest } from '@/lib/task-context';
import { contextJson, contextError } from '@/lib/context-response';
import { LifecycleError } from '@/lib/session-writer-lock';
import { validFile } from '@/lib/rules/guard.mjs';
export const dynamic='force-dynamic';
export async function GET(request: NextRequest) {
  try {
    const token=request.headers.get('authorization')?.replace(/^Bearer /,'') || '';
    const offset=Number(request.nextUrl.searchParams.get('offset') ?? 0);
    if(!Number.isSafeInteger(offset) || offset<0) throw new LifecycleError('INVALID_CONTEXT_CURSOR',400);
    const scope=await resolveContextGrant(token);
    const paths=request.nextUrl.searchParams.getAll('path');
    if(paths.length>256 || new Set(paths).size!==paths.length || !paths.every(p=>validFile(p))) {
      throw new LifecycleError('INVALID_RULE_PATHS',400);
    }
    const result=await contextManifest(scope,offset,paths.length ? paths : null);
    // Recheck after the read so policy/hierarchy changes during queries fail closed.
    await resolveContextGrant(token);
    return contextJson(result);
  } catch(error) {return contextError(error);}
}
