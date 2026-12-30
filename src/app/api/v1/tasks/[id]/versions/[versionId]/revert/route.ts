import { authorizeTaskWrite } from "@/lib/board-access";
import { NextResponse } from "next/server";
import { resourceEndpoint } from "@/lib/ui-route";
import { revertTaskVersion, TaskError } from "@/lib/task-store";
import { revertTaskVersionSchema } from "@/lib/task-validations";

export const dynamic = "force-dynamic";

const consequence = "Unable to revert task version";

export const POST = resourceEndpoint<{ id: string; versionId: string }>({
  authorize: authorizeTaskWrite,
  consequence, moduleProcess: "task history / revert version",
  cause: "internal error occurred", logCause: "version revert failed",
  onError(error) {
    if (error instanceof TaskError) return NextResponse.json({
      error: `${consequence}: ${error.message}`, code: "INVALID_TASK_VERSION",
    }, {status:error.status});
  },
}, async (params, request, auth) => {
  const parsed = revertTaskVersionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({
    error: `${consequence}: task history / confirmation - confirm must be true to revert a task`,
    code: "CONFIRMATION_REQUIRED",
  }, {status:400});
  const task = await revertTaskVersion(params.id, params.versionId, auth.actor);
  return NextResponse.json({
    success: true,
    id: task.id,
    reverted_version_id: params.versionId,
  });
});
