import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { pluginBindRequests } from '@/lib/schema';
import { pluginOwnerEndpoint } from '@/lib/plugin-owner-route';
import { bindCodeHash, bindCodeValid } from '@/lib/plugin-bind';

export const dynamic = 'force-dynamic';
export const POST = pluginOwnerEndpoint(async request => {
  const body=await request.json().catch(()=>null);
  const id=typeof body?.bind_id==='string'?body.bind_id:'',code=typeof body?.bind_code==='string'?body.bind_code:'';
  if (!bindCodeValid(code)) return NextResponse.json({ code: 'INVALID_BIND_CODE', error: 'Unable to inspect plugin binding: plugin bind status / code validation - the approval link is invalid' }, { status: 400 });
  const [row] = await db.select({ bind_id: pluginBindRequests.id, device_id: pluginBindRequests.deviceId, label: pluginBindRequests.label,
    plugin_version: pluginBindRequests.pluginVersion, platform: pluginBindRequests.platform, capabilities: pluginBindRequests.capabilities,
    suggested_config: pluginBindRequests.desiredConfig, expires_at: pluginBindRequests.expiresAt, approved_at: pluginBindRequests.approvedAt, claimed_at: pluginBindRequests.claimedAt,
  }).from(pluginBindRequests).where(and(id ? eq(pluginBindRequests.id, id) : undefined, eq(pluginBindRequests.codeHash, bindCodeHash(code)))).limit(1);
  if (!row) return NextResponse.json({ code: 'BIND_NOT_FOUND', error: 'Unable to inspect plugin binding: plugin bind status / request lookup - binding request is unknown' }, { status: 404 });
  const expired = row.expires_at.getTime() <= Date.now();
  return NextResponse.json({ ...row, state: expired ? 'expired' : row.claimed_at ? 'claimed' : row.approved_at ? 'approved' : 'pending' }, { headers: { 'Cache-Control': 'no-store' } });
});
