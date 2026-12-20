import { pathToFileURL } from 'node:url';
import { approvalStatus } from '../lib/approval-status.mjs';
import { redirectInput } from './decisions.mjs';

// A tool call lacks the reviewed options and confidence required by the
// board. Return instructions to the agent without forwarding tool input.
export async function beforeInput(payload, options = {}) {
  if (payload?.hook_event_name !== 'PreToolUse' ||
      !/^(?:functions\.|message_user\.|message_user__)?request_user_input(?:_async)?$/.test(payload.tool_name)) return;
  const questions = payload.tool_input?.questions;
  if (Array.isArray(questions) && questions.some(q => q?.isSecret || q?.is_secret)) return;
  const status = await approvalStatus(['status'], { ...options, native: payload.session_id }).catch(() => null);
  if (status?.approvals === 'enabled' &&
      ['ready', 'refresh_required', 'starting', 'unregistered'].includes(status.writer)) return redirectInput();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    const output = await beforeInput(JSON.parse(input));
    if (output) process.stdout.write(JSON.stringify(output) + '\n');
  } catch {
    // A broken hook cannot remove the user's local input channel.
  }
}
