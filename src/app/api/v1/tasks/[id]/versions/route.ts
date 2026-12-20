import { NextRequest, NextResponse } from "next/server";
import { authenticateUi, authErrorResponse } from "@/lib/ui-auth";
import { logError } from "@/lib/logging";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import type { UiActor } from "@/lib/ui-auth";
import { taskDetail } from "@/lib/task-views";
import { authorizeTaskWrite } from "@/lib/board-access";
import { TaskError } from "@/lib/task-store";
import { saveTaskRevisionSchema } from "@/lib/task-validations";
import { saveTaskRevision, taskRevisionPage } from "@/lib/task-revisions";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

// An existing session can expose the task without granting history access.
// Check current ownership alongside the changes and project description text only.
async function descriptions(actor: UiActor, id: string, before: string | null) {
  if (before !== null && !/^tver_[0-9a-f]{32}$/.test(before))
    return NextResponse.json({error:"Invalid history cursor."}, {status:400, headers});
  const size = 5;
  const rows = await db.execute<{id:string|null; actor:string; created_at:string; previous:string|null; saved:string|null}>(sql`
    SELECT page.* FROM tasks t
    LEFT JOIN LATERAL (
      SELECT v.id, v.actor, v.created_at,
        v.changed_fields_json #>> '{description,before}' AS previous,
        v.changed_fields_json #>> '{description,after}' AS saved
      FROM task_versions v
      WHERE v.task_id=t.id AND v.changed_fields_json ? 'description'
        AND (v.changed_fields_json #>> '{description,before}') IS DISTINCT FROM
            (v.changed_fields_json #>> '{description,after}')
        ${before ? sql`AND (v.created_at, v.id) < (
          SELECT a.created_at, a.id FROM task_versions a WHERE a.task_id=t.id AND a.id=${before}
        )` : sql``}
      ORDER BY v.created_at DESC, v.id DESC LIMIT ${size+1}
    ) page ON true
    WHERE t.id=${id} AND ${actor.isAdmin ? sql`true` : sql`t.owner_user_id=${actor.userId}`}
    ORDER BY page.created_at DESC, page.id DESC`);
  if (!rows.length) return NextResponse.json({error:"History unavailable."}, {status:404, headers});
  const changes = rows[0].id ? rows.slice(0, size) : [];
  const denied = changes.length && await authorizeTaskWrite(actor,id,"Unable to restore task description");
  return NextResponse.json({changes, next:rows.length>size ? changes[size-1].id : null,
    ...(denied && {read_only:true})},{headers});
}

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  const consequence = "Unable to list task versions";
  try {
    const auth = await authenticateUi(request);
    if ("error" in auth) return authErrorResponse(auth);
    const query = request.nextUrl.searchParams;
    if (query.get("field") === "description") return await descriptions(auth.actor, params.id, query.get("before"));
    if (query.get("field") === "task") {
      const page = await taskRevisionPage(auth.actor,params.id,query.get("before"));
      const denied = await authorizeTaskWrite(auth.actor,params.id,"Unable to restore task version");
      return NextResponse.json({...page,read_only:!!denied},{headers});
    }
    const detail = await taskDetail(auth.actor, params.id, true);
    if (!detail)
      return NextResponse.json(
        {
          error: `${consequence}: task history / task lookup - task not found`,
          code: "NOT_FOUND",
        },
        { status: 404 },
      );
    return NextResponse.json({ versions: detail.versions }, {headers});
  } catch (error) {
    if (error instanceof TaskError) return NextResponse.json({
      error: `${consequence}: task history / list versions - ${error.message}`,
    }, {status:error.status,headers});
    logError({
      consequence,
      moduleProcess: "task history / list versions",
      cause: "version query failed",
      error,
    });
    return NextResponse.json(
      {
        error: `${consequence}: task history / list versions - internal error occurred`,
        code: "INTERNAL_ERROR",
      },
      { status: 500 },
    );
  }
}

export async function POST(request:NextRequest,{params}:{params:{id:string}}) {
  const consequence = "Unable to save task version";
  const moduleProcess = "task history / save reviewed fields";
  try {
    const auth = await authenticateUi(request);
    if ("error" in auth) return authErrorResponse(auth);
    const denied = await authorizeTaskWrite(auth.actor,params.id,consequence);
    if (denied) return authErrorResponse(denied);
    const input = saveTaskRevisionSchema.safeParse(await request.json().catch(()=>null));
    if (!input.success) return NextResponse.json({
      error: `${consequence}: ${moduleProcess} - invalid revision, draft or confirmation`,
    }, {status:400,headers});
    await saveTaskRevision(auth.actor,params.id,input.data);
    return NextResponse.json({success:true,id:params.id},{headers});
  } catch (error) {
    if (error instanceof TaskError) return NextResponse.json({
      error: `${consequence}: ${moduleProcess} - ${error.message}`,
    }, {status:error.status,headers});
    logError({consequence,moduleProcess,cause:"task revision write failed",error});
    return NextResponse.json({error:`${consequence}: ${moduleProcess} - internal error occurred`},{status:500,headers});
  }
}
