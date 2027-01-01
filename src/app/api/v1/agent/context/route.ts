import { NextRequest } from 'next/server';
import { contextHash, resolveContextGrant, contextManifest } from '@/lib/task-context';
import { levelOne, measureLegacy, taskChanges } from '@/lib/context-bootstrap';
import { deliveredRules } from '@features/rules/delivery';
import { contextJson, contextError } from '@/lib/context-response';
import { LifecycleError } from '@/lib/session-writer-lock';
import { contextOffset } from '@/lib/context-tasks';
import { validFile } from '@/lib/repository-path.mjs';
export const dynamic='force-dynamic';
export async function GET(request: NextRequest) {
  try {
    const token=request.headers.get('authorization')?.replace(/^Bearer /,'') || '';
    const levels=request.nextUrl.searchParams.getAll('level');
    const requested=request.headers.get('x-pcp-context-level');
    if (levels.length>1 || (levels.length && levels[0]!=='L1') || (requested!==null && requested!=='L1')) throw new LifecycleError('INVALID_CONTEXT_LEVEL',400);
    const l1=levels[0]==='L1' || requested==='L1';
    const offset=contextOffset(request.nextUrl.searchParams);
    const scope=await resolveContextGrant(token,l1?'home':'all');
    const paths=request.nextUrl.searchParams.getAll('path');
    const noFiles=request.nextUrl.searchParams.getAll('no_files');
    if((noFiles.length && (!l1 || noFiles.length!==1 || noFiles[0]!=='1' || paths.length)) ||
        paths.length>256 || new Set(paths).size!==paths.length || !paths.every(p=>validFile(p))) {
      throw new LifecycleError('INVALID_RULE_PATHS',400);
    }
    // null means the agent has yet to specify files. An explicit empty
    // selection excludes path rules while preserving other eligible rules.
    const selection=paths.length || noFiles.length ? paths : null;
    const verifyHandoff=l1 && offset===0 && request.headers.get('x-pcp-verify-continuation')==='1';
    const [result,changes]=await Promise.all([
      contextManifest(scope,offset,l1?'L1':undefined,verifyHandoff), l1 && !offset ? taskChanges(scope) : Promise.resolve([]),
    ]);
    // Finish context, continuation and event reads first. Resolve the editor's
    // current publication against a fresh grant as the final database operation.
    const current=await resolveContextGrant(token,l1?'home':'membership');
    const reader=current.ruleReader ? {
      owner:current.ruleReader, tokenHash:contextHash(token), scopeHash:current.scopeHash,
      policy:current.policy ? { id:current.policy.task_id,revision:current.policy.revision } : null,
    } : null;
    // L1 has a single home brief. Rules still follow the full permitted
    // root-to-task chain and never draw from peers, projects or bridges.
    const ancestry=[...current.ancestors].reverse().map(t=>t.id);
    const rules=l1 && offset && selection===null ? undefined
      : await deliveredRules(current.home,reader,ancestry,selection);
    if (l1) {
      const response=await levelOne(current,result,changes,rules,request.headers,offset);
      if (response.receipt) return new Response(null,{status:204,headers:{
        'Cache-Control':'no-store','Preference-Applied':'return=minimal',
        'X-PCP-L1-Receipt':response.receipt,
      }});
      return contextJson(response.payload);
    }
    if(!rules) {
      await measureLegacy(current,result);
      return contextJson(result);
    }
    // Older readers already include the fields of each authorized brief.
    const briefs=result.briefs.map((brief,i)=>i===result.briefs.length-1 ? {
      ...brief, owner_rules:rules.status==='ready' ? rules.text : rules.status==='paths_required'
        ? 'Conditional rules need a fresh manifest with the affected repository paths before work proceeds.'
        : 'Rules are unavailable. Check the Rules preview before affected work proceeds.',
    } : brief);
    const payload={...result,briefs,rules,revision:contextHash(JSON.stringify([briefs,rules.digest]))};
    await measureLegacy(current,payload);
    return contextJson(payload);
  } catch(error) {return contextError(error);}
}
