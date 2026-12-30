import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, vi } from 'vitest';

export function renderHtml<P extends object>(component: React.ComponentType<P>, props: React.Attributes & NoInfer<P>) {
  // Vitest uses the classic JSX transform. Each suite restores its own globals.
  vi.stubGlobal('React', React);
  return renderToStaticMarkup(React.createElement<P>(component, props));
}

export function expectFragments(html: string, ...fragments: string[]) {
  for (const fragment of fragments) {
    expect(html, `Missing HTML fragment ${JSON.stringify(fragment)}`).toContain(fragment);
  }
}
