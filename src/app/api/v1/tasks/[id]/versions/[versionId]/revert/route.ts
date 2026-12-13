import { authorizeTaskWrite } from "@/lib/board-access";
import { NextRequest, NextResponse } from "next/server";
import { authenticateUi, authErrorResponse } from "@/lib/ui-auth";
import { logError } from "@/lib/logging";
import { revertTaskVersion, TaskError } from "@/lib/task-store";
import { revertTaskVersionSchema } from "@/lib/task-validations";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string; versionId: string } },
) {
  const consequence = "Unable to revert task version";
  try {
    const auth = await authenticateUi(request);
    if ("error" in auth) return authErrorResponse(auth);
    const denied = await authorizeTaskWrite(auth.actor, params.id, consequence);
    if (denied) return authErrorResponse(denied);
    const parsed = revertTaskVersionSchema.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: `${consequence}: task history / confirmation - confirm must be true to revert a task`,
          code: "CONFIRMATION_REQUIRED",
        },
        { status: 400 },
      );
    }
    const task = await revertTaskVersion(
      params.id,
      params.versionId,
      auth.actor,
    );
    return NextResponse.json({
      success: true,
      id: task.id,
      reverted_version_id: params.versionId,
    });
  } catch (error) {
    if (error instanceof TaskError) {
      return NextResponse.json(
        {
          error: `${consequence}: ${error.message}`,
          code: "INVALID_TASK_VERSION",
        },
        { status: error.status },
      );
    }
    logError({
      consequence,
      moduleProcess: "task history / revert version",
      cause: "version revert failed",
      error,
    });
    return NextResponse.json(
      {
        error: `${consequence}: task history / revert version - internal error occurred`,
        code: "INTERNAL_ERROR",
      },
      { status: 500 },
    );
  }
}
