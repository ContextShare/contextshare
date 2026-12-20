import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { standalone } from '../src/lib/component-mode';
import contract from '../deploy/component-files.json';

describe('verified component sources', () => {
  const manifest = standalone ? {} : JSON.parse(readFileSync('components.json', 'utf8')).manifest;
  const destinations = new Set();
  for (const [name, entry] of Object.entries(contract)) {
    const files = {...entry.library, ...Object.fromEntries(entry.host.map(f => ['host/' + f, f]))};
    it(name + (standalone ? ' is absent' : ' matches its publication byte for byte'), () => {
      const pin = manifest[name];
      if (!standalone) {
        expect(pin.repository).toBe('https://github.com/ContextShare/' + name);
        expect(pin.commit).toMatch(/^[a-f0-9]{40}$/);
        expect(pin.integration).toBe('contextshare.host.v1');
        expect(Object.keys(pin.sha256).sort()).toEqual(Object.keys(files).sort());
      }
      for (const [source, path] of Object.entries(files)) {
        expect(destinations.has(path)).toBe(false);
        destinations.add(path);
        expect(existsSync(path), path).toBe(!standalone);
        if (!standalone) expect(createHash('sha256').update(readFileSync(path)).digest('hex')).toBe(pin.sha256[source]);
      }
    });
  }
});
