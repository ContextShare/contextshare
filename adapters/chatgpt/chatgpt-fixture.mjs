import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Script, createContext } from 'node:vm';
import { randomUUID, randomFillSync } from 'node:crypto';
import { assembleUserscript } from './userscript/assemble.mjs';

const source = assembleUserscript(fileURLToPath(new URL('./userscript/',import.meta.url)));
// Keep direct references for stale-command and hidden-document scenarios.
// Only this in-memory VM gets these handles. The real browser tests exercise
// the assembled installer through its rendered controls and trusted gestures.
const adapter = new Script(source.replace('  sameConfiguration({initial:true});',`
  if (window.pairMock) pairBrowser = window.pairMock;
  if (window.unpairMock) unpairBrowser = window.unpairMock;
  window.scenario = {
    'Sync this chat now':syncCurrent,
    'Sync all sidebar history (oldest first)':()=>startBatch(true),
    'Sync visible history (oldest first)':()=>startBatch(false),
    'Cancel history sync':cancelHistory,
    'Retry paused history sync':retryHistory,
    'Recover history queue':recoverTab,
    'Cancel pairing':cancelBinding,
    'Open Connections':()=>GM_openInTab(settings,{active:true}),
    Status:()=>{
      if (storageBlocked) return showStatus();
      sameConfiguration();
      if (!storageBlocked) showStatus();
    },
    detail:()=>pairingStatus || statusMessage(),
    refresh:()=>updateControls(true),
  };
  sameConfiguration({initial:true});`));
const token = 'pcp_cgpt_'+'e'.repeat(64);
const origin = 'https://chatgpt.com';
const id = n=>'a654d321-8765-4567-9876-'+String(n).padStart(12,'0');
const mainPath = '/c/'+id(91);
const setup = {token,enabled:true};
const message = (number,text,role='user')=>({id:id(number),text,role});
function messagePair(first=1,prompt='Question',answer='Answer',layout={}) {
  return [{...message(first,prompt),...layout},{...message(first+1,answer,'assistant'),...layout}];
}
const metadata = (conversation,leaf)=>({conversation_id:id(conversation),source_url:origin+'/c/'+id(conversation),active_leaf_id:id(leaf)});
const batchCommand = 'Sync visible history (oldest first)';
const finalTranscript = '[data-transcript-key][data-turn-response][data-local-conversation-final-assistant]';
const assistantOwner = '[data-chatgpt-assistant-response][data-chatgpt-search-message-ids]';
const annotation = '[data-response-annotation-conversation][data-chatgpt-selection-conversation-id]';
const markdownTarget = '[data-selected-text-overlay-target][data-markdown-text-style]';
const annotatedReply = finalTranscript+' '+assistantOwner+' '+annotation;
const bodiesSelector = '[data-user-message-bubble],[data-final-response] [data-response-body]';
const finalSelections = '[data-final-response] [data-response-body] [data-chatgpt-selection-conversation-id],'+annotatedReply+' '+markdownTarget;
const attributes = values=>key=>values?.[key] ?? null;

function testEach(title,cases,run) {
  // Keep credentials, malformed strings and oversized messages out of test names.
  for (const [index,value] of cases.entries()) {
    test(title+' (case '+(index+1)+'/'+cases.length+')',()=>run(value));
  }
}

function element(options={}) {
  return {
    nodeType:1, tagName:'DIV', childNodes:[], getClientRects:()=>[{}],
    getAttribute:()=>null, querySelector:()=>null, querySelectorAll:()=>[],
    closest:()=>null, matches:()=>false, parentElement:{closest:()=>null}, ...options,
  };
}
const textNode = text=>({nodeType:3,nodeValue:text,get length(){return this.nodeValue?.length ?? 0;}});
function turn(data) {
  const root=element({
    getAttribute:attributes({'data-message-id':data.id,'data-message-author-role':data.role,...data.attributes}),
    getClientRects:()=>data.hidden?[]:[{}],
  });
  const part=element({closest:selector=>selector.startsWith('[data-message-author-role]')?root:null,
    childNodes:data.nodes ?? [textNode(data.text)]});
  root.querySelectorAll=selector=>{
    if (selector==='time[datetime]') return data.times ?? [];
    if (selector==='[data-tool-name],button[aria-label]') return data.tools ?? [];
    return !data.unknown && selector===(data.role==='assistant'?'.markdown':'.whitespace-pre-wrap') ? [part] : [];
  };
  return root;
}

