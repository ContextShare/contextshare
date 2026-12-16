import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('pinned component sources', () => {
  for (const [component, files] of Object.entries({
    stats: ['activity.d.mts', 'activity.mjs', 'branches.d.mts', 'branches.mjs', 'forest.mjs', 'timeline.d.mts', 'timeline.mjs'],
    rules: ['index.mjs', 'inputs.mjs', 'selection.mjs'],
  })) {
    it(`ships the recorded context${component} files byte for byte`, () => {
      const dir = join(process.cwd(), 'src', 'lib', component);
      const pin = JSON.parse(readFileSync(join(dir, 'source.json'), 'utf8'));
      expect(pin.repository).toBe(`https://github.com/ContextShare/context${component}`);
      expect(pin.commit).toMatch(/^[a-f0-9]{40}$/);
      expect(pin.directory).toBe('src');
      expect(Object.keys(pin.sha256).sort()).toEqual(files);
      for (const name of files) {
        const bytes = readFileSync(join(dir, name));
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(pin.sha256[name]);
      }
    });
  }
});
