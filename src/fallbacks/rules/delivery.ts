import type { DeliveredRules, Home, RuleReader } from '@/lib/rule-contract';

export async function deliveredRules(
  _home: Home, _reader: RuleReader | null, _ancestry: string[], _paths: string[] | null,
): Promise<DeliveredRules | undefined> {
  return undefined;
}
