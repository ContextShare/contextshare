export type SetupStatus = {
  state: 'ready' | 'first-run' | 'unavailable';
  error?: string;
};

/** Public pages need only the setup state. Detailed checks belong in Settings. */
export async function fetchSetupStatus(signal?: AbortSignal): Promise<SetupStatus> {
  try {
    const response = await fetch('/api/v1/setup/status', { cache: 'no-store', signal });
    const data = await response.json();
    if (response.ok && !data?.error && !data?.code) {
      if (data?.initialized === true) return { state: 'ready' };
      if (data?.initialized === false && data.needs_migration === true) return { state: 'first-run' };
    }
  } catch {
    // A failed check must never offer initialization.
  }
  return { state: 'unavailable' };
}
