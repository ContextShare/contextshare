import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { atomic, json } from './instance.mjs';
import { rolloutTail, turnId } from './local-activity.mjs';
import { source } from './transcript.mjs';

// Windows has no /proc writer descriptor. A real prompt is short-lived
// evidence for the presence light only. It never grants or renews a writer.
export function freshnessMs(seconds) {
  return Number.isInteger(seconds) && seconds >= 20 && seconds <= 300 ? seconds * 1000 : 30_000;
}
const maxQuiet = 24 * 60 * 60_000;
const recent = (at, now, freshness) => Number.isSafeInteger(at) && at <= now && now - at < freshness;
const stopped = new Set(['task_complete', 'turn_complete', 'turn_completed', 'turn_aborted']);
const started = new Set(['task_started', 'turn_started']);
const events = new Set(['token_count', 'exec_command_begin', 'exec_command_end', 'patch_apply_begin',
  'patch_apply_end', 'web_search_begin', 'web_search_end', 'mcp_tool_call_begin', 'mcp_tool_call_end']);
const items = new Set(['function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output', 'web_search_call']);
const completed = new Set(['CommandExecution', 'FileChange', 'WebSearch', 'McpToolCall', 'Reasoning',
  'ContextCompaction', 'SubAgentActivity', 'ImageGeneration', 'DynamicToolCall']);

// Desktop records token_count and tool calls without a turn ID. Its structured
// completion and usage records identify both the thread and turn, including
// when a subagent's rollout also contains events inherited from its parent.
function workEvent(record, id) {
  const p = record?.payload;
  if (!p || (p.thread_id != null && p.thread_id !== id)) return false;
  if (record.type === 'response_item') return items.has(p.type);
  if (record.type === 'event_msg' && events.has(p.type)) return true;
  if (p.thread_id !== id || !turnId(p.turn_id)) return false;
  if (record.type === 'token_usage_record') return Number.isSafeInteger(p.usage?.total_tokens) && p.usage.total_tokens > 0;
  return record.type === 'event_msg' && p.type === 'item_completed' && completed.has(p.item?.type);
}
// A still-running pre-0.4.14 watcher treats an ownerless prompt as a closed
// Linux descriptor. Keep both the prompt and its ack outside its scan.
export const windowsPresenceDir = cfg => join(cfg.stateDir, 'windows-presence');
// Separate from hook writes so a recovery scan cannot overwrite a concurrent
// Stop or prompt. Prefer the hook if the timestamps coincide.
const recoveryFile = (cfg, id) => join(windowsPresenceDir(cfg), 'recovered', id + '.json');
export async function latestActivity(cfg, id, hook) {
  const recovered = await json(recoveryFile(cfg, id), null);
  return recovered && (!hook || recovered.changedAt > hook.changedAt) ? recovered : hook;
}

