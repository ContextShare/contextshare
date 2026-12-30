import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertNoUploadOrNavigation, attributes, bodiesSelector, browser, element, historyPage, id,
  message, origin, panel, singleScreen, textNode,
} from './chatgpt-fixture.mjs';

// An accepted image-only prompt has a screen-reader heading and attachment
// buttons, but no message bubble. Reuse the normal final-response fixture.
function imagePage(count=1,earlier=[],bubble) {
  const key=id(1), user='h4[data-conversation-role="user"]', selected='[data-chatgpt-selection-conversation-id]';
  const main=singleScreen([...earlier,...(bubble?[{...message(1),nodes:[bubble],turn:key}]:[]),
    {...message(2,'Answer','assistant'),turn:key,localFinal:true,attributes:{'data-model':'sample-model'}}]);
  const turns=main.querySelectorAll('[data-turn-key]'), turn=turns.at(-1);
  const reply=main.querySelectorAll(bodiesSelector).at(-1);
  const selections=reply.querySelectorAll(selected);
  const local=k=>k==='[data-app-action-timeline-scroll]'?main:k==='[data-turn-key]'?turn:k==='[data-transcript-key]'?scope:null;
  const outside=k=>k==='[data-transcript-key]'?null:local(k);
  const heading=element({tagName:'H4',innerText:'You said:',matches:k=>k===user,
    closest:k=>k.includes('.sr-only')?heading:local(k)});
  const headings=[heading], order=[heading,reply];
  const scope=element({innerText:heading.innerText,closest:local,
    querySelector:k=>k==='img,[data-accepted-prompt-id]'?target:
      bubble && k.includes('[data-user-message-bubble]')?main.querySelectorAll(bodiesSelector).at(-2):null,
    querySelectorAll:k=>k==='h4[data-conversation-role]'?headings:k==='img'?images:
      k==='[data-chatgpt-search-message-ids][data-accepted-prompt-id]'?targets:[]});
  const ids={'data-accepted-prompt-id':key,'data-chatgpt-search-message-ids':key};
  const target=element({closest:local,innerText:'',getAttribute:attributes(ids)});
  const targets=[target], buttons=[], images=[];
  const gallery=element({parentElement:target,closest:local,children:buttons});
  for (let i=0;i<count;i++) {
    const label=i?'Private photo '+i:'Searched the web';
    const button=element({tagName:'BUTTON',parentElement:gallery,closest:local,matches:k=>k==='button[aria-haspopup]',
      getAttribute:k=>{assert.equal(k,'aria-label');return label;},click:()=>assert.fail('opened an attachment')});
    const image=element({tagName:'IMG',parentElement:button,closest:local,complete:true,getBoundingClientRect:()=>({width:120,height:96}),
      getAttribute:k=>{assert.equal(k,'alt');return label;}});
    for (const name of ['src','srcset','currentSrc','title','textContent']) {
      Object.defineProperty(image,name,{get(){assert.fail('read image content');}});
    }
    button.childNodes.push(image);
    buttons.push(button);
    images.push(image);
  }
  const svg=element({tagName:'svg',matches:k=>k==='svg'});
  const edit=element({tagName:'BUTTON',parentElement:target,closest:local,childNodes:[svg],firstElementChild:svg,
    matches:k=>k==='button[type="button"][aria-label="Edit message"]:not([aria-haspopup])',
    click:()=>assert.fail('clicked Edit message')});
  const edits=[edit];
  const actions=element({parentElement:target,closest:local,matches:k=>k==='div[data-content-search-unit-key]',
    querySelectorAll:k=>k==='button'?edits:[]});
  target.children=[gallery,actions];
  const clocks=[element({closest:outside,matches:k=>k==='time[datetime]',
    getAttribute:attributes({datetime:'2026-12-20T12:34:56Z'})})];
  const activity=element({closest:outside,getAttribute:attributes({'aria-label':'Ran code'})});
  const query=main.querySelectorAll;
  main.querySelectorAll=k=>k===user?[heading]:k==='[data-turn-key]'?turns:query(k);
  turn.querySelectorAll=k=>k===user+',[data-response-body]'?order:k===selected?selections:
    k===bodiesSelector+',time[datetime],[data-tool-name],button[aria-label],'+user?[...clocks,heading,...buttons,...edits,activity,reply]:[];
  return {main,turn,turns,reply,heading,headings,order,selections,scope,target,targets,ids,buttons,images,edit,edits,clocks};
}

