import type { DeliveredRules } from './rule-contract';
import type { contextManifest, resolveContextGrant } from './task-context';

type Reader = Pick<Awaited<ReturnType<typeof resolveContextGrant>>, 'instance'|'run'|'homeHash'>;
type Text = string | null | undefined;
type Contents = {definition?: Text[]; history?: Text[]; rules?: DeliveredRules | null};
const bytes = (parts: Text[] = []) => parts.reduce<number>((n, part) =>
  typeof part === 'string' && part.trim() ? n + Buffer.byteLength(part,'utf8') : n, 0);

// Classify disjoint text fields from the final page only. No queries, titles,
// paths, prompts, excerpts or rule keys go into the measurement event.
export function measureRetrieval(scope: Reader, {definition, history, rules}: Contents = {}) {
  const ruleBytes = rules?.status === 'ready' ? bytes([rules.text]) : 0;
  return {
    instance: scope.instance.id, run: scope.run, homeHash: scope.homeHash,
    ruleDigest: ruleBytes ? rules!.digest : null,
    sizes: {definition_bytes: bytes(definition), history_bytes: bytes(history), rule_bytes: ruleBytes},
  };
}

type Manifest = Pick<Awaited<ReturnType<typeof contextManifest>>, 'briefs'|'sources'> & {
  continuation?: {source_id:string; summary?:Text; recent?:{content:string}[]};
};
export function measureManifest(scope: Reader, response: Manifest & {
  rules?: DeliveredRules | null; history?: {title: string; description: string | null}[];
}) {
  const {briefs, history, continuation, rules, sources} = response;
  const definition = briefs.flatMap(b => {
    const p = b.publication as {goal?:string; constraints?:string; acceptance?:string} | undefined;
    return [b.title,b.description,p?.goal,p?.constraints,p?.acceptance];
  });
  const prior: Text[] = (history ?? []).flatMap(v => [v.title,v.description]);
  // A session index with just titles and URLs is discovery, never history.
  for (const s of sources) prior.push(s.summary);
  if (continuation && 'recent' in continuation) {
    prior.push(continuation.summary,...(continuation.recent ?? []).map(m => m.content));
  }
  return measureRetrieval(scope,{definition,history:prior,rules});
}

// Keep the correlation handle off the wire body, out of serialized event
// details, and out of any copied or reused object. Empty polls have no handle.
const receipts = new WeakMap<object,string>();
export function bindReceipt(response: unknown, receipt: string) {
  if (response && typeof response === 'object') receipts.set(response,receipt);
}
export function receiptHeader(response: unknown): Record<string,string> {
  const id = response && typeof response === 'object' ? receipts.get(response) : undefined;
  return id ? {'X-PCP-Retrieval':id} : {};
}