const tool = (attrs,hidden=false)=>element({getAttribute:attributes(attrs),getClientRects:()=>hidden?[]:[{}]});
function codeSample(text,{hydrated=false,hidden=false,hiddenButton=false,foreign=false,nonCode=false,extraCopy=false,
  action='Copy code',untrusted=false,language=true,markdownCopy=false}={}) {
  const marker='[data-code-block]:is([data-language],[data-markdown-copy])';
  const wrapper=element({
    matches:key=>key==='[data-chatgpt-copy-code]' || (language && key==='[data-language]'),
    getAttribute:key=>{
      if (key!=='data-chatgpt-copy-code') return null;
      if (untrusted) assert.fail('read unverified copy value');
      return text;
    },
    getClientRects:()=>hidden?[]:[{}],
    querySelectorAll:key=>!nonCode && (language || markdownCopy) && key===':scope > '+marker?[block]:[],
  });
  const block=element({
    matches:key=>key==='[data-code-block]' || ((language || markdownCopy) && key===marker) ||
      (markdownCopy && key==='[data-markdown-copy]'),
    getClientRects:()=>hidden?[]:[{}],
    querySelectorAll:key=>key==='button[aria-label^="Copy code"]' && action.startsWith('Copy code')?(extraCopy?[button,{...button}]:[button]):
      key==='code' && !hydrated?[source]:[],
  });
  const button=element({tagName:'BUTTON',getAttribute:attributes({'aria-label':action}),
    getClientRects:()=>hiddenButton?[]:[{}],matches:key=>key.includes('button'),
    closest:key=>key==='[data-code-block]'?(foreign?element():block):key==='[data-chatgpt-copy-code]' && hydrated?wrapper:null,
    childNodes:[textNode('Toolbar action')],click:()=>assert.fail('copy must never be clicked'),
  });
  const lineBreak=text.indexOf('\n');
  const source=element({tagName:'CODE',closest:key=>key==='[data-code-block]'?block:null,
    childNodes:[
      element({matches:key=>key.includes('.line-number'),childNodes:[textNode('Line 1234')]}),
      element({style:{display:'none'},childNodes:[textNode('Hidden code label')]}),
      element({childNodes:[textNode(lineBreak<0?text:text.slice(0,lineBreak))]}),
      ...(lineBreak<0?[]:[element({tagName:'BR'}),textNode(text.slice(lineBreak+1))]),
    ],
  });
  const editor=element({childNodes:[textNode('Partial virtualized editor with numbered rows')]});
  block.childNodes=[textNode(language?'Language label':'Text'),button,hydrated?editor:source];
  wrapper.childNodes=[block];
  return hydrated?wrapper:block;
}

function mathSample(text,{codePreview=false,type='button',editable='false',accessible=false}={}) {
  let visible=false, clicks=0;
  const local=key=>key==='[data-code-block]'?block:
    key==='[data-response-body]'?block.parentElement:block.parentElement.closest(key);
  const source=element({matches:key=>key==='[inert]' && !visible,querySelectorAll:key=>key==='code'?[code]:[]});
  const marker=element({tagName:codePreview?'CODE':'math',closest:local,getClientRects:()=>visible?[]:[{}],
    childNodes:[{nodeType:3,get nodeValue(){assert.fail('read rendered preview as source');}}]});
  const preview=element({querySelector:key=>key==='math,code' || (!codePreview && key==='math')?marker:null,
    querySelectorAll:key=>codePreview && key==='code'?[marker]:[],getClientRects:()=>visible?[]:[{}]});
  const flagged=[];
  const toolbar=element({querySelector:key=>key==='button'?show:key.includes('.sr-only')?flagged[0] ?? null:null,
    querySelectorAll:key=>key==='button'?[show,wrap,copy]:key.includes('.sr-only')?flagged:[]});
  const block=element({
    children:[toolbar,source,preview],childNodes:[toolbar,source,preview],
    matches:key=>['[data-code-block]','[data-code-block]:is([data-language],[data-markdown-copy])',
      '[data-code-block][data-language][data-markdown-copy]'].includes(key),
    closest:local,
    querySelectorAll:key=>key==='button[aria-label^="Copy code"]'?[copy]:key==='code'?(codePreview?[code,marker]:[code]):[],
  });
  const button=label=>element({tagName:'BUTTON',parentElement:toolbar,
    getAttribute:attributes({'aria-label':label,type:'button'}),closest:local,
    click:()=>assert.fail('unrelated toolbar action'),
  });
  const show=button(), wrap=button('Enable word wrap'), copy=button('Copy code');
  show.getAttribute=attributes({type,contenteditable:editable});
  show.closest=key=>key.includes('[contenteditable]') && editable!==null &&
    !(editable==='false' && key.includes(':not([contenteditable="false"'))?show:local(key);
  show.innerText='Show source';
  show.click=()=>{clicks++;};
  if (accessible) {
    const label=element({tagName:'SPAN',attributes:[{name:'class',value:'sr-only'}],parentElement:show,
      closest:local,matches:key=>key==='span.sr-only',childElementCount:0,innerText:'Show source',textContent:'Show source'});
    flagged.push(label);
    show.querySelector=key=>key.includes('.sr-only')?label:null;
  }
  const code=element({tagName:'CODE',getClientRects:()=>visible?[{}]:[],
    closest:key=>key==='[data-code-block]'?block:null,
    childNodes:[{nodeType:3,get nodeValue(){assert.ok(visible,'read inactive source');return text;}}],
  });
  source.childNodes=[code];
  return {block,toolbar,show,wrap,copy,preview,marker,source,code,flagged,get clicks(){return clicks;},
    reveal(){
      visible=true;show.innerText='Show preview';
      if (accessible) flagged[0].innerText=flagged[0].textContent='Show preview';
    }};
}