test('verified image-only prompts send only a count and keep the response in order until acknowledged',()=>{
  for (const history of [false,true]) for (const count of [1,2,100]) {
    const {main}=imagePage(count);
    const previous=panel(id(92),[message(1,'Old prompt'),message(2,'Old answer','assistant')],{hidden:true});
    if (count===2) {
      previous.getClientRects=()=>[{width:0,height:0}];
      previous.clientHeight=previous.scrollHeight=0;
    }
    previous.querySelectorAll=()=>assert.fail('inspected the hidden previous chat');
    const app=history?historyPage(previous,main):browser({panels:[previous,main]});
    app.tick(6000);
    assert.equal(app.requests.length,1);
    assert.deepEqual(app.requests[0].data.messages,[
      {id:id(1),role:'user',content:'[ChatGPT Web import · '+count+(count===1?' image':' images')+' omitted]',
        provider_timestamp:'2026-12-20T12:34:56.000Z'},
      {id:id(2),role:'assistant',content:'Answer',model:'sample-model',tool_calls:[{name:'code_interpreter',state:'complete'}]},
    ]);
    assert.equal(app.requests[0].data.active_leaf_id,id(2));
    assert.doesNotMatch(app.requests[0].details.data,/Searched the web|Private photo|web\.search/);
    assert.deepEqual(app.state.navigations,[]);
    app.acknowledgeDuplicate(0);app.tick(3500);
    assert.equal(app.requests.length,1);
    assert.deepEqual(app.state.navigations,history?[origin+'/c/'+id(50)]:[]);
  }
});

test('image-only prompts omit unavailable, invalid or ambiguous leading timestamps',()=>{
  for (const change of [clocks=>clocks.pop(),clocks=>clocks.push({...clocks[0]}),
    clocks=>{clocks[0].getAttribute=attributes({datetime:'2026-02-30T00:00:00Z'});},
    clocks=>{clocks[0].getClientRects=()=>[];}]) {
    const {main,clocks}=imagePage();
    change(clocks);
    const app=browser({panels:[main]});app.tick(6000);
    assert.deepEqual(app.requests[0].data.messages[0],
      {id:id(1),role:'user',content:'[ChatGPT Web import · 1 image omitted]'});
  }
});

