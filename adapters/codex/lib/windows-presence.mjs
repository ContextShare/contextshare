import { join } from 'node:path';
import { atomic, json } from './instance.mjs';
import { rolloutTail, turnId } from './local-activity.mjs';
import { source } from './transcript.mjs';

// Windows has no /proc writer descriptor. A real prompt is short-lived
// evidence for the presence light only. It never grants or renews a writer.
const freshness = 45_000;
const maxQuiet = 24 * 60 * 60_000;
const recent = (at, now) => Number.isSafeInteger(at) && at <= now && now - at < freshness;
const stopped = new Set(['task_complete', 'turn_complete', 'turn_completed', 'turn_aborted']);
const started = new Set(['task_started', 'turn_started']);
const events = new Set(['token_count', 'exec_command_begin', 'exec_command_end', 'patch_apply_begin',
  'patch_apply_end', 'web_search_begin', 'web_search_end', 'mcp_tool_call_begin', 'mcp_tool_call_end']);
const items = new Set(['function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output', 'web_search_call']);
// A still-running pre-0.4.14 watcher treats an ownerless prompt as a closed
// Linux descriptor. Keep both the prompt and its ack outside its scan.
export const windowsPresenceDir = cfg => join(cfg.stateDir, 'windows-presence');
const stampFile = (cfg, id) => join(windowsPresenceDir(cfg), 'waits', id + '.json');

export async function windowsPrompt(cfg, hook, path, at) {
  const settings = await json(join(cfg.stateDir, 'settings.json'), null);
  if (!settings?.instance_id || !settings.device_id || settings.purpose !== 'upload' ||
      settings.config?.sync_enabled !== true || hook.hook_event_name !== 'UserPromptSubmit') return;
  // An absent path can reuse a validated registration. An invalid supplied
  // path must never silently fall back to an older file.
  if (!path && !hook.transcript_path) {
    const tracked = await json(join(cfg.stateDir, 'sessions', hook.session_id + '.json'), null);
    if (tracked?.session_id === hook.session_id) path = tracked.transcript_path;
  }
  if (!path) return;
  return { path, at, turn: turnId(hook.turn_id), baseUrl: cfg.baseUrl,
    instanceId: settings.instance_id, deviceId: settings.device_id };
}

// Only application-level markers can extend a prompt. Neither mtime nor
// recent message content, editor uptime, or a stale lock file is evidence.
async function turnStatus(prompt, now, waiting) {
  let active = recent(prompt.at, now) || waiting;
  for await (const record of rolloutTail(prompt.path)) {
    const at = Date.parse(record?.timestamp);
    if (!Number.isFinite(at) || at > now) continue;
    if (at < prompt.at) break;
    const { type, turn_id: turn } = record.payload ?? {};
    const marker = record.type === 'event_msg';
    if (marker && (started.has(type) || stopped.has(type))) {
      if (prompt.turn && turn != null && prompt.turn !== turn) return 'idle';
      if (stopped.has(type)) return 'idle';
      active ||= recent(at, now);
      break;
    }
    if (prompt.turn && turn != null && prompt.turn !== turn) continue;
    if ((marker && events.has(type)) || (record.type === 'response_item' && items.has(type))) {
      active ||= recent(at, now);
    }
  }
  if (active) return 'working';
}

// Capture the original prompt once. A previous waiter cannot keep a later
// turn alive, even when both turns share the same native and lifecycle IDs.
export async function windowsWaitReporter(cfg, bound) {
  const activity = await json(join(windowsPresenceDir(cfg), 'activity', bound.native_id + '.json'), null);
  const prompt = activity?.windows;
  if (!prompt || activity.closed || activity.activity !== 'working' || prompt.baseUrl !== cfg.baseUrl ||
      prompt.instanceId !== bound.instance_id || prompt.deviceId !== bound.device_id) return;
  return (at, expires) => atomic(stampFile(cfg, bound.native_id), JSON.stringify({
    run: activity.run, writer: bound.run_id, session: bound.session_id, at, expires,
  }));
}

export async function windowsActivity(cfg, id, settings, activity, hook, prior, now) {
  const prompt = activity.windows;
  if (!prompt || prompt.baseUrl !== cfg.baseUrl || prompt.instanceId !== settings.instance_id ||
      prompt.deviceId !== settings.device_id || settings.config?.sync_enabled !== true || settings.purpose !== 'upload' ||
      hook?.session_id !== id || hook.transcript_path !== prompt.path || !Number.isSafeInteger(prompt.at) ||
      prompt.at > now || (prior?.status === 'quiet' && !(prior.resumeUntil > now))) return;
  const state = await json(join(cfg.stateDir, 'lifecycle', id + '.json'), null);
  if (state?.status !== 'active' || !state.runId || !state.remoteId || state.baseUrl !== cfg.baseUrl ||
      state.instanceId !== prompt.instanceId || state.externalKey !== prompt.deviceId + ':codex:' + id ||
      state.transcript_path !== prompt.path || (settings.session_id && settings.session_id !== state.remoteId) ||
      (prior && (prior.writer !== state.runId || prior.session !== state.remoteId))) return;
  const stamp = await json(stampFile(cfg, id), null);
  const waiting = stamp?.run === activity.run && stamp.writer === state.runId && stamp.session === state.remoteId &&
    stamp.at >= prompt.at && recent(stamp.at, now) && stamp.expires > now;
  const binding = { writer: state.runId, session: state.remoteId };
  if (waiting || Date.parse(state.expiresAt) > now) {
    if (await source(cfg, hook) !== prompt.path) return;
    const status = activity.activity === 'idle' ? 'idle' : await turnStatus(prompt, now, waiting);
    if (status) return { ...binding, status };
  }
  // A quiet subagent wait can outlive the writer lease. Never renew it from
  // here. A later ordinary sync or verified wait must prove the same writer.
  if (activity.activity === 'working' && (prior || now - prompt.at < maxQuiet)) {
    return { ...binding, status: 'quiet', resumeUntil: prior?.resumeUntil ?? now + maxQuiet };
  }
}
