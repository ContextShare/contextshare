const postgres = require('postgres');
const { readProjectVersion } = require('../../scripts/project-version');

// Startup skips migrations already in the ledger. Check the installed shape
// too, in one read-only snapshot. Only a boolean leaves the database.
async function runtimeDatabaseReady(sql, version) {
  const [state] = await sql`
    SELECT EXISTS (SELECT FROM public.app_instance WHERE id='instance_1' AND version=${version})
      AND EXISTS (SELECT FROM public.ui_auth WHERE id='ui_1')
      AND EXISTS (SELECT FROM public.schema_migrations
        WHERE version='048_session_stats_timing' AND checksum='session_stats_timing_v1')
      AND EXISTS (
        SELECT FROM pg_catalog.pg_attribute a
        JOIN pg_catalog.pg_constraint c ON c.conrelid=a.attrelid AND a.attnum=ANY(c.conkey)
        WHERE a.attrelid=to_regclass('public.session_stats')
          AND a.attname='action' AND a.atttypid='pg_catalog.text'::regtype
          AND a.attnum>0 AND NOT a.attisdropped AND NOT a.attnotnull AND a.attgenerated=''
          AND c.conname='session_stats_timing_action' AND c.contype='c' AND c.convalidated
      ) AS ready`;
  return state?.ready === true;
}

async function main() {
  const response = await fetch('http://127.0.0.1:3000/api/v1/health', {
    signal: AbortSignal.timeout(10000),
  });
  const health = await response.json();
  const version = readProjectVersion();
  if (!response.ok || health.version !== version
      || health.build?.commit !== process.env.PCP_BUILD_COMMIT) {
    throw new Error('Health identity mismatch: PCP.Jenkins/verify — HTTP status, software version or commit differs from deployed image');
  }
  if (!process.env.DATABASE_URL) throw new Error('Missing database connection');
  const sql = postgres(process.env.DATABASE_URL, { max: 1, connect_timeout: 10, onnotice() {} });
  try {
    if (!await runtimeDatabaseReady(sql, version)) throw new Error('Runtime database verification failed');
  } finally {
    await sql.end({ timeout: 5 });
  }
  console.log('Runtime verification passed for health, build identity, database, stored credential and migration 048.');
}

module.exports = { runtimeDatabaseReady };
if (require.main === module) main().catch(() => {
  console.error('Runtime verification failed. Check health, build identity, database, stored credential and migration 048.');
  process.exitCode = 1;
});
