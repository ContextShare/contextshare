import { describe, expect, it } from 'vitest';
import { approvalInstalled } from '@features/approval/metadata';
import { decisionStatus, deliverySource, selectedEvents, sourceLink, unreadBadge, unreadText, upgradeVersion } from '../src/components/notifications/model';

describe('notification UI', () => {
  it('links only to recognized internal sources with a single encoded identifier', () => {
    expect(sourceLink('/approvals?id=choice-2')).toEqual(
      approvalInstalled ? {href:'/approvals?id=choice-2', label:'Open approval'} : null,
    );
    for (const href of ['/tasks/tsk_ABC', '/dashboard?session=ses_1',
      '/settings#installed-plugins', '/tasks/a%20b']) {
      expect(sourceLink(href)?.href).toBe(href);
    }
    for (const href of [null, '', 'https://example.test/', '//elsewhere.test', 'javascript:alert(1)',
      '/dashboard?session=a&redirect=evil', '/settings#another-panel', '/tasks/..', '/tasks/%2e%2e',
      '/tasks/%2Fetc', '/tasks/abc#fragment', '/approvals?id=%0a', '/tasks/%', '/tasks/',
      '/tasks/' + 'x'.repeat(2050)]) expect(sourceLink(href)).toBeNull();
  });

  it('keeps subscriptions independent and makes missing decision notifications explicit', () => {
    const original = ['task.created', 'unrecognized'];
    const first = selectedEvents([...original, 'approval.requested', 'approval.requested']);
    expect(first).toEqual(['task.created', 'approval.requested']);
    expect(original).toEqual(['task.created', 'unrecognized']);
    expect(decisionStatus(first)).toBe('Decision requested · On');
    expect(decisionStatus(original)).toBe('Decision requested · Off');
    expect(decisionStatus(first, false)).toBe('Decision requested · Disabled');
    expect(selectedEvents([])).toEqual([]);
  });

  it('keeps the exact count accessible even when the narrow badge is capped', () => {
    expect([0, 1, 99, 100, 3000].map(unreadBadge)).toEqual(['', '1', '99', '99+', '99+']);
    expect(unreadText(1)).toBe('1 unread notification');
    expect(unreadText(3000)).toBe('3000 unread notifications');
  });

  it('distinguishes a deployed server upgrade from a plugin update and links to the active version', () => {
    expect(selectedEvents(['plugin.outdated'])).toEqual(['plugin.outdated']);
    expect(selectedEvents(['pcp.upgraded'])).toEqual(['pcp.upgraded']);
    expect(upgradeVersion('pcp.upgraded', '1.20.300')).toBe('1.20.300');
    expect(upgradeVersion('pcp.upgraded', '1.2.3-rc.4')).toBe('1.2.3-rc.4');
    expect(upgradeVersion('pcp.upgraded', '1.2.3-' + 'a'.repeat(128))).toBeNull();
    expect(upgradeVersion('plugin.outdated', '1.20.300')).toBeNull();
    for (const value of ['opaque-id', '123', '1.0', '1.2.3/other', '1.2.3?next=x']) {
      expect(upgradeVersion('pcp.upgraded', value)).toBeNull();
    }
    expect(sourceLink('/settings#diagnostics')).toEqual({ href: '/settings#diagnostics', label: 'Check installed version' });
    expect(sourceLink('/settings#diagnostics?redirect=other')).toBeNull();
  });

  it('opens the same PCP source from a delivery detail or a bell entry', () => {
    expect(deliverySource('pcp.upgraded', '1.2.3')).toEqual(sourceLink('/settings#diagnostics'));
    expect(deliverySource('plugin.outdated', 'device')).toEqual(sourceLink('/settings#installed-plugins'));
    expect(deliverySource('approval.requested', 'choice-2')).toEqual(sourceLink('/approvals?id=choice-2'));
    expect(deliverySource('session.completed', 'ses_1')).toEqual(sourceLink('/dashboard?session=ses_1'));
    expect(deliverySource('task.moved', 'tsk_ABC')).toEqual(sourceLink('/tasks/tsk_ABC'));
    expect(deliverySource('notification.test', 'test')).toBeNull();
    expect(deliverySource('task.created', 'x?next=evil')).toBeNull();
  });
});