// An editor upgrade, a late-created rollout, or a missed prompt hook can leave
// a registered thread without a reporter. Require a native start with a turn
// ID and recent work in the same turn. File age alone never establishes work.
export async function recoverActivity(cfg, id, settings, previous, now, freshness) {
  if (settings.purpose !== 'upload' || settings.config?.sync_enabled !== true ||
      !settings.instance_id || !settings.device_id) return;
  const state = await json(join(cfg.stateDir, 'lifecycle', id + '.json'), null);
  if (state?.status !== 'active' || state.baseUrl !== cfg.baseUrl || !state.runId || !state.remoteId ||
      state.instanceId !== settings.instance_id || state.externalKey !== settings.device_id + ':codex:' + id ||
      !(Date.parse(state.expiresAt) > now) || (settings.session_id && settings.session_id !== state.remoteId)) return;
  const hook = await json(join(cfg.stateDir, 'sessions', id + '.json'), null);
  if (hook?.session_id !== id || hook.transcript_path !== state.transcript_path ||
      await source(cfg, hook) !== state.transcript_path) return;
  const path = state.transcript_path;
  // Windows can keep the launch-time mtime until the editor closes its
  // write handle. Only the timestamps of native rollout events prove work.
  const activeTurns = new Set();
  for await (const record of rolloutTail(path, () => activeTurns.size > 0)) {
    const { type, turn_id: turn } = record.payload ?? {};
    const at = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
    if (turnId(turn) && turn !== previous?.windows?.turn && recent(at, now, freshness) && workEvent(record, id)) {
      activeTurns.add(turn);
    }
    if (record.type !== 'event_msg') continue;
    if (stopped.has(type)) return;
    if (!started.has(type)) continue;
    if ((record.payload.thread_id != null && record.payload.thread_id !== id) ||
        !turnId(turn) || !Number.isSafeInteger(at) || at > now || now - at >= maxQuiet ||
        (!recent(at, now, freshness) && !activeTurns.has(turn)) ||
        (previous && (at <= previous.changedAt || previous.windows?.turn === turn))) return;
    const windows = { path, at, turn, baseUrl: cfg.baseUrl, instanceId: settings.instance_id,
      deviceId: settings.device_id, recoveredWriter: state.runId, recoveredSession: state.remoteId };
    const activity = { windows, changedAt: at, activity: 'working', run: randomUUID(), closed: false };
    await atomic(recoveryFile(cfg, id), JSON.stringify(activity));
    return activity;
  }
}

const stampFile = (cfg, id) => join(windowsPresenceDir(cfg), 'waits', id + '.json');

// The writer heartbeat runs independently of transcript uploads. Require
// a new, native event attributed to both this thread and its active turn.
// A prompt, presence acknowledgement, file timestamp or wait cannot renew it.
export async function windowsWriterEvent(cfg, id, state, now) {
  if (!cfg.deviceId || !cfg.instanceId || state.owner || !state.remoteId ||
      !(Date.parse(state.expiresAt) > now) || state.externalKey !== cfg.deviceId + ':codex:' + id) return;
  const settings = await json(join(cfg.stateDir, 'settings.json'), null);
  if (settings?.purpose !== 'upload' || settings.config?.sync_enabled !== true ||
      settings.device_id !== cfg.deviceId || settings.instance_id !== cfg.instanceId ||
      (settings.session_id && settings.session_id !== state.remoteId)) return;
  const dir = windowsPresenceDir(cfg);
  const activity = await latestActivity(cfg, id, await json(join(dir, 'activity', id + '.json'), null));
  const prompt = activity?.windows;
  if (!prompt || !turnId(prompt.turn) || activity.closed || activity.activity !== 'working' ||
      !Number.isSafeInteger(prompt.at) || prompt.at > now || prompt.path !== state.transcript_path ||
      prompt.baseUrl !== cfg.baseUrl || prompt.instanceId !== cfg.instanceId || prompt.deviceId !== cfg.deviceId ||
      (prompt.recoveredWriter && (prompt.recoveredWriter !== state.runId || prompt.recoveredSession !== state.remoteId))) return;
  const ack = await json(join(dir, 'activity-acks', id + '.json'), null);
  if (ack?.run === activity.run && (ack.ended || ack.instanceId !== cfg.instanceId || ack.baseUrl !== cfg.baseUrl ||
      ack.windows?.writer !== state.runId || ack.windows?.session !== state.remoteId)) return;
  const hook = await json(join(cfg.stateDir, 'sessions', id + '.json'), null);
  if (hook?.session_id !== id || hook.transcript_path !== prompt.path || await source(cfg, hook) !== prompt.path) return;
  let evidence;
  for await (const record of rolloutTail(prompt.path)) {
    const at = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
    if (!Number.isFinite(at) || at > now) continue;
    if (at < prompt.at) break;
    const p = record.payload;
    if (record.type === 'event_msg' && (started.has(p?.type) || stopped.has(p?.type))) {
      if (stopped.has(p.type) || p.turn_id !== prompt.turn || (p.thread_id && p.thread_id !== id)) return;
      break;
    }
    if (!evidence && p?.thread_id === id && p.turn_id === prompt.turn && at > (state.writerEventAt ?? 0) &&
        recent(at, now, 30_000) && workEvent(record, id)) evidence = at;
  }
  return evidence;
}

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
async function turnStatus(prompt, id, now, waiting, freshness) {
  let active = recent(prompt.at, now, freshness) || waiting;
  for await (const record of rolloutTail(prompt.path)) {
    const at = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
    if (!Number.isFinite(at) || at > now) continue;
    if (at < prompt.at) break;
    const { type, turn_id: turn } = record.payload ?? {};
    const marker = record.type === 'event_msg';
    if (marker && (started.has(type) || stopped.has(type))) {
      if (prompt.turn && turn != null && prompt.turn !== turn) return 'idle';
      if (stopped.has(type)) return 'idle';
      active ||= recent(at, now, freshness);
      break;
    }
    if (prompt.turn && turn != null && prompt.turn !== turn) continue;
    if (workEvent(record, id)) active ||= recent(at, now, freshness);
  }
  if (active) return 'working';
}

