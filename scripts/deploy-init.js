const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const crypto = require('crypto');
const { promisify } = require('util');
const postgres = require('postgres');
const { readProjectVersion } = require('./project-version');

const { applyMigrations, schemaHistory, schemaStatements } = require('./database-schema');

const scryptAsync = promisify(crypto.scrypt);
const PROJECT = 'personal-context-protocol';
const VERSION = readProjectVersion();
const MIN_ADMIN_TOKEN_LENGTH = 32;

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

function generateSalt() {
  return crypto.randomBytes(16).toString('hex');
}

async function hashToken(token, salt) {
  const hash = await scryptAsync(token, salt, 32);
  return `scrypt:${hash.toString('hex')}`;
}

function validateAdminToken(token) {
  return token.trim().length >= MIN_ADMIN_TOKEN_LENGTH;
}

function logHeader(title) {
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  ${PROJECT} v${VERSION} - ${title}`);
  console.log(`${'='.repeat(70)}\n`);
}

function logGeneratedAdminToken(token, reason) {
  logHeader('generated deployment admin token');
  console.log(`Reason: ${reason}`);
  console.log(`Admin token: ${token}`);
  console.log('Log in with this token, then change it immediately in Settings before using the dashboard.');
  console.log('After rotation, the real admin credential will not be printed in logs.');
  console.log(`\n${'='.repeat(70)}\n`);
}

async function storeAdminToken(sql, token, source) {
  const salt = generateSalt();
  const tokenHash = await hashToken(token.trim(), salt);

  await sql`
    INSERT INTO ui_auth (id, token_hash, salt, source, created_at, updated_at)
    VALUES ('ui_1', ${tokenHash}, ${salt}, ${source}, now(), now())
    ON CONFLICT (id) DO UPDATE SET
      token_hash = EXCLUDED.token_hash,
      salt = EXCLUDED.salt,
      source = EXCLUDED.source,
      updated_at = now()
  `;
}

// VERSION accepts a release triple and optional prerelease identifiers.
// Compare decimal fields as integers, including e.g. rc.10 after rc.9.
function parts(version) {
  if (typeof version !== 'string' || version.length > 128) return null;
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([a-zA-Z0-9-]+(?:[.][a-zA-Z0-9-]+)*))?$/.exec(version);
  if (!match) return null;
  const identifiers = match[4]?.split('.') ?? [];
  if ([...match.slice(1, 4), ...identifiers].some(part => /^0\d+$/.test(part))) return null;
  return [...match.slice(1, 4), ...identifiers].map(part => /^\d+$/.test(part) ? BigInt(part) : part);
}

function newer(current, previous) {
  for (let i = 0; i < Math.min(current.length, previous.length); i++) {
    if (current[i] === previous[i]) continue;
    if (typeof current[i] !== typeof previous[i]) return typeof current[i] === 'string';
    return current[i] > previous[i];
  }
  if (current.length === previous.length) return false;
  if (current.length === 3 || previous.length === 3) return current.length === 3;
  return current.length > previous.length;
}

// A rollback keeps the most recent startup marker. Verification must use
// the exact ordering that decides whether startup queues a new alert.
function startupVersionCovers(recorded, running) {
  const marker = parts(recorded);
  const current = parts(running);
  return Boolean(marker && current && !newer(current, marker));
}

// Runs only from npm start. A build or preflight may write app_instance
// with the next release before the new process has ever started.
async function recordStartup(tx, version, group) {
  const current = parts(version);
  if (!current) return false;
  const [installed] = await tx`INSERT INTO notification_runtime(id,version)
    VALUES ('instance_1',${version}) ON CONFLICT(id) DO NOTHING RETURNING id`;
  if (installed) return false;
  const [runtime] = await tx`SELECT version FROM notification_runtime WHERE id='instance_1' FOR UPDATE`;
  const previous = parts(runtime.version);
  if (previous && !newer(current, previous)) return false;
  await tx`UPDATE notification_runtime SET version=${version} WHERE id='instance_1'`;
  if (!previous) return false;

  // Commit the version and one event per account together, even if several
  // replicas boot at once. Do not make any outbound request during startup.
  const [policy] = await tx`SELECT required_group FROM oidc_provider_settings WHERE id=1 FOR SHARE`;
  if (!policy) throw new Error('Cannot select upgrade recipients because the OIDC policy is missing.');
  if (process.env.PCP_OIDC_USE_ENV !== '1') group = policy.required_group ?? group;
  await tx`WITH opted AS MATERIALIZED (
      SELECT n.user_id,n.id,n.nickname,n.provider FROM notification_settings n
      JOIN users u ON u.id=n.user_id
      WHERE n.enabled AND 'pcp.upgraded'=ANY(n.subscriptions)
        AND (n.provider <> 'smtp' OR EXISTS (SELECT FROM notification_smtp_server WHERE id=1 AND encrypted_config IS NOT NULL))
        AND (${!group} OR u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::text::jsonb)
      FOR SHARE OF n,u
    ), events AS MATERIALIZED (
      SELECT user_id,nextval('notification_event_id_seq') AS event_id FROM (SELECT DISTINCT user_id FROM opted) owners
    ), posted AS (
      INSERT INTO notification_inbox(user_id,event_id,kind,object_id)
      SELECT user_id,event_id,'pcp.upgraded',${version} FROM opted JOIN events USING(user_id)
        WHERE provider='web'
    )
    INSERT INTO notification_deliveries(user_id,device_id,device_nickname,event_id,kind,object_id)
    SELECT user_id,id,nickname,event_id,'pcp.upgraded',${version} FROM opted JOIN events USING(user_id)
      WHERE provider IN ('bark','smtp')`;
  return true;
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.log(`${PROJECT} v${VERSION} deploy initialization skipped: DATABASE_URL is not configured.`);
    return;
  }

  const configuredAdminToken = (process.env.PCP_ADMIN_TOKEN || '').trim();
  if (configuredAdminToken && !validateAdminToken(configuredAdminToken)) {
    console.error(`${PROJECT} v${VERSION} deploy initialization failed: PCP_ADMIN_TOKEN must be at least ${MIN_ADMIN_TOKEN_LENGTH} characters.`);
    process.exit(1);
  }

  const sql = postgres(databaseUrl, { connect_timeout: 10, max: 1 });
  try {
    for (const statement of schemaStatements(VERSION, 'deploy')) {
      await sql.unsafe(statement);
    }
    await sql.begin(tx => applyMigrations(
      query => tx.unsafe(query),
      async name => (await tx`SELECT 1 FROM schema_migrations WHERE version=${name}`).length > 0,
      name => readFile(join(__dirname, '../drizzle', name + '.sql'), 'utf8'),
    ));
    for (const statement of schemaHistory('deploy')) {
      await sql.unsafe(statement);
    }

    const [existingCredential] = await sql`SELECT source FROM ui_auth WHERE id = 'ui_1' LIMIT 1`;
    const existingSource = existingCredential ? existingCredential.source : null;

    if (configuredAdminToken) {
      // The environment variable owns the credential; reconcile it every deploy.
      await storeAdminToken(sql, configuredAdminToken, 'env');
      console.log(`${PROJECT} v${VERSION} deploy initialization: database ready; admin token loaded from PCP_ADMIN_TOKEN.`);
    } else if (existingSource === 'user') {
      // The admin set their own token in Settings; never auto-rotate it.
      console.log(`${PROJECT} v${VERSION} deploy initialization: database ready; a Settings-set (user-owned) admin token is in effect and was NOT rotated. Clear it in Settings, or unset PCP_ADMIN_TOKEN, to resume per-deploy rotation.`);
    } else {
      // No PCP_ADMIN_TOKEN and no user-set token: generate a fresh deploy token
      // for this deploy so an old deploy token is never reused. Printed once.
      const generatedToken = generateToken();
      await storeAdminToken(sql, generatedToken, 'deploy');
      logGeneratedAdminToken(
        generatedToken,
        existingCredential
          ? 'PCP_ADMIN_TOKEN is not configured and no user-set token exists, so a fresh admin token was generated for this deploy. The previous deploy token no longer works.'
          : 'PCP_ADMIN_TOKEN was not configured and the database did not have an admin credential.',
      );
    }

    await sql.begin(async tx => {
      await tx`
        INSERT INTO app_instance (id, initialized_at, version)
        VALUES ('instance_1', now(), ${VERSION})
        ON CONFLICT (id) DO UPDATE SET
          initialized_at = COALESCE(app_instance.initialized_at, EXCLUDED.initialized_at),
          version = EXCLUDED.version
      `;
      if (process.argv.includes('--startup')) {
        await recordStartup(tx, VERSION, process.env.PCP_OIDC_REQUIRED_GROUP?.trim() || '');
      }
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

module.exports = { recordStartup, startupVersionCovers };
if (require.main === module) main().catch((error) => {
  const message = error instanceof Error ? error.message : 'unknown error';
  console.error(`${PROJECT} v${VERSION} deploy initialization failed: database bootstrap / build-start initialization - ${message}`);
  process.exit(1);
});
