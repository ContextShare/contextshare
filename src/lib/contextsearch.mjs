export function fuseSessionRanks(keyword, related) {
  const scores = new Map();
  for (const list of [keyword, related]) list.forEach((id, n) => scores.set(id, (scores.get(id) ?? 0) + 1 / (61 + n)));
  return [...scores].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}
