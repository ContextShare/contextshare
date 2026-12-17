import type { CSSProperties } from 'react';

export type SiteColors = { primary: string; secondary: string };
export const DEFAULT_COLORS: SiteColors = { primary: '#0369a1', secondary: '#7c3aed' };

export function isSiteColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

// Keep each shade within a luminance range. For example, 600 and 700
// must support white text, while 300 and 400 must work on dark surfaces.
// A seed already within the range is used verbatim.
const ranges: Record<number, [number, number]> = {
  50: [.92, .96], 100: [.83, .89], 200: [.7, .79], 300: [.55, .65],
  400: [.38, .48], 500: [.22, .27], 600: [.14, .16], 700: [.095, .13],
  800: [.06, .08], 900: [.03, .047], 950: [.01, .02],
};

function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map(channel => {
    const c = channel / 255;
    return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b;
}

// Interpolate toward black or white in sRGB, preserving the hue. Ten
// bisections resolve the amount to within a fraction of one RGB step.
function shade(rgb: number[], light: number, [min, max]: [number, number]) {
  if (light >= min && light <= max) return rgb;
  const lighten = light < min;
  const target = lighten ? min : max;
  const edge = lighten ? 255 : 0;
  const mix = (amount: number) => rgb.map(value => value + (edge - value) * amount);
  let lower = 0, upper = 1;
  for (let step = 0; step < 10; step++) {
    const mid = (lower + upper) / 2;
    if ((luminance(mix(mid)) < target) === lighten) lower = mid;
    else upper = mid;
  }
  return mix(upper).map(Math.round);
}

export function siteColorStyle(colors: SiteColors): CSSProperties {
  const style: Record<string, string> = {};
  for (const key of ['primary', 'secondary'] as const) {
    const hex = isSiteColor(colors[key]) ? colors[key] : DEFAULT_COLORS[key];
    style['--pcp-' + key] = hex;
    const rgb = [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
    const light = luminance(rgb);
    for (const [level, range] of Object.entries(ranges)) {
      style['--pcp-' + key + '-' + level] = shade(rgb, light, range).join(' ');
    }
  }
  return style;
}
