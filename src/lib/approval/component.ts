import { standalone } from '../component-mode';
import { APP_VERSION } from '../version';

export function approvalComponent(version = APP_VERSION) {
  const supported = /^0\.4\.\d+$/.test(version) && Number(version.split('.')[2]) >= 31;
  const reason = standalone || process.env.PCP_APPROVAL_ENABLED === 'false' ? 'Approval is disabled. Decide locally.'
    : !supported ? 'Unsupported core version. Decide locally.' : null;
  return {
    id: 'contextapproval', contract: 'decision.wait.v1', core: '>=0.4.31 <0.5.0',
    scopes: ['owner:decision', 'session:active-writer'], health: '/api/v1/approvals',
    enabled: !reason, reason, fallback: 'local',
  };
}

export class ApprovalError extends Error {
  constructor(public code: string, public status = 409, public detail?: string) {
    super(`Unable to process decision: Approval / ${detail ?? code}`);
  }
}
