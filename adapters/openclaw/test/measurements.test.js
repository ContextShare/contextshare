import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createPlugin } from "../index.js";
import { TurnMeasurements, usageOf } from "../lib/measurements.js";
import { DiskQueue } from "../lib/queue.js";
import { extractTurn } from "../lib/turns.js";
import { fakeApi, fakePcp, ownerCtx } from "./helpers.js";

const base = Date.UTC(2026, 2, 13);
const user = { role: "user", content: "please check", timestamp: base };
const reply = { role: "assistant", content: "done", timestamp: base + 700 };
const call = (id, name, args = {}) => ({ type: "toolCall", id, name, arguments: args });
const result = (id, name, ms, details) => ({
  role: "toolResult", toolCallId: id, toolName: name, timestamp: base + ms, details,
  content: [{ type: "text", text: "SENSITIVE tool output" }],
});

function measure(messages, event = {}, tracker = new TurnMeasurements(() => base + 1000)) {
  const anchors = new Map();
  extractTurn(messages, anchors);
  return tracker.finish({ messages, ...event }, ownerCtx(), anchors);
}

// In 2026.3.13 the input token count in a Pi message excludes both caches.
// The OpenAI-compatible gateway emits all-zero placeholders on some routes.
test("usage includes both Pi caches once and leaves OpenAI prompt counts intact", () => {
  assert.deepEqual(usageOf({ input: 10, output: 6, cacheRead: 5, cacheWrite: 8, totalTokens: 29 }),
    { input: 23, output: 6, cached: 5, total: 29 });
  assert.deepEqual(usageOf({ prompt_tokens: 23, completion_tokens: 6, total_tokens: 29,
    prompt_tokens_details: { cached_tokens: 5 }, completion_tokens_details: { reasoning_tokens: 3 } }),
    { input: 23, output: 6, cached: 5, reasoning: 3, total: 29 });
  assert.deepEqual(usageOf({ input_tokens: 23, output_tokens: 6, input_tokens_details: { cached_tokens: 5 } }),
    { input: 23, output: 6, cached: 5 });
  assert.deepEqual(usageOf({ output: 4 }), { output: 4 });
  for (const invalid of [
    null, {}, { input: -1, output: Infinity }, { input: 2 ** 32 }, { output: 1.5 },
    { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, totalTokens: 0 },
    { input: 4, output: 3, totalTokens: 6 }, { output: 3, reasoning: 4 },
    { input_tokens: 1, input_tokens_details: { cached_tokens: 2 } },
  ]) assert.equal(usageOf(invalid), undefined);
});

test("parallel calls use the first start as the response boundary and keep each duration", () => {
  const steps = measure([user,
    { role: "assistant", timestamp: base + 100, usage: { input: 2, output: 1 },
      content: [call("a", "read"), call("b", "exec", { command: "npm test" })] },
    result("b", "exec", 450, { durationMs: 150 }),
    result("a", "read", 600, { durationMs: 350 }),
    reply,
  ], { durationMs: 950, success: true });
  assert.deepEqual(steps.map(e => [e.kind, e.index, e.start_ms - base, e.duration_ms, e.action]), [
    ["round", 0, 50, 950, undefined], ["model", 0, 100, 150, "response_elapsed"],
    ["tool", 0, 250, 350, undefined], ["tool", 0, 300, 150, undefined],
    ["model", 1, 700, 300, "response_elapsed"],
  ]);
  assert.deepEqual(steps.filter(e => e.usage).map(e => e.usage), [{ input: 2, output: 1 }]);
  assert.deepEqual(steps[3].detail, { name: "exec", commands: ["npm test"] });
});

