#!/usr/bin/env node
import { waitForApproval } from '../lib/approval.mjs';
import { ApprovalError } from '../lib/approval-input.mjs';
import { approvalStatus } from '../lib/approval-status.mjs';

try {
  const args = process.argv.slice(2);
  const result = ['status','prepare'].includes(args[0]) ? await approvalStatus(args) : await waitForApproval(args, {
    progress: status => console.error(JSON.stringify(status)),
  });
  console.log(JSON.stringify(result));
  if (result.event === 'reconcile' || result.event === 'local_action_required') process.exitCode = 2;
} catch (error) {
  const cause = error instanceof ApprovalError ? error.code :
    error instanceof SyntaxError ? 'INVALID_JSON' :
    error.code?.startsWith('ERR_PARSE_ARGS') ? 'INVALID_ARGUMENTS' : 'CHECK_LOCAL_INPUT_OR_PLUGIN_STATE';
  console.error('Local decision required: PCP Approval / waiting adapter - ' + cause);
  console.log(JSON.stringify({ event: 'local_action_required', cause }));
  process.exitCode = 2;
}
