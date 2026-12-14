import { afterEach, expect, it, vi } from 'vitest';
import { sendBark } from '../src/lib/bark';
import { APP_VERSION } from '../src/lib/version';

afterEach(() => { vi.unstubAllEnvs(); });

async function capturePush() {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ code: 200 }));
  expect(await sendBark('test-device', 'PCP', 'Test', request)).toBe('sent');
  return JSON.parse(String(request.mock.calls[0][1]?.body));
}

it('sends the site PNG without forwarding credentials or query parameters to Bark', async () => {
  vi.stubEnv('PCP_APP_URL', 'https://user:pass@pcp.example.org:8443/?private=true');
  expect(await capturePush()).toEqual({
    device_key: 'test-device', title: 'PCP', body: `Test\nPCP v${APP_VERSION}`, level: 'passive', group: 'PCP',
    icon: 'https://pcp.example.org:8443/apple-icon.png',
  });
});

it.each([undefined, '${VERCEL_URL}', 'http://localhost:3000'])('still sends without an icon for %s', async url => {
  vi.stubEnv('PCP_APP_URL', url);
  expect(await capturePush()).not.toHaveProperty('icon');
});
