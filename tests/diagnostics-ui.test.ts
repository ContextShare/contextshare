import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectFragments, renderHtml } from './render-html';
import { DiagnosticsPanel } from '@/components/diagnostics-panel';
import * as accounts from '@/components/account-snapshot';
import { personalRecordings } from '@/components/session-health/diagnostics';
import { SessionOutcomeReview } from '@/components/session-health/review';
import * as health from '@/components/session-health/use-health';
import type { SignedInUser } from '@/lib/client-auth';
import type { SessionHealth } from '@/lib/session-health/contract';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('Health and diagnostics', () => {
  function panel(method: SignedInUser['method']) {
    const user: SignedInUser = {user_id:'member', method, is_admin: method !== 'oidc',
      display_name:'Reader', session_expires_at:null, server_time:'2026-01-02T00:00:00Z'};
    return renderHtml(DiagnosticsPanel, { user });
  }

  it('keeps the common diagnostics and event log separate from private owner assessments', () => {
    for (const method of ['oidc','break_glass','recovery'] as const) {
      const html = panel(method);
      expectFragments(html, 'Health &amp; diagnostics', 'Event log', 'aria-label="About Event log"');
      expect(html).not.toContain('Every recorded write');
      expect(html).toContain('Installed version');
      expect(html).not.toMatch(/Features in this build|Database|Environment/);
      expect(html.includes('Session health')).toBe(method === 'oidc');
    }
  });

  it('rejects events for a different page or filter before showing any rows', async () => {
    const reads = vi.spyOn(accounts, 'useUiRead');
    panel('recovery');
    const [url, load] = reads.mock.calls.find(([path]) => String(path).startsWith('/api/v1/events?'))!;
    const current = {events: [{id: 'expected'}], page: 1, query: '', has_more: true};
    const signal = new AbortController().signal;
    for (const mismatch of [{page: 2}, {query: 'other'}]) {
      vi.stubGlobal('fetch', async () => Response.json({...current, ...mismatch}));
      await expect(load(url!, signal, {})).resolves.toEqual({error: expect.stringContaining('unexpected page or filter')});
    }
    vi.stubGlobal('fetch', async () => Response.json(current));
    await expect(load(url!, signal, {})).resolves.toEqual(current);
  });

  it('filters personal recordings before offering the health selector, including to administrators', () => {
    const item = {id:'mine', title:'Personal', owner_user_id:'user', archived:false,
      mode:'wild' as const, class:'trusted', device_id:'device', agent_name:'codex'};
    const rows = personalRecordings([
      item, {...item, id:'other', owner_user_id:'other'}, {...item, id:'none', owner_user_id:null},
      {...item, id:'shared', class:'group'}, {...item, id:'locked', mode:'locked'}, {...item, id:'old', archived:true},
    ], 'user');
    expect(rows).toEqual([{id:'mine',title:'Personal',device_id:'device',agent_name:'codex'}]);
  });

  it('retains actions on Sessions without an inline health report', () => {
    const row: SessionHealth = {session_id:'mine', verified:true, activity:'waiting_approval', owner:'done',
      agent:'ready_for_review', revision:'a'.repeat(64), owner_at:null, superseded:false, task_completed:false};
    vi.spyOn(health,'useHealth').mockReturnValue({status:'ready',items:new Map([['mine',row]]),refresh:vi.fn()});
    const html = renderHtml(SessionOutcomeReview, {id:'mine',messages:[],reload:vi.fn()});
    expectFragments(html, 'Session outcome', 'Open Approval');
    expect(html).not.toMatch(/Session health|Refresh session health|Agent suggests|Owner ·|Waiting for approval/);
  });
});