test('ambiguous image prompts cannot send a placeholder or silently skip to the answer',()=>{
  for (const history of [false,true]) for (const change of [
    ({turn})=>{turn.getAttribute=attributes({'data-turn-key':'pending'});},
    ({turns})=>turns.push({...turns[0]}),
    ({selections})=>selections.push(element({getAttribute:attributes({'data-chatgpt-selection-conversation-id':id(92)})})),
    ({headings})=>headings.push(element()),
    ({heading})=>{heading.getClientRects=()=>[];},
    ({order})=>order.reverse(),
    ({order})=>order.push(element()),
    ({ids})=>{ids['data-accepted-prompt-id']=id(4);},
    ({ids})=>{ids['data-chatgpt-search-message-ids']+=' '+id(4);},
    ({targets})=>targets.pop(),
    ({targets})=>targets.push({...targets[0]}),
    ({target})=>{target.getClientRects=()=>[];},
    ({target})=>{target.closest=()=>null;},
    ({target})=>{target.innerText='Partial text';},
    ({target})=>target.children.push(element()),
    ({scope})=>{scope.innerText+='\nPartial text';},
    ...['input','textarea','[role="dialog"]','[contenteditable]','[data-response-body]'].map(marker=>({scope})=>{
      const query=scope.querySelector;
      scope.querySelector=k=>k.includes(marker)?element():query(k);
    }),
    ...['pre','code','video','a','canvas','[data-code-block]','.animate-pulse','[role="progressbar"]'].map(marker=>({target})=>{
      target.querySelector=k=>k.split(',').includes(marker)?element():null;
    }),
    ({images})=>{images.length=0;},
    ({images,buttons})=>{images.length=buttons.length=101;},
    ({images})=>{images[0].parentElement=element();},
    ({images})=>{images[0].complete=false;},
    ({images})=>{images[0].getClientRects=()=>[];},
    ({images})=>{images[0].getBoundingClientRect=()=>({width:10,height:12});},
    ({images})=>{images[0].getBoundingClientRect=()=>({width:12,height:10});},
    ({images})=>{images[0].getAttribute=attributes({alt:' '});},
    ({buttons})=>{buttons[0].getAttribute=attributes({'aria-label':'Mismatched'});},
    ({buttons})=>{buttons[0].matches=()=>false;},
    ({edits,edit})=>edits.push({...edit}),
    ({buttons})=>buttons.push(element()),
    ({buttons})=>buttons[0].childNodes.push(element()),
    ({edit})=>edit.childNodes.push(textNode('Other content')),
    ({buttons})=>buttons.push({...buttons[0]}),
    ({buttons})=>{buttons[0].getClientRects=()=>[];},
    ...['[inert]','[hidden]','[aria-hidden="true"]'].map(marker=>({images})=>{
      images[0].closest=k=>k.includes(marker)?element():null;
    }),
    ({reply})=>{reply.childNodes=[textNode('  ')];},
    ({reply})=>{reply.getAttribute=attributes({'data-response-body':id(99)});},
    ({reply})=>{reply.getClientRects=()=>[];},
  ]) {
    const page=imagePage();
    change(page);
    const app=history?historyPage(page.main):browser({panels:[page.main]});
    app.tick(6500);
    assertNoUploadOrNavigation(app);
  }
});

test('a group loading one thumbnail at a time submits only the settled count, including retries',()=>{
  for (const history of [false,true]) {
    const {main}=imagePage(0);
    const app=history?historyPage(main):browser({panels:[main]});
    app.tick(1600);
    app.remountPanels([imagePage(1).main]);app.tick(3600);
    assertNoUploadOrNavigation(app);
    app.remountPanels([imagePage(6).main]);app.tick(9000);
    assert.equal(app.requests.length,1);
    assert.equal(app.requests[0].data.messages[0].content,'[ChatGPT Web import · 6 images omitted]');
    app.respond(503);app.tick(10500);
    assert.equal(app.requests.length,2);
    assert.deepEqual(app.requests[1].data,app.requests[0].data);
    assert.deepEqual(app.state.navigations,[]);
    app.acknowledgeDuplicate(1);app.tick(3500);
    assert.equal(app.requests.length,2);
    assert.deepEqual(app.state.navigations,history?[origin+'/c/'+id(50)]:[]);
  }
});

test('an image prompt must return with its own ID before history can advance after a remount',()=>{
  const earlier=[{...message(3,'Earlier prompt'),turn:id(3)},{...message(4,'Earlier reply','assistant'),turn:id(3)}];
  const {main}=imagePage(1,earlier);
  const app=historyPage(main);app.tick(6000);
  assert.equal(app.requests.length,1);
  const next=imagePage(1,earlier);
  next.ids['data-accepted-prompt-id']=id(3);
  app.remountPanels([next.main]);
  app.remountPanels([singleScreen([...earlier,{...message(2,'Answer','assistant'),turn:id(1)}])]);
  app.respond();app.tick(5000);
  assert.equal(app.requests.length,1);
  assert.deepEqual(app.state.navigations,[]);
  app.remountPanels([main]);app.tick(5000);
  assert.equal(app.requests.length,1);
  assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
});

test('a text bubble arriving while the image prompt settles supersedes the placeholder',()=>{
  for (const history of [false,true]) {
    const {main}=imagePage();
    const app=history?historyPage(main):browser({panels:[main]});app.tick(1200);
    assertNoUploadOrNavigation(app);
    const prompt=textNode('');
    app.remountPanels([imagePage(1,[],prompt).main]);
    app.tick(4000);
    assertNoUploadOrNavigation(app);
    prompt.nodeValue='Actual user text';app.change();app.tick(4500);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),['Actual user text','Answer']);
  }
});
