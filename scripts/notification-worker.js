const { createHmac } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { setTimeout: sleep } = require('node:timers/promises');

const composeOrigin = 'http://app:3000';
const probePort = 3001;
const pollTimeout = 30_000;
const idleDelay = 10_000;
// Allow a full idle interval, a long batch and ten seconds of scheduling slack.
const freshness = idleDelay + pollTimeout + 10_000;

function createWorker({ compose = false, env = process.env, request = fetch, now = () => performance.now() } = {}) {
  const secret = env.PCP_INSTANCE_SECRET?.trim();
  if (!secret || secret.length < 32) throw Error('PCP_INSTANCE_SECRET is required');
  const origin = env.PCP_NOTIFICATION_APP_URL || 'http://127.0.0.1:3000';
  if (compose && origin !== composeOrigin) throw Error('Invalid internal PCP service');
  const url = new URL('/api/v1/notifications/dispatch', origin);
  const local = url.protocol === 'http:' && ['app', 'localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || (!local && url.protocol !== 'https:')) {
    throw Error('Invalid PCP notification origin');
  }
  const authorization = `Bearer ${createHmac('sha256', secret).update('pcp:notification-worker:v1').digest('hex')}`;
  // Keep readiness in this process. A restarted worker must complete its own
  // first poll and cannot inherit a recent timestamp from another container.
  let lastSuccess = null;
  async function poll() {
    try {
      const signal = AbortSignal.timeout(pollTimeout);
      const response = await request(url, { method: 'POST', headers: { authorization }, redirect: 'error', signal });
      if (response.status !== 200) {
        await response.body?.cancel();
        throw Error();
      }
      const { processed } = await response.json();
      if (!Number.isInteger(processed) || processed < 0 || processed > 8 || signal.aborted) throw Error();
      lastSuccess = now();
      return processed;
    } catch {
      // Never log response bodies, fetch diagnostics or authentication data.
      lastSuccess = null;
      return null;
    }
  }
  function ready() {
    if (!Number.isFinite(lastSuccess) || lastSuccess < 0) return false;
    const age = now() - lastSuccess;
    return age >= 0 && age <= freshness;
  }
  return { poll, ready };
}

// Compose calls this endpoint only inside the worker container. It cannot
// claim deliveries, authenticate to the app or trigger another dispatch.
async function serveReadiness(ready, port = probePort) {
  const server = createServer((req, res) => {
    const probe = req.method === 'GET' && req.url === '/ready';
    res.writeHead(probe ? (ready() ? 204 : 503) : 404, { 'Cache-Control': 'no-store', Connection: 'close' });
    res.end();
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function checkReadiness(port = probePort) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/ready`, {
      redirect: 'error', signal: AbortSignal.timeout(3000),
    });
    return response.status === 204;
  } catch { return false; }
}

async function main() {
  const mode = process.argv[2];
  if (mode === '--healthcheck') {
    process.exitCode = await checkReadiness() ? 0 : 1;
    return;
  }
  if (mode !== undefined && mode !== '--compose') throw Error('Invalid worker mode');
  const worker = createWorker({ compose: mode === '--compose' });
  if (mode === '--compose') await serveReadiness(worker.ready);
  let available = true;
  for (;;) {
    const processed = await worker.poll();
    if (available && processed === null) console.warn('PCP notification dispatch unavailable');
    if (!available && processed !== null) console.info('PCP notification dispatch recovered');
    available = processed !== null;
    await sleep(processed === 8 ? 100 : idleDelay);
  }
}

module.exports = { createWorker, serveReadiness, checkReadiness };
if (require.main === module) main().catch(() => {
  console.error('PCP notification worker could not start. Check its internal service and secret configuration.');
  process.exitCode = 1;
});
