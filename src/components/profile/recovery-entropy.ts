export const SAMPLE_COUNT = 16;
export type Interaction = readonly [number, number, number];

/** Mix timing and pointer positions locally. User interaction contributes to
 * the result, but predictability of the samples cannot weaken Web Crypto. */
export async function recoveryContribution(samples: readonly Interaction[]) {
  if (samples.length !== SAMPLE_COUNT || !samples.every(row => row.every(Number.isFinite))) {
    throw new Error('Cannot generate a recovery token. The interaction sample is incomplete.');
  }
  const bytes = new Uint8Array(32 + samples.length * 3 * Float64Array.BYTES_PER_ELEMENT);
  try {
    crypto.getRandomValues(bytes.subarray(0, 32));
    const coords = new Float64Array(bytes.buffer, 32);
    samples.forEach((sample, i) => coords.set(sample, i * 3));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  } finally {
    bytes.fill(0);
  }
}
