import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {historyPlan} from '../src/lib/chatgpt-history';
import {maxBatchBytes} from '../src/lib/chatgpt-contract';

const sample = (content='A question') => ({id:randomUUID(),role:'user',content});
const conversation = (created_at:string) => ({conversation_id:randomUUID(),created_at,messages:[sample()]});
const plan = (value:unknown) => historyPlan(JSON.stringify(value));

describe('ChatGPT history review',()=>{
  it('orders conversations by source date and batches on UTF-8 size and turn count',()=>{
    const first=conversation('2024-01-01T12:00:00Z'), last=conversation('2026-01-01T12:00:00Z');
    first.messages = [...Array.from({length:21},()=>sample()),sample('字'.repeat(99999)),sample('文'.repeat(99999))];
    const result=plan([last,first]);
    expect(result).toMatchObject({turns:24,conversations:2,skipped:0});
    expect(result.batches.map(b=>b.messages.length)).toEqual([20,2,1,1]);
    expect(result.batches.flatMap(b=>b.messages.map(m=>m.id))).toEqual([...first.messages,...last.messages].map(m=>m.id));
    for (const batch of result.batches) expect(Buffer.byteLength(JSON.stringify(batch))).toBeLessThanOrEqual(maxBatchBytes);
  });

  it('follows the active branch and preserves only measured fields and safe tool activity',()=>{
    const turn = (role:string, value:string, parent:string|null, extra:object={})=>{
      const id = randomUUID();
      return {id,parent,message:{id,author:{role},content:{content_type:'text',parts:[value]},...extra}};
    };
    const prompt = turn('user','token=never-share',null);
    const call = turn('assistant','private parameters',prompt.id,{recipient:'web',create_time:1704067200});
    const tool = turn('tool','private tool output',call.id,{author:{role:'tool',name:'web'},
      create_time:1704067202,status:'finished_successfully'});
    const hidden = turn('assistant','hidden',tool.id,{metadata:{is_visually_hidden_from_conversation:true}});
    const other = turn('assistant','alternate',prompt.id);
    const answer = turn('assistant','Answer',hidden.id,{create_time:1704067203,
      metadata:{model_slug:'example',usage:{prompt_tokens:5,completion_tokens:2,total_tokens:7}}});
    const mapping = Object.fromEntries([prompt,call,tool,answer,hidden,other].map(node=>[node.id,node]));
    const data = {id:randomUUID(),project_name:'Notes',current_node:answer.id,mapping};
    const result = plan(data);
    expect(result.redactions).toBe(1);
    expect(result.batches[0]).toMatchObject({active_leaf_id:answer.id,project_label:'Notes',messages:[
      {id:prompt.id,role:'user'}, {id:answer.id,model:'example',provider_timestamp:'2024-01-01T00:00:03.000Z',
        usage:{input_tokens:5,output_tokens:2,total_tokens:7},tool_calls:[
          {name:'web',state:'complete',start_ms:1704067200000,end_ms:1704067202000}]}]});
    expect(JSON.stringify(result)).not.toMatch(/private|never-share|hidden|alternate/);
    prompt.parent = answer.id;
    expect(()=>plan(data)).toThrow();
  });

  it('rejects invalid input before upload and cannot accept a forged destination',()=>{
    const chat = conversation('2025-06-05T04:03:02Z');
    expect(()=>plan([chat,{...chat,owner_id:'other'}])).toThrow();
    expect(()=>plan({...chat,source_url:'https://other.test'})).toThrow();
    expect(()=>plan({...chat,messages:[sample('x'.repeat(100001))]})).toThrow();
    expect(()=>plan([])).toThrow();
  });
});