const historyLink = (href,date,hidden=false)=>element({
  getAttribute:attributes({href,'data-updated-at':date}),getClientRects:()=>hidden?[]:[{}],
  append(node){node.parentNode=this;node.isConnected=true;this.childNodes.push(node);},
});
function panel(conversation,turns,{hidden=false,atEnd=true,streaming=false}={}) {
  const selections=[], bodies=[], finalReplies=[], groups=new Map();
  const root=element({
    clientHeight:500,scrollHeight:800,scrollTop:atEnd?300:0,getClientRects:()=>hidden?[]:[{}],
    getBoundingClientRect:()=>({top:0,bottom:500,height:500}),
    querySelectorAll:selector=>{
      if (selector===finalSelections) return selections;
      if (selector===bodiesSelector) return bodies;
      if (selector===finalTranscript) return finalReplies;
      if (selector==='[data-turn-key]') return Array.from(groups.values(),group=>group.turn);
      if (selector.includes('data-is-streaming') && streaming) return [element()];
      return [];
    },
  });
  for (const data of turns) {
    const key=data.turn ?? data.id;
    const getClientRects=()=>data.hidden || data.mounted?.(root.scrollTop)===false?[]:[{}];
    if (!groups.has(key)) {
      const items=[], offset=data.offset ?? 84+groups.size*100;
      const turn=element({getClientRects,getAttribute:attributes({'data-turn-key':String(key)}),
        closest:selector=>selector==='[data-app-action-timeline-scroll]'?root:null,
        getBoundingClientRect:()=>{
          const top=offset-root.scrollTop, height=data.height ?? 88;
          return {top,bottom:top+height,height};
        },
        querySelectorAll:selector=>selector===bodiesSelector+',time[datetime],[data-tool-name],button[aria-label]'?items:[],
      });
      groups.set(key,{turn,items});
    }
    const {turn,items}=groups.get(key);
    for (const item of data.before ?? []) {
      items.push({...item,parentElement:turn,
        matches:selector=>selector==='time[datetime]' && item.getAttribute('datetime')!==null,
        closest:selector=>item.closest(selector) ?? (selector==='[data-app-action-timeline-scroll]'?root:
          selector==='[data-turn-key]'?turn:null)});
    }
    const user=data.role==='user';
    const final=(data.annotated || data.localFinal) && data.final!==false;
    const heading=element({getAttribute:attributes({'data-conversation-role':data.role})});
    const container=key=>key==='[data-app-action-timeline-scroll]'?root:
      key==='[data-turn-key]'?turn:key==='[data-transcript-key]'?transcript:null;
    const transcript=element({parentElement:turn,getClientRects,closest:container,
      matches:key=>key===finalTranscript && final});
    if (final) finalReplies.push(transcript);
    const scope=element({
      parentElement:transcript,closest:container,
      getAttribute:attributes(data.ownerAttributes),
      querySelector:selector=>selector===':scope > h4[data-conversation-role]'?heading:null,
      querySelectorAll:selector=>(selector==='time[datetime]'?data.times ?? []:data.tools ?? [])
        .map(item=>({...item,closest:key=>item.closest(key) ?? container(key)})),
    });
    if (data.annotated) {
      const wrapper=element({
        parentElement:scope,getClientRects,matches:key=>key===annotation,
        getAttribute:attributes({'data-chatgpt-selection-conversation-id':data.conversation ?? conversation,...data.attributes}),
        closest:key=>key===assistantOwner?scope:container(key),
        querySelectorAll:key=>key===markdownTarget?targets:[],
      });
      const targets=(data.chunks ?? [data.text]).map(text=>element({
        parentElement:wrapper,getClientRects,childNodes:[textNode(text)],matches:key=>key===markdownTarget,
        closest:key=>key===annotation?wrapper:container(key),
      }));
      if (final) selections.push(...targets);
      continue;
    }
    const owner=element({
      getAttribute:attributes(user?{'data-chatgpt-search-message-ids':data.searchIds ?? data.id}:{
        'data-chatgpt-selection-message-id':data.selection===null?null:data.selection ?? data.id,
        'data-chatgpt-selection-conversation-id':data.conversation ?? conversation,
      }),
      closest:key=>data.foreignSelection && key==='[data-turn-key]'?element():container(key),
      getClientRects:data.hiddenSelection?()=>[]:getClientRects,
    });
    const group=element({
      parentElement:data.nestedGroup?element({closest:()=>element()}):scope,
      getAttribute:attributes({'data-chatgpt-search-message-ids':data.searchIds}),
      closest:key=>data.foreignTurn && key==='[data-turn-key]'?element():container(key),
      querySelectorAll:key=>key==='[data-response-body]'?(data.extraBody?[body,element()]:[data.foreignBody?element():body]):[],
    });
    const targets=data.extraSelection?[owner,{...owner}]:[owner];
    if (!user) selections.push(...targets);
    const body=element({
      childNodes:data.nodes ?? [textNode(data.text)],parentElement:scope,
      getAttribute:attributes({'data-response-body':data.id,...data.attributes}),
      getClientRects,
      closest:selector=>selector==='[data-app-action-timeline-scroll]'?root:
        selector==='[data-turn-key]'?turn:selector==='[data-transcript-key]'?transcript:
        selector==='[data-chatgpt-search-message-ids]'?(user?owner:group):null,
      matches:selector=>selector===(user?'[data-user-message-bubble]':'[data-response-body]'),
      querySelector:selector=>selector==='[data-chatgpt-selection-message-id]' && data.selection!==null?owner:null,
      querySelectorAll:selector=>selector==='[data-chatgpt-selection-conversation-id]'?targets:
        selector==='button'?(data.buttons ?? []).map(button=>({...button,
        closest:key=>button.closest(key) ?? (key==='[data-user-message-bubble]'?body:body.closest(key))})):[],
    });
    items.push(body);
    bodies.push(body);
  }
  return root;
}

