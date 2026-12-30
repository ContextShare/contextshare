import { sql } from 'drizzle-orm';
import type { LifecycleTx } from '@/lib/session-writer-lock';
import type { Owner } from '@/lib/session-health/evidence';
import type { ApprovalFolderData, ApprovalFolderQuery, DemoReference, PreviewDocument } from '@/lib/artifact-preview';

// A restored database can contain old grants and questions. Without the
// component, neither settings nor a deployment switch can reactivate them.
export async function ownerApproval(_owner: string) {
  return { id: 'contextapproval', contract: 'decision.wait.v1', enabled: false };
}

export async function localizePendingApprovals(_tx: LifecycleTx, _owner: string) {}

export async function activeTaskBridges(_owner: string, _reader: string, _device: string) {
  return [] as { id: string; sourceTaskId: string; revision: number }[];
}

export async function actionable(_tx: LifecycleTx, _actor: Owner, _ids: string[], _enabled: boolean) {
  return new Set<string>();
}

export const visibleApproval = () => sql`false`;
export async function approvalNotification(_owner: string, _question: string, _revision: number) {
  return null;
}

export async function visibleDemo(_tx: LifecycleTx, _actor: Owner, _id: string, _task: string,
  _pin: DemoReference) {
  return false;
}

export async function readApprovalPreview(_tx: LifecycleTx, _actor: Owner, _approval: string, _task: string,
  _pin: DemoReference): Promise<PreviewDocument | null> {
  return null;
}

export async function approvalFolders(_tx: LifecycleTx, _actor: Owner,
  _query: ApprovalFolderQuery): Promise<ApprovalFolderData | null> {
  return null;
}

export async function pinApprovalFolder(_tx: LifecycleTx, _actor: Owner, _approval: string,
  _project: string): Promise<ApprovalFolderData | null> {
  return null;
}
