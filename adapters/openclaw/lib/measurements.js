import { hidden, isVisibleMessage, messageTimestamp, normalizeMessage } from "./messages.js";
import { channelToolKind } from "./tool-kinds.mjs";
import { actionDetails } from "./shared-actions.mjs";

const time = n => Number.isSafeInteger(n) && n >= 946684800000 && n <= 4102444800000 ? n : undefined;
const duration = n => Number.isFinite(n) && n >= 0 && n <= 2678400000 ? Math.round(n) : undefined;
const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647 ? n : undefined;
const id = v => typeof v === "string" && v.length && v.length <= 512 ? v : undefined;
const defined = o => Object.fromEntries(Object.entries(o).filter(([,v]) => v !== undefined));

// Pi excludes cache reads and writes from input. OpenAI already includes them.
export function usageOf(u) {
  if (!u || typeof u !== "object") return;
  const openai = u.prompt_tokens != null || u.input_tokens != null;
  const cached = count(openai ? (u.prompt_tokens_details ?? u.input_tokens_details)?.cached_tokens : u.cacheRead);
  const fresh = count(openai ? u.prompt_tokens ?? u.input_tokens : u.input);
  const input = fresh === undefined || openai ? fresh : count(fresh + (cached ?? 0) + (count(u.cacheWrite) ?? 0));
  const output = count(u.completion_tokens ?? u.output_tokens ?? u.output);
  const reasoning = count((u.completion_tokens_details ?? u.output_tokens_details)?.reasoning_tokens ?? u.reasoning);
  const total = count(u.totalTokens ?? u.total_tokens ?? u.total);
  const usage = defined({input, output, cached, reasoning, total});
  if (!Object.values(usage).some(n => n > 0)) return;
  if (cached > input || reasoning > output) return;
  if (total !== undefined && ((input != null && output != null && total !== input + output) ||
      total < (input ?? cached ?? 0) + (output ?? reasoning ?? 0))) return;
  return usage;
}

function toolDetail(name, args, details) {
  const kind = channelToolKind(name);
  if (!kind) return {tool: "other"};
  const detail = {name};
  if (kind === "exec_command") {
    const commands = actionDetails({type: "function_call", name: "exec_command", arguments: args})?.commands;
    if (commands) detail.commands = commands;
  }
  if (kind === "web") {
    const list = v => Array.isArray(v) ? v.slice(0,32) : [];
    const sources = actionDetails({type: "function_call", name: "web_search", arguments: args,
      url: details?.url, results: list(details?.results),
      sources: [details?.finalUrl, ...list(details?.sources), ...list(details?.citations)]})?.sources;
    if (sources) detail.sources = sources;
  }
  return {tool: kind, detail};
}

function interval(start, end) {
  if (time(start) && time(end) && duration(end-start) !== undefined) {
    return {start_ms:start, end_ms:end, duration_ms:end-start};
  }
  return defined({end_ms:time(end)});
}