function browser({config=setup,path=mainPath,host=origin,frame=false,visible=true,tab={},tabIO={},values=new Map(),
  panels=[],start=1000,subtle,history=false,pairMock,unpairMock,onRequest}={}) {
  const answers=[], alerts=[], tabs=[], menus=new Map(), timers=new Map(), requests=[], events={};
  let counter=0, listener, records, watch, now=start;
  const state={account:true,streaming:false,turns:[turn(message(1,'Question'))],label:null,config,
    tab,panels,history:[],historyReads:0,navigations:[],confirmations:[],mainAttributes:{}};
  const main=element({getAttribute:key=>state.mainAttributes[key] ?? null,
    querySelectorAll:selector=>selector==='[data-message-author-role][data-message-id]' ?
      state.turns.filter(item=>item.getAttribute('data-message-id')!==null) :
      selector==='[data-message-author-role="user"],[data-message-author-role="assistant"]'?
        state.turns.filter(item=>['user','assistant'].includes(item.getAttribute('data-message-author-role'))):
      state.streaming?[element()]:[]});
  const titleElement={firstChild:textNode('Checkout – ChatGPT')};
  function node(tag) {
    const attrs=new Map();
    const item=element({tagName:tag.toUpperCase(),textContent:'',listeners:{},
      append(...nodes){for (const n of nodes) {n.parentNode=item;n.isConnected=true;item.childNodes.push(n);}},
      remove(){item.isConnected=false;item.parentNode=undefined;},
      attachShadow(){return item.shadow=node('shadow');},
      setAttribute:(k,v)=>attrs.set(k,v),getAttribute:k=>attrs.get(k),
      toggleAttribute:(k,present)=>present?attrs.set(k,''):attrs.delete(k),
      addEventListener:(key,f)=>{item.listeners[key]=f;},focus(){},
    });
    return item;
  }
  const document={
    hidden:!visible,body:node('body'),createElement:node,
    get title(){return titleElement.firstChild.nodeValue;},
    set title(value){titleElement.firstChild=textNode(value);},
    querySelector:selector=>selector==='main'?main:selector==='title'?titleElement:
      selector==='[data-chat-title-menu]'?state.menu:
      selector.startsWith('nav[aria-label="Breadcrumb"]')?state.breadcrumb:
      state.label && selector.startsWith('header a[href=')?element({childNodes:[textNode(state.label)],getClientRects:()=>state.labelHidden?[]:[{}]}):null,
    querySelectorAll:selector=>{
      if (selector==='[data-app-action-timeline-scroll]') return state.panels;
      if (selector==='nav[aria-label="Chat history"] a[href*="/c/"]') {
        state.historyReads++;
        return state.history;
      }
      return selector.includes('Open profile menu') && state.account?[element()]:[];
    },
    addEventListener:(type,fn)=>{events[type]=fn;},
  };
  const window={pairMock,unpairMock,addEventListener:document.addEventListener,
    removeEventListener:(type,f)=>{if (events[type]===f) delete events[type];},
    alert:text=>alerts.push(text),confirm:text=>{state.confirmations.push(text);return answers.shift();},
    prompt:()=>assert.fail('ChatGPT must never prompt for a token'),
  };
  window.top=frame?{}:window;
  const location={origin:host,pathname:path,search:'',assign:url=>state.navigations.push(url)};
  function schedule(fn,delay) {
    const key=++counter;
    timers.set(key,{fn,at:now+delay});
    return key;
  }
  // Clone on the extension boundary. A read issued before the write callback
  // can still observe the previous value. Existing fixtures use immediate I/O.
  const operations={read:0,save:0};
  function tabOperation(type,callback,value) {
    const step=tabIO[type]?.[operations[type]++] ?? {};
    if (step.error) throw Error('synthetic storage error');
    const snapshot=structuredClone(type==='save'?value:state.tab);
    function finish() {
      step.edit?.(snapshot);
      if (type==='save' && !step.discard) state.tab=snapshot;
      const respond=()=>callback?.(type==='read'?structuredClone(snapshot):undefined);
      if (!step.silent) respond();
      if (step.repeat) schedule(respond,step.repeat);
    }
    if (step.delay) schedule(finish,step.delay);
    else finish();
  }
  const context = createContext({
    window,location,document,TextEncoder,URLSearchParams,Date:class extends Date {static now(){return now;}},
    crypto:{randomUUID,getRandomValues:randomFillSync,subtle},
    getComputedStyle:node=>({display:'block',visibility:'visible',opacity:'1',...node.style}),
    MutationObserver:class {
      constructor(fn){this.fn=fn;}
      observe(){records=this.fn;}
      disconnect(){records=undefined;}
    },
    GM_getValue:(key,fallback)=>{
      if (state.storageUnavailable) throw Error('storage unavailable');
      if (key!=='contextshare-chatgpt-1') return structuredClone(values.get(key));
      return state.config===undefined?fallback:state.config;
    },
    GM_setValue:(key,value)=>{
      if (key==='contextshare-chatgpt-1') state.config=state.writeConfig?state.writeConfig(structuredClone(value)):value;
      else values.set(key,structuredClone(value));
    },
    GM_deleteValue:key=>{
      if (key==='contextshare-chatgpt-1') state.config=state.writeConfig?.(undefined);
      else values.delete(key);
    },
    GM_addValueChangeListener:(_key,fn)=>{listener=fn;},
    GM_getTab:tabIO && (callback=>tabOperation('read',callback)),
    GM_saveTab:tabIO && ((value,callback)=>tabOperation('save',callback,value)),
    GM_openInTab:url=>tabs.push(url),
    GM_registerMenuCommand:(name,fn)=>{const key=++counter;menus.set(key,{name,fn});return key;},
    GM_unregisterMenuCommand:key=>menus.delete(key),
    GM_xmlhttpRequest:details=>{
      if (details.url.includes('/web-plugins/')) {
        if (onRequest) return onRequest(details);
        // The production disconnect request is separate from transcript traffic.
        return details.onerror();
      }
      const sent={details,data:JSON.parse(details.data)};
      requests.push(sent);
      return {abort:()=>{sent.aborted=true;details.onabort();}};
    },
    setTimeout:schedule,
    clearTimeout:key=>timers.delete(key),
    setInterval:fn=>{watch=fn;}, clearInterval:()=>{watch=undefined;},
  });
  adapter.runInContext(context);
  function tick(duration=2500) {
    const until=now+duration;
    for (let i=0;i<100;i++) {
      const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
      if (!next || next[1].at>until) { now=until; return; }
      now=next[1].at;timers.delete(next[0]);next[1].fn();
    }
    assert.fail('runaway timer');
  }
  function respond(status=200,index=requests.length-1,result) {
    const {details,data}=requests[index];
    const receipt={conversation_id:data.conversation_id,active_leaf_id:data.active_leaf_id ?? null,
      message_ids:data.messages.map(m=>m.id)};
    details.onload({status,finalUrl:details.url,
      response:{receipt,...(result ?? {ok:true,session_id:'synthetic',accepted:data.messages.length})}});
  }
  const command=label=>[...menus.values()].find(m=>m.name==='ContextShare · '+label)?.fn ?? window.scenario?.[label];
  const action=label=>command(label)();
  const change=()=>records?.([{type:'characterData'}]);
  const app={state,document,location,tick,respond,answers,alerts,tabs,requests,menus,action,change,command,
    status:()=>window.scenario.detail(),refresh:()=>window.scenario.refresh(),
    menuLabels:()=>[...menus.values()].map(m=>m.name),
    // Count the entire request log, including aborted uploads.
    tickAndCheckUploads:(total,delay,reason)=>{tick(delay);assert.equal(requests.length,total,reason);},
    tickWithoutUploads:delay=>{tick(delay);assert.deepEqual(requests,[]);},
    acknowledgeDuplicate:index=>respond(200,index,{ok:true,session_id:'synthetic',accepted:0}),
    assertStatus:pattern=>{action('Status');assert.match(alerts.at(-1),pattern);},
    render:turns=>{state.turns=turns.map(turn);records?.([{type:'childList'}]);},
    remountPanels:panels=>{state.panels=panels;change();},
    navigate:path=>{location.pathname=path;watch?.();},
    resize:()=>events.resize?.(),
    hide:hidden=>{document.hidden=hidden;events.visibilitychange();},
    leave:()=>events.pagehide({persisted:true}),restore:()=>events.pageshow({persisted:true}),
    remote:value=>{const old=state.config;state.config=value;listener('test',old,value,true);}};
  if (history) confirmHistory(app);
  return app;
}

