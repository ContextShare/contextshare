import { z } from 'zod';
import { taskSchedule } from './task-validations';
import { CANONICAL_KEY_PATTERN, DEVICE_KINDS, MAX_DEFINITION_REMOTES, MAX_REMOTES, uniqueRemotes, normalizeDirectory, normalizeRemote, workspacePath } from './project-identity';

/** Request bodies for the project, workspace and sync APIs (migration 013). */

const MIN_TIME = Date.parse('2000-01-01T00:00:00Z');

/** A plugin timestamp: ISO 8601 with an offset, not before 2000. */
export const pluginTime = z
  .string()
  .datetime({ offset: true })
  .refine((v) => Date.parse(v) >= MIN_TIME, 'timestamp is before 2000');

export const deviceId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/, 'device_id must be 1-64 characters: letters, digits, . _ : -');
export const workspaceDeviceId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/, 'device_id must be 1-80 characters: letters, digits, . _ : -');

const remote = z.string().max(500).refine((v) => Boolean(normalizeRemote(v)), 'not a git remote URL (expected e.g. https://github.com/owner/repo or git@host:owner/repo.git)');

const directory = z
  .string()
  .min(1)
  .max(1024)
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'directory must not contain control characters')
  .refine((v) => Boolean(workspacePath(v)), 'give an absolute checkout path without dot segments or temporary worktrees');

const aliasKey = z.string().max(320).refine((v) => CANONICAL_KEY_PATTERN.test(v.trim().toLowerCase()), 'alias must look like name:<project> or git:<host/owner/repo>');

export const workspaceSchema = z.object({
  device_id: workspaceDeviceId,
  device_label: z.string().min(1).max(100).optional(),
  device_kind: z.enum(DEVICE_KINDS),
  directory,
  default_branch: z.string().min(1).max(200).regex(/^[^\s~^:?*[\\]+$/, 'not a valid branch name').optional(),
  /** When the plugin last saw this checkout (defaults to now). */
  seen_at: pluginTime.optional(),
});

const definitionWorkspace = workspaceSchema.omit({seen_at:true}).extend({
  device_label: z.string().trim().min(1).max(100).nullable(),
  default_branch: z.string().trim().min(1).max(200).regex(/^[a-z0-9_][a-z0-9_./+-]*$/i).nullable(),
  directory: directory.transform(normalizeDirectory),
}).strict().refine(ws => ws.device_kind === 'windows'
  ? /^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+)/.test(ws.directory) && !/["<>|?*]/.test(ws.directory)
  : /^\/[^/]/.test(ws.directory), 'use a path matching the operating system of this instance');

/** Replace only the fields shown to the editor. No client-supplied project,
 * workspace, owner, permission, sync clock, or last-seen identifiers. */
export const projectDefinitionSchema = z.object({
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  display_name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).nullable().transform(value => value || null),
  git_remotes: z.array(remote).max(MAX_DEFINITION_REMOTES).transform(values => uniqueRemotes(values)),
  workspaces: z.array(definitionWorkspace).max(200),
}).strict().superRefine((body, ctx) => {
  const keys = new Set<string>();
  const kinds = new Map<string,string>();
  body.workspaces.forEach((ws,i) => {
    const key = ws.device_id + '\n' + workspacePath(ws.directory, ws.device_kind);
    if (keys.has(key)) ctx.addIssue({code:'custom', path:['workspaces',i,'directory'], message:'already listed for this instance'});
    if (kinds.has(ws.device_id) && kinds.get(ws.device_id) !== ws.device_kind)
      ctx.addIssue({code:'custom', path:['workspaces',i,'device_kind'], message:'choose a consistent instance type'});
    kinds.set(ws.device_id, ws.device_kind);
    keys.add(key);
  });
});

export const ensureProjectSchema = z.object({
  canonical_key: z.string().max(320).refine((v) => CANONICAL_KEY_PATTERN.test(v), 'canonical_key must look like git:<host/owner/repo> or name:<project>').optional(),
  display_name: z.string().min(1).max(200).optional(),
  description: z.string().max(4000).optional(),
  git_remotes: z.array(remote).max(MAX_REMOTES).optional(),
  aliases: z.array(aliasKey).max(50).optional(),
  workspace: workspaceSchema.optional(),
}).refine((v) => v.canonical_key || v.display_name || (v.git_remotes && v.git_remotes.length), 'give canonical_key, display_name or git_remotes');

