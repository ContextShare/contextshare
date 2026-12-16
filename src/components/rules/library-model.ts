import type { RuleEntry, RuleResolution, RuleRevision } from '@/lib/rules/library-contract';
import type { TaskPrompt } from '@/lib/rules/task-prompts';

export type TaskContext = Extract<TaskPrompt, {text: string}>;
export type RuleScope = { projectId: string; taskId: string | null };
export type PreviewMode = 'defaults' | 'files' | 'unknown';

export function relativeFiles(input: string, patterns: boolean) {
  const lines = input.split(/\r?\n/).filter(line => line.trim().length > 0);
  const limit = patterns ? 16 : 256;
  if (lines.length > limit) return null;
  for (const line of lines) {
    if (line.trim() !== line || line.length > 512) return null;
    const path = patterns && line.endsWith('/**') ? line.slice(0, -3) : line;
    if (/[\\:*?\[\]{}]/.test(path) || Array.from(path).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
      path.split('/').some(part => !part || part === '.' || part === '..')) return null;
  }
  return [...new Set(lines)];
}

export function editable(revision: RuleRevision, taskId: string | null) {
  return revision.kind === 'addition' && revision.taskId === taskId;
}

export function sourceKind(revision: RuleRevision) {
  if (revision.kind === 'shared') return 'Shared Git mirror';
  if (revision.kind === 'git') return 'Git mirror';
  return revision.taskId ? 'Task addition' : 'Project addition';
}

export function decision(entry: RuleEntry) {
  const {match, active, matchedPath} = entry;
  switch (match) {
    case 'shared': return 'Shared instructions for this project.';
    case 'project': return 'Applies across this project.';
    case 'task': return matchedPath ? matchedPath + ' matches this task rule.' : 'Applies to this task branch.';
    case 'path': return (matchedPath || 'A selected file') + ' matches ' + (active?.paths.join(' or ') || 'the path condition') + '.';
    case 'miss': return 'The selected files do not match ' + (active?.paths.join(' or ') || 'the path condition') + '.';
    case 'unresolved': return 'Provide the changed files to check this condition.';
    case 'inactive': return 'No published revision is active.';
  }
}

export function blockedReason(issue: string) {
  switch (issue) {
    case 'unknown-paths': return 'Choose specific files or use rules without path conditions.';
    case 'mandatory-overflow': return 'The required instructions exceed the prompt budget.';
    case 'too-many-rules': return 'This selection has too many rules to resolve safely.';
    case 'integrity-failure': return 'A rule could not be verified. Refresh the library and check the source.';
    default: return 'This selection could not be resolved.';
  }
}

export function fullPrompt(result: RuleResolution, task?: TaskContext) {
  if (result.text === null || result.issues.length || result.taskId !== (task?.taskId ?? null)) return null;
  return [result.text, task?.text].filter(Boolean).join('\n\n');
}

export const byteLength = (text: string) => new TextEncoder().encode(text).length;
