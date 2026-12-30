// ==UserScript==
// @name         ContextShare for ChatGPT
// @namespace    https://pcp.trance-0.com/
// @version      1.1.10
// @description  Opt in to sync rendered turns from your open ChatGPT conversations to your private ContextShare account.
// @match        https://chatgpt.com/*
// @connect      pcp.trance-0.com
// @sandbox      DOM
// @noframes
// @run-at       document-idle
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        GM_getTab
// @grant        GM_saveTab
// @grant        GM_openInTab
// @grant        GM_xmlhttpRequest
// ==/UserScript==

(() => {
  'use strict';
  if (window.top !== window || location.origin !== 'https://chatgpt.com') return;

  const settings = 'https://pcp.trance-0.com/settings#chatgpt-import';
  const endpoint = 'https://pcp.trance-0.com/api/v1/agent/chatgpt';
  const storage = 'contextshare-chatgpt-1';
  const tokenFormat = /^pcp_cgpt_[a-f0-9]{64}$/;
  const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
  const bytes = new TextEncoder();
  const maxBody = 500 * 1024;
  const roles = '[data-message-author-role][data-message-id]';
  const legacyBodies = '[data-message-author-role="user"],[data-message-author-role="assistant"]';
  const timeline = '[data-app-action-timeline-scroll]';
  const selection = '[data-chatgpt-selection-conversation-id]';
  const responseBody = '[data-final-response] [data-response-body]';
  const finalTranscript = '[data-transcript-key][data-turn-response][data-local-conversation-final-assistant]';
  const assistantOwner = '[data-chatgpt-assistant-response][data-chatgpt-search-message-ids]';
  const annotation = '[data-response-annotation-conversation]'+selection;
  const annotatedReply = finalTranscript+' '+assistantOwner+' '+annotation;
  const markdownTarget = '[data-selected-text-overlay-target][data-markdown-text-style]';
  const bodies = '[data-user-message-bubble],'+responseBody;
  const userHeading = 'h4[data-conversation-role="user"]';
  const acceptedPrompt = '[data-chatgpt-search-message-ids][data-accepted-prompt-id]';
  const finalSelections = responseBody+' '+selection+','+annotatedReply+' '+markdownTarget;
  const projectId = /^g-p-([a-f\d]{32}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})(?=-|$)/i;
  const historyLinks = 'nav[aria-label="Chat history"] a[href*="/c/"]';
  const titleMenu = '[data-chat-title-menu]';
  const breadcrumb = 'nav[aria-label="Breadcrumb"] button[aria-label^="Project actions for "]';
  const omitted = [
    '[hidden]', '[inert]', '[aria-hidden="true"]', '.sr-only', 'button', '[role="button"]', 'input',
    'script', 'style', 'template', 'svg', 'canvas', 'iframe', 'form', 'textarea', 'select', '[contenteditable="true"]',
    '[role="dialog"]', '[data-testid*="thinking"]', '[data-testid*="reasoning"]', '[data-message-author-role="tool"]',
    '[data-turn-disclosure-button]', '[data-tool-name]', '[data-tool-call-id]', '[data-reasoning]',
  ].join(',');
  const profile = [
    '[data-testid="accounts-profile-button"]', '[data-testid="profile-button"]',
    '[data-testid="user-menu-button"]', 'button[aria-label="Open profile menu"]',
  ].join(',');
  const streaming = [
    '[data-testid="stop-button"]', '[data-testid="stop-generating-button"]',
    '[data-is-streaming="true"]', '.result-streaming', '[aria-busy="true"]',
  ].join(',');
  const menus = [];
  const received = new Map(), lastLeaf = new Map(), historyIds = new Set();
  const unresolved = new Map();
  const previews = new Map();
  // Remember IDs, never transcript text, even when a single-page navigation
  // replaces the old elements with copies before rendering the new chat.
  const bindings = new Map();
  const titleOwners = new WeakMap(), projectOwners = new WeakMap();
  let config, timer, watch, observer, request, timeout;
  let current, pending, stopped, suspended = false, retryAt = 0, failures = 0;
  let status = 'Not configured.';
  let tab, batch, moving = false, settledAt, walk, waitingSince;

  function routeOf(pathname) {
    const path = /^\/(?:g\/([a-zA-Z0-9_-]+)\/)?c\/([a-f\d-]+)\/?$/i.exec(pathname);
    if (!path || !uuid.test(path[2])) return;
    return {id:path[2].toLowerCase(), group:path[1]};
  }

  const temporary = ()=>new URLSearchParams(location.search).has('temporary-chat');
  const draft = ()=>/^\/(?:g\/[a-zA-Z0-9_-]+(?:\/project)?\/?)?$/.test(location.pathname);
  function chat() {
    if (suspended || document.hidden || location.origin !== 'https://chatgpt.com' || temporary()) return;
    return routeOf(location.pathname);
  }

  function remember(owners,item,owner) {
    if (item && !owners.has(item)) owners.set(item,owner);
  }

  function bindTurns(route,collecting=false) {
    if (suspended || document.hidden) return;
    // A new conversation can render before the browser title changes.
    // Identify the old text node without reading an excluded page's title.
    remember(titleOwners,document.querySelector('title')?.firstChild,route?.id);
    remember(titleOwners,document.querySelector(titleMenu)?.firstChild,route?.id);
    remember(projectOwners,document.querySelector(breadcrumb),route?.group);
    // A new conversation can get its URL after its first turn mounts.
    // Shared and temporary chats must never inherit that exception.
    if (!route && draft() && !temporary()) return;
    if (!route) {
      // A shared or temporary view can remain mounted across a client-side
      // transition. Its IDs must never acquire the next route's ownership.
      for (const panel of document.querySelectorAll(timeline)) {
        for (const {id} of entries(panel,true)) if (uuid.test(id)) remember(bindings,id,undefined);
      }
    }
    const {main,modern} = pane(route);
    if (!main) return {};
    const mounted = [], ids = new Set(), images = [];
    const tracking = batch && !moving;
    for (const entry of entries(main,modern,route)) {
      const {element,id,role} = entry;
      if (entry.heading) {
        if (uuid.test(id)) remember(bindings,id,route?.id);
        if (route && (collecting || tracking)) images.push(entry);
        continue;
      }
      if (!uuid.test(id)) continue;
      remember(bindings,id,route?.id);
      if (!route || bindings.get(id)!==route.id || (!collecting && !batch) ||
          !['user','assistant'].includes(role) || ids.has(id) || !shown(element)) continue;
      if (batch && !moving) historyIds.add(route.id+'/'+id);
      if (!collecting && !tracking) continue;
      const selector = role==='user' ? '.whitespace-pre-wrap' : '.markdown';
      const parts = modern ? [element] : Array.from(element.querySelectorAll(selector)).filter(part=>
        part.closest(roles)===element && !part.parentElement.closest(selector) && shown(part));
      if (!parts.length) continue;
      ids.add(id);
      mounted.push({...entry,parts});
    }
    // An image prompt has no bubble. Only place it before its own verified
    // response, and keep incomplete prompts in the history receipt checks.
    if (images.length && signedIn()) for (const entry of images) {
      const {turn,id,element} = entry;
      if (!uuid.test(id) || ids.has(id) || previews.has(id) || bindings.get(id)!==route.id) continue;
      const reply = only(mounted.filter(item=>item.turn===turn));
      const count = imageCount(main,route,entry,reply);
      if (!count) continue;
      entry.text = '[ChatGPT Web import · '+count+(count===1?' image':' images')+' omitted]';
      entry.imagePrompt = reply.imagePrompt = element;
      mounted.splice(mounted.indexOf(reply),0,entry);
      ids.add(id);
      if (tracking) historyIds.add(route.id+'/'+id);
    }
    if (tracking) trackMissingIds(main,modern,mounted,images);
    return {main,modern,mounted,incompleteImage:images.some(entry=>!entry.text)};
  }

  function* visibleFinals(main) {
    for (const transcript of main.querySelectorAll(finalTranscript)) {
      if (transcript.closest(timeline)===main && (shown(transcript) ||
          Array.from(transcript.querySelectorAll(markdownTarget)).some(shown))) yield transcript;
    }
  }

  // A turn may appear only while an upload is in flight, before all of its
  // IDs are available. Remember how many bodies need verification, never text.
  function trackMissingIds(main,modern,mounted,images) {
    const verified = new Set(mounted.map(entry=>entry.element));
    const replies = new Set(), counts = new Map();
    function count(element,role,valid) {
      const key = modern ? element.closest('[data-turn-key]')?.getAttribute('data-turn-key')?.trim() :
        element.closest('[data-testid^="conversation-turn-"]')?.getAttribute('data-testid') ?? 'legacy';
      if (!key) return;
      const slot = role+'/'+(uuid.test(key) ? key.toLowerCase() : key);
      const item = counts.get(slot) ?? {total:0,verified:0};
      item.total++;
      if (valid) item.verified++;
      counts.set(slot,item);
    }
    for (const body of main.querySelectorAll(modern ? bodies : legacyBodies)) {
      if ((modern && body.closest(timeline)!==main) || !shown(body)) continue;
      if (!modern) {
        count(body,body.getAttribute('data-message-author-role'),verified.has(body));
        continue;
      }
      const user = body.matches('[data-user-message-bubble]');
      if (!user) replies.add(body.closest('[data-transcript-key]'));
      count(body,user?'user':'assistant',verified.has(body));
    }
    for (const {element} of images) count(element,'user',verified.has(element));
    if (modern) for (const transcript of visibleFinals(main)) {
      if (!replies.has(transcript)) count(transcript,'assistant',false);
    }
    for (const [slot,{total,verified}] of counts) {
      const required = Math.max(total,unresolved.get(slot) ?? 0);
      if (verified===required) unresolved.delete(slot);
      else unresolved.set(slot,required);
    }
  }

  function rendered(element) {
    if (!element || !element.getClientRects().length || element.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    return !element.checkVisibility || element.checkVisibility({opacityProperty:true,visibilityProperty:true});
  }

  const shown = element=>rendered(element) && !element.closest(omitted);
  const only = items=>items?.length===1 ? items[0] : undefined;
  const signedIn = ()=>Array.from(document.querySelectorAll(profile)).some(rendered);

  function pane(route) {
    const panels = Array.from(document.querySelectorAll(timeline));
    if (!panels.length) return {main:document.querySelector('main')};
    // A split screen may contain another conversation, a subagent, or a
    // hidden transcript. Only a unique visible panel tied to this URL qualifies.
    const matches = panels.filter(panel=>{
      if (!route || !shown(panel) || !panel.clientHeight) return false;
      const ids = Array.from(panel.querySelectorAll(finalSelections))
        .filter(item=>item.closest(timeline)===panel && shown(item))
        .map(item=>(item.matches(markdownTarget)?item.closest(annotation):item)
          ?.getAttribute('data-chatgpt-selection-conversation-id')?.toLowerCase());
      return ids.length && ids.every(id=>id===route?.id);
    });
    return {main:only(matches),modern:true};
  }

  function* entries(main,modern,route) {
    if (!modern) {
      for (const element of main.querySelectorAll(roles)) {
        const role = element.getAttribute('data-message-author-role');
        const id = element.getAttribute('data-message-id')?.toLowerCase();
        const scope = element.closest('[data-testid^="conversation-turn-"]') ?? element;
        yield {element,scope,id,role};
      }
      return;
    }
    for (const heading of main.querySelectorAll(userHeading)) {
      const element = heading.closest('[data-transcript-key]');
      const turn = heading.closest('[data-turn-key]');
      if (!element || !turn || heading.closest(timeline)!==main || !shown(turn) || !shown(element) ||
          shown(element.querySelector('[data-user-message-bubble]')) || !element.querySelector('img,[data-accepted-prompt-id]')) continue;
      yield {element,heading,turn,id:turn.getAttribute('data-turn-key')?.toLowerCase(),role:'user'};
    }
    for (const element of main.querySelectorAll(bodies)) {
      if (element.closest(timeline)!==main) continue;
      const turn = element.closest('[data-turn-key]');
      const transcript = element.closest('[data-transcript-key]');
      if (!turn || !transcript) continue;
      let scope = element.parentElement;
      while (scope && scope!==transcript && !scope.querySelector(':scope > h4[data-conversation-role]')) {
        scope = scope.parentElement;
      }
      const role = scope?.querySelector(':scope > h4[data-conversation-role]')?.getAttribute('data-conversation-role');
      if (role==='user' && element.matches('[data-user-message-bubble]')) {
        const owner = element.closest('[data-chatgpt-search-message-ids]');
        const id = owner?.getAttribute('data-chatgpt-search-message-ids')?.toLowerCase();
        yield {element,scope,id,role,owner,turn};
      } else if (role==='assistant' && element.matches('[data-response-body]')) {
        const id = element.getAttribute('data-response-body')?.toLowerCase();
        let owner = element.querySelector('[data-chatgpt-selection-message-id]');
        if (owner) {
          if (!shown(owner) || owner.getAttribute('data-chatgpt-selection-message-id')?.toLowerCase()!==id) continue;
        } else {
          // The final body supplies the ID when the selection omits it.
          // A three-ID search group can repeat the response in slot two only.
          const group = element.closest('[data-chatgpt-search-message-ids]');
          const ids = group?.getAttribute('data-chatgpt-search-message-ids')?.trim().toLowerCase().split(' ');
          if (ids?.length!==3 || !ids.every(value=>uuid.test(value)) || ids[0]!==id ||
              ids[2]===id || ids[2]===ids[1] ||
              group.closest('[data-turn-key]')!==turn || group.parentElement?.closest('[data-chatgpt-search-message-ids]') ||
              only(group.querySelectorAll('[data-response-body]'))!==element) continue;
          owner = only(Array.from(element.querySelectorAll(selection)).filter(shown));
          if (owner?.closest(timeline)!==main || owner.closest('[data-turn-key]')!==turn ||
              owner.closest('[data-transcript-key]')!==transcript ||
              (route && owner.getAttribute('data-chatgpt-selection-conversation-id')?.toLowerCase()!==route.id)) continue;
        }
        yield {element,scope,id,role,owner,turn};
      }
    }
  }

  // Insert rendered message helpers here.

  function stopSync(message) {
    stopped = current;
    status = message;
    endBatch(message);
  }

  function waitForHistory(message,retryOrdinary=false) {
    status = !batch && retryOrdinary ? message+' Reload this conversation if it stays incomplete.' : message;
    if (!batch) return retryOrdinary ? queue(1500) : undefined;
    waitingSince ??= Date.now();
    if (Date.now()-waitingSince<30000) return queue();
    // A subsequent render must not immediately send the same partial page via
    // ordinary sync. A manual retry or a different chat can resume collection.
    stopSync('History sync stopped in this chat. '+message+
      ' Check that earlier messages are loaded and prompts are expanded, then retry or use a ChatGPT export.');
    window.alert(status);
  }

  function returnHome(phase=walk.phase) {
    walk.phase = phase;
    walk.anchor = walk.head = walk.next = undefined;
    walk.main.scrollTop = 0;
    return waitForHistory(phase==='probe' ? 'Loading the beginning of the conversation.' :
      'Rechecking the beginning of the conversation.');
  }

  function scrollHistory() {
    const {main,next} = walk;
    const previous = main.scrollTop;
    main.scrollTop += next.step;
    if (main.scrollTop<=previous) return waitForHistory('Waiting for the conversation to scroll.');
    walk.anchor = next;
    settledAt = waitingSince = undefined;
    status = walk.phase==='probe' ? 'Checking for earlier conversation turns.' : 'Loading the next overlapping conversation turns.';
    queue();
  }

  // A plausible first row at zero can be the start of a partial transcript.
  // Probe overlapping windows without sending or expanding, then verify Home
  // before delivery. Only the explicit history command enters this walk.
  function historyWindow(main,messages) {
    // The route-verified panel can remount. Keep only IDs and measurements
    // across renders and always scroll the currently selected element.
    walk ??= {phase:'probe',previous:new Set(),expanded:new Set()};
    walk.main = main;
    if (!walk.anchor && main.scrollTop!==0) return returnHome();
    const top = main.getBoundingClientRect().top;
    const rows = Array.from(main.querySelectorAll('[data-turn-key]'))
      .filter(turn=>turn.closest(timeline)===main && shown(turn))
      .map(turn=>{
        const key = turn.getAttribute('data-turn-key')?.trim();
        return {turn,key:uuid.test(key) ? key.toLowerCase() : key,rect:turn.getBoundingClientRect()};
      })
      .sort((a,b)=>a.rect.top-b.rect.top);
    const start = walk.anchor ? rows.findIndex(row=>row.key===walk.anchor.key) : 0;
    // A prepend can keep the old first row mounted or displace the overlap
    // completely. Allow one recovery for lost overlap per distinct beginning.
    if (walk.anchor && (rows.findIndex(row=>row.key===walk.first.key)>0 ||
        (start<0 && main.scrollHeight>walk.anchor.height+1))) {
      if (walk.recovered) return waitForHistory('The oldest conversation turn keeps changing.');
      walk.recovered = true;
      return returnHome('probe');
    }
    // Allow the conversation header above the first turn and ordinary margins
    // between turns. A virtual spacer is never evidence of an empty transcript.
    if (!main.clientHeight || !rows[start] || (!walk.anchor && rows[start].rect.top-top>160) ||
        rows.some(row=>!row.key) || new Set(rows.map(row=>row.key)).size!==rows.length) {
      walk.head = undefined;
      return waitForHistory('Waiting for overlapping conversation turns to load.');
    }
    let end = start;
    while (end+1<rows.length && rows[end+1].rect.top-rows[end].rect.bottom<=96) end++;
    const selected = new Map(rows.slice(start,end+1).map(({turn})=>[turn,[]]));
    for (const entry of messages) selected.get(entry.turn)?.push(entry);
    if (Array.from(selected.values()).some(items=>!items.length)) {
      walk.head = undefined;
      return waitForHistory('A conversation turn has no readable messages yet.');
    }
    if (!walk.anchor) {
      const first = rows[0];
      const identity = JSON.stringify([first.key,selected.get(first.turn)[0].id]);
      const offset = first.rect.top-top;
      // Require a locally stable layout at zero. Measurements can change as
      // virtual spacers are replaced, so compare identities across visits.
      if (walk.head?.identity!==identity || Math.abs(walk.head.offset-offset)>1 ||
          Math.abs(walk.head.height-main.scrollHeight)>1) {
        walk.head = {identity,offset,height:main.scrollHeight};
        return waitForHistory('Waiting for the beginning of the conversation to settle.');
      }
      if (walk.first?.identity!==identity) {
        if (walk.previous.has(identity)) return waitForHistory('The oldest conversation turn keeps changing.');
        if (walk.first) walk.previous.add(walk.first.identity);
        walk.first = {identity,key:first.key};
        walk.phase = 'probe';
        walk.recovered = false;
      } else if (walk.phase==='confirm') walk.phase = 'deliver';
    }
    const remaining = main.scrollHeight-main.clientHeight-main.scrollTop;
    const {key,rect} = rows[end];
    const step = Math.min(remaining,rect.bottom-top-Math.min(96,rect.height/2));
    if (remaining<=3 ? end!==rows.length-1 : step<=3) {
      return waitForHistory('Waiting for a gap in the conversation to fill.');
    }
    walk.next = remaining>3 && walk.phase!=='finish' ? {key,step,height:main.scrollHeight} : undefined;
    if (walk.phase==='probe') {
      if (walk.next) return scrollHistory();
      if (walk.anchor) return returnHome('confirm');
    }
    return Array.from(selected.values()).flat();
  }

  function expandControl({element,turn,role,heading}) {
    if (!turn || role!=='user' || heading) return;
    return Array.from(element.querySelectorAll('button')).find(button=>
      button.closest('[data-user-message-bubble]')===element &&
      button.closest('[data-turn-key]')===turn && button.closest(timeline)===element.closest(timeline) &&
      !button.closest('a,[role="link"],form,[form],[formaction],pre,code,[contenteditable="true"],[role="dialog"],'+
        '[data-reasoning],[data-tool-name],.sr-only,[data-code-block],'+copyCode+','+codeUI) &&
      rendered(button) && button.innerText?.trim()==='Show more');
  }

  // A panel can briefly unmount while its source becomes visible. Remember
  // the number of blocks, never their text, so prose alone cannot be accepted.
  function missingBlocks(entry) {
    const count = entry.codeCount ?? 0;
    const preview = previews.get(entry.id);
    if (count<(preview?.blocks ?? 0)) return true;
    if (entry.text===undefined) previews.set(entry.id,{...preview,blocks:count});
    return false;
  }

  // A final assistant transcript can first contain an annotated text preview.
  // Its search IDs can repeat or disagree. Wait for a verified response body
  // even if a previous snapshot was acknowledged.
  function missingContent(main,modern,messages) {
    const ready = new Set(), verified = new Set();
    for (const entry of messages) {
      verified.add(entry.element);
      if (entry.role!=='assistant') continue;
      const text = messageText(entry);
      if ((entry.imagePrompt || (batch && !modern)) && text==='') return 'Waiting for the complete assistant reply.';
      if (missingBlocks(entry)) {
        return 'Waiting for the complete code or math block to return.';
      }
      if (text===undefined) {
        // CSS can hide the source without marking the preview inert. Keep the
        // same count guard, without granting permission to switch views.
        if (!entry.preview) return 'Waiting for a complete code block with a visible Copy code control. For a preview, choose Show source.';
        if (batch?.showSource!==true || !entry.preview.button) {
          return 'Choose Show source on the rendered code or math block to continue syncing this conversation.';
        }
      }
      if (modern && (text || entry.preview)) ready.add(entry.element.closest('[data-transcript-key]'));
    }
    const candidates = modern ? bodies : legacyBodies;
    if (Array.from(main.querySelectorAll(candidates)).some(element=>
        (modern ? element.closest(timeline)===main && (batch || element.matches('[data-user-message-bubble]')) :
          batch || !element.getAttribute('data-message-id')) && shown(element) && !verified.has(element))) {
      return 'Waiting for a unique message ID for each visible prompt and reply.';
    }
    if (!modern) return;
    for (const transcript of visibleFinals(main)) {
      if (!ready.has(transcript)) return 'Waiting for ChatGPT to finish loading a final assistant reply.';
    }
  }

  function collect(route,{main,modern,mounted,incompleteImage}) {
    // Require a visible account control and a normal conversation. Do not read
    // authentication state, provider APIs, browser storage or other chats.
    if (!signedIn()) return waitForHistory('Waiting for a signed-in ChatGPT conversation.');
    if (!main || (walk && !modern)) return waitForHistory('Waiting for the open ChatGPT conversation to render.');
    if (Array.from(main.querySelectorAll(streaming)).some(rendered) ||
        (modern && Array.from(document.querySelectorAll('[data-testid="stop-button"],[data-testid="stop-generating-button"]')).some(rendered))) {
      status = 'Waiting for the current reply to finish.';
      // The last change can be CSS only, outside the mutation filter.
      return queue();
    }
    if (incompleteImage) return waitForHistory('Waiting for a complete image prompt and its reply.',true);
    const message = missingContent(main,modern,mounted);
    if (message) return waitForHistory(message,true);
    let messages = batch && modern ? historyWindow(main,mounted) : mounted;
    if (!messages) return;
    if (!messages.length) return waitForHistory('Waiting for readable conversation messages.');
    let incomplete = false;
    for (const [index,entry] of messages.entries()) {
      // Only a confirmed history walk can reach a preview in this selected window.
      // Rebind on the next render, even if the button changed synchronously.
      if (entry.preview) {
        const {key,button} = entry.preview;
        if (!walk.expanded.has(key)) {
          walk.expanded.add(key);
          waitingSince = undefined;
          button.click();
        }
        return waitForHistory('Waiting for Show source to reveal the complete code or math block.');
      }
      if (entry.role!=='user' || received.has(route.id+'/'+entry.id)) continue;
      const more = expandControl(entry);
      const length = messageText(entry)?.length ?? 0;
      const preview = previews.get(entry.id);
      if ((more || entry.clipped) && preview?.length===undefined) {
        previews.set(entry.id,{length,clipped:entry.clipped,blocks:Math.max(preview?.blocks ?? 0,entry.codeCount ?? 0)});
      }
      const missing = missingBlocks(entry);
      if (!more) {
        if (missing || entry.text===undefined) {
          return waitForHistory('Show the complete code or math source in the prompt before syncing.',true);
        }
        // Show more can disappear before the longer text arrives. An unchanged
        // length is safe only if a measured CSS limit has actually lifted.
        if (!length || entry.clipped || (preview && (length<preview.length ||
            (length===preview.length && !preview.clipped)))) {
          return waitForHistory('Waiting for the complete prompt text.',true);
        }
        continue;
      }
      // An acknowledged ID cannot later be overwritten with the full prompt.
      // Only the explicitly confirmed history command can expand the control.
      if (batch) {
        if (!walk.expanded.has(entry.id) && !more.disabled && more.getAttribute('aria-disabled')!=='true') {
          walk.expanded.add(entry.id);
          waitingSince = undefined;
          more.click();
        }
        return waitForHistory('Waiting for Show more to reveal the complete prompt.');
      }
      status = 'Choose Show more on the collapsed prompt to continue syncing this conversation.';
      incomplete = true;
      messages = messages.slice(0,index);
      if (!messages.length) return;
      break;
    }
    const body = {...header(route,main,mounted),messages:[]};
    // The visible tail of a virtualized viewport can be an older turn.
    // Only report the active branch when its end is actually available.
    const tail = messages.at(-1);
    const atEnd = main.clientHeight>0 && main.scrollHeight-main.clientHeight-main.scrollTop<=3;
    const leaf = !incomplete && (!modern || (tail.role==='assistant' && atEnd)) ? tail.id : undefined;
    // Separate a late prepend from any new tail. Older servers reject
    // unknown fields, so only use IDs acknowledged with ordering support.
    const first = messages.findIndex(({id})=>!received.has(route.id+'/'+id));
    const next = first>=0 && messages.find(({id},i)=>i>first && received.get(route.id+'/'+id))?.id;
    if (next) body.following_message_ids = [next];
    const fits = ()=>bytes.encode(JSON.stringify(body)).length<=maxBody;
    const turns = new Map();
    for (const entry of messages) {
      const {id,role} = entry;
      if (id===next) break;
      const changedLeaf = leaf===id && lastLeaf.get(route.id)!==id;
      if (received.has(route.id+'/'+id) && !changedLeaf) continue;
      const content = importText(entry);
      if (!content || entry.clipped) continue;
      if (!validMessageContent(content)) {
        if (body.messages.length) break;
        return stopSync('ChatGPT sync stopped at a message outside the supported text limits.');
      }
      body.messages.push({id,role,content,...messageMetadata(main,turns,entry)});
      // A failed later chunk must never leave a pointer to an unsent message.
      if (leaf===id) body.active_leaf_id = id;
      if (!fits()) {
        if (next && body.messages.length===1) {
          // The URL follows from the conversation ID. Losing the next ID
          // would append this older message after its acknowledged successor.
          delete body.source_url;
          if (fits()) break;
          return stopSync('ChatGPT sync stopped because the earlier message and its ordering information exceed the 500 KiB import limit.');
        }
        body.messages.pop();
        delete body.active_leaf_id;
        if (!body.messages.length) return stopSync('ChatGPT sync stopped at a message over the import size limit.');
        break;
      }
      if (body.messages.length === 20) break;
    }
    if (body.messages.length) {
      waitingSince = undefined;
      return JSON.stringify(body);
    }
    // A batch may advance only after all the currently rendered turns were
    // acknowledged. Empty, unfamiliar and not-yet-mounted pages must wait.
    if (messages.every(({id})=>received.has(route.id+'/'+id))) {
      return lateMetadata(main,messages,turns,body) ?? null;
    }
    if (batch) waitForHistory('Waiting for a complete message body.');
  }

  function abort() {
    const running = request;
    request = undefined;
    clearTimeout(timeout);
    try { running?.handle?.abort(); } catch { /* A completed request may have already closed. */ }
    clearTimeout(timer);
    timer = pending = settledAt = undefined;
  }

  // Tab storage carries only the remaining same-origin routes and an opaque
  // configuration revision across full navigations. Never persist the transcript.
  function clearHistory() {
    historyIds.clear();
    unresolved.clear();
  }

  function endBatch(message) {
    if (!batch) return;
    clearHistory();
    batch = settledAt = walk = waitingSince = undefined;
    moving = false;
    if (tab?.contextShareHistory) {
      delete tab.contextShareHistory;
      GM_saveTab(tab);
    }
    status = message;
  }

  function openNext(job) {
    const from = location.pathname;
    clearHistory();
    walk = waitingSince = undefined;
    // Give each acknowledged transition a new deadline. A large sidebar can
    // take hours to traverse even when every individual chat responds quickly.
    job.until = Date.now()+30*60*1000;
    batch = job;
    const first = routeOf(job.paths[0]);
    const active = chat();
    if (active?.id===first.id && (!first.group || first.group===active.group)) return syncCurrent();
    abort();
    moving = true;
    tab.contextShareHistory = job;
    GM_saveTab(tab);
    GM_getTab(saved=>{
      if (batch!==job || !sameConfiguration()) return;
      if (saved.contextShareHistory?.revision!==job.revision || saved.contextShareHistory.paths[0]!==job.paths[0]) {
        return endBatch('History sync stopped because Tampermonkey could not save this tab’s queue.');
      }
      if (suspended || document.hidden || location.pathname!==from || !routeOf(job.paths[0]) || !signedIn()) {
        return endBatch('History sync stopped because the active ChatGPT page changed.');
      }
      location.assign('https://chatgpt.com'+job.paths[0]);
    });
  }

  function restoreBatch(value) {
    tab = value;
    const job = tab.contextShareHistory;
    if (!job) return;
    // Consume this handoff once. Back, refresh or a different chat cancels it.
    delete tab.contextShareHistory;
    GM_saveTab(tab);
    if (job.scroll!==true || !sameConfiguration() || !config?.enabled || !config.revision || job.revision!==config.revision ||
        !Number.isSafeInteger(job.until) || job.until<Date.now() || !Array.isArray(job.paths) || !job.paths.length ||
        !job.paths.every(path=>typeof path==='string' && routeOf(path)) ||
        routeOf(job.paths[0]).id!==routeOf(location.pathname)?.id || temporary()) return;
    batch = job;
    moving = false;
    queue();
  }

  function startBatch() {
    if (!sameConfiguration() || !config?.enabled || batch || document.hidden || suspended) return;
    if (!tab || !signedIn() || temporary() || (!chat() && !draft())) {
      return window.alert('History sync needs Tampermonkey tab access and a normal signed-in ChatGPT page.');
    }
    const chats = new Map();
    // Visit the regular history position before a duplicate in a pinned group.
    for (const anchor of Array.from(document.querySelectorAll(historyLinks)).reverse()) {
      if (!shown(anchor)) continue;
      const href = anchor.getAttribute('href');
      const path = href?.startsWith(location.origin+'/') ? href.slice(location.origin.length) : href;
      const route = routeOf(path);
      if (!route) continue;
      const time = anchor.querySelector('time[datetime]');
      const date = instant(anchor.getAttribute('data-updated-at') ?? (shown(time) && time.getAttribute('datetime')));
      const previous = chats.get(route.id);
      if (!previous) chats.set(route.id,{path,date});
      else {
        previous.date ??= date;
        if (route.group?.startsWith('g-p-') && !routeOf(previous.path).group) previous.path = path;
      }
    }
    if (!chats.size) return window.alert('History sync found no visible conversation links. Open the ChatGPT history sidebar and try again.');
    const rows = Array.from(chats.values());
    const dated = rows.every(row=>row.date);
    if (dated) rows.sort((a,b)=>a.date.localeCompare(b.date));
    const order = dated ? 'by oldest update first' : 'from the bottom of the sidebar up, assuming newest chats are listed first';
    if (!window.confirm('Open and sync '+rows.length+' visible history chats in this tab, '+order+
      '? This scrolls each chat from the top and uses Show more on collapsed user prompts and Show source on supported code and math previews in final replies. It imports rendered messages and metadata. Chats absent from the sidebar are excluded. Save any drafts first. Use Cancel history sync to stop.') ||
        !sameConfiguration()) return;
    if (!config.revision) save(config);
    openNext({paths:rows.map(row=>row.path),total:rows.length,revision:config.revision,
      scroll:true,showSource:true,showCodeSource:true});
  }

  function advanceBatch() {
    if (!batch || moving || !sameConfiguration()) return;
    if (batch.until<Date.now() || chat()?.id!==routeOf(batch.paths[0]).id) {
      return endBatch('History sync stopped because the chat changed or the batch expired.');
    }
    if (walk?.next) return scrollHistory();
    if (walk?.phase!=='finish') {
      const now = Date.now();
      settledAt ??= now+1800;
      if (now<settledAt) return queue(settledAt-now);
      if (walk?.anchor) return returnHome('finish');
    }
    // Virtualization can remove the middle after probing without changing Home.
    if (unresolved.size || Array.from(historyIds).some(key=>!received.has(key))) {
      if (walk && !walk.rechecked) {
        walk.rechecked = true;
        return returnHome('deliver');
      }
      return waitForHistory('Waiting for previously visible messages to return and sync.');
    }
    const paths = batch.paths.slice(1);
    if (paths.length) openNext({...batch,paths});
    else endBatch('History sync finished for '+batch.total+' chats.');
  }

  function queue(delay=500) {
    if (!config?.enabled || moving || request || timer || suspended || document.hidden) return;
    timer = setTimeout(check,Math.max(delay,retryAt-Date.now()));
  }

  function navigate(renderedTurnsChanged = false) {
    const route = chat();
    if (batch && !moving && !suspended && !document.hidden &&
        (batch.until<Date.now() || route?.id!==routeOf(batch.paths[0]).id)) {
      endBatch('History sync stopped because the chat changed or the batch expired.');
    }
    // Track every turn before streaming checks, request limits or batching.
    // An excluded page can retain its DOM for seconds after a route change.
    if (renderedTurnsChanged || route?.id !== current) bindTurns(route);
    if (route?.id === current) return;
    abort();
    supplements.clear();
    current = route?.id;
    retryAt = failures = 0;
    stopped = undefined;
    status = current ? 'Checking the open conversation.' : 'Waiting for a normal conversation tab.';
    if (current) queue();
  }

  function check() {
    timer = undefined;
    const route = chat();
    if (!config?.enabled || !route || route.id !== current) { navigate(); return; }
    if (moving || request || stopped === current || (batch && !sameConfiguration())) return;
    status = 'No new visible messages.';
    const view = bindTurns(route,true);
    const next = collect(route,view);
    if (!next) {
      pending = undefined;
      if (next===null) advanceBatch();
      else settledAt = undefined;
      return;
    }
    settledAt = undefined;
    // Require two identical snapshots. Streaming and route transitions restart this check.
    if (pending !== next) {
      pending = next;
      status = 'Waiting for the visible messages to settle.';
      // The first thumbnail can arrive well before its siblings. Give newly
      // mounted attachment groups longer to settle than ordinary text.
      const loadingImages = view.mounted.some(entry=>entry.heading && !received.has(route.id+'/'+entry.id));
      return queue(loadingImages?4500:1800);
    }
    if (!sameConfiguration()) return;
    pending = undefined;
    const body = JSON.parse(next);
    if (!body.active_leaf_id && body.messages.length===1 && received.has(route.id+'/'+body.messages[0].id)) {
      return verifySupplement(route,next,body);
    }
    send(route,next,body);
  }

  function send(route,next,body) {
    const job = {};
    request = job;
    status = 'Syncing visible messages.';
    function finish(response) {
      if (request !== job || !sameConfiguration()) return;
      request = undefined;
      clearTimeout(timeout);
      if (!config?.enabled || chat()?.id !== route.id) { navigate(); return; }
      const result = response?.response;
      if (response?.status === 200 && (!response.finalUrl || response.finalUrl === endpoint) &&
        result?.ok === true && typeof result.session_id === 'string' && result.session_id &&
        Number.isInteger(result.accepted) && result.accepted >= 0 && result.accepted <= body.messages.length) {
        const order = /^X-ContextShare-ChatGPT-Order:[ \t]*following_message_ids[ \t]*$/im.test(response.responseHeaders);
        for (const message of body.messages) {
          const {id} = message;
          if (received.has(route.id+'/'+id)) supplements.delete(id);
          else rememberMetadata(message);
          received.set(route.id+'/'+id,order);
          previews.delete(id);
        }
        if (body.active_leaf_id) lastLeaf.set(route.id,body.active_leaf_id);
        retryAt = failures = 0;
        status = 'The visible messages synced.';
        queue();
      } else if (response?.status === 401) {
        save({...config,enabled:false});
        status = 'Sync paused because the import token was rejected. Configure a new token.';
      } else if (response?.status >= 400 && response.status < 500 && ![408,429].includes(response.status)) {
        stopSync('ContextShare rejected this conversation ('+response.status+'). Check access and message history before retrying.');
      } else {
        retryAt = Date.now()+Math.min(300000,5000*2**failures++);
        status = 'ChatGPT sync could not confirm delivery. Retrying while this conversation is open.';
        queue();
      }
    }
    timeout = setTimeout(()=>{
      if (request !== job) return;
      finish();
      job.handle?.abort();
    },30000);
    try {
      job.handle = GM_xmlhttpRequest({
        method:'POST', url:endpoint, anonymous:true, redirect:'error', nocache:true,
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+config.token},
        data:next, responseType:'json', timeout:30000,
        onload:finish, onerror:()=>finish(), ontimeout:()=>finish(), onabort:()=>finish(),
      });
    } catch { finish(); }
  }

  function configure() {
    const value = window.prompt('In ContextShare Settings → ChatGPT import, choose Create token. Paste that import token here or leave blank to open Settings. Never paste ChatGPT credentials.');
    if (value === null) return;
    const token = value.trim();
    if (!token) { GM_openInTab(settings,{active:true}); return; }
    if (!tokenFormat.test(token)) return window.alert('ContextShare could not enable ChatGPT sync because this is not an import-only token.');
    if (!window.confirm('Sync visible user and assistant messages, including earlier turns in signed-in ChatGPT conversations you open, to pcp.trance-0.com? This includes the title, project, chat link, visible branch and available model, time, usage and tool activity. Administrators can read imports. Redaction can miss secrets. Tampermonkey stores the token. Pause or disconnect here at any time.')) return;
    save({token,enabled:true});
  }

  function save(value) {
    if (value) value = {...value,revision:crypto.randomUUID()};
    if (value) GM_setValue(storage,value);
    else GM_deleteValue(storage);
    reset(value);
  }

  // A restored page can miss a cross-tab event. Never send on an old
  // credential or let a late 401 restore a disconnected or replaced token.
  function savedConfiguration() {
    try { return GM_getValue(storage); } catch { return undefined; }
  }

  function sameConfiguration() {
    const value = savedConfiguration();
    if (value?.token === config?.token && value?.enabled === config?.enabled && value?.revision===config?.revision) return true;
    reset(value);
    return false;
  }

  function syncCurrent() {
    if (!sameConfiguration() || moving) return;
    const route = chat();
    if (!route) return;
    abort();
    supplements.clear();
    // Ask the server to recheck even acknowledged IDs for edits. Its
    // receipts protect against duplicates and preserve owner changes.
    for (const key of received.keys()) if (key.startsWith(route.id+'/')) received.delete(key);
    retryAt = 0;
    stopped = pending = undefined;
    queue(0);
  }

  function reset(value) {
    endBatch('History sync stopped because the configuration changed.');
    abort();
    supplements.clear();
    observer?.disconnect();
    clearInterval(watch);
    if (value?.token !== config?.token) { received.clear(); lastLeaf.clear(); previews.clear(); }
    current = stopped = undefined;
    config = tokenFormat.test(value?.token) && typeof value.enabled === 'boolean' ? value : undefined;
    for (const id of menus.splice(0)) GM_unregisterMenuCommand(id);
    const menu = (label,action)=>menus.push(GM_registerMenuCommand('ContextShare · '+label,action));
    menu('Open import settings',()=>GM_openInTab(settings,{active:true}));
    menu('Configure',configure);
    if (config) {
      menu(config.enabled?'Pause sync':'Resume sync',()=>{
        if (sameConfiguration()) save({...config,enabled:!config.enabled});
      });
      menu('Disconnect',()=>{
        if (window.confirm('Stop syncing and remove this token from Tampermonkey? Disconnecting preserves imported messages. Revoke the token in ContextShare settings.') && sameConfiguration()) save();
      });
    }
    menu('Status',()=>window.alert('ContextShare · '+(batch?'Chat '+(batch.total-batch.paths.length+1)+' of '+batch.total+'. ':'')+status));
    if (!config?.enabled) { status = config?'Sync is paused.':'Not configured.'; return; }
    menu('Sync this chat now',syncCurrent);
    menu('Sync visible history (oldest first)',startBatch);
    menu('Cancel history sync',()=>endBatch('History sync cancelled. Normal sync remains enabled.'));
    status = 'Waiting for a normal conversation tab.';
    observer = new MutationObserver(changes=>{
      navigate(Boolean(batch) || changes.some(change=>
        (change.type==='childList' && !change.target?.closest?.(roles)) ||
        change.attributeName==='data-message-id' || change.attributeName==='data-message-author-role'));
      if (current && stopped !== current) queue();
    });
    observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,
      attributeFilter:['data-message-id','data-message-author-role','aria-busy','hidden','aria-hidden','data-is-streaming',
        'data-chatgpt-selection-message-id','data-chatgpt-selection-conversation-id','data-chatgpt-search-message-ids',
        'data-accepted-prompt-id','aria-haspopup','alt','aria-label',
        'data-response-body','data-final-response','data-conversation-role','data-message-model-slug','datetime','aria-expanded',
        'data-model-slug','data-model','data-parent-message-id','data-parent-id','data-message-timestamp','data-created-at',
        'data-input-tokens','data-output-tokens','data-cached-tokens','data-reasoning-tokens','data-total-tokens',
        'data-duration-ms','data-tool-name','data-tool-call-id','data-tool-state','data-start-ms','data-end-ms',
        'data-turn-response','data-local-conversation-final-assistant','data-chatgpt-assistant-response',
        'data-response-annotation-conversation','data-selected-text-overlay-target','data-markdown-text-style',
        'data-chatgpt-copy-code','data-code-block','data-language','data-markdown-copy']});
    watch = setInterval(navigate,750);
    navigate(true);
  }

  GM_addValueChangeListener(storage,(_key,_old,_value,remote)=>{if (remote) sameConfiguration();});
  function resume() {
    if (sameConfiguration() && config?.enabled) navigate(true);
  }
  document.addEventListener('visibilitychange',resume);
  document.addEventListener('scroll',event=>{
    if (current && event.target?.matches?.(timeline)) queue();
  },true);
  window.addEventListener('pagehide',()=>{
    suspended = true;
    abort();
    clearHistory();
    supplements.clear();
    current = batch = walk = waitingSince = undefined;
    moving = false;
  });
  window.addEventListener('pageshow',()=>{suspended=false;resume();});
  reset(savedConfiguration());
  if (typeof GM_getTab==='function' && typeof GM_saveTab==='function') GM_getTab(restoreBatch);
})();
