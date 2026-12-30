import { ClipboardPaste } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { expectFragments, renderHtml } from './render-html';
import { TextField } from '../src/components/form-field';
import { IconButton } from '../src/components/icon-button';

afterEach(() => { vi.unstubAllGlobals(); });

it('keeps the password input inside its visible label and forwards native constraints', () => {
  const html = renderHtml(TextField, {
    label: 'Admin token', type: 'password', value: '', onValueChange: vi.fn(),
    autoComplete: 'off', required: true,
  });
  expect(html).toMatch(/<label[^>]*><span[^>]*>Admin token<\/span><input[^>]*><\/label>/);
  expectFragments(html, 'type="password"', 'required=""');
  expect(html).toMatch(/autocomplete="off"/i);
});

it('keeps icon actions named and prevents accidental form submission', () => {
  const action = { label: 'Paste fallback to record', icon: ClipboardPaste };
  const html = renderHtml(IconButton, {
    ...action, title: 'Paste from fallback block', disabled: true,
  });
  expectFragments(html,
    'aria-label="Paste fallback to record"', 'title="Paste from fallback block"',
    'type="button"', 'disabled=""', 'aria-hidden="true"',
  );
  expect(renderHtml(IconButton, action)).toContain('title="Paste fallback to record"');
});
