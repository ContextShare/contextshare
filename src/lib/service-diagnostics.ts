import { sql } from 'drizzle-orm';
import { db } from './db';

export async function readSetupPolicy() {
  const [row] = await db.execute<{enabled: boolean; revision: number; pending:boolean}>(sql`
    SELECT enabled, revision, first_admin_at IS NULL AS pending FROM service_diagnostics WHERE id = 1`);
  if (!row) throw new Error('Unable to read diagnostics settings because the deployment has no debug policy.');
  return row;
}

export async function readServiceDiagnostics() {
  const {enabled,revision} = await readSetupPolicy();
  return {enabled,revision};
}

/** Public and authenticated routes must both fail closed during an outage. */
export async function serviceDiagnosticsEnabled(): Promise<boolean> {
  try {
    return (await readSetupPolicy()).enabled === true;
  } catch {
    return false;
  }
}
