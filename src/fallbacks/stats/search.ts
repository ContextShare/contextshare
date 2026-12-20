import type { SQL } from 'drizzle-orm';

export function statsResults(
  _owner: string, _visible: SQL, _match: (field: SQL) => SQL,
): SQL | null {
  return null;
}
