import { and, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { visibleTasksFilter } from './board-access';
import { db } from './db';
import { visibleProjectsFilter } from './project-access';
import { projectAliases, projects, sessions, taskProjects, tasks } from './schema';
import type { FilterKey, SearchQuery } from './search-query';
import { visibleSessionsFilter } from './session-access';
import type { UiActor } from './ui-auth';

// Escape the escape character before the LIKE wildcards, including when the
// value is a bound column in a batch of autocomplete candidates.
export function literalLike(q: string | SQL) {
  if (typeof q === 'string') return `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  return sql`'%' || replace(replace(replace(${q}, chr(92), chr(92)||chr(92)), '%', chr(92)||'%'), '_', chr(92)||'_') || '%'`;
}
export function aliasMatch(q: string | SQL) {
  return and(eq(projectAliases.projectId, projects.id), ilike(projectAliases.aliasKey, literalLike(q)));
}
export function projectTagMatch(q: string | SQL) {
  const pattern = literalLike(q);
  return or(ilike(projects.displayName, pattern), ilike(projects.canonicalKey, pattern),
    sql`exists (select 1 from ${projectAliases} where ${aliasMatch(q)})`)!;
}
export function taskNameMatch(q: string | SQL) {
  return ilike(tasks.title, literalLike(q));
}

export function catalogText(query: SearchQuery, match: typeof taskNameMatch, keywords: string | SQL = query.keywords) {
  return and(keywords ? match(keywords) : undefined, ...query.phrases.map(match));
}

/** Build one set of predicates for hits, counts and completion. Never join
 * through an invisible session, even between two otherwise visible records. */
export function searchFilters({ filters }: SearchQuery, actor: UiActor) {
  function group(key: FilterKey, match: (value: string) => SQL) {
    const values = filters.filter(f => f.key === key);
    const include = or(...values.filter(f => !f.exclude).map(f => match(f.value)));
    const exclude = or(...values.filter(f => f.exclude).map(f => match(f.value)));
    // Missing associations do not match a negative qualifier.
    return and(include, exclude && sql`(${exclude}) is not true`);
  }
  const project = (v: string) => or(eq(projects.id, v), projectTagMatch(v))!;
  const task = (v: string) => or(eq(tasks.id, v), taskNameMatch(v))!;
  const projectIds = (v: string) => db.select({ id: projects.id }).from(projects)
    .where(and(visibleProjectsFilter(actor), project(v)));
  const taskIds = (v: string) => db.select({ id: tasks.id }).from(tasks)
    .where(and(visibleTasksFilter(actor), task(v)));
  const device = group('device', v => ilike(sessions.deviceId, literalLike(v)));
  const sessionProject = group('project', v => inArray(sessions.projectId, projectIds(v)));
  const sessionTask = group('task', v => inArray(sessions.taskId, taskIds(v)));
  const onDevice = and(visibleSessionsFilter(actor), device);

  // Without a device constraint, explicit board tags also count, even for
  // work that hasn't recorded a session yet. A device must match the same row.
  const projectsWithSession = (extra?: SQL) => inArray(projects.id, db.select({ id: sessions.projectId })
    .from(sessions).where(and(onDevice, extra)));
  const tasksWithSession = (extra?: SQL) => inArray(tasks.id, db.select({ id: sessions.taskId })
    .from(sessions).where(and(onDevice, extra)));
  return {
    sessions: and(onDevice, sessionProject, sessionTask),
    projects: and(visibleProjectsFilter(actor), group('project', project), device && projectsWithSession(),
      group('task', v => or(projectsWithSession(inArray(sessions.taskId, taskIds(v))),
        device ? undefined : inArray(projects.id, db.select({ id: taskProjects.projectId })
          .from(taskProjects).where(inArray(taskProjects.taskId, taskIds(v)))))!)),
    tasks: and(visibleTasksFilter(actor), group('task', task), device && tasksWithSession(),
      group('project', v => or(tasksWithSession(inArray(sessions.projectId, projectIds(v))),
        device ? undefined : inArray(tasks.id, db.select({ id: taskProjects.taskId })
          .from(taskProjects).where(inArray(taskProjects.projectId, projectIds(v)))))!)),
  };
}
export type SearchFilters = ReturnType<typeof searchFilters>;
