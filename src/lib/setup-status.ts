export type SetupIssue = { key: string; problem: string };
export type SetupStatus = {
  state: 'ready' | 'first-run' | 'unavailable';
  issues: SetupIssue[];
  error?: string;
};

/** Never invite initialization after a failed, invalid or inconclusive probe. */
export async function fetchSetupStatus(allowDiagnostics = false, signal?: AbortSignal): Promise<SetupStatus> {
  try {
    const response = await fetch('/api/v1/setup/status', { cache: 'no-store', signal });
    const data = await response.json();
    const debug = allowDiagnostics && data?.debug_enabled === true;
    const issues = debug && Array.isArray(data.config_issues)
      ? data.config_issues.filter((issue: unknown): issue is SetupIssue =>
          !!issue && typeof issue === 'object' && 'key' in issue && typeof issue.key === 'string'
          && 'problem' in issue && typeof issue.problem === 'string')
      : [];
    if (response.ok && !data?.error && !data?.code) {
      if (data?.initialized === true) return { state: 'ready', issues };
      if (data?.initialized === false && data.needs_migration === true) return { state: 'first-run', issues };
    }
    return {
      state: 'unavailable', issues,
      error: debug && typeof data?.error === 'string' ? data.error : undefined,
    };
  } catch {
    return { state: 'unavailable', issues: [] };
  }
}
