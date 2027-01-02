import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {historyPlan,historyUploadBatches} from '../src/lib/chatgpt-history';
import {importSchema,maxBatchBytes} from '../src/lib/chatgpt-contract';
import {transcriptOrder} from '../src/components/dashboard/chatgpt-message';

const sample = (content='A question') => ({id:randomUUID(),role:'user',content});
const conversation = (created_at:string) => ({conversation_id:randomUUID(),created_at,messages:[sample()]});
const plan = (value:unknown) => historyPlan(JSON.stringify(value));
const turn = (role:string, value:string, parent:string|null, extra:object={})=>{
  const id = randomUUID();
  return {id,parent,message:{id,author:{role},content:{content_type:'text',parts:[value]},...extra}};
};

describe('ChatGPT history review',()=>{
  it('omits default titles and complete prompt echoes before clipping, but preserves distinct titles',()=>{
    const opening='Café\n'+ 'example '.repeat(30);
    const chat={conversation_id:randomUUID(),messages:[{...sample('Intro'),role:'assistant'},sample(opening)]};
    const review=(title:unknown)=>plan({...chat,title}).batches[0];
    for (const title of ['New chat', 'ChatGPT', opening.normalize('NFD').toUpperCase().trim()+' – ChatGPT']) {
      const batch=review(title);
      expect(batch.title).toBeUndefined();
      expect(batch.messages).toEqual(chat.messages);
    }
    expect(review('A different title').title).toBe('A different title');
    expect(review('token=synthetic-secret').title).not.toContain('synthetic-secret');
    expect(()=>review(42)).toThrow();
    const user=turn('user','Question',null);
    expect(plan({id:randomUUID(),title:'Question',mapping:{[user.id]:user},current_node:user.id}).batches[0].title).toBeUndefined();
  });

  it('orders conversations by source date and batches on UTF-8 size and turn count',()=>{
    const first=conversation('2024-01-01T12:00:00Z'), last=conversation('2026-01-01T12:00:00Z');
    first.messages = [...Array.from({length:21},()=>sample()),sample('字'.repeat(99999)),sample('文'.repeat(99999))];
    const result=plan([last,first]);
    expect(result).toMatchObject({turns:24,conversations:2,skipped:0});
    expect(result.batches.map(b=>b.messages.length)).toEqual([20,2,1,1]);
    expect(result.batches.flatMap(b=>b.messages.map(m=>m.id))).toEqual([...first.messages,...last.messages].map(m=>m.id));
    expect(result.batches.map(b=>b.following_message_ids)).toEqual([
      first.messages.slice(20).map(m=>m.id),[first.messages[22].id],undefined,undefined,
    ]);
    for (const batch of result.batches) {
      expect(Buffer.byteLength(JSON.stringify(batch))).toBeLessThanOrEqual(maxBatchBytes);
      expect(importSchema.safeParse(batch).success).toBe(true);
    }
  });

  it('keeps a 103,562-character archive reply intact when the next turn needs another batch',()=>{
    const prompt=turn('user','Question',null);
    const content='文'.repeat(103_562);
    const answer=turn('assistant',content,prompt.id,{create_time:1704067200,metadata:{model_slug:'reported'}});
    const next=turn('user','界'.repeat(70_000),answer.id);
    const mapping=Object.fromEntries([prompt,answer,next].map(node=>[node.id,node]));
    const {batches}=plan({id:randomUUID(),current_node:next.id,mapping});
    expect(batches.map(batch=>batch.messages.map(m=>m.id))).toEqual([[prompt.id,answer.id],[next.id]]);
    expect(batches.map(batch=>batch.active_leaf_id)).toEqual([undefined,next.id]);
    expect(batches[0].messages[1]).toMatchObject({
      role:'assistant',content,parent_id:prompt.id,model:'reported',provider_timestamp:'2024-01-01T00:00:00.000Z',
    });
    expect(batches[0].following_message_ids).toEqual([next.id]);
  });

  it('uses the selected message UUID and leaves the tip unset when the selected archive node is filtered',()=>{
    const prompt=turn('user','Question',null);
    const answer=turn('assistant','Answer',prompt.id);
    answer.message.id=randomUUID();
    const archive={id:randomUUID(),mapping:{[prompt.id]:prompt,[answer.id]:answer}};
    expect(plan({...archive,current_node:answer.id}).batches[0].active_leaf_id).toBe(answer.message.id);
    for (const tail of [
      turn('assistant','Hidden',answer.id,{metadata:{is_visually_hidden_from_conversation:true}}),
      turn('tool','Output',answer.id),
      turn('assistant','',answer.id),
    ]) {
      const {batches}=plan({...archive,current_node:tail.id,mapping:{...archive.mapping,[tail.id]:tail}});
      expect(batches[0].messages.map(m=>m.id)).toEqual([prompt.id,answer.message.id]);
      expect(batches[0].active_leaf_id).toBeUndefined();
    }
  });

  it.each(['界','"'])('counts the full UTF-8 JSON request for a reply containing %j',character=>{
    const reply={...sample(''),role:'assistant',model:'reported'};
    const chat={...conversation('2025-06-05T04:03:02Z'),active_leaf_id:reply.id,messages:[reply]};
    const bytes=()=>Buffer.byteLength(JSON.stringify(chat));
    const room=maxBatchBytes-bytes();
    const width=Buffer.byteLength(JSON.stringify(character))-2;
    reply.content=character.repeat(Math.floor(room/width))+'x'.repeat(room%width);
    expect(bytes()).toBe(500*1024);
    expect(plan(chat).batches).toEqual([chat]);
    reply.content+='x';
    expect(bytes()).toBe(maxBatchBytes+1);
    expect(()=>plan(chat)).toThrow('Message exceeds batch limit');
  });

  it.each([0,1])('keeps the caller-selected tip in half %i when an order check splits a full batch',async index=>{
    const messages=[sample(),sample('')];
    const active_leaf_id=messages[index].id;
    const chat={...conversation('2025-06-05T04:03:02Z'),active_leaf_id,messages};
    messages[1].content='x'.repeat(maxBatchBytes-Buffer.byteLength(JSON.stringify(chat)));
    const following=randomUUID();
    const reviewed=plan({...chat,following_message_ids:[following]});
    expect(reviewed.batches).toEqual([chat]);
    const ordered=await historyUploadBatches(reviewed,async body=>{
      expect(body.check_message_ids[0]).toBe(following);
      return {ok:true,matched:[0]};
    });
    expect(ordered).toHaveLength(2);
    expect(ordered[index].active_leaf_id).toBe(active_leaf_id);
    expect(ordered[1-index].active_leaf_id).toBeUndefined();
    expect(ordered.flatMap(batch=>batch.messages)).toEqual(messages);
    for (const batch of ordered) {
      expect(batch.following_message_ids).toEqual([following]);
      expect(Buffer.byteLength(JSON.stringify(batch))).toBeLessThanOrEqual(maxBatchBytes);
    }
  });

  it('stops when a single full-size message leaves no space for a required ordering hint',async()=>{
    const chat={...conversation('2025-06-05T04:03:02Z'),messages:[sample('')]};
    const [first]=chat.messages, later=sample();
    first.content='x'.repeat(maxBatchBytes-Buffer.byteLength(JSON.stringify(chat)));
    const reviewed=plan({...chat,messages:[first,later]});
    expect(await historyUploadBatches(reviewed,async()=>({ok:true,matched:[]}))).toEqual(reviewed.batches);
    await expect(historyUploadBatches(reviewed,async body=>{
      expect(body.check_message_ids).toEqual([first.id,later.id]);
      return {ok:true,matched:[1]};
    })).rejects.toThrow('HISTORY_ORDER_SIZE');
    expect(reviewed.batches.map(batch=>batch.messages)).toEqual([[first],[later]]);
  });

  it('bounds lookahead and only splits a full request when a verified later message needs room',async()=>{
    const chat=conversation('2024-01-01T12:00:00Z');
    const many=Array.from({length:42},()=>sample());
    expect(plan({...chat,messages:many}).batches[0].following_message_ids).toEqual(many.slice(20,40).map(m=>m.id));
    const messages=[sample('文'.repeat(99000)),sample('')];
    const room=maxBatchBytes-Buffer.byteLength(JSON.stringify({...chat,messages}));
    messages[1].content='字'.repeat(Math.floor(room/3))+'x'.repeat(room%3);
    const later=sample();
    const reviewed=plan({...chat,messages:[...messages,later]});
    const [full,next]=reviewed.batches;
    expect(Buffer.byteLength(JSON.stringify(full))).toBe(maxBatchBytes);
    expect(full.following_message_ids).toBeUndefined();
    expect(next.messages).toHaveLength(1);
    expect(await historyUploadBatches(reviewed,async()=>({ok:true,matched:[]}))).toEqual(reviewed.batches);
    const ordered=await historyUploadBatches(reviewed,async body=>{
      expect(body.check_message_ids).toEqual([...messages,later].map(m=>m.id));
      return {ok:true,matched:[2]};
    });
    expect(ordered.map(b=>b.following_message_ids)).toEqual([[later.id],[later.id],undefined]);
    expect(ordered.flatMap(b=>b.messages)).toEqual([...messages,later]);
    for (const batch of ordered) {
      expect(importSchema.safeParse(batch).success).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(batch))).toBeLessThanOrEqual(maxBatchBytes);
    }
    const interior=await historyUploadBatches(reviewed,async()=>({ok:true,matched:[1,2]}));
    expect(interior[0].following_message_ids?.[0]).toBe(messages[1].id);
    expect(reviewed.batches).toEqual([full,next]);
  });

  it('checks long gaps in bounded groups and keeps unchanged new conversations in chronological order',async()=>{
    const first=conversation('2024-01-01T12:00:00Z'), second=conversation('2025-01-01T12:00:00Z');
    const messages=Array.from({length:206},(_,i)=>sample('Private content '+i));
    const reviewed=plan([{...second,messages},{...first,messages}]);
    const calls:number[]=[];
    const ordered=await historyUploadBatches(reviewed,async body=>{
      const ids=body.check_message_ids;
      calls.push(ids.length);
      expect(Object.keys(body).sort()).toEqual(['check_message_ids','conversation_id']);
      const match=ids.indexOf(messages[202].id);
      return {ok:true,matched:body.conversation_id===first.conversation_id && match>=0 ? [match] : []};
    });
    expect(calls).toEqual([64,64,58,64,64,58]);
    expect(ordered[0].following_message_ids).toContain(messages[202].id);
    expect(ordered.slice(11)).toEqual(reviewed.batches.slice(11));
    expect(ordered.flatMap(batch=>batch.messages)).toEqual([...messages,...messages]);
    expect(ordered.every(batch=>importSchema.safeParse(batch).success)).toBe(true);
    await expect(historyUploadBatches(reviewed,async()=>({ok:true,matched:[63]}))).rejects.toThrow();
    await expect(historyUploadBatches(reviewed,async()=>({ok:true,matched:['unknown']}))).rejects.toThrow();
  });

  it('follows the active branch and preserves only measured fields and safe tool activity',()=>{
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

  it('keeps interrupted archive tools out of the next answer even for an image-only prompt',()=>{
    for (const extra of [{},{content:{content_type:'multimodal_text',parts:[{asset_pointer:'private'}]}}]) {
      const first=turn('user','First',null);
      const call=turn('assistant','private arguments',first.id,{recipient:'python'});
      const result=turn('tool','private output',call.id,{author:{role:'tool',name:'python'},status:'finished_successfully'});
      const pending=turn('assistant','private arguments',result.id,{recipient:'web'});
      const next=turn('user','Second',pending.id,extra);
      const answer=turn('assistant','Answer',next.id);
      const mapping=Object.fromEntries([first,call,result,pending,next,answer].map(node=>[node.id,node]));
      const history=plan({id:randomUUID(),current_node:answer.id,mapping});
      expect(history.batches[0].messages.at(-1)?.id).toBe(answer.id);
      expect(history.batches[0].messages.at(-1)?.tool_calls).toBeUndefined();
      expect(JSON.stringify(history)).not.toMatch(/private|python|web/);
    }
  });

  it.each([['image_gen','image_generation'],['code_interpreter','python'],['web.search','web_search']])(
    'pairs %s with %s without accepting a different tool under the same call ID',(recipient,alias)=>{
      const prompt=turn('user','Question',null);
      const archive=(name:string,late:boolean)=>{
        const call=turn('assistant','private arguments',prompt.id,{recipient,create_time:1704067200,
          metadata:late ? {} : {call_id:'same'}});
        const result=turn('tool','private result',call.id,{author:{role:'tool',name},metadata:{tool_call_id:'same'},
          create_time:1704067201,status:'finished_successfully'});
        const answer=turn('assistant','Answer',result.id);
        const mapping=Object.fromEntries([prompt,call,result,answer].map(row=>[row.id,row]));
        return plan({id:randomUUID(),mapping,current_node:answer.id});
      };
      for (const late of [true,false]) {
        expect(archive(alias,late).batches[0].messages.at(-1)?.tool_calls).toEqual([
          {id:'same',name:recipient,state:'complete',start_ms:1704067200000,end_ms:1704067201000},
        ]);
      }
      expect(()=>archive('web.open',false)).toThrow('Conflicting tool identity');
    });

  it('pairs late archive tool IDs once and preserves repeated calls and distinct provider IDs',()=>{
    const prompt=turn('user','Question',null);
    const call=(parent:string,at:number,call_id?:string)=>turn('assistant','private input',parent,
      {recipient:'web',create_time:at,metadata:{call_id}});
    const result=(parent:string,at:number,tool_call_id:string,status='finished_successfully')=>
      turn('tool','private output',parent,{author:{role:'tool',name:'web'},create_time:at,metadata:{tool_call_id},status});
    const first=call(prompt.id,1704067200);
    const done=result(first.id,1704067201,'one');
    const second=call(done.id,1704067202);
    const failed=result(second.id,1704067203,'two','failed');
    const third=call(failed.id,1704067204,'three');
    const other=result(third.id,1704067205,'four');
    const complete=result(other.id,1704067206,'three');
    const answer=turn('assistant','Answer',complete.id);
    const mapping=Object.fromEntries([prompt,first,done,second,failed,third,other,complete,answer].map(node=>[node.id,node]));
    const history=plan({id:randomUUID(),current_node:answer.id,mapping});
    expect(history.batches[0].messages.at(-1)?.tool_calls).toEqual([
      {id:'one',name:'web',state:'complete',start_ms:1704067200000,end_ms:1704067201000},
      {id:'two',name:'web',state:'failed',start_ms:1704067202000,end_ms:1704067203000},
      {id:'three',name:'web',state:'complete',start_ms:1704067204000,end_ms:1704067206000},
      {id:'four',name:'web',state:'complete',end_ms:1704067205000},
    ]);
    expect(JSON.stringify(history)).not.toContain('private');
  });

  it('rejects invalid input before upload and cannot accept a forged destination',()=>{
    const chat = conversation('2025-06-05T04:03:02Z');
    const missingTip={...chat,active_leaf_id:randomUUID()};
    expect(importSchema.safeParse(missingTip).success).toBe(false);
    expect(plan(missingTip).batches).toEqual([chat]);
    expect(()=>plan([chat,{...chat,owner_id:'other'}])).toThrow();
    expect(()=>plan({...chat,source_url:'https://other.test'})).toThrow();
    const id=randomUUID();
    for (const following_message_ids of [[],['bad'],[chat.messages[0].id],[id,id],Array.from({length:21},()=>randomUUID())]) {
      expect(()=>plan({...chat,following_message_ids})).toThrow();
    }
    expect(()=>plan([])).toThrow();
  });
});

