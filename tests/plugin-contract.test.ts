import { describe, expect, it } from 'vitest';
import { comparePluginVersions, isPluginOutdated, releaseInfo } from '../src/lib/plugin-contract';

describe('plugin release compatibility', () => {
  it('sends installs to the published tag in the current repository', () => {
    const {version, tag, url} = releaseInfo();
    expect(tag).toBe(`pcp-codex-v${version}`);
    expect(url).toBe(`https://github.com/ContextShare/contextshare/releases/tag/${tag}`);
  });

  it('compares semantic plugin versions and only marks older installs outdated', () => {
    expect(comparePluginVersions('0.4.3', '0.4.4')).toBe(-1);
    expect(comparePluginVersions('0.4.4', '0.4.4')).toBe(0);
    expect(comparePluginVersions('0.5.0', '0.4.4')).toBe(1);
    expect(isPluginOutdated(undefined, '0.4.4')).toBe(false);
    expect(isPluginOutdated('unknown', '0.4.4')).toBe(false);
    expect(isPluginOutdated('0.4.10', '0.4.9')).toBe(false);
    expect(isPluginOutdated('0.4.3', '0.4.4')).toBe(true);
    expect(isPluginOutdated('0.4.4', '0.4.4')).toBe(false);
    expect(isPluginOutdated('0.5.0', '0.4.4')).toBe(false);
  });
});
