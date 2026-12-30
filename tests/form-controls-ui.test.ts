import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ClipboardPaste } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TextField } from '../src/components/form-field';
import { IconButton } from '../src/components/icon-button';

beforeEach(() => { vi.stubGlobal('React', React); });
afterEach(() => { vi.unstubAllGlobals(); });

it('keeps the password input inside its visible label and forwards native constraints', () => {
  const html = renderToStaticMarkup(React.createElement(TextField, {
    label: 'Admin token', type: 'password', value: '', onValueChange: vi.fn(),
    autoComplete: 'off', required: true,
  }));
  expect(html).toMatch(/<label[^>]*><span[^>]*>Admin token<\/span><input[^>]*><\/label>/);
  expect(html).toContain('type="password"');
  expect(html).toMatch(/autocomplete="off"/i);
  expect(html).toContain('required=""');
});

it('keeps icon actions named and prevents accidental form submission', () => {
  const action = { label: 'Paste fallback to record', icon: ClipboardPaste };
  const html = renderToStaticMarkup(React.createElement(IconButton, {
    ...action, title: 'Paste from fallback block', disabled: true,
  }));
  expect(html).toContain('aria-label="Paste fallback to record"');
  expect(html).toContain('title="Paste from fallback block"');
  expect(html).toContain('type="button"');
  expect(html).toContain('disabled=""');
  expect(html).toContain('aria-hidden="true"');
  expect(renderToStaticMarkup(React.createElement(IconButton, action))).toContain('title="Paste fallback to record"');
});
