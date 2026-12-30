import { NextRequest } from 'next/server';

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
    method: opts.method || 'GET', headers, body: JSON.stringify(opts.body),
  });
}

// Plugin and UI fixtures send the JSON header even on requests without a body.
export function jsonRequest(path: string, method: string, auth?: Login | string, body?: unknown, csrf = true) {
  const headers: Record<string, string> = {'content-type': 'application/json'};
  if (typeof auth === 'string') headers.authorization = 'Bearer ' + auth;
  const browser = typeof auth === 'object' && auth ? {session: auth.sessionValue, csrf: auth.csrfValue} : undefined;
  return request('https://pcp.test' + path, {method, headers, browser, body, csrf});
}
