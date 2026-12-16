import { createHmac } from 'node:crypto';
import type { Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';

const load = createRequire(import.meta.url);
const { createWorker, serveReadiness, checkReadiness } = load('../scripts/notification-worker.js');
const { startupVersionCovers } = load('../scripts/deploy-init.js');
const { releaseMatches } = load('../deploy/jenkins/verify_runtime.js');
const env = { PCP_INSTANCE_SECRET:'synthetic-worker-test-only-secret', PCP_NOTIFICATION_APP_URL:'http://app:3000' };
const ok = (processed = 0) => Response.json({processed});

describe('notification worker readiness', () => {
  it('waits for a successful internal dispatch and restarts without inherited state', async () => {
    const request = vi.fn(async (_url: URL, _options: RequestInit) => ok());
    const worker = createWorker({compose:true, env, request});
    expect(worker.ready()).toBe(false);
    expect(await worker.poll()).toBe(0);
    expect(worker.ready()).toBe(true);
    expect(createWorker({compose:true, env, request}).ready()).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
    const [url, options] = request.mock.calls[0];
    expect(url.href).toBe('http://app:3000/api/v1/notifications/dispatch');
    expect(options.method).toBe('POST');
    expect(options.redirect).toBe('error');
    expect(options.signal).toBeInstanceOf(AbortSignal);
    const token = createHmac('sha256', env.PCP_INSTANCE_SECRET).update('pcp:notification-worker:v1').digest('hex');
    expect(new Headers(options.headers).get('authorization') === 'Bearer ' + token).toBe(true);
  });

  it('rejects a missing app, external origin, embedded credentials or missing secret before any Compose request', () => {
    const request = vi.fn();
    for (const origin of ['', 'https://example.invalid', 'http://key:pass@app:3000', 'http://app:3000/other']) {
      expect(() => createWorker({compose:true, env:{...env, PCP_NOTIFICATION_APP_URL:origin}, request}))
        .toThrow('Invalid internal PCP service');
    }
    expect(() => createWorker({compose:true, env:{...env, PCP_INSTANCE_SECRET:''}, request})).toThrow(/required/);
    expect(request).not.toHaveBeenCalled();
  });

  it('clears readiness when a poll fails or the response does not represent a complete batch, then recovers', async () => {
    const failures = [
      () => { throw Error('Synthetic app unavailable'); },
      () => { throw new DOMException('Synthetic poll timed out', 'TimeoutError'); },
      () => Response.json({processed:0}, {status:401}),
      () => Response.json({processed:0}, {status:503}),
      () => new Response('invalid json'),
      () => Response.json({}),
      () => Response.json({processed:'1'}),
      () => ok(-1), () => ok(0.5), () => ok(9),
    ];
    for (const fail of failures) {
      let request = () => ok(8);
      const worker = createWorker({compose:true, env, request:() => request()});
      expect(await worker.poll()).toBe(8);
      expect(worker.ready()).toBe(true);
      request = fail;
      expect(await worker.poll()).toBeNull();
      expect(worker.ready()).toBe(false);
      request = () => ok();
      expect(await worker.poll()).toBe(0);
      expect(worker.ready()).toBe(true);
    }
  });

  it('allows a long poll and counts freshness from completion, rejecting stale or future timestamps', async () => {
    let clock = 0;
    let finish!: (response: Response) => void;
    const worker = createWorker({
      compose:true, env, now:() => clock,
      request:() => new Promise<Response>(resolve => { finish = resolve; }),
    });
    const first = worker.poll();
    expect(worker.ready()).toBe(false);
    finish(ok());
    await first;
    clock += 10_000;
    const second = worker.poll();
    clock += 29_000;
    expect(worker.ready()).toBe(true);
    finish(ok(8));
    await second;
    clock += 49_999;
    expect(worker.ready()).toBe(true);
    clock += 2;
    expect(worker.ready()).toBe(false);
    clock = 38_999;
    expect(worker.ready()).toBe(false);
    clock = Number.NaN;
    expect(worker.ready()).toBe(false);
  });

  it('exposes only an empty loopback readiness response, with no additional dispatch or external delivery', async () => {
    const request = vi.fn(async () => ok());
    const worker = createWorker({compose:true, env, request});
    const server: Server = await serveReadiness(worker.ready, 0);
    const {address, port} = server.address() as AddressInfo;
    try {
      expect(address).toBe('127.0.0.1');
      expect(await checkReadiness(port)).toBe(false);
      expect(request).not.toHaveBeenCalled();
      await worker.poll();
      expect(await checkReadiness(port)).toBe(true);
      const response = await fetch(`http://127.0.0.1:${port}/ready`);
      expect(response.status).toBe(204);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).toBe('');
      const rejected = await fetch(`http://127.0.0.1:${port}/ready`, {method:'POST'});
      expect(rejected.status).toBe(404);
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    expect(await checkReadiness(port)).toBe(false);
  });
});

describe('notification release verification', () => {
  it('uses startup ordering for the release high-water mark, including rollback and prereleases', () => {
    expect(startupVersionCovers('0.4.38', '0.4.38')).toBe(true);
    expect(startupVersionCovers('0.4.38', '0.4.39')).toBe(false);
    expect(startupVersionCovers('0.4.38', '0.4.37')).toBe(true);
    expect(startupVersionCovers('1.0.0-rc.10', '1.0.0-rc.9')).toBe(true);
    expect(startupVersionCovers('1.0.0-rc.10', '1.0.0')).toBe(false);
    expect(startupVersionCovers('1.0.0', '1.0.0-rc.10')).toBe(true);
    for (const invalid of [null, undefined, '', '0.4.038', '1.0.0-rc.01', 'unverified']) {
      expect(startupVersionCovers(invalid, '0.4.38')).toBe(false);
      expect(startupVersionCovers('0.4.38', invalid)).toBe(false);
    }
  });

  it('still checks the running process against the exact deployment version and commit', () => {
    const commit = 'a'.repeat(40);
    const health = {status:'ok', version:'0.4.37', build:{commit}};
    expect(releaseMatches(health, '0.4.37', commit)).toBe(true);
    expect(releaseMatches(health, '0.4.38', commit)).toBe(false);
    expect(releaseMatches(health, '0.4.37', 'b'.repeat(40))).toBe(false);
    expect(releaseMatches({...health, status:'error'}, '0.4.37', commit)).toBe(false);
    expect(releaseMatches({...health, build:{commit:''}}, '0.4.37', '')).toBe(false);
  });
});
