import { join } from 'node:path';
import { lstat, open } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { atomic, call, defaultConfig, json, load, locked, origin } from './instance.mjs';
import { lifecycleFile } from './lifecycle.mjs';
import { writerIsLive } from './local-activity.mjs';
import { windowsWaitReporter } from './windows-presence.mjs';
import { ApprovalError, clarificationSource, command, displayRevision, hash, maxBytes, replyQuestionHash, redactApproval, requireValue, uuid } from './approval-input.mjs';

const retryable = status => !status || status === 429 || status >= 500;
const briefOutage = error => [502, 503, 504].includes(error.status) || (!error.status &&
  (error instanceof TypeError || error.name === 'TimeoutError' ||
    ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE'].includes(error.code)));
const uncertainDelivery = 'DELIVERY_UNCERTAIN_RECONCILE_LOCALLY';
const knownErrors = new Set(['SESSION_LOCK_REQUIRED', 'SESSION_RUN_ENDED', 'WAIT_EXPIRED', 'STALE_REVISION',
  'SESSION_READ_ONLY', 'SESSION_OUTSIDE_CONNECTION_SCOPE', 'SYNC_DISABLED', 'BINDING_CHANGED',
  'INSTANCE_CREDENTIAL_REJECTED', 'LOCAL_ACTION_REQUIRED', 'NOT_BOUND_TO_WAITER', 'REQUEST_ID_REUSED',
  'CANNOT_CLARIFY', 'INVALID_PREVIEW', 'DEMO_UNAVAILABLE', 'BRANCH_SOURCE_UNAVAILABLE', 'INVALID_EXPIRY', 'ALREADY_HANDLED', 'REVISION_NOT_REQUESTED', 'DECISION_MISMATCH']);

function envelope({ native_id, run_id, session_id, task_id }, action) {
  const body = { native_id, run_id, session_id, task_id, ...action };
  if (action.action === 'create') body.capabilities = ['decision.wait.v1', 'decision.clarify.v1'];
  requireValue(Buffer.byteLength(JSON.stringify(body)) <= maxBytes, 'REQUEST_TOO_LARGE');
  return body;
}

export async function approvalBinding(cfg, native) {
  requireValue(uuid(native), 'CODEX_THREAD_ID_REQUIRED');
  const settings = await json(join(cfg.stateDir, 'settings.json'));
  const state = await json(lifecycleFile(cfg, native));
  requireValue(settings?.config?.sync_enabled === true, 'SYNC_DISABLED');
  const prefix = settings.device_id + ':codex:';
  requireValue(settings.instance_id && settings.instance_id === state.instanceId && state.baseUrl === cfg.baseUrl &&
    settings.device_id && state.externalKey?.startsWith(prefix) &&
    state.externalKey.slice(prefix.length).toLowerCase() === native.toLowerCase() &&
    state.status === 'active' && uuid(state.runId) && state.remoteId && state.taskId, 'ACTIVE_BOUND_RUN_REQUIRED');
  if (state.owner) requireValue(await writerIsLive(state.owner), 'WRITER_CLOSED');
  return {
    native_id: native.toLowerCase(), run_id: state.runId.toLowerCase(), session_id: state.remoteId, task_id: state.taskId,
    device_id: settings.device_id, instance_id: state.instanceId, origin: origin(cfg.baseUrl), external_key: state.externalKey,
  };
}

// An explicit local wait can extend its active lease. It may never start a
// lifecycle or obtain a replacement lease after a writer change.
function connection(cfg, native, bound, deadline, { request, now, sleep, progress, platform }) {
  const parent = process.ppid;
  const { native_id, run_id, session_id, task_id } = bound;
  const reporter = platform === 'win32' ? windowsWaitReporter(cfg, bound).catch(() => undefined) : null;
  let nextHeartbeat = 0;
  let leaseExpires = Infinity;
  let progressDue;
  async function recheck() {
    // A container's foreground process can legitimately be PID 1.
    requireValue(process.ppid === parent && parent > 0, 'CALLER_CLOSED');
    try { process.kill(parent, 0); } catch { throw new ApprovalError('CALLER_CLOSED'); }
    const fresh = await load(cfg.configFile);
    requireValue(fresh.stateDir === cfg.stateDir && hash(await approvalBinding(fresh, native)) === hash(bound), 'BINDING_CHANGED');
    requireValue(now() < deadline, 'QUESTION_EXPIRED');
    requireValue(now() < leaseExpires, 'WRITER_LEASE_EXPIRED');
    return fresh;
  }
  async function post(route, body, recoverBy = Infinity) {
    requireValue(Buffer.byteLength(JSON.stringify(body)) <= maxBytes, 'REQUEST_TOO_LARGE');
    for (let attempt = 0; ; attempt++) {
      if (attempt && body.action === 'poll') await heartbeat(recoverBy);
      const current = await recheck();
      const remaining = Math.min(deadline, leaseExpires, recoverBy) - now();
      requireValue(remaining > 0, 'WAIT_RECOVERY_EXPIRED');
      try {
        return await call(current, route, body, request, Math.min(remaining, 8000));
      } catch (error) {
        const recover = Number.isFinite(recoverBy) && briefOutage(error);
        const pause = Math.min((attempt + 1) * 1000, 3000);
        const denied = error.code === 'LOCAL_ACTION_REQUIRED' ||
          (['poll', 'heartbeat'].includes(body.action) && knownErrors.has(error.code));
        if (denied || !retryable(error.status) || attempt >= (recover ? 9 : 2) ||
            now() + pause >= Math.min(leaseExpires, recoverBy)) {
          const cause = error.status ? 'HTTP_' + error.status : 'NETWORK_OR_RESPONSE_FAILURE';
          const detail = knownErrors.has(error.code) ? '_' + error.code : '';
          throw new ApprovalError(body.action.toUpperCase() + '_' + cause + detail);
        }
        await sleep(Math.min(pause, Math.max(0, deadline - now())));
      }
    }
  }
  async function heartbeat(recoverBy) {
    if (now() < nextHeartbeat) return;
    const result = await post('lifecycle', { native_id, run_id, action: 'heartbeat' }, nextHeartbeat ? recoverBy : Infinity);
    await recheck();
    requireValue(result?.session_id === session_id && result.task_id === task_id && result.external_key === bound.external_key &&
      result.lease?.run_id === run_id && Date.parse(result.lease.expires_at) > now(), 'HEARTBEAT_MISMATCH');
    leaseExpires = Date.parse(result.lease.expires_at);
    progressDue = { at: now(), expires: leaseExpires };
    nextHeartbeat = progressDue.at + 18000;
  }
  async function send(action) {
    // Only a confirmed poll and its ongoing heartbeat share a restart window.
    // A successful heartbeat cannot restart the window or announce an open item.
    const recoverBy = action.action === 'poll' ? now() + 25_000 : Infinity;
    await heartbeat(recoverBy);
    const result = await post('approvals', envelope(bound, action), recoverBy);
    await recheck();
    return result?.item;
  }
  // A heartbeat proves the writer is live, but the board may not have a question yet.
  // Announce only a verified, journaled question that is still open.
  async function announceWaiting(item) {
    if (!progressDue || item.state !== 'open') return;
    // Only the existing verified heartbeat of this open, journaled request
    // can extend Windows activity. Never publish the question or decision.
    const report = reporter && await reporter;
    if (report) await report(progressDue.at, progressDue.expires).catch(() => {});
    progressDue = undefined;
    // The folder also contains uploads removed from later option sets.
    const hasPage = question => Array.isArray(question?.options) &&
      question.options.some(o => uuid(o?.demo?.asset_id) && o.demo.asset_id[14] === '8');
    const uploaded = hasPage(item.question) || (Array.isArray(item.history) && item.history.some(entry =>
      (entry?.action === 'create' || entry?.action === 'revise') && hasPage(entry.question)));
    progress({ event: 'waiting', id: item.id, board: bound.origin + '/approvals?id=' + item.id,
      ...(uploaded && {approval_folder: bound.origin + '/artifacts?approval_folder=' + item.id}),
      remaining_seconds: Math.ceil((deadline - now()) / 1000) });
  }
  return { send, recheck, announceWaiting };
}

function verify(item, record, bound) {
  requireValue(item?.id === record.id && item.revision === record.revision && item.agent === 'codex' &&
    ['run_id', 'session_id', 'task_id', 'device_id'].every(key => item[key] === bound[key]) &&
    bound.external_key === item.device_id + ':codex:' + item.native_id &&
    Date.parse(item.expires_at) === Date.parse(record.expires_at) &&
    (item.project_id === null || typeof item.project_id === 'string') &&
    (record.project_id === undefined || item.project_id === record.project_id), 'STALE_OR_MISBOUND_REPLY');
  displayRevision(item);
  requireValue(replyQuestionHash(item.question) === record.question_hash, 'QUESTION_CHANGED');
}

function decisionHash(item) {
  const decision = item.decision;
  requireValue(uuid(decision?.id) && item.question.options.some(o => o.id === decision.choice_id) &&
    typeof decision.reason === 'string' && decision.reason.length <= 2000 &&
    Number.isFinite(Date.parse(decision.at)), 'INCONSISTENT_DECISION');
  return hash([decision.id, decision.choice_id, decision.reason, decision.at]);
}

// An exclusive seal prevents two copies of the result escaping even if a
// process dies while recovering a stale lock. An uncertain stdout delivery
// must be reconciled manually. Never infer success from an old remote claim.
async function seal(path, ref, decisionId) {
  let handle;
  try {
    handle = await open(path + '.sealed', 'wx', 0o600);
    await handle.writeFile(JSON.stringify({ ...ref, decision_id: decisionId }));
    await handle.sync();
  } catch {
    throw new ApprovalError(uncertainDelivery);
  } finally {
    await handle?.close();
  }
}

// A crash can leave the exclusive receipt ahead of the journal. Recover
// only the reference, without retrying the acknowledgement or the choice.
async function recoverDelivery(path, previous) {
  const file = path + '.sealed';
  let info;
  try {
    info = await lstat(file);
  } catch (error) {
    if (error.code === 'ENOENT' && previous?.phase !== 'sealed') return null;
    throw new ApprovalError(uncertainDelivery);
  }
  requireValue(info.isFile() && info.size > 0 && info.size <= maxBytes, uncertainDelivery);
  let receipt;
  try { receipt = await json(file); } catch { throw new ApprovalError(uncertainDelivery); }
  requireValue(['acking', 'sealed'].includes(previous?.phase) && uuid(previous.decision_id) &&
    Number.isSafeInteger(previous.revision) && previous.revision > 0 &&
    receipt?.id === previous.id && receipt.revision === previous.revision &&
    receipt.decision_id === previous.decision_id && Object.keys(receipt).length === 3, uncertainDelivery);
  if (previous.phase === 'acking') {
    await atomic(path, JSON.stringify({ ...previous, phase: 'sealed' }));
  }
  return { event: 'reconcile', id: previous.id, revision: previous.revision, decision_id: previous.decision_id };
}

async function transact(path, cfg, bound, input, runtime) {
  const { now, sleep, native } = runtime;
  const id = input.id;
  const previous = await json(path, null);
  if (previous) {
    requireValue(previous.id === id && previous.binding_hash === hash(bound), 'REQUEST_BELONGS_TO_DIFFERENT_RUN');
  }
  const recovered = await recoverDelivery(path, previous);
  if (recovered) return recovered;
  if (!previous) requireValue(input.action === 'create', 'NO_LOCAL_REQUEST');
  const deadline = Date.parse(previous?.expires_at ?? input.expires_at);
  requireValue(deadline > now() && deadline - now() <= 86400000, 'EXPIRY_OUTSIDE_24_HOURS');
  const { send, recheck, announceWaiting } = connection(cfg, native, bound, deadline, runtime);
  let record = previous;
  async function persist(patch) {
    record = { ...record, ...patch };
    await atomic(path, JSON.stringify(record));
  }
  if (input.action === 'create' || input.action === 'revise') {
    // Reject an oversized encoded body, including the writer binding, before
    // creating a posting journal that would require retrying the same bytes.
    envelope(bound,input);
    const creating = input.action === 'create';
    const revision = creating ? 1 : input.revision + 1;
    const request_hash = hash(input);
    const next = { ...record, id, revision, expires_at: new Date(deadline).toISOString(),
      binding_hash: hash(bound), request_hash, question_hash: hash(input.question) };
    if (!record) await persist({ ...next, phase: 'posting' });
    if (record.revision === revision) {
      requireValue(record.request_hash === request_hash, 'REQUEST_CONTENT_CHANGED');
    } else {
      requireValue(!creating && record.phase === 'waiting' && record.revision === input.revision, 'STALE_REVISION');
    }
    // Keep the prior confirmed revision usable if a concurrent answer wins
    // the race. A lost revision response is recovered with the same input.
    if (record.phase === 'posting' || record.revision !== revision) {
      const item = await send(input);
      verify(item, next, bound);
      await persist({ ...next, phase: 'waiting', project_id: item.project_id });
      await announceWaiting(item);
    }
  }
  requireValue(record.phase !== 'posting', 'RETRY_ORIGINAL_FILE');
  const ref = { id, revision: record.revision };
  if (input.action === 'cancel') {
    requireValue(record.phase === 'waiting' && input.revision === record.revision, 'STALE_CANCELLATION');
    const item = await send(input);
    verify(item, record, bound);
    requireValue(item.state === 'cancelled', 'CANCELLATION_NOT_CONFIRMED');
    await persist({ phase: 'cancelled' });
    return { ...ref, event: 'cancelled' };
  }
  requireValue(['waiting', 'consuming', 'acking'].includes(record.phase), 'REQUEST_CLOSED');
  while (true) {
    const action = { waiting: 'poll', consuming: 'consume', acking: 'ack' }[record.phase];
    const item = await send({ ...ref, action, ...(record.decision_id && { decision_id: record.decision_id }) });
    verify(item, record, bound);
    if (action === 'poll') {
      if (item.state === 'open') {
        await announceWaiting(item);
        await sleep(Math.max(0, Math.min(4000, deadline - now())));
        continue;
      }
      if (item.state === 'clarification') {
        requireValue(typeof item.clarification === 'string' && item.clarification.trim() &&
          item.clarification.length <= 2000, 'MISSING_CLARIFICATION');
        return { ...ref, event: 'clarification', text: redactApproval(item.clarification),
          ...displayRevision(item), ...clarificationSource(item) };
      }
      if (['local', 'offline', 'expired', 'cancelled'].includes(item.state)) {
        return { ...ref, event: 'local_action_required', cause: item.state };
      }
      requireValue(item.state === 'answered', 'UNEXPECTED_STATE_RECONCILE_LOCALLY');
      const decision_hash = decisionHash(item);
      await persist({ phase: 'consuming', decision_id: item.decision.id, decision_hash });
      continue;
    }
    requireValue(record.decision_hash === decisionHash(item), 'DECISION_CHANGED_RECONCILE_LOCALLY');
    if (action === 'consume') {
      requireValue(item.state === 'claimed', 'CLAIM_NOT_CONFIRMED');
      await persist({ phase: 'acking' });
      continue;
    }
    requireValue(item.state === 'consumed', 'ACK_NOT_CONFIRMED');
    await seal(path, ref, record.decision_id);
    await persist({ phase: 'sealed' });
    await recheck();
    return { ...ref, event: 'decision', ...displayRevision(item), decision_id: record.decision_id,
      choice_id: item.decision.choice_id, reason: redactApproval(item.decision.reason) };
  }
}

export async function waitForApproval(args, { native = process.env.CODEX_THREAD_ID, configFile = defaultConfig,
  request = fetch, now = Date.now, sleep = delay, progress = () => {}, platform = process.platform } = {}) {
  const input = await command(args);
  const cfg = await load(configFile);
  const bound = await approvalBinding(cfg, native);
  const path = join(cfg.stateDir, 'approvals', input.id + '.json');
  const result = await locked(path + '.lock', () =>
    transact(path, cfg, bound, input, { native, request, now, sleep, progress, platform }));
  requireValue(result, 'ALREADY_WAITING');
  return result;
}
