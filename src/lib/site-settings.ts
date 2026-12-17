import { eq } from 'drizzle-orm';
import { db } from './db';
import { siteSettings } from './schema';
import type { SiteSettings } from './site-preferences';

export async function readSiteSettings(): Promise<SiteSettings> {
  const [row] = await db.select().from(siteSettings).where(eq(siteSettings.id, 1));
  if (!row) throw Error('Missing site settings');
  const {id, ...settings} = row;
  return settings;
}
