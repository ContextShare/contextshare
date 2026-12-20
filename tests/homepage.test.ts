import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lintMarkdown, markdownHeadings } from '@cdk/markdown';
import HomePage from '@/app/page';
import ServerStatusPage from '@/app/server-status/page';
import { SiteFooter } from '@/components/site-footer';
import { fetchSetupStatus } from '@/lib/setup-status';
import { serviceDiagnosticsEnabled } from '@/lib/service-diagnostics';

vi.mock('@/components/site-nav', () => ({ SiteNav: () => null }));
vi.mock('@/lib/setup-schema', () => ({ ensureDatabaseSchema: vi.fn(async () => undefined) }));
vi.mock('@/lib/service-diagnostics', () => ({ serviceDiagnosticsEnabled: vi.fn(async () => false) }));
beforeEach(() => { vi.stubGlobal('React', React); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('README homepage', () => {
  it('renders the current repository source with anchors and usable documentation links', () => {
    const readme = readFileSync('README.md', 'utf8');
    expect(lintMarkdown(readme)).toBeNull();
    const html = renderToStaticMarkup(React.createElement(HomePage));
    expect(html).toContain('data-markdown="rendered"');
    expect(html).toContain('<table ');
    expect(html).toContain('<pre ');
    expect(html).not.toMatch(/<img|<a [^>]*><a |Setup status|Initialize database/);
    expect(html).toContain('href="https://github.com/ContextShare/contextshare/blob/main/docs/protocol.md"');
    expect(html).toContain('adapters/openclaw/README.md#historical-backfill"');
    expect(html).not.toMatch(/href="(?:docs|adapters)\//);
    expect(html).not.toContain('https://vercel.com/button');
    const sections = markdownHeadings(readme);
    expect(sections.length).toBeGreaterThan(1);
    for (const section of sections) {
      expect(html).toContain('id="' + section.id + '"');
      if (section.level === 2) expect(html).toContain('href="#' + section.id + '"');
    }
  });

  it('keeps setup on the separate, footer-linked status page even with diagnostics disabled', async () => {
    const footer = renderToStaticMarkup(React.createElement(SiteFooter));
    expect(footer).toContain('href="/server-status"');
    const html = renderToStaticMarkup(await ServerStatusPage());
    expect(serviceDiagnosticsEnabled).toHaveBeenCalled();
    expect(html).toContain('Server status');
    expect(html).toContain('First run');
    expect(html).toContain('Setup status');
    expect(html).not.toMatch(/Deployment configuration|Initialize database/);
  });
});

describe('public setup status', () => {
  function stub(data: unknown, status = 200) {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(data, { status })));
  }

  it('requires an explicit, successful first-run response', async () => {
    stub({ initialized: false, needs_migration: true });
    expect((await fetchSetupStatus()).state).toBe('first-run');
    stub({ initialized: true, needs_migration: false });
    expect((await fetchSetupStatus()).state).toBe('ready');
    for (const data of [null, {}, { initialized: false }, { initialized: 'false', needs_migration: true },
      { initialized: false, needs_migration: true, error: 'Failed' }]) {
      stub(data);
      expect((await fetchSetupStatus()).state).toBe('unavailable');
    }
    stub({ initialized: false, needs_migration: true }, 503);
    expect((await fetchSetupStatus()).state).toBe('unavailable');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>gateway error</html>')));
    expect((await fetchSetupStatus()).state).toBe('unavailable');
  });

  it('withholds configuration and debug errors if either the server or API disables them', async () => {
    const issue = { key: 'CONFIG', problem: 'test diagnostic' };
    for (const api of [false, true]) {
      for (const server of [false, true]) {
        stub({ debug_enabled: api, config_issues: [issue, null, {}, 'invalid'], error: 'details' }, 400);
        const status = await fetchSetupStatus(server);
        expect(status.state).toEqual('unavailable');
        expect(status.issues).toEqual(api && server ? [issue] : []);
        expect(status.error).toEqual(api && server ? 'details' : undefined);
      }
    }
  });
});
