import type { SignedInUser } from '@/lib/client-auth';

export interface ProjectSummary {
  id: string;
  maintenance_device_id?: string | null;
  editable: boolean;
  owner_user_id: string | null;
  archived: boolean;
  canonical_key: string;
  display_name: string;
  description: string | null;
  git_remotes: string[];
  session_count: number;
  workspace_count: number;
  device_kinds: string[];
  last_activity_at: string | null;
  updated_at: string;
}

export function projectRulesHref(project: ProjectSummary, user: SignedInUser) {
  if (user.method !== 'oidc' || !project.editable || project.archived) return null;
  if (project.owner_user_id !== user.user_id && !(user.is_admin && !project.owner_user_id)) return null;
  return '/rules?project_id=' + encodeURIComponent(project.id);
}

export interface Workspace {
  id: string;
  device_id: string;
  device_label: string | null;
  device_kind: string;
  directory: string;
  default_branch: string | null;
  last_seen_at: string | null;
}

export interface ProjectSession {
  id: string;
  title: string;
  external_key: string | null;
  context_title: string | null;
  context_summary: string | null;
  archived: boolean;
  last_message_at: string | null;
  message_count: number;
}

export interface Conflict {
  id: string;
  entity_type: 'session' | 'project';
  entity_id: string;
  field: string;
  reason: string;
  kept: { value: unknown; at: string | null; device: string | null };
  lost: { value: unknown; at: string | null; device: string | null };
  created_at: string;
}

export interface ProjectDetail {
  project: ProjectSummary & { aliases: string[] };
  revision?: string;
  instances?: {device_id:string; label:string}[];
  curated_remotes?: boolean;
  curated_workspaces?: boolean;
  workspaces: Workspace[];
  sessions: ProjectSession[];
  conflicts: Conflict[];
}

export const KIND_LABEL: Record<string, string> = {
  windows: 'Windows',
  linux: 'Linux host',
  'linux-remote': 'Remote Linux',
  macos: 'macOS',
  'openclaw-container': 'OpenClaw container',
};

export function formatWhen(value: string | null | undefined) {
  if (!value) return 'never';
  return new Date(value).toLocaleString();
}