test("cache hits ignore stale tookMs and web sources only come from structured fields", () => {
  const steps = measure([user,
    { role: "assistant", timestamp: base + 100, content: [
      call("a", "web_search", { query: "https://example.org/SENSITIVE" }),
      call("b", "web_fetch", { url: "https://example.com/start?q=SENSITIVE" }),
    ] },
    result("a", "web_search", 400, { cached: true, tookMs: 99999,
      results: [{ url: "https://example.com/result?key=SENSITIVE", title: "SENSITIVE" }],
      citations: ["https://example.com/cite#SENSITIVE", { url: "https://example.com/result" }],
      sources: [{ url: "https://example.org/doc" }, { url: "https://example.org/private/SENSITIVE" }],
    }),
    result("b", "web_fetch", 500, { finalUrl: "https://example.com/end?SENSITIVE", tookMs: 100 }),
    reply,
  ]);
  const [, , search, fetch] = steps;
  assert.equal(search.duration_ms, undefined);
  assert.equal(search.start_ms, undefined);
  assert.equal(fetch.duration_ms, 100);
  assert.deepEqual(new Set(search.detail.sources), new Set([
    "https://example.com/result", "https://example.org/doc", "https://example.com/cite",
  ]));
  assert.equal(search.detail.sources.length, 3);
  assert.deepEqual(fetch.detail.sources, ["https://example.com/start", "https://example.com/end"]);
  assert.doesNotMatch(JSON.stringify(steps), /SENSITIVE/);
});

test("measurement errors, aborts and missing times do not invent tokens or response waits", () => {
  const events = measure([user,
    { role: "assistant", stopReason: "error", timestamp: "garbage", errorMessage: "SENSITIVE",
      content: [call("a", "exec"), call("b", "custom_SENSITIVE")] },
    { ...result("a", "exec", 300, { durationMs: -1 }), isError: true },
    { ...reply, stopReason: "aborted", timestamp: base + 2000 },
  ], { durationMs: NaN, success: false });
  assert.deepEqual(events.map(e => e.state), ["failed", "failed", "failed", "unknown", "cancelled"]);
  assert.equal(events[3].tool, "other");
  assert.ok(events.every(e => !e.action && !e.usage && e.duration_ms === undefined));
  assert.doesNotMatch(JSON.stringify(events), /SENSITIVE/);
});

test("only the last turn contributes and duplicate OpenAI calls, result records and mirrors count once", () => {
  const assistant = { role: "assistant", id: "reply", content: "first", usage: { total_tokens: 21 },
    tool_calls: Array(2).fill({ id: "a", function: { name: "exec", arguments: '{"command":"ls -a"}' } }) };
  const tool = { role: "tool", tool_call_id: "a", details: { durationMs: 17 }, timestamp: base + 500 };
  const events = measure([user, { ...reply, usage: { total: 999 } }, user, assistant, assistant, tool,
    { ...tool, isError: true }, { ...reply, provider: "openclaw", model: "delivery-mirror", content: "first" }, reply,
  ]);
  assert.deepEqual(events.map(e => [e.kind, e.index, e.usage?.total]),
    [["round", 0, undefined], ["model", 1, 21], ["tool", 1, undefined], ["model", 2, undefined]]);
  assert.deepEqual(events[2].detail, { name: "exec", commands: ["ls"] });
  assert.equal(events[2].state, "complete");
});

test("hidden assistant rows and private tool parts are excluded from measurements", () => {
  const hidden = { ...reply, content: [call("hidden", "web_search", { url: "https://example.org/hidden" })],
    usage: { input: 999 } };
  const events = measure([user, { ...hidden, hidden: true }, { ...hidden, channel: "analysis" },
    { ...hidden, provenance: { kind: "inter_session" } }, { ...hidden, provenance: { kind: "internal_system" } },
    { ...reply, content: [{ type: "text", text: "visible" }, { ...call("x", "exec"), hidden: true },
      { ...call("y", "web_search"), channel: "analysis" }] },
  ]);
  assert.deepEqual(events.map(e => e.kind), ["round", "model"]);
  assert.equal(events[1].usage, undefined);
});

test("hook observations stay scoped to one session and are consumed once", () => {
  let now = base + 400;
  const tracker = new TurnMeasurements(() => now);
  const ctx = ownerCtx();
  const assistant = { role: "assistant", timestamp: base + 100, content: [call("a", "exec")] };
  tracker.observeMessage(assistant, ctx.sessionKey);
  tracker.observeTool({ toolName: "exec", toolCallId: "a", durationMs: 200, params: { command: "ls" } },
    { ...ctx, sessionId: "another-session" });
  tracker.observeTool({ toolName: "exec", toolCallId: "a", durationMs: 100, params: { command: "cd" } },
    { ...ctx, sessionKey: "another-key" });
  now = base + 1000;
  const [, model, tool] = measure([user, assistant], {}, tracker);
  assert.equal(model.duration_ms, 300);
  assert.equal(tool.state, "unknown");
  assert.equal(tool.detail.commands, undefined);
  assert.equal(measure([user, assistant], {}, tracker)[1].duration_ms, undefined);
});