function singleScreen(turns) {
  const main=panel(id(91),turns,{atEnd:false});
  main.scrollHeight=main.clientHeight;
  return main;
}

function confirmHistory(app,links=[historyLink('/c/'+id(50)),historyLink(mainPath)]) {
  app.state.history=links;
  app.answers.push(true);
  app.action(batchCommand);
}

function historyPage(...panels) {
  return browser({panels,history:true});
}

function assertNoUploadOrNavigation(app,after) {
  if (after!==undefined) app.tick(after);
  assert.deepEqual(app.requests,[]);
  assert.deepEqual(app.state.navigations,[]);
}

function assertNoQueuedNavigation(app,tab={}) {
  assert.deepEqual(app.state.navigations,[]);
  assert.deepEqual(app.state.tab,tab);
}

function assertHistoryAdvance(app,{delay=3000,duplicate}={}) {
  if (duplicate===undefined) app.respond();
  else app.acknowledgeDuplicate(duplicate);
  app.tick(delay);
  assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
}

export {
  assertHistoryAdvance, assertNoQueuedNavigation, messagePair,
  assertNoUploadOrNavigation, attributes, batchCommand, bodiesSelector, browser, codeSample, confirmHistory,
  element, historyLink, historyPage, id, mainPath, mathSample, message, metadata, origin, panel, setup,
  singleScreen, testEach, textNode, token, tool,
};
