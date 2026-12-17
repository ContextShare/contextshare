#!/usr/bin/env node
// Generated from adapters/core/resume.mjs by build-plugins.mjs.

// resume.mjs
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";

// pcp-client.mjs
function normalizeBaseUrl(value) {
  const u = new URL(value);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(u.hostname);
  if (!(u.protocol === "https:" || loopback && u.protocol === "http:") || u.username || u.password || u.search || u.hash || u.pathname !== "/") {
    throw Error("PCP needs an HTTPS origin (HTTP is allowed on loopback only)");
  }
  return u.origin;
}
async function lookup(config, key) {
  if (!key || key.length > 200 || /[\x00-\x1f\x7f]/.test(key))
    throw Error("Invalid PCP external key");
  const res = await call(config, `/api/v1/manager/sessions/by-key/${encodeURIComponent(key)}`, config.scopedToken);
  const row = await res.json();
  if (row.external_key !== key || row.found !== false && !(row.found === true && typeof row.session_id === "string" && row.session_id))
    throw Error("Unexpected PCP lookup result");
  return row;
}
async function call(config, route, token, init = {}) {
  const res = await (config.request || fetch)(normalizeBaseUrl(config.baseUrl) + route, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(3e4),
    headers: { ...init.headers, Authorization: `Bearer ${token}` }
  });
  if (!res.ok)
    throw Error(`PCP ${init.method || "GET"} returned HTTP ${res.status}`);
  return res;
}
async function resumeRemote(config, key) {
  const row = await lookup(config, key);
  if (!row.found)
    throw Error("Session is absent or outside the credential scope");
  if (!(row.visible_message_count > 0))
    throw Error("PCP has no recorded turns. Resume natively on the source device or sync the transcript first.");
  const id = encodeURIComponent(row.session_id);
  const res = await call(config, `/api/v1/manager/sessions/${id}/tokens`, config.scopedToken, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ purpose: "resume" })
  });
  const grant = await res.json();
  if (grant.session_id !== row.session_id || grant.purpose !== "resume" || !grant.token_id?.startsWith("resume_") || !grant.access_token || !(Date.parse(grant.expires_at) > Date.now()))
    throw Error("PCP did not grant transcript-only access");
  const transcript = await call(config, `/r/${id}/transcript`, grant.access_token);
  if (!transcript.headers.get("content-type")?.startsWith("text/markdown"))
    throw Error("PCP did not return a transcript");
  return { sessionId: row.session_id, transcript: await transcript.text() };
}

// resume.mjs
function nativeCommand(key, deviceId) {
  const [device, kind, id, ...extra] = key.split(":");
  if (!deviceId || device !== deviceId)
    throw Error("Native resume must run on the origin device; use SSH to that device or request a transcript handoff");
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  if (!extra.length && uuid.test(id) && ["claude", "codex"].includes(kind))
    return [kind, kind === "claude" ? "--resume" : "resume", id];
  if (!extra.length && kind === "opencode" && /^ses_[a-zA-Z0-9]+$/.test(id))
    return ["opencode", "--session", id];
  throw Error("Unsupported provider or native session ID");
}
async function main() {
  const { values: v } = parseArgs({ options: { key: { type: "string" }, native: { type: "boolean" }, config: { type: "string" }, help: { type: "boolean" } } });
  if (v.help) {
    console.log("pcp-resume --key ORIGIN:PROVIDER:ID [--native] [--config FILE]");
    return;
  }
  if (!v.key)
    throw Error("Specify --key. See --help for usage.");
  const file = v.config || join(homedir(), ".config/pcp/codex.json");
  const config = JSON.parse(await readFile(file, "utf8"));
  config.scopedToken = (await readFile(config.tokenFile || join(homedir(), ".config/pcp-operator/session-import.token"), "utf8")).trim();
  if (!config.scopedToken)
    throw Error("PCP token file is empty");
  if (v.native) {
    const [program, ...args] = nativeCommand(v.key, config.deviceId);
    if (!(await lookup(config, v.key)).found)
      throw Error("Session not registered or not accessible on PCP");
    const child = spawn(program, args, { stdio: "inherit", shell: false });
    process.exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 1));
    });
    return;
  }
  const { transcript } = await resumeRemote(config, v.key);
  process.stdout.write(transcript.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ""));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    console.error(`Unable to resume session: ${e.message}`);
    process.exitCode = 1;
  });
export {
  nativeCommand
};
