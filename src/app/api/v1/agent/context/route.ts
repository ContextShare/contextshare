import { NextRequest } from 'next/server';
import { contextHash, resolveContextGrant, contextManifest } from '@/lib/task-context';
import { deliveredRules } from '@/lib/rules/delivery';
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
    const result=await contextManifest(scope,offset);
    // Finish context, continuation and event reads first. Resolve the editor's
    // current publication against a fresh grant as the final database operation.
    const current=await resolveContextGrant(token);
    const reader=current.ruleReader ? {
      owner:current.ruleReader, tokenHash:contextHash(token), scopeHash:current.scopeHash,
      policy:current.policy ? { id:current.policy.task_id,revision:current.policy.revision } : null,
    } : null;
    const rules=await deliveredRules(current.home,reader,result.briefs.map(b=>b.task_id),paths.length ? paths : null);
    if(!rules) return contextJson(result);
    // Older readers already include the fields of each authorized brief.
    const briefs=result.briefs.map((brief,i)=>i===result.briefs.length-1 ? {
      ...brief, owner_rules:rules.status==='ready' ? rules.text : rules.status==='paths_required'
        ? 'Conditional rules need a fresh manifest with the affected repository paths before work proceeds.'
        : 'Rules are unavailable. Check the Rules preview before affected work proceeds.',
    } : brief);
    return contextJson({...result,briefs,rules,revision:contextHash(JSON.stringify([briefs,rules.digest]))});
  } catch(error) {return contextError(error);}
}
