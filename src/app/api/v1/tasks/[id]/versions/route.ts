import { NextRequest, NextResponse } from "next/server";
import { authenticateUi, authErrorResponse } from "@/lib/ui-auth";
import { logError } from "@/lib/logging";
import { taskDetail } from "@/lib/task-views";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  const consequence = "Unable to list task versions";
  try {
    const auth = await authenticateUi(request);
    if ("error" in auth) return authErrorResponse(auth);
    const detail = await taskDetail(auth.actor, params.id);
    if (!detail)
      return NextResponse.json(
        {
          error: `${consequence}: task history / task lookup - task not found`,
          code: "NOT_FOUND",
        },
        { status: 404 },
      );
    return NextResponse.json({ versions: detail.versions });
  } catch (error) {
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
