const { index, model, dimension } = require('./config.json');

async function request(url, method, body, timeout = 15000) {
  const response = await fetch(url, { method, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!response.ok) {
    // Never log upstream bodies: errors can echo queries and session text.
    const error = new Error(`search service HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}
function indexTarget() {
  const url = process.env.PCP_SEARCH_URL;
  // Only an isolated Jenkins app may address its matching throwaway index.
  const fixture = process.env.PCP_BUILD_TARGET === 'jenkins-ci' && process.env.PCP_TEST_SEARCH_INDEX;
  if (fixture && (!/^pcp-approval-[0-9]+-[0-9]+-search$/.test(fixture) || url !== `http://${fixture}:9200`)) {
    throw new Error('Invalid isolated search fixture');
  }
  const name = fixture || index;
  if (!/^[a-z0-9][a-z0-9_-]{0,254}$/.test(name)) throw new Error('Invalid search index');
  return { url, name };
}
function os(path, method = 'GET', body, timeout = 15000) {
  const { url, name } = indexTarget();
  return request(`${url}/${name}${path}`, method, body, timeout);
}
// These probes take no user input. Ask for just the fields belonging to
// this index and ignore root-level cluster and cross-index aggregates.
async function indexHealth() {
  const { url, name } = indexTarget();
  const fields = ['status', 'number_of_shards', 'number_of_replicas', 'active_shards', 'unassigned_shards'];
  const filter = ['timed_out', ...fields.map(field => `indices.${name}.${field}`)].join(',');
  const data = await request(`${url}/_cluster/health/${name}?level=indices&expand_wildcards=none&filter_path=${filter}`,
    'GET', undefined, 4000);
  return data?.timed_out === false ? data.indices?.[name] : undefined;
}
async function indexStats() {
  const { url, name } = indexTarget();
  const fields = ['primaries.docs.count', 'primaries.docs.deleted', 'primaries.indexing.index_total',
    'total.store.size_in_bytes', 'total.search.query_total'];
  const filter = ['_shards.failed', ...fields.map(field => `indices.${name}.${field}`)].join(',');
  const data = await request(`${url}/${name}/_stats/docs,store,search,indexing?level=indices&expand_wildcards=none&filter_path=${filter}`,
    'GET', undefined, 4000);
  return data?._shards?.failed === 0 ? data.indices?.[name] : undefined;
}
async function embed(inputs, timeout) {
  const { embeddings } = await request(`${process.env.PCP_EMBED_URL}/api/embed`, 'POST', {
    model, input: inputs, keep_alive: -1, options: { num_thread: 4 },
  }, timeout);
  if (!Array.isArray(embeddings) || embeddings.length !== inputs.length || embeddings.some(v => !Array.isArray(v) || v.length !== dimension || !v.every(Number.isFinite))) throw new Error('invalid embedding response');
  return embeddings;
}
// Lucene applies this filter to the parent session, not the nested passage.
function vectorQuery(vector, allowed, size) {
  const knn = { vector, k: size, ...(allowed ? { filter: { terms: { sid: allowed } } } : {}) };
  return { size, _source: false, query: { nested: { path: 'passages', score_mode: 'max',
    query: { knn: { 'passages.vector': knn } },
  } } };
}
module.exports = { request, os, indexHealth, indexStats, embed, vectorQuery };
