import { afterEach, describe, expect, it, vi } from 'vitest';
import { recoveryContribution, SAMPLE_COUNT, type Interaction } from '../src/components/profile/recovery-entropy';

describe('recovery token interactions', () => {
  const samples: Interaction[] = Array.from({length: SAMPLE_COUNT}, (_, i) => [i, 10, i * 13.234]);
  afterEach(() => vi.unstubAllGlobals());

  it('uses a fresh full-length Web Crypto contribution even for identical movements', async () => {
    const before = JSON.stringify(samples);
    const first = await recoveryContribution(samples);
    const second = await recoveryContribution(samples);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(second).not.toEqual(first);
    expect(JSON.stringify(samples)).toBe(before);
  });
  it('includes movement timing and wipes the mixed input after hashing', async () => {
    const original = globalThis.crypto;
    let scratch: Uint8Array | undefined;
    vi.stubGlobal('crypto', {
      subtle: original.subtle,
      getRandomValues(input: Uint8Array) {
        expect(input.length).toBe(32);
        scratch = new Uint8Array(input.buffer);
        return input.fill(42);
      },
    });
    const first = await recoveryContribution(samples);
    expect(scratch?.every(n => n === 0)).toBe(true);
    expect(await recoveryContribution(samples)).toEqual(first);
    expect(await recoveryContribution([[0, 10, 1], ...samples.slice(1)])).not.toEqual(first);
    expect(await recoveryContribution([[1, 10, 0], ...samples.slice(1)])).not.toEqual(first);
  });
  it('rejects missing samples or crypto support', async () => {
    await expect(recoveryContribution(samples.slice(1))).rejects.toThrow();
    await expect(recoveryContribution([[NaN,10,0], ...samples.slice(1)])).rejects.toThrow();
    vi.stubGlobal('crypto', undefined);
    await expect(recoveryContribution(samples)).rejects.toThrow();
  });
});
