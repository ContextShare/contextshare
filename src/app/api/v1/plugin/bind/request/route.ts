import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { PLUGIN_CAPABILITIES, normalizePluginConfig, pluginConfigSchema } from '@/lib/plugin-contract';
import { beginEnrollment } from '@/lib/plugin-bind';

export const dynamic = 'force-dynamic';
const bodySchema = z.object({
  client_type: z.enum(['plugin', 'helper']).default('plugin'),
  suggested_config: pluginConfigSchema.optional(),
  credential_hash: z.string().regex(/^[a-f0-9]{64}$/),
  device_id: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/),
  label: z.string().trim().min(1).max(80),
  plugin_version: z.string().regex(/^\d+\.\d+\.\d+$/),
  platform: z.enum(['linux', 'darwin', 'win32']),
  capabilities: z.array(z.string()).max(4),
}).strict();

export async function POST(request: NextRequest) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ code: 'INVALID_BIND_REQUEST', error: 'Unable to start plugin binding: plugin bind request / device metadata - invalid device, platform, version, or capabilities' }, { status: 400 });
  if (parsed.data.capabilities.some(value => !PLUGIN_CAPABILITIES.includes(value))) return NextResponse.json({ code: 'INVALID_BIND_REQUEST', error: 'Unable to start plugin binding: plugin bind request / capability validation - unsupported capability reported' }, { status: 400 });
  const device = parsed.data;
  const created = await beginEnrollment(request, {
    credentialHash: device.credential_hash, clientType: device.client_type, deviceId: device.device_id,
    label: device.label, pluginVersion: device.plugin_version, platform: device.platform,
    capabilities: device.capabilities, desiredConfig: device.suggested_config ? normalizePluginConfig(device.suggested_config) : null,
  });
  if(!created)return NextResponse.json({error:'Unable to start binding: device enrollment / capacity - retry after existing requests expire.'},{status:429});
  return NextResponse.json({ bind_id: created.id, bind_code: created.code, poll_code: created.pollCode,
    approval_url: created.complete, expires_at: created.expiresAt }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
}