function gateway({ config = {}, response = {}, linked = true, token = "pcps_test", file = null } = {}) {
  let now = base;
  const pcp = fakePcp({ linked });
  const api = fakeApi({ statsEnabled: true, contextEnabled: false, claimsEnabled: false, ...config });
  const queue = new DiskQueue({ file, now: () => now });
  const fetch = async (url, init) => {
    const reply = await pcp.fetch(url, init);
    if (!reply.ok || !url.pathname.endsWith("/grants")) return reply;
    const grant = await reply.json();
    return { ...reply, json: async () => ({ ...grant, stats_version: 1,
      expires_at: new Date(now + 600_000).toISOString(), ...response }) };
  };
  const plugin = createPlugin(api.api, { fetch, token, queue, startTimer: false, now: () => now });
  return {
    ...api, plugin, pcp, queue, at(ms) { now = base + ms; },
    start: (ctx = ownerCtx()) => api.hook("before_prompt_build")({ messages: [] }, ctx),
    async finish(messages = [user, reply], ctx = ownerCtx()) {
      api.hook("agent_end")({ messages, success: true, durationMs: now - base }, ctx);
      await plugin.flush();
    },
    syncs: () => pcp.calls.filter(c => c.pathname.endsWith("/sync")).map(c => c.body),
  };
}

test("native hooks measure the write boundary and strip command arguments, raw errors and tool output", async () => {
  const g = gateway();
  const ctx = ownerCtx();
  await g.start();
  const assistant = { role: "assistant", timestamp: base + 100, content: [call("a", "exec")],
    usage: { input: 7, output: 5, cacheRead: 8, totalTokens: 20 } };
  g.at(250);
  assert.equal(g.hook("before_message_write")({ message: assistant }, { sessionKey: ctx.sessionKey }), undefined);
  g.at(600);
  await g.hook("after_tool_call")({ toolName: "exec", toolCallId: "a", durationMs: 300,
    params: { command: "cd /SENSITIVE && ls && python -m pytest SENSITIVE && npm run dev" },
    error: "SENSITIVE", result: { details: { aggregated: "SENSITIVE" } } }, ctx);
  g.at(900);
  g.hook("before_message_write")({ message: reply }, { sessionKey: ctx.sessionKey });
  g.at(1000);
  await g.finish([user, assistant, result("a", "exec", 601, { durationMs: 289 }), reply]);
  const [body] = g.syncs();
  assert.deepEqual(body.messages.map(m => m.content), [user.content, reply.content]);
  assert.deepEqual(body.measurements.map(e => [e.kind, e.state, e.duration_ms]), [
    ["round", "complete", 1000], ["model", "complete", 150], ["tool", "failed", 300], ["model", "complete", 200],
  ]);
  assert.deepEqual(body.measurements[2].detail.commands, ["cd", "ls", "python -m pytest", "npm run dev"]);
  assert.equal(body.measurements[1].usage.total, 20);
  assert.doesNotMatch(JSON.stringify([body, g.warnings]), /SENSITIVE/);
});

test("Stats require a live linked and permitted direct grant plus local opt-in", async () => {
  for (const opts of [
    { config: { statsEnabled: undefined } }, { config: { statsEnabled: false } }, { config: { statsEnabled: "true" } },
    { response: { stats_version: undefined } }, { response: { stats_version: 2 } }, { linked: false },
    { config: { ownerBoundChannels: ["telegram"], ownerPrincipals: ["telegram:777"] } },
    { expired: true }, { skippedStart: true },
  ]) {
    const g = gateway(opts);
    if (!opts.skippedStart) await g.start();
    g.at(opts.expired ? 610_000 : 1000);
    await g.finish();
    assert.equal(g.syncs().length, 1);
    assert.ok(!("measurements" in g.syncs()[0]), JSON.stringify(opts));
  }
  for (const sessionKey of ["agent:main:telegram:group:100", "agent:main:pcp:grt_" + "a".repeat(48), "agent:main:main"]) {
    const g = gateway();
    const ctx = { ...ownerCtx(), sessionKey };
    await g.start(ctx);
    await g.finish([user, reply], ctx);
    assert.equal(g.syncs().length, 0);
  }
  const disabled = gateway({ config: { syncEnabled: false } });
  await disabled.start();
  await disabled.finish();
  assert.equal(disabled.hooks.has("before_message_write"), false);
  assert.deepEqual(disabled.syncs(), []);
  const missing = gateway({ token: "" });
  assert.equal(missing.plugin.enabled, false);
  assert.deepEqual([...missing.hooks.keys()], ["before_tool_call"]);
});

