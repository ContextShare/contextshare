import { NextRequest, NextResponse } from 'next/server';
import { and, eq, sql } from 'drizzle-orm';
import { workspaceRoots } from '@/lib/workspace-keys';
import { taskGroupingLabels } from '@/lib/task-grouping';
import { db } from '@/lib/db';
import { pluginInstances } from '@/lib/schema';
import { accountDevice, authenticatePlugin, pluginError } from '@/lib/plugin-auth';
import { isPluginOutdated, normalizePluginConfig, pluginConfigSchema, pluginReportSchema, releaseInfo } from '@/lib/plugin-contract';
export const dynamic = 'force-dynamic';
export async function POST(request: NextRequest) {
  const instance = await authenticatePlugin(request);
  if (!instance) return pluginError('INSTANCE_CREDENTIAL_REJECTED', 401);
  const parsed = pluginReportSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return pluginError('INVALID_REPORT', 400);
  if (parsed.data.applied_revision > instance.revision) return pluginError('UNKNOWN_CONFIG_REVISION', 409);
  const release = releaseInfo();
  const outdated = instance.clientType !== 'manual' && isPluginOutdated(parsed.data.plugin_version, release.version);
  const row = await db.transaction(async tx => {
    const [updated] = await tx.update(pluginInstances).set({ report: parsed.data, lastSeenAt: new Date() }).where(and(
      eq(pluginInstances.id, instance.id), eq(pluginInstances.revoked, false),
    )).returning();
    if (!updated || !outdated) return updated;
    // Claim a release only when a destination opted in. One event per release.
    await tx.execute(sql`
      WITH claimed AS (
        INSERT INTO plugin_update_notifications (instance_id, release_version)
        SELECT ${updated.id}, ${release.version} WHERE EXISTS (
          SELECT FROM notification_settings WHERE user_id=${updated.ownerUserId}
            AND enabled AND 'plugin.outdated'=ANY(subscriptions)
            AND (provider<>'smtp' OR EXISTS (
              SELECT FROM notification_smtp_server WHERE id=1 AND encrypted_config IS NOT NULL FOR SHARE))
          FOR SHARE)
        ON CONFLICT DO NOTHING RETURNING instance_id, release_version
      )
      SELECT pcp_queue_notification('plugin.outdated',instance_id,ARRAY[release_version]) FROM claimed`);
    return updated;
  });
  if (!row) return pluginError('INSTANCE_CREDENTIAL_REJECTED', 401);
  const config=normalizePluginConfig(pluginConfigSchema.parse(row.desiredConfig));
  const hints=config.sync_enabled && accountDevice(row) ? await db.transaction(async tx=>({
    workspace_roots:await workspaceRoots(tx,row),
    task_grouping:await taskGroupingLabels(tx,instance),
  })) : {};
  return NextResponse.json({ ...hints, instance_id: row.id, device_id: row.deviceId, revision: row.revision,
    credential_expires_at: row.credentialExpiresAt, client_type: row.clientType, purpose: row.purpose, session_id: row.scopeSessionId,
    config, release: { ...release, update_available: outdated } }, { headers: { 'Cache-Control': 'no-store' } });
}
