import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import postgres from 'postgres';

// Only approval_test.sh's isolated runtime. Never follow a redirect to another host.
export const host = 'http://127.0.0.1:3000';
export async function verifyRuntime(timeout) {
  assert.ok(process.env.PCP_UI_BASE === host && process.env.GIT_COMMIT);
  const response = await fetch(host + '/api/v1/health', {
    redirect: 'error', ...(timeout !== undefined && { signal: AbortSignal.timeout(timeout) }),
  });
  const health = await response.json();
  assert.equal(health.build.target, 'jenkins-ci');
  assert.equal(health.build.commit, process.env.GIT_COMMIT);
  return health;
}

export async function fixtureDatabase({ healthTimeout, connectTimeout = 5, notices = false }) {
  const database = process.env.PCP_TEST_DATABASE_URL;
  // Assert only the boolean so invalid URLs cannot leak credentials into CI logs.
  assert.ok(/^postgresql:\/\/postgres:[0-9a-f]{64}@pcp-approval-\d+-\d+-db:5432\/pcp_test$/.test(database),
    'Browser verification requires the disposable Jenkins database.');
  const health = await verifyRuntime(healthTimeout);
  const options = { max: 1 };
  if (connectTimeout !== null) options.connect_timeout = connectTimeout;
  if (!notices) options.onnotice = () => {};
  return { sql: postgres(database, options), health };
}

export const randomSecret = () => randomBytes(32).toString('hex');
export const hash = value => createHash('sha256').update(value).digest('hex');

// Each test selects its own synthetic identity, context and error collection.
export function signIn(context, { session, csrf }) {
  const cookie = { url: 'https://127.0.0.1:3000/', secure: true, sameSite: 'Lax' };
  return context.addCookies([
    { ...cookie, name: '__Host-pcp_session', value: session, httpOnly: true },
    { ...cookie, name: '__Host-pcp_csrf', value: csrf },
  ]);
}

export async function fixturePage(context, errors, timeout = 12000, failure) {
  const page = await context.newPage();
  page.setDefaultTimeout(timeout);
  page.on('pageerror', error => errors.push(failure ?? error.name));
  return page;
}

export const role = (scope, kind, name) => scope.getByRole(kind, { name, exact: true });
export const button = (scope, name) => role(scope, 'button', name);
export const region = (scope, name) => role(scope, 'region', name);
export const text = (scope, name) => scope.getByText(name, { exact: true });
