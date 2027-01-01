/**
 * Reconcile task projects with the canonical OpenCode projects.
 *
 * organize-projects.mjs linked every session to its canonical repo project
 * (git:<remote> or name:<folder>). This script re-points each leaf task's
 * project tag to its session's canonical project, then removes the leftover
 * folder-name projects that no longer have any session or task.
 */

const postgres = require('postgres');

async function repointTask(sql, sessionId) {
  return sql.begin(async tx => {
    // Re-read under lock before removing any links. An archived or reassigned
    // session project must not be restored from a stale snapshot.
    const [s] = await tx`SELECT s.task_id, s.project_id FROM sessions s JOIN projects p ON p.id=s.project_id
      WHERE s.id=${sessionId} AND s.task_id IS NOT NULL AND NOT p.archived FOR SHARE OF s, p`;
    if (!s) return false;
    await tx`DELETE FROM task_projects WHERE task_id = ${s.task_id}`;
    await tx`INSERT INTO task_projects (task_id, project_id, is_primary, created_at) VALUES (${s.task_id}, ${s.project_id}, true, now()) ON CONFLICT (task_id, project_id) DO NOTHING`;
    return true;
  });
}

function removeUnusedNames(sql) {
  return sql`
    DELETE FROM projects p
    WHERE canonical_key LIKE 'name:%' AND NOT archived
      AND NOT EXISTS (SELECT FROM project_aliases a WHERE a.project_id=p.id OR lower(a.alias_key)=lower(p.canonical_key))
      AND id NOT IN (SELECT project_id FROM sessions WHERE project_id IS NOT NULL)
      AND id NOT IN (SELECT project_id FROM task_projects)
    RETURNING id, canonical_key
  `;
}

async function main(sql) {
  const sessions = await sql`SELECT id FROM sessions WHERE task_id IS NOT NULL AND project_id IS NOT NULL`;
  let repointed = 0;
  for (const s of sessions) if (await repointTask(sql, s.id)) repointed++;
  console.log(`reconcile-projects: re-pointed ${repointed} leaf tasks`);

  const deleted = await removeUnusedNames(sql);
  console.log(`reconcile-projects: removed ${deleted.length} unreferenced name projects`);

  const [stats] = await sql`SELECT
    (SELECT count(*) FROM projects) AS total,
    (SELECT count(*) FROM projects WHERE canonical_key LIKE 'git:%') AS git,
    (SELECT count(*) FROM projects WHERE canonical_key LIKE 'name:%') AS name`;
  console.log(`reconcile-projects: now ${stats.total} projects (${stats.git} git, ${stats.name} name)`);
}

module.exports = { repointTask, removeUnusedNames };
if (require.main === module) {
  const sql = postgres(process.env.DATABASE_URL, { connect_timeout: 10, max: 1 });
  main(sql).then(() => sql.end({ timeout: 5 })).catch((e) => { console.error(e.message); process.exit(1); });
}