test("a shared routing key cannot carry Stats over to another channel principal", async () => {
  const g = gateway();
  await g.start(ownerCtx("telegram"));
  g.at(1000);
  await g.finish([user, reply], ownerCtx("openclaw-weixin"));
  assert.equal(g.syncs().length, 1);
  assert.equal(g.syncs()[0].measurements, undefined);
  assert.equal([...g.pcp.synced.values()][0].home, "ses_home_wx");
});

test("malformed optional telemetry never prevents sync or exposes the error payload", async () => {
  const g = gateway();
  await g.start();
  const ctx = ownerCtx();
  const cannotRead = () => { throw new Error("SENSITIVE"); };
  const broken = Object.defineProperty({}, "message", { get: cannotRead });
  assert.equal(g.hook("before_message_write")(broken, ctx), undefined);
  await g.hook("after_tool_call")(Object.defineProperty({ toolName: "exec", toolCallId: "bad" },
    "params", { get: cannotRead }), ctx);
  await g.finish([user, Object.defineProperty({ ...reply }, "usage", { get: cannotRead })]);
  assert.equal(g.syncs().length, 1);
  assert.deepEqual(g.syncs()[0].messages.map(m => m.content), [user.content, reply.content]);
  assert.equal(g.syncs()[0].measurements, undefined);
  assert.doesNotMatch(JSON.stringify(g.warnings), /SENSITIVE/);
});

test("an offline queue replays only sanitized measurements for the same authorized home", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contextshare-measurements-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "queue.json");
  const g = gateway({ file });
  await g.start();
  g.pcp.down = true;
  g.at(1000);
  const messages = [user, { ...reply, content: [call("web", "web_fetch", { url: "https://example.com/docs?SENSITIVE" })] },
    result("web", "web_fetch", 800, { tookMs: 30, body: "SENSITIVE" }), reply];
  await g.finish(messages);
  await g.finish(messages);
  assert.equal(g.queue.size, 1);
  const queued = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(queued, /SENSITIVE/);
  const [original] = g.syncs();
  assert.deepEqual(original.measurements[2].detail.sources, ["https://example.com/docs"]);
  for (const opts of [
    {}, { response: { session_id: "changed" } }, { response: { stats_version: undefined } },
    { linked: false }, { config: { statsEnabled: false } },
    { config: { ownerBoundChannels: ["telegram"], ownerPrincipals: ["telegram:777"] } },
  ]) {
    fs.writeFileSync(file, queued);
    const replay = gateway({ ...opts, file });
    replay.at(7000);
    await replay.plugin.flush();
    assert.equal(replay.queue.size, 0);
    const { measurements, ...rest } = original;
    assert.deepEqual(replay.syncs(), [Object.keys(opts).length ? rest : original]);
  }
});

test("50-message sync batches rebase indexes, keep stable keys and report a single round", async () => {
  const g = gateway();
  const messages = [user, ...Array.from({ length: 102 }, (_, i) => ({
    role: "assistant", content: "part " + i, timestamp: base + i + 1, usage: { total: i + 1 },
  }))];
  await g.start();
  g.at(1000);
  await g.finish(messages);
  const bodies = g.syncs();
  const key = "oc:sid-1:" + base;
  assert.deepEqual(bodies.map(b => [b.external_key, b.messages.length]), [[key, 50], [key + "#1", 50], [key + "#2", 3]]);
  assert.equal(bodies.flatMap(b => b.measurements).filter(e => e.kind === "round").length, 1);
  for (const body of bodies) {
    for (const e of body.measurements.filter(e => e.kind === "model")) {
      assert.equal(body.messages[e.index].content, "part " + (e.usage.total - 1));
    }
  }
  assert.equal(bodies.flatMap(b => b.measurements).length, 103);
  await g.finish(messages);
  assert.equal(g.pcp.synced.size, 3);
});