/** Only a sync client supplies its own device clock. Web edits always use server time. */
export function workspaceInput(ws: z.infer<typeof workspaceSchema>, source: 'web' | 'manager') {
  return {
    deviceId: ws.device_id, deviceLabel: ws.device_label, deviceKind: ws.device_kind,
    directory: ws.directory, defaultBranch: ws.default_branch,
    seenAt: source === 'manager' && ws.seen_at ? new Date(ws.seen_at) : new Date(),
    device: source === 'manager' ? ws.device_id : 'web',
  };
}

export function projectInput(body: z.infer<typeof ensureProjectSchema>, source: 'web' | 'manager') {
  return {
    canonicalKey: body.canonical_key, displayName: body.display_name, description: body.description,
    remotes: body.git_remotes, aliases: body.aliases,
    workspace: body.workspace && workspaceInput(body.workspace, source),
  };
}

export const updateProjectSchema = z.object({
  display_name: z.string().min(1).max(200).optional(),
  description: z.string().max(4000).nullable().optional(),
  add_git_remotes: z.array(remote).max(MAX_REMOTES).optional(),
  add_aliases: z.array(aliasKey).max(50).optional(),
}).refine((v) => Object.values(v).some((x) => x !== undefined), 'At least one project field is required');

const fieldBases = z.record(z.enum(['project_id', 'context_title', 'context_summary', 'display_name', 'description']), pluginTime);

/** Task attributes a sync plugin may set when it uploads a session (migration 018). */
export const taskAttributesSchema = z.object({
  external_key: z.string().min(1).max(200).optional(),
  title: z.string().max(200).optional(),
  category_id: z.string().min(1).max(100).nullable().optional(),
  project_id: z.string().min(1).max(100).nullable().optional(),
  ...taskSchedule,
});

export const managerTaskSchema = taskAttributesSchema.extend({
  session_id: z.string().min(1).optional(),
});

const sessionContextFields = {
  project_id: z.string().min(1).max(100).nullable().optional(),
  context_title: z.string().max(300).nullable().optional(),
  context_summary: z.string().max(20000).nullable().optional(),
};

export const sessionContextSchema = z.object({
  ...sessionContextFields,
  // Migration 018: which agent hosted this session on which machine, and the
  // task it belongs to.
  agent_name: z.string().max(100).nullable().optional(),
  task_id: z.string().min(1).max(100).nullable().optional(),
  /** The plugin's own modification time for these fields. */
  updated_at: pluginTime,
  device_id: deviceId,
  /** Per field: the clock value the writer last saw (enables fast-forward without a conflict). */
  base_updated_at: fieldBases.optional(),
}).refine((v) => v.project_id !== undefined || v.context_title !== undefined || v.context_summary !== undefined || v.agent_name !== undefined || v.task_id !== undefined, 'give project_id, context_title, context_summary, agent_name or task_id');

export const uiSessionContextSchema = z.object(sessionContextFields).refine(
  (v) => v.project_id !== undefined || v.context_title !== undefined || v.context_summary !== undefined,
  'give project_id, context_title or context_summary',
);

export const mergeMessagesSchema = z.object({
  device_id: deviceId,
  agent_name: z.string().max(100).optional(),
  messages: z.array(z.object({
    external_id: z.string().min(1).max(200).refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'external_id must not contain control characters'),
    role: z.enum(['user', 'assistant', 'system', 'tool', 'correction']),
    content: z.string().min(1).max(100_000),
    provider: z.string().max(100).optional(),
    base_model: z.string().max(100).optional(),
    provider_timestamp: pluginTime.optional(),
  })).min(1).max(50),
});

export const completeMergeSchema = z.object({ value: z.string().max(20000) });

export const conflictStatusSchema = z.object({ status: z.enum(['resolved', 'dismissed']) });