// Capture the original prompt once. A previous waiter cannot keep a later
// turn alive, even when both turns share the same native and lifecycle IDs.
export async function windowsWaitReporter(cfg, bound) {
  const activity = await latestActivity(cfg, bound.native_id,
    await json(join(windowsPresenceDir(cfg), 'activity', bound.native_id + '.json'), null));
  const prompt = activity?.windows;
  if (!prompt || activity.closed || activity.activity !== 'working' || prompt.baseUrl !== cfg.baseUrl ||
      prompt.instanceId !== bound.instance_id || prompt.deviceId !== bound.device_id) return;
  return (at, expires) => atomic(stampFile(cfg, bound.native_id), JSON.stringify({
    run: activity.run, writer: bound.run_id, session: bound.session_id, at, expires,
  }));
}

export async function windowsActivity(cfg, id, settings, activity, hook, prior, now, freshness) {
  const prompt = activity.windows;
  if (!prompt || prompt.baseUrl !== cfg.baseUrl || prompt.instanceId !== settings.instance_id ||
      prompt.deviceId !== settings.device_id || settings.config?.sync_enabled !== true || settings.purpose !== 'upload' ||
      hook?.session_id !== id || hook.transcript_path !== prompt.path || !Number.isSafeInteger(prompt.at) ||
      prompt.at > now || (prior?.status === 'quiet' && !(prior.resumeUntil > now))) return;
  const state = await json(join(cfg.stateDir, 'lifecycle', id + '.json'), null);
  if (state?.status !== 'active' || !state.runId || !state.remoteId || state.baseUrl !== cfg.baseUrl ||
      state.instanceId !== prompt.instanceId || state.externalKey !== prompt.deviceId + ':codex:' + id ||
      state.transcript_path !== prompt.path || (settings.session_id && settings.session_id !== state.remoteId) ||
      (prompt.recoveredWriter && (state.runId !== prompt.recoveredWriter || state.remoteId !== prompt.recoveredSession)) ||
      (prior && (prior.writer !== state.runId || prior.session !== state.remoteId))) return;
  const stamp = await json(stampFile(cfg, id), null);
  const waiting = stamp?.run === activity.run && stamp.writer === state.runId && stamp.session === state.remoteId &&
    stamp.at >= prompt.at && recent(stamp.at, now, freshness) && stamp.expires > now;
  const binding = { writer: state.runId, session: state.remoteId };
  if (waiting || Date.parse(state.expiresAt) > now) {
    if (await source(cfg, hook) !== prompt.path) return;
    const status = activity.activity === 'idle' ? 'idle' : await turnStatus(prompt, id, now, waiting, freshness);
    if (status) return { ...binding, status };
  }
  // A quiet subagent wait can outlive the writer lease. Never renew it from
  // here. A later ordinary sync or verified wait must prove the same writer.
  if (activity.activity === 'working' && (prior || now - prompt.at < maxQuiet)) {
    return { ...binding, status: 'quiet', resumeUntil: prior?.resumeUntil ?? now + maxQuiet };
  }
}
