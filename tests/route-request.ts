import { NextRequest } from 'next/server';
import { expect } from 'vitest';

export const ORIGIN = 'https://pcp.example.test';
export type Browser = { session: string; csrf: string };
export type Login = { sessionValue: string; csrfValue: string };
type Handler = (req: NextRequest, ctx: { params: Record<string, string> }) => Promise<Response>;
export type Routes = Record<string, Record<string, Handler>>;

export interface RequestOptions {
  method?: string;
  bearer?: string;
  browser?: Browser;
  csrf?: boolean;
  cookies?: Record<string, string>;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
}

export function request(url: string, opts: RequestOptions = {}) {
  const headers: Record<string, string> = {...opts.headers};
  const cookies = { ...opts.cookies };
  if (opts.browser) {
    cookies['__Host-pcp_session'] = opts.browser.session;
    if (opts.csrf !== false) headers['x-pcp-csrf'] = opts.browser.csrf;
  }
  const cookie = Object.entries(cookies).map(([key, value]) => key + '=' + value).join('; ');
  if (cookie) headers.cookie = cookie;
  if (opts.bearer) headers.authorization = 'Bearer ' + opts.bearer;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  return new NextRequest(new URL(url, ORIGIN), {
    method: opts.method || 'GET', headers, body: opts.rawBody ?? JSON.stringify(opts.body),
  });
}

const asBrowser = ({sessionValue: session, csrfValue: csrf}: Login): Browser => ({session, csrf});

// Import after the isolated PostgreSQL fixture has selected its database.
export async function loginFor(userId: string): Promise<Login> {
  const {createWebSession} = await import('../src/lib/web-session');
  return createWebSession(userId);
}

export const browserFor = async (userId: string) => asBrowser(await loginFor(userId));

// Some suites observe sign-in side effects. Finish the first login before creating the next.
export async function loginPair<T extends Login | Browser>(
  login: (id: string) => Promise<T>, first: string, second: string,
): Promise<[T, T]> {
  return [await login(first), await login(second)];
}

// Preserve requests without an explicit media type, including bodyless reads.
export function authRequest(path: string, method: string, auth?: Login | string | null, body?: unknown,
  headers: Record<string, string> = {}, csrf = true) {
  if (typeof auth === 'string') headers = {...headers, authorization: 'Bearer ' + auth};
  const browser = auth && typeof auth === 'object' ? asBrowser(auth) : undefined;
  return request('https://pcp.test' + path, {method, headers, browser, rawBody: JSON.stringify(body), csrf});
}

// Plugin and UI fixtures send the JSON header even on requests without a body.
export function jsonRequest(path: string, method: string, auth?: Login | string, body?: unknown, csrf = true) {
  return authRequest(path, method, auth, body, {'content-type': 'application/json'}, csrf);
}

export function contextRequest(bearer: string, path = '', headers: Record<string, string> = {}) {
  return authRequest('/api/v1/agent/context' + path, 'GET', bearer, undefined, headers);
}

// Reauthenticate on each grant so changes to the writer or its policy take effect.
export function contextGrants(run: string, home: string, requestFor: (session: string) => NextRequest) {
  async function issue(session = home) {
    const { authenticatePlugin } = await import('../src/lib/plugin-auth');
    const { mintContextGrant } = await import('../src/lib/task-context');
    const plugin = await authenticatePlugin(requestFor(session));
    if (!plugin) throw Error('Expected an authenticated context reader');
    return mintContextGrant(plugin, session, run);
  }
  async function token(session?: string) {
    const grant = await issue(session);
    if (!grant.enabled) throw Error('Expected an active context grant');
    return grant.access_token;
  }
  return { issue, token };
}

export function routeCaller(routes: Routes) {
  return async (route: string, method: string, opts: RequestOptions & {query?: string} = {}, params: Record<string,string> = {}) => {
    const response = await routes[route][method](request('/x' + (opts.query ?? ''), {...opts, method}), {params});
    return {status: response.status, body: response.status === 204 ? null : await response.json()};
  };
}

// Keep the full response for header, text, binary and already parsed route assertions.
export async function expectStatus<T extends {status: number}>(pending: Promise<T>, status: number, label?: string) {
  const response = await pending;
  expect(response.status, label).toBe(status);
  return response;
}

// Compare outcomes in any order, but keep each response paired with its original request.
export async function expectConcurrentStatuses<T extends {status: number}>(pending: Promise<T>[], expected: number[]) {
  const responses = await Promise.all(pending);
  expect(responses.map(response => response.status).sort()).toEqual([...expected].sort());
  return responses;
}

export function expectJsonExcludes(value: unknown, ...forbidden: [string, ...string[]]) {
  const json = JSON.stringify(value);
  for (const part of forbidden) expect(json).not.toContain(part);
}

export async function expectJson(pending: Promise<Response> | Response, status = 200, cacheControl?: string) {
  const response = await pending;
  if (cacheControl) expect(response.headers.get('cache-control')).toBe(cacheControl);
  const body = await response.json();
  expect(response.status, body?.code).toBe(status);
  return body;
}

export async function expectJsonCode(pending: Promise<Response> | Response, status: number, code: string) {
  expect((await expectJson(pending, status)).code).toBe(code);
}

// Some routes allow additional Cache-Control directives and check status separately.
export async function readNoStoreJson(pending: Promise<Response> | Response, directive = 'no-store') {
  const response = await pending;
  expect(response.headers.get('cache-control')).toContain(directive);
  return response.json();
}
