import { sql } from 'drizzle-orm';

export const measured = sql`SELECT NULL::text AS state,false AS final`;