// Only timing, boolean status and allowlisted labels live between hooks. Never
// keep the platform event, argument object, original URL or tool response.
export class TurnMeasurements {
  constructor(now = Date.now) {
    this.now = now;
    this.observations = new Map();
  }
  put(scope, key, value) {
    const data = this.observations.get(scope) ?? new Map();
    data.set(key, value);
    if (data.size > 384) data.delete(data.keys().next().value);
    this.observations.set(scope, data);
    if (this.observations.size > 64) this.observations.delete(this.observations.keys().next().value);
  }
  observeMessage(row, scope) {
    const m = normalizeMessage(row);
    const start = time(messageTimestamp(m));
    if (m?.role === "assistant" && isVisibleMessage(m) && start) this.put(scope, "m:" + start, this.now());
  }
  observeTool(event, ctx) {
    const key = id(event?.toolCallId ?? ctx?.toolCallId);
    if (!key) return;
    this.put(ctx.sessionKey, "t:" + key, {
      session: id(ctx.sessionId), end: this.now(), duration: duration(event.durationMs),
      failed: !!(event.error || event.result?.isError || event.result?.details?.error),
      ...toolDetail(event.toolName, event.params, event.result?.details),
    });
  }
  finish(event, ctx, anchors) {
    const observed = this.observations.get(ctx.sessionKey);
    this.observations.delete(ctx.sessionKey);
    const end = time(this.now());
    const elapsed = duration(event.durationMs);
    const rows = event.messages;
    let first = rows.length-1;
    while (first >= 0 && normalizeMessage(rows[first])?.role !== "user") first--;
    if (first < 0 || !end || !isVisibleMessage(normalizeMessage(rows[first]))) return [];
    const start = elapsed === undefined ? undefined : time(end-elapsed);
    const result = [{kind:"round", state:event.success === false ? "failed" : event.success === true ? "complete" : "unknown",
      index:0, ...interval(start, end)}];
    const calls = new Map();
    const steps = [];
    const seen = new Set();
    for (let i=first+1; i<rows.length && steps.length < 199; i++) {
      const m = normalizeMessage(rows[i]);
      if (!m || !isVisibleMessage(m)) continue;
      const at = time(messageTimestamp(m));
      if (m.role === "assistant" && m.model !== "delivery-mirror") {
        const key = id(m.id ?? m.message_id ?? m.idempotencyKey);
        if (key && seen.has(key)) continue;
        if (key) seen.add(key);
        const step = {kind:"model", index:anchors.get(i) ?? 0, start:at, end:observed?.get("m:" + at),
          state:m.stopReason === "error" ? "failed" : m.stopReason === "aborted" ? "cancelled" : "complete",
          usage:usageOf(m.usage), tools:[]};
        steps.push(step);
        const parts = Array.isArray(m.content) ? m.content.filter(p => p?.type === "toolCall" || p?.type === "tool_use") : [];
        if (Array.isArray(m.tool_calls)) parts.push(...m.tool_calls.slice(0,199));
        for (const part of parts) {
          if (steps.length >= 199) break;
          if (!part || hidden(part) || hidden(part.function)) continue;
          const call = part.function ?? part;
          const callId = id(part.id ?? part.call_id);
          if (callId && calls.has(callId)) continue;
          const hook = callId && observed?.get("t:" + callId);
          const live = hook && (!hook.session || hook.session === ctx.sessionId) && hook.end >= (at ?? start ?? 0) ? hook : null;
          const tool = {kind:"tool", index:step.index, state:live ? live.failed ? "failed" : "complete" : "unknown",
            end:live?.end, duration:live?.duration, ...toolDetail(call.name, call.arguments ?? call.input)};
          if (live?.detail?.name && live.detail.name === tool.detail?.name) tool.detail = {...tool.detail, ...live.detail};
          steps.push(tool);
          step.tools.push(tool);
          if (callId) calls.set(callId, tool);
        }
      } else if (m.role === "toolResult" || m.role === "tool") {
        const key = id(m.toolCallId ?? m.tool_call_id);
        const tool = calls.get(key);
        if (!tool) continue;
        calls.delete(key);
        if (m.toolName && tool.detail && m.toolName !== tool.detail.name) continue;
        tool.state = m.isError || m.details?.error || tool.state === "failed" ? "failed" : "complete";
        tool.end ??= at;
        tool.duration ??= duration(m.details?.durationMs ?? (m.details?.cached ? undefined : m.details?.tookMs));
        if (tool.tool === "web") {
          const sources = toolDetail(tool.detail.name, undefined, m.details).detail.sources;
          if (sources) tool.detail.sources = [...new Set([...(tool.detail.sources ?? []),...sources])].slice(0,4);
        }
      }
    }
    for (const step of steps) {
      if (step.kind === "tool") {
        const span = interval(step.end-step.duration, step.end);
        result.push(defined({kind:step.kind, state:step.state, index:step.index, ...span,
          duration_ms:step.duration, tool:step.tool, detail:step.detail}));
        continue;
      }
      // A Pi timestamp marks the start of inference. Without a write hook,
      // the first observed tool start or the final agent_end is the upper bound.
      const starts = step.tools.map(t => time(t.end-t.duration)).filter(t => t >= step.start);
      const finish = step.end ?? (starts.length ? Math.min(...starts) : step === steps.at(-1) ? end : undefined);
      const span = interval(step.start, finish);
      result.push(defined({kind:"model", index:step.index, state:step.state, ...span,
        action:span.start_ms ? "response_elapsed" : undefined, usage:step.usage}));
    }
    return result;
  }
}
