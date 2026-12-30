import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { db } from '@/lib/db';
import { sql } from 'drizzle-orm';
import { APP_VERSION } from '@/lib/version';

import { applyMigrations, schemaHistory, schemaStatements } from '../../scripts/database-schema';

export {
  IDENTITY_SCHEMA_STATEMENTS, SERVICE_SCHEMA_STATEMENTS, PROJECT_SCHEMA_STATEMENTS, BROKER_SCHEMA_STATEMENTS,
  TASK_SCHEMA_STATEMENTS, TASK_ATTR_SCHEMA_STATEMENTS, ACCESS_CODE_SCHEMA_STATEMENTS,
  SESSION_TASK_TOPIC_INVARIANT_STATEMENTS, PRIORITY_OPTIONAL_SCHEMA_STATEMENTS, BOARD_OWNERSHIP_STATEMENTS,
  PLUGIN_INSTANCE_SCHEMA_STATEMENTS, PLUGIN_BIND_SCHEMA_STATEMENTS, SYNC_RECEIPT_SCHEMA_STATEMENTS,
} from '../../scripts/database-schema';
export const SCHEMA_STATEMENTS = schemaStatements(APP_VERSION, 'setup');

/**
 * Creates the Neon/Postgres schema needed before setup can insert the first app
 * instance and UI token. Each statement is idempotent so setup/status can call it
 * whenever credentials are available.
 */
export async function ensureDatabaseSchema() {
  // Statements are idempotent; once per process is enough after a success.
  if (!schemaReady) {
    schemaReady = applySchema().catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  return schemaReady;
}

let schemaReady: Promise<void> | null = null;

async function applySchema() {
  for (const statement of SCHEMA_STATEMENTS) {
    await db.execute(sql.raw(statement));
  }
  await db.transaction(tx => applyMigrations(
    query => tx.execute(sql.raw(query)),
    async name => (await tx.execute(sql`SELECT 1 FROM schema_migrations WHERE version=${name}`)).length > 0,
    name => readFile(join(process.cwd(), 'drizzle', name + '.sql'), 'utf8'),
  ));
  for (const statement of schemaHistory('setup')) {
    await db.execute(sql.raw(statement));
  }
}
