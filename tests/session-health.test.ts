import { describe, expect, it } from 'vitest';
import { declaredOutcome, projectHealth, type Evidence, type Verdict } from '../src/lib/session-health/model';

const evidence: Evidence = {
  session_id: 'personal', task_id: 'work', task_completed: false, verified:true, evidence_hash:'a'.repeat(64),
  working:false, stale:false, turn:'complete', marker:'The build passed.\n[PCP-OUTCOME v1 done]',
};
const verdict: Verdict = {
  id:'99', outcome:'ready_for_review', evidence_hash:evidence.evidence_hash, decided_at:'2026-01-01T00:00:00.000Z',
};

describe('session health projection', () => {
  it('accepts only one standalone, terminal declaration outside a code example', () => {
    expect(declaredOutcome(evidence.marker)).toBe('done');
    expect(declaredOutcome('Changes\r\n[PCP-OUTCOME v1 ready_for_review]\r\n')).toBe('ready_for_review');
    expect(declaredOutcome('~~~sh\nsample\n~~~\n[PCP-OUTCOME v1 done]')).toBe('done');
    for (const value of [null,'Done', 'The task is done.', 'Please check this before release.',
      '[PCP-OUTCOME v1 terminated]', '[PCP-OUTCOME v2 done]', '[PCP-OUTCOME v1 done] now',
      ' [PCP-OUTCOME v1 done]', '> [PCP-OUTCOME v1 done]', '[PCP-OUTCOME v1 done]\nMore',
      '[PCP-OUTCOME v1 ready_for_review]\n[PCP-OUTCOME v1 done]',
      '~~~\n[PCP-OUTCOME v1 done]', '\x60\x60\x60text\n[PCP-OUTCOME v1 done]']) {
      expect(declaredOutcome(value)).toBeNull();
    }
  });

  it('keeps advisory output, owner confirmation, turn and board status independent', () => {
    const result = projectHealth(evidence,false,verdict);
    expect(result).toMatchObject({activity:'turn_complete',agent:'done',owner:'ready_for_review',
      owner_at:verdict.decided_at,task_completed:false,superseded:false});
    expect(projectHealth({...evidence,turn:null},false)).toMatchObject({activity:'unknown',agent:null,owner:null});
    expect(projectHealth({...evidence,turn:'cancelled'},false)).toMatchObject({activity:'interrupted',agent:null});
    expect(projectHealth({...evidence,working:true},false)).toMatchObject({activity:'working',agent:null});
    expect(projectHealth({...evidence,working:true},true)).toMatchObject({activity:'waiting_approval',agent:null});
    expect(projectHealth({...evidence,verified:false,stale:true},false,verdict)).toMatchObject({
      activity:'stale',owner:null,owner_at:null,agent:null,revision:null,superseded:false,
    });
  });

  it('requires a fresh review after terminal evidence changes while preserving an existing owner mark', () => {
    const original = projectHealth(evidence,false,verdict);
    const revisions = [original.revision];
    for (const change of [{marker:null}, {turn:null}, {turn:'cancelled'}] as const) {
      const updated = projectHealth({...evidence,...change},false,verdict);
      expect(updated).toMatchObject({agent:null,owner:'ready_for_review',superseded:false});
      revisions.push(updated.revision);
    }
    expect(new Set(revisions).size).toBe(4);
    expect(projectHealth(evidence,true,verdict).revision).toBe(original.revision);
    expect(projectHealth({...evidence,working:true},false,verdict).revision).toBe(original.revision);
  });

  it('changes the token for each append including clear and withholds superseded decisions', () => {
    const first = projectHealth(evidence,false);
    const accepted = projectHealth(evidence,false,verdict);
    const cleared = projectHealth(evidence,false,{...verdict,id:'100',outcome:'clear'});
    expect(cleared).toMatchObject({agent:'done',owner:null,owner_at:null,superseded:false});
    expect(new Set([first.revision,accepted.revision,cleared.revision]).size).toBe(3);
    expect(projectHealth({...evidence,working:true},false,verdict).revision).toBe(accepted.revision);
    const stale = projectHealth({...evidence,evidence_hash:'b'.repeat(64)},false,verdict);
    expect(stale).toMatchObject({owner:null,owner_at:null,superseded:true});
    expect(stale.revision).not.toBe(accepted.revision);
    expect(JSON.stringify(stale)).not.toMatch(/build passed|ready_for_review|PCP-OUTCOME|2026-01-01/);
  });
});
