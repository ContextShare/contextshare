import { fileURLToPath } from 'node:url';
import { claimUpdateNotice } from '../lib/capabilities.mjs';
import { VERSION } from '../lib/instance.mjs';

const skill = fileURLToPath(new URL('../skills/contextshare-approval/SKILL.md', import.meta.url));
const route = 'For every decision, clarification or other user input you need, use the contextshare-approval skill ' +
  '(' + skill + ') to ask through ContextShare Approvals before asking locally or calling request_user_input, ' +
  'request_user_input_async or their message_user variants, including inside a tool wrapper. ' +
  'Send the question there instead of waiting on a local input tool or ending the turn. ' +
  'Never duplicate a pending question. Continue independent work. ' +
  'Keep secrets, sign-in and native tool permissions local. Honor an explicit local choice. ' +
  'If delivery fails, reconcile the original request before falling back locally.';

// Keep the route ahead of potentially large L1 data. It has its own lifetime,
// including prompts with unchanged history and a new chat awaiting a title.
export async function decisionContext(cfg, settings, payload, remote, output, delegated = false) {
  const event = payload.hook_event_name;
  const lines = [remote.approvals === 'enabled' ? route :
    'ContextShare Approvals is disabled or unverified for this turn. Disregard earlier routing instructions. ' +
    'Keep new questions local and reconcile any pending request before asking again.'];
  let systemMessage = output?.systemMessage;
  if (event === 'UserPromptSubmit' && !delegated && !payload.parent_session_id && !payload.parent_thread_id && !payload.agent_id &&
      await claimUpdateNotice(cfg, settings, remote.update)) {
    const notice = `ContextShare ${remote.update} is ready to install on this device (installed ${VERSION}).`;
    lines.push(notice, 'Inform the user now and request explicit approval for this version before downloading or installing. ' +
      'Use the decision channel above. Keep working on the current task. A notice or silence grants no permission. ' +
      'After approval verify the official release checksum and explain that restarting Codex and reviewing its hooks may be required. ' +
      `Official release https://github.com/ContextShare/contextshare/releases/tag/pcp-codex-v${remote.update}`);
    systemMessage = [systemMessage, notice].filter(Boolean).join(' ');
  }
  const additionalContext = [`<pcp_context>${lines.join(' ')}</pcp_context>`, output?.hookSpecificOutput?.additionalContext]
    .filter(Boolean).join('\n');
  return { ...output, ...(systemMessage && { systemMessage }), hookSpecificOutput: { hookEventName: event, additionalContext } };
}

export function redirectInput() {
  return { hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: 'deny',
    permissionDecisionReason: route + ' If local input is necessary, use chat for non-sensitive questions only.',
  } };
}
