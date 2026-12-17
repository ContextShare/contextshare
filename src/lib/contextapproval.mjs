// Core fallback for builds without a published package.
export function uncertainty(options) {
  const values = options.map(o => o.confidence);
  if (values.length < 2 || !values.every(p =>
    typeof p === 'number' && Number.isFinite(p) && p >= 0 && p <= 1)) return null;
  const total = values.reduce((a, p) => a + p, 0);
  if (Math.abs(total - 1) > 0.0010000001) return null;
  const entropy = values.reduce((sum, p) => p ? sum - (p / total) * Math.log2(p / total) : sum, 0);
  return Math.min(1, entropy / Math.log2(values.length));
}
export function compareItems(a, b) {
  return (b.uncertainty ?? -1) - (a.uncertainty ?? -1) ||
    a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
}
