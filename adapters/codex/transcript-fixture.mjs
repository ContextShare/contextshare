import assert from 'node:assert/strict';
import { syncTranscript } from './lib/transcript.mjs';

export const id = '01a23d4e-3900-75b1-a4b1-98cfb79a3aef';
export const run = '38252411-3900-45b1-a4b1-98cfb79a3aef';
export const epoch = Date.parse('2026-12-10T12:00:00Z');
export const meta = { type: 'session_meta', payload: { id } };

export function interceptUpload(request, calls) {
  const afterReply = inspect => async (url, options) => {
    const reply = await request(url, options);
    return await inspect(calls.at(-1), reply) ?? reply;
  };
  const duringProof = change => afterReply(({ body }) => body.expected_ids ? change() : undefined);
  return { afterReply, duringProof };
}

export function uploadServer(cfg, hook, { expiresAt, timing, strictSync = false }) {
  const lease = { runId: run, instanceId: cfg.instanceId, baseUrl: cfg.baseUrl, status: 'active',
    remoteId: 'ses_fixture', externalKey: cfg.deviceId + ':codex:' + id, expiresAt };
  const calls = [], batches = [];
  const server = { version: 1, verified: true, timing };
  const request = async (url, options) => {
    const body = JSON.parse(options.body);
    const route = url.split('/').at(-1);
    calls.push({ route, body });
    if (route === 'session-stats') {
      batches.push(body);
      if (server.respond) return server.respond(body);
      return Response.json({ accepted: body.events.length });
    }
    if (route === 'lifecycle') return Response.json({});
    if (strictSync) assert.equal(route, 'sync');
    return Response.json({ session_id: lease.remoteId, external_key: lease.externalKey,
      verified: server.verified && !!body.expected_ids, stats_version: server.version,
      stats_timing_version: server.timing, stats_detail_version: server.detail,
      sync: { state: 'synced', source_fingerprint: body.fingerprint } });
  };
  const sync = () => syncTranscript(cfg, hook, request, lease);
  const sizes = () => calls.filter(c => c.route === 'sync').map(c => c.body.messages.length);
  return { cfg, hook, lease, calls, batches, server, request, sync, sizes, ...interceptUpload(request, calls) };
}

export function assertRoutes(calls, ...routes) {
  assert.deepEqual(calls.map(call => call.route), routes);
}

export function assertStatsRecheck(calls) {
  assertRoutes(calls, 'sync', 'session-stats');
  assert.deepEqual(calls[0].body.messages, []);
}
