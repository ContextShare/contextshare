import { afterEach, describe, expect, it, vi } from 'vitest';
import { approvalComponent } from '../src/lib/approval/component';
import { uncertainty } from '../src/lib/approval/contract';

const score = (...values: (number | undefined | null)[]) => uncertainty(values.map((confidence, i) => ({
  id: String(i), label:'Example', advantage:'Simple', drawback:'Slower', confidence,
})));

describe('Approval pilot contract', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('describes local fallback on a disconnected or incompatible installation', () => {
    vi.stubEnv('PCP_APPROVAL_ENABLED','true');
    expect(approvalComponent('0.4.31')).toMatchObject({enabled:true,contract:'decision.wait.v1'});
    for (const version of ['0.4.30','0.5.0','unknown']) {
      expect(approvalComponent(version)).toMatchObject({enabled:false,fallback:'local'});
    }
    vi.stubEnv('PCP_APPROVAL_ENABLED','false');
    expect(approvalComponent('0.4.31').enabled).toBe(false);
  });

  it('normalizes scores across choices with bounded rounding tolerance', () => {
    expect(score(1,0)).toBe(0);
    expect(score(0.5,0.5)).toBe(1);
    expect(score(0.333,0.333,0.333)).toBeCloseTo(1);
    expect(score(0.95,0.05)).toBeCloseTo(0.286397,5);
    expect(score(0.55,0.45)).toBeCloseTo(0.992774,5);
  });

  it('never invents a score from an invalid distribution', () => {
    for (const values of [[1], [0,0], [-0.1,1.1], [0.4,0.4], [NaN,1],
      [Infinity,0], [undefined,1], [null,1], [1.0001,0]]) {
      expect(score(...values)).toBeNull();
    }
  });
});