describe('ChatGPT Dashboard message order',()=>{
  const row=(ordinal:number,before?:unknown,provider='chatgpt')=>({
    ordinal,id:String(ordinal),role:'user',content:String(ordinal),provider,
    sourceJson:before===undefined ? null : {chatgpt_before_ordinal:before},
  });
  it('places repeated prepends and interior runs stably without changing the cursor or row identities',()=>{
    const rows=[row(1),row(2),row(3,1),row(4,1),row(5,2),row(6,3),row(7,3),row(8)];
    const display=transcriptOrder(rows);
    expect(display.map(m=>m.ordinal)).toEqual([6,7,3,4,1,5,2,8]);
    expect(rows.map(m=>m.ordinal)).toEqual([1,2,3,4,5,6,7,8]);
    expect(display[0]).toBe(rows[5]);
    expect(transcriptOrder(rows.slice(0,4)).map(m=>m.ordinal)).toEqual([3,4,1,2]);
  });
  it('ignores missing, foreign, malformed, self and forward references',()=>{
    const rows=[row(1),row(2,1,'local'),row(3,2),row(4,'1'),row(5,5),row(6,7),row(7,6.5),row(9,8)];
    expect(transcriptOrder(rows)).toBe(rows);
  });
  it('handles a long chain of repeated history imports without using the call stack',()=>{
    const rows=Array.from({length:15000},(_,i)=>row(i+1,i || undefined));
    const result=transcriptOrder(rows);
    expect(result).toHaveLength(rows.length);
    expect(result[0]).toBe(rows.at(-1));
    expect(result.at(-1)).toBe(rows[0]);
  });
});
