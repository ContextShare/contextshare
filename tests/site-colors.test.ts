import { describe, expect, it } from 'vitest';
import { DEFAULT_COLORS, isSiteColor, siteColorStyle } from '../src/lib/site-colors';

function luminance(channels: string) {
  const [r, g, b] = channels.split(' ').map(value => {
    const x = Number(value) / 255;
    return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b;
}

describe('site palette', () => {
  it('accepts only full six-digit hex colors and excludes injected CSS', () => {
    expect(isSiteColor('#aBcDEF')).toBe(true);
    for (const bad of ['#abc', '010203', '#123456ff', '#123456;', '#123456\n', 'red', null, ['#123456']]) {
      expect(isSiteColor(bad)).toBe(false);
    }
    expect(siteColorStyle({ primary: 'red; display:none', secondary: '#888' })).toEqual(siteColorStyle(DEFAULT_COLORS));
  });

  it('keeps primary and secondary independent and exposes the original hex', () => {
    const style = siteColorStyle({ primary: '#0369a1', secondary: '#ABCDEF' });
    expect(style).toMatchObject({
      '--pcp-primary': '#0369a1', '--pcp-primary-700': '3 105 161', '--pcp-secondary': '#ABCDEF',
    });
    expect(Object.keys(style)).toHaveLength(24);
  });

  it.each(['#000000', '#ffffff', '#ffff00', '#ff0000', '#00ff00', '#0000ff', '#666666', '#7c3aed'])(
    'produces ordered tones with readable surfaces for %s', seed => {
      const style = siteColorStyle({ primary: seed, secondary: seed }) as Record<string, string>;
      const light = (level: number) => luminance(style['--pcp-primary-' + level]);
      const levels = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
      for (let i = 1; i < levels.length; i++) expect(light(levels[i])).toBeLessThan(light(levels[i - 1]));
      expect(1.05 / (light(600) + .05)).toBeGreaterThanOrEqual(4.5);
      expect((light(50) + .05) / (light(700) + .05)).toBeGreaterThanOrEqual(4.5);
      expect((light(400) + .05) / (light(950) + .05)).toBeGreaterThanOrEqual(4.5);
    },
  );
});
