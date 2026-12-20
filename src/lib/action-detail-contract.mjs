// Keep the client, packaged recorder and receiving endpoint on the same vocabulary.
import { validActionDetails as existing, knownActionName as known } from '../../adapters/codex/lib/action-detail-contract.mjs';
import { channelToolKind } from '../../adapters/openclaw/lib/tool-kinds.mjs';
export { publicSource } from '../../adapters/codex/lib/action-detail-contract.mjs';
export const knownActionName = name => known(name) || !!channelToolKind(name);
export function validActionDetails(detail) {
  if (existing(detail)) return true;
  const kind = channelToolKind(detail?.name);
  if (!kind || !Object.hasOwn(detail, 'name') || Array.isArray(detail)) return false;
  if (detail.commands && kind !== 'exec_command') return false;
  return existing({...detail, name: kind === 'web' ? 'web_search' : 'exec_command'});
}
