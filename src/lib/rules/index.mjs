import { Buffer } from 'node:buffer';
import { byRef, normalize, ref, sha256 } from './inputs.mjs';
import { resolve, select } from './selection.mjs';

const separator = '\n\n';
const reasons = ['shared', 'project', 'path'];

function render(entries, maxBytes, report) {
  const required = entries.filter(entry => entry.required);
  let count = required.length;
  let used = required.reduce((sum, { rule }) => sum + Buffer.byteLength(rule.text), 0)
    + Math.max(0, count - 1) * Buffer.byteLength(separator);
  report.requiredBytes = used;
  if (used > maxBytes) {
    report.unresolved.push({ reason: 'mandatory-overflow', requiredBytes: used, maxBytes });
  }

  const blocks = [];
  for (const { rule, layer, path, required: reserved } of entries) {
    if (!reserved) {
      const cost = Buffer.byteLength(rule.text) + (count ? Buffer.byteLength(separator) : 0);
      if (used + cost > maxBytes) {
        report.skipped.push({ ...ref(rule), reason: 'budget' });
        continue;
      }
      used += cost;
      count++;
    }
    report.matched.push({
      ...ref(rule), source: rule.source, mandatory: rule.mandatory, reserved, reason: reasons[layer], path,
    });
    blocks.push(rule.text);
  }
  report.skipped.sort(byRef);
  report.ready = report.conflicts.length === 0 && report.unresolved.length === 0;
  report.text = report.ready ? blocks.join(separator) : null;
  report.bytes = report.ready ? used : 0;
}

/**
 * Preview an already authorized project snapshot. No policy lookup, publishing,
 * instruction injection or execution takes place here. Never apply a blocked preview.
 */
export function previewRules(input) {
  const normalized = normalize(input);
  const { projectId, paths, maxBytes, bindings, overrides } = normalized;
  const manifest = {
    version: 1,
    input: {
      projectId, paths, maxBytes,
      bindings: bindings.map(target => ({ projectId, ...target })),
      overrides: overrides.map(review => ({ projectId, ...review })),
    },
  };
  const report = { matched: [], skipped: [], unresolved: [], conflicts: [], manifest };
  const selected = select(normalized, report);
  render(resolve(selected, overrides, report), maxBytes, report);
  manifest.order = report.matched.map(ref);
  manifest.textSha256 = report.ready ? sha256(report.text) : null;
  // All manifest fields are built in a fixed order from normalized values.
  // Store the manifest and digest for replay without copying Markdown bodies.
  report.digest = sha256(JSON.stringify(manifest));
  return report;
}
