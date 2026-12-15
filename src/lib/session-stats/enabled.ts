import { componentEnabled } from '@/lib/component-settings';
import type { LifecycleTx } from '../session-writer-lock';

/** Telemetry is optional. A settings outage must never interrupt recording. */
export async function statsEnabled(userId: string, tx?: LifecycleTx) {
  try {
    return await componentEnabled('contextstats', userId, tx);
  } catch {
    return false;
  }
}
