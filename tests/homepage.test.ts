import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { standalone } from '@/lib/component-mode';
import { Landing } from '@/components/home/landing';
import HomePage from '@/app/page';
import ServerStatusPage from '@/app/server-status/page';
import { SiteFooter } from '@/components/site-footer';
import { fetchSetupStatus } from '@/lib/setup-status';

vi.mock('@/components/site-nav', () => ({ SiteNav: () => null }));
beforeEach(() => { vi.stubGlobal('React', React); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('Workspace homepage', () => {
  it('offers a public example, sign-in and documentation without loading private data', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const html = renderToStaticMarkup(React.createElement(HomePage));
    expect(html).toContain('aria-label="Sample project"');
    expect(html).toContain('href="/login?next=%2Fprojects"');
    expect(html).toContain('href="/login?next=%2Fdashboard"');
    expect(html).toContain('1 of 3 complete');
    expect(html).not.toMatch(/data-markdown|README|Setup status|Initialize database|iframe|<script|<pre /);
    expect(fetch).not.toHaveBeenCalled();
    for (const destination of ['', 'adapter-install.html', 'task-context.html', 'session-lifecycle.html#resume-on-another-device', 'security.html']) {
      expect(html).toContain('href="https://contextshare.github.io/contextshare/' + destination + '"');
    }
  });

  it('limits shortcuts and sample views to installed, available tools', () => {
    const html = renderToStaticMarkup(React.createElement(Landing, { available: ['contextrules'] }));
    expect(html.includes('href="/login?next=%2Frules"')).toBe(!standalone);
    expect(html.includes('>Rules</button>')).toBe(!standalone);
    expect(html).not.toMatch(/%2F(?:approvals|artifacts|search|stats)|>Approvals<\/button>/);
    const core = renderToStaticMarkup(React.createElement(Landing, { available: [] }));
    expect(core).toContain('>Sessions</button>');
    expect(core).toContain('href="/login?next=%2Fsettings%23projects"');
    expect(core).toContain('href="/login?next=%2Fsettings%23general"');
    expect(core).not.toMatch(/%2F(?:rules|approvals|artifacts|search|stats)|>Rules<\/button>/);
  });

  it('keeps setup on the separate, footer-linked status page without a diagnostics panel', () => {
    const footer = renderToStaticMarkup(React.createElement(SiteFooter));
    expect(footer).toContain('href="/server-status"');
    const html = renderToStaticMarkup(ServerStatusPage());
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

  it('keeps configuration details out of public pages even during administrator troubleshooting', async () => {
    const issue = { key: 'CONFIG', problem: 'test diagnostic' };
    for (const debug_enabled of [false, true]) {
      const result = {debug_enabled, config_issues: [issue], initialized:true};
      stub(result);
      expect(await fetchSetupStatus()).toEqual({state:'ready'});
      stub({...result, error: 'details'}, 400);
      expect(await fetchSetupStatus()).toEqual({state:'unavailable'});
    }
  });
});
