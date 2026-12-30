import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { boundedText } from '@/lib/bounded-body';
import { db } from '@/lib/db';
import { logError } from '@/lib/logging';
import { applyAssignments, assignmentReview } from '@/lib/project-assignment';
import { uiRequest } from '@/lib/ui-route';

export const dynamic = 'force-dynamic';

const id=z.string().min(1).max(200);
const selection=z.object({
  suggested:z.boolean(),
  assignments:z.array(z.object({id,project_id:id,revision:z.string().regex(/^[0-9a-f]{64}$/)}).strict())
    .min(1).max(500).refine(rows=>new Set(rows.map(r=>r.id)).size===rows.length),
}).strict();
const headers={'Cache-Control':'private, no-store'};

const consequence = 'Unable to assign sessions';
const review = { consequence, access: 'signed-in', failure: failed } as const;
function failed(error:unknown) {
  logError({consequence,moduleProcess:'projects / assignment review',
    cause:'session or project access failed',error});
  return NextResponse.json({error:'Unable to load project assignments because the review query failed. Refresh and retry.'},{status:500,headers});
}

export async function GET(request:NextRequest) {
  return uiRequest(request, review, async auth => {
    return NextResponse.json(await db.transaction(tx=>assignmentReview(tx,auth.actor),
      {isolationLevel:'repeatable read',accessMode:'read only'}),{headers});
  });
}

export async function POST(request:NextRequest) {
  return uiRequest(request, review, async auth => {
    const input=selection.safeParse(await boundedText(request,300_000).then(JSON.parse).catch(()=>null));
    if (!input.success) return NextResponse.json({error:'Unable to assign sessions because the project selection is invalid. Review up to 500 distinct sessions.'},{status:400,headers});
    const {assignments,suggested}=input.data;
    return NextResponse.json(await db.transaction(tx=>applyAssignments(tx,auth.actor,assignments,suggested),
      {isolationLevel:'serializable'}),{headers});
  });
}
