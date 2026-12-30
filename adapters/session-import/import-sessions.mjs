#!/usr/bin/env node
/**
 * Upload OpenCode session-manager transcripts to PCP, idempotently.
 *
 *   node import-sessions.mjs [--shared DIR]... [--opencode-db FILE] [--device-file FILE]
 *        [--base-url URL] [--token-file FILE] [--upload] [--limit N] [--json]
 *
 * Dry run is the default: it prints counts per source kind and device, total
 * messages, bytes and redaction counts, and never contacts PCP unless
 * --token-file is given (then it also reports how many sessions are new,
 * behind or up to date). --upload appends only what PCP is missing.
 *
 * Sessions are created through the scoped-token manager API with an
 * `external_key` of `<origin-device>:<kind>:<native-id>` (the session-manager
 * plugin's convention), so reruns create nothing twice. They are never made
 * public or assigned an owner: PCP keeps them admin-only by default. The token
 * needs read_all, create_sessions and mint_tokens; it is read from a file and
 * never printed.
 */

import { managerClient, parseArgs, readSources } from './cli.mjs';
import { recordReceipt } from './presence-receipt.mjs';
import { externalKey, sessionTitle, sourceLabel, prepareMessages, batches, planUpload } from './lib.mjs';

async function main() {
  const opts = parseArgs(process.argv.slice(2), 'upload');
  const { device, counts: sourceCounts, sessions: distinct } = readSources(opts);
  const sessions = distinct
    .filter((s) => s.messages.length > 0)
    .sort((a, b) => externalKey(a).localeCompare(externalKey(b)))
    .slice(0, opts.limit);

  const { hasToken, call, lookup } = managerClient(opts);
  const summary = { ...sourceCounts, sessions: 0, messages: 0, bytes: 0, by_source: {}, redactions: {}, sessions_with_redactions: 0, truncated_messages: 0, remote: {} };
  const bump = (obj, key, n = 1) => { obj[key] = (obj[key] || 0) + n; };

  for (const s of sessions) {
    const key = externalKey(s);
    const { messages, counts } = prepareMessages(s);
    const bytes = messages.reduce((n, m) => n + Buffer.byteLength(m.content), 0);
    const group = `${s.kind}@${s.originDevice}`;
    summary.by_source[group] ||= { sessions: 0, messages: 0, bytes: 0 };
    bump(summary.by_source[group], 'sessions');
    bump(summary.by_source[group], 'messages', messages.length);
    bump(summary.by_source[group], 'bytes', bytes);
    summary.sessions += 1;
    summary.messages += messages.length;
    summary.bytes += bytes;
    for (const [kind, n] of Object.entries(counts)) bump(summary.redactions, kind, n);
    if (Object.keys(counts).length) summary.sessions_with_redactions += 1;
    summary.truncated_messages += messages.filter((m) => m.content.includes('[pcp-session-import: truncated')).length;
    if (!hasToken) continue;

    try {
      const existing = await lookup(key);
      const plan = planUpload(messages.length, existing.found ? Number(existing.message_count) : null);
      if (opts.upload && plan.action === 'up-to-date') await recordReceipt(opts.baseUrl, key, s, existing);
      bump(summary.remote, plan.action);
      if (!opts.upload || !['create', 'append'].includes(plan.action)) continue;
      // Only now ask the manager for the session (it mints a session token per call).
      const remote = await call('POST', '/manager/sessions', { external_key: key, title: sessionTitle(s), mode: 'wild' });
      if (!remote.access_token) throw new Error('manager did not mint a session token (needs mint_tokens)');
      for (const batch of batches(messages.slice(plan.from))) {
        const res = await fetch(`${opts.baseUrl}/api/v1/agent/sessions/${encodeURIComponent(remote.session_id)}/messages`, {
          method: 'POST',
          headers: { authorization: `Bearer ${remote.access_token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ messages: batch }),
          signal: AbortSignal.timeout(120_000),
        });
        if (!res.ok) throw new Error(`append failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
      }
      const confirmed = await lookup(key);
      const after = confirmed.message_count;
      if (after !== messages.length) throw new Error(`count mismatch after upload: remote ${after}, local ${messages.length}`);
      await call('POST', `/manager/sessions/by-key/${encodeURIComponent(key)}/sync-receipt`, {
        provider: s.kind,
        device_id: s.device || device || undefined,
        source_updated_at: s.updated ? new Date(s.updated).toISOString() : undefined,
        cursor: messages.length,
        state: 'synced',
      });
      await recordReceipt(opts.baseUrl, key, s, confirmed);
      bump(summary.remote, plan.action === 'create' ? 'uploaded_new' : 'uploaded_append');
      bump(summary.remote, 'messages_uploaded', messages.length - plan.from);
    } catch (error) {
      bump(summary.remote, 'failed');
      (summary.failures ||= []).push({ key, label: sourceLabel(s), error: error instanceof Error ? error.message : String(error) });
    }
  }

  summary.megabytes = Number((summary.bytes / 1e6).toFixed(2));
  console.log(JSON.stringify(summary, null, 2));
  if (summary.failures?.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`pcp-session-import: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
