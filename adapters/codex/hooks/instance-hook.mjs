import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { runLifecycle, resumeMarker } from '../lib/lifecycle.mjs';
import { refreshContext, hookContext } from '../lib/context.mjs';
import { load, json } from '../lib/instance.mjs';
import { track } from '../lib/transcript.mjs';
import { cycle } from '../lib/poll.mjs';
import { trackActivity, refreshAllActivity } from '../lib/bound-presence.mjs';

const contextEvent = payload => ['SessionStart', 'UserPromptSubmit'].includes(payload?.hook_event_name);

export function failedHook(payload, error) {
  const locked = error.code === 'SESSION_LOCKED' || error.message === 'LOCAL_SESSION_ALREADY_ACTIVE';
  if (!contextEvent(payload) && !locked) return;
  const output = contextEvent(payload)
    ? hookContext(payload.hook_event_name, payload.session_id, error.contextLoss ?? { enabled: false, reason: 'invalid' })
    : {};
  if (locked) output.systemMessage = 'PCP sync paused: another run holds the session writer lock.';
  else if (typeof payload.prompt === 'string' && resumeMarker(payload.prompt)) {
    output.systemMessage = 'PCP resume incomplete. Check the connection and parent task, then use a fresh chat. Do not assume source history was loaded.';
  }
  return output;
}

async function emitContext(config, payload, { disabled = false, session } = {}) {
  const { hook_event_name: event, session_id: id } = payload;
  let output;
  try {
    output = hookContext(event, id, await refreshContext(config, id, fetch, { disabled, session }));
  } catch {
    // A local read or write error must still withhold inherited instructions.
    output = hookContext(event, id, { enabled: false, reason: 'invalid' });
  }
  if (disabled && resumeMarker(payload.prompt)) output.systemMessage = 'PCP resume unavailable: enable sync on this device.';
  if (output) process.stdout.write(JSON.stringify(output) + '\n');
}

export async function instanceHook(payload) {
  let config;
  try { config = await load(); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  // SessionStart can precede creation of the rollout file.
  const transcriptPath = payload.transcript_path ? await track(config, payload).catch(() => undefined) : undefined;
  await trackActivity(config, payload, transcriptPath);
  // The poller owns retries and persists after the hook exits; no inbound server.
  const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/pcp-instance.mjs', import.meta.url)), 'watch'], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  let settings=await json(join(config.stateDir,'settings.json'),null);
  if(!settings){await cycle(config);settings=await json(join(config.stateDir,'settings.json'),null);}
  config.instanceId=settings?.instance_id;config.deviceId=settings?.device_id;
  if(settings?.config?.sync_enabled || payload.hook_event_name==='SessionEnd') {
    let state;
    try {
      state=await runLifecycle(config,{...payload,transcript_path:transcriptPath});
      if(!state && resumeMarker(payload.prompt))throw Error('RESUME_BUSY');
    } catch(error) {
      const output = failedHook(payload, error);
      if (!output) throw error;
      process.stdout.write(JSON.stringify(output)+'\n');
      return true;
    }
    if(state?.needsTitle && payload.hook_event_name==='UserPromptSubmit') {
      const cli=fileURLToPath(new URL('../bin/pcp-title.mjs',import.meta.url));
      const quote=s=>`'${s.replaceAll("'","'\\''")}'`;
      const additionalContext=`<pcp_context>Before starting the work, name this PCP task yourself. Run node ${quote(cli)} ${quote(payload.session_id)} 'Short action and target'. Replace the example with a concise description of the actual work, e.g. 'Fix model labels on synced Codex replies'. Never copy the prompt, include secrets, or delegate naming.</pcp_context>`;
      process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:payload.hook_event_name,additionalContext}})+'\n');
    } else if (contextEvent(payload)) {
      if (state?.status === 'active') await emitContext(config, payload, { session: state });
      else if (!state?.needsTitle) {
        // A concurrent local writer can hold the lock before refresh starts.
        const output = hookContext(payload.hook_event_name, payload.session_id, {enabled:false, reason:state ? 'binding' : 'busy'});
        process.stdout.write(JSON.stringify(output)+'\n');
      }
    }
  } else if (contextEvent(payload)) {
    await emitContext(config, payload, { disabled: true });
  }
  // A presence failure after output must never append a second hook response.
  await refreshAllActivity(config).catch(error => { if (!contextEvent(payload)) throw error; });
  if (payload.hook_event_name==='Stop') await cycle(config);
  return true;
}
