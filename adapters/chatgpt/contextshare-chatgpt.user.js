// ==UserScript==
// @name         ContextShare for ChatGPT
// @namespace    https://pcp.trance-0.com/
// @version      1.1.0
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
  const timeline = '[data-app-action-timeline-scroll]';
  const bodies = '[data-user-message-bubble],[data-final-response] [data-response-body]';
  const selection = '[data-chatgpt-selection-conversation-id]';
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
  const received = new Set();
  const lastLeaf = new Map();
  // Remember IDs, never transcript text, even when a single-page navigation
  // replaces the old elements with copies before rendering the new chat.
  const bindings = new Map();
  const titleOwners = new WeakMap();
  const projectOwners = new WeakMap();
  let config, timer, watch, observer, request, timeout;
  let suspended = false;
  let current, pending, stopped, retryAt = 0, failures = 0;
  let status = 'Not configured.';
  let tab, batch, moving = false, settledAt;

  function routeOf(pathname) {
    const path = /^\/(?:g\/([a-zA-Z0-9_-]+)\/)?c\/([a-f\d-]+)\/?$/i.exec(pathname);
    if (!path || !uuid.test(path[2])) return;
    return {id:path[2].toLowerCase(), group:path[1]};
  }

  function chat() {
    if (suspended || document.hidden || location.origin !== 'https://chatgpt.com' ||
        new URLSearchParams(location.search).has('temporary-chat')) return;
    return routeOf(location.pathname);
  }

  function bindTurns(route) {
    if (suspended || document.hidden) return;
    // A new conversation can render before the browser title changes.
    // Identify the old text node without reading an excluded page's title.
    const heading = document.querySelector('title')?.firstChild;
    if (heading && !titleOwners.has(heading)) titleOwners.set(heading,route?.id);
    const menu = document.querySelector(titleMenu)?.firstChild;
    if (menu && !titleOwners.has(menu)) titleOwners.set(menu,route?.id);
    const project = document.querySelector(breadcrumb);
    if (project && !projectOwners.has(project)) projectOwners.set(project,route?.group);
    // A new conversation can get its URL after its first turn mounts.
    // Shared and temporary chats must never inherit that exception.
    if (!route && /^\/(?:g\/[a-zA-Z0-9_-]+(?:\/project)?\/?)?$/.test(location.pathname) &&
        !new URLSearchParams(location.search).has('temporary-chat')) return;
    if (!route) {
      // A shared or temporary view can remain mounted across a client-side
      // transition. Its IDs must never acquire the next route's ownership.
      for (const panel of document.querySelectorAll(timeline)) {
        for (const {id} of entries(panel,true)) if (uuid.test(id) && !bindings.has(id)) bindings.set(id,undefined);
      }
    }
    const {main,modern} = pane(route);
    if (!main) return;
    for (const {id} of entries(main,modern)) {
      if (uuid.test(id) && !bindings.has(id)) bindings.set(id,route?.id);
    }
  }

  function rendered(element) {
    if (!element || !element.getClientRects().length || element.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    return !element.checkVisibility || element.checkVisibility({opacityProperty:true,visibilityProperty:true});
  }

  function shown(element) {
    return rendered(element) && !element.closest(omitted);
  }

  function pane(route) {
    const panels = Array.from(document.querySelectorAll(timeline));
    if (!panels.length) return {main:document.querySelector('main')};
    // A split screen may contain another conversation, a subagent, or a
    // hidden transcript. Only a unique visible panel tied to this URL qualifies.
    const matches = panels.filter(panel=>{
      if (!route || !shown(panel)) return false;
      const ids = Array.from(panel.querySelectorAll('[data-final-response] [data-response-body] '+selection))
        .filter(item=>item.closest(timeline)===panel && shown(item))
        .map(item=>item.getAttribute('data-chatgpt-selection-conversation-id')?.toLowerCase());
      return ids.length && ids.every(id=>id===route?.id);
    });
    return {main:matches.length===1 ? matches[0] : undefined,modern:true};
  }

  function* entries(main,modern) {
    if (!modern) {
      for (const element of main.querySelectorAll(roles)) {
        const role = element.getAttribute('data-message-author-role');
        const id = element.getAttribute('data-message-id')?.toLowerCase();
        const scope = element.closest('[data-testid^="conversation-turn-"]') ?? element;
        yield {element,scope,id,role};
      }
      return;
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
        yield {element,scope,id,role,owner};
      } else if (role==='assistant' && element.matches('[data-response-body]')) {
        const id = element.getAttribute('data-response-body')?.toLowerCase();
        const owner = element.querySelector('[data-chatgpt-selection-message-id]');
        if (!shown(owner) || owner.getAttribute('data-chatgpt-selection-message-id')?.toLowerCase()!==id) continue;
        yield {element,scope,id,role,owner};
      }
    }
  }

  function visibleEntries(main,modern,route) {
    const messages = [], ids = new Set();
    for (const entry of entries(main,modern)) {
      const {element,id,role} = entry;
      if (!['user','assistant'].includes(role) || !uuid.test(id) || ids.has(id) || !shown(element)) continue;
      if (bindings.get(id)!==route.id) continue;
      const selector = role==='user' ? '.whitespace-pre-wrap' : '.markdown';
      const parts = modern ? [element] : Array.from(element.querySelectorAll(selector)).filter(part=>
        part.closest(roles)===element && !part.parentElement.closest(selector) && shown(part));
      if (!parts.length) continue;
      ids.add(id);
      messages.push({...entry,parts});
    }
    return messages;
  }

  // Message controls, hidden alternatives and collapsed UI are never part of the
  // transcript. Read text nodes only inside the rendered message body.
  function textOf(root,menu=false) {
    let text = '';
    function newline() {
      if (text && !text.endsWith('\n')) text += '\n';
    }
    function walk(node) {
      if (node.nodeType === 3) { text += node.nodeValue; return; }
      if (node.nodeType !== 1 || (!(menu && node===root) && node.matches(omitted))) return;
      if (node.tagName === 'BR') { text += '\n'; return; }
      const style = getComputedStyle(node);
      if (style.visibility !== 'visible' || style.display === 'none' || style.opacity === '0' ||
          style.contentVisibility === 'hidden') return;
      const block = /^(block|list-item|table-row|flex|grid|pre)/.test(style.display);
      if (block) newline();
      for (const child of node.childNodes) {
        if (node.tagName === 'DETAILS' && !node.open && child.tagName !== 'SUMMARY') continue;
        walk(child);
      }
      if (block) newline();
    }
    walk(root);
    return text.trim();
  }

  function redact(value) {
    return value
      .replace(/-----BEGIN[^-]*PRIVATE KEY-----[\s\S]*?(?:-----END[^-]*PRIVATE KEY-----|$)/g,'[private key removed]')
      .replace(/pcp(?:[bcims]|_cgpt)_[0-9a-f]{16,}/gi,'[credential removed]')
      .replace(/\b(?:sk-[\w-]{20,}|gh[pousr]_[a-z0-9]{30,}|github_pat_[\w]{40,})\b/gi,'[credential removed]')
      .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,'[credential removed]')
      .replace(/\b(postgres(?:ql)?:\/\/[^:\s/]+:)[^@\s]+@/gi,'$1[credential removed]@')
      .replace(/\bBearer\s+[\w.~+/=-]{8,}/gi,'Bearer [credential removed]')
      .replace(/(^|[^\w-])([\w-]*(?:password|passwd|pwd|secret|api[_-]?key|token|cookie|authorization)["']?\s*[:=]\s*)("(?:\\.|[^"\\\r\n])*(?:"|$)|'(?:\\.|[^'\\\r\n])*(?:'|$)|(?!\[(?:credential|private key) removed\])[^\s"',;{}]{6,})/gim,
        (_match,prefix,key,value)=>{
          const quote = /^["']/.test(value) ? value[0] : '';
          return prefix+key+quote+'[credential removed]'+quote;
        })
      .replace(/^([ \t]*(?:Cookie|Set-Cookie|Authorization)[ \t]*:).*$/gim,'$1 [credential removed]');
  }

  function label(value,limit) {
    const clean = redact(value?.trim() ?? '');
    if (clean && clean.length <= limit && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(clean)) return clean;
  }

  function integer(value,max,min=0) {
    if (/^\d{1,13}$/.test(value) && +value>=min && +value<=max) return +value;
  }

  function epoch(value) {
    return integer(value,4102444800000,946684800000);
  }

  function instant(value) {
    if (!value) return;
    if (/^\d{10}$/.test(value)) value += '000';
    let ms = epoch(value);
    if (ms===undefined && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,9})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
      const day = new Date(value.slice(0,10));
      if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0,10)!==value.slice(0,10)) return;
      ms = epoch(Date.parse(value));
    }
    if (ms!==undefined) return new Date(ms).toISOString();
  }

  function header(route,main) {
    const result = {conversation_id:route.id,source_url:'https://chatgpt.com/c/'+route.id};
    const created = instant(main.getAttribute('data-conversation-created-at'));
    const updated = instant(main.getAttribute('data-conversation-updated-at'));
    if (created) result.created_at = created;
    if (updated && (!created || updated>=created)) result.updated_at = updated;
    const heading = document.querySelector('title')?.firstChild;
    const menu = document.querySelector(titleMenu);
    const title = (rendered(menu) && titleOwners.get(menu.firstChild)===route.id && label(textOf(menu,true),200)) ||
      (heading && titleOwners.get(heading)===route.id && label(document.title.replace(/\s+[-–—]\s+ChatGPT$/i,''),200));
    if (title && title!=='ChatGPT') result.title = title;
    if (route.group?.startsWith('g-p-')) {
      const project = projectId.exec(route.group)?.[0];
      if (project) result.project_id = project.toLowerCase();
      // Never guess a project from a slug or inspect unrelated sidebar links.
      const anchor = document.querySelector('header a[href="/g/'+route.group+'/project"]');
      const button = document.querySelector(breadcrumb);
      const name = shown(anchor) ? textOf(anchor) :
        rendered(button) && projectOwners.get(button)===route.group ?
          button.getAttribute('aria-label')?.slice('Project actions for '.length).trim() : '';
      if (name && label(name,256)===name) result.project_label = name;
      else result.project_label_unavailable = true;
    }
    return result;
  }

  function usageOf(read) {
    const counts = {};
    for (const key of ['input','output','cached','reasoning','total']) {
      const value = integer(read('data-'+key+'-tokens'),2147483647);
      if (value!==undefined) counts[key+'_tokens'] = value;
    }
    const {input_tokens:i,output_tokens:o,cached_tokens:c,reasoning_tokens:r,total_tokens:t} = counts;
    if (!Object.keys(counts).length || c>i || r>o || t<(i??c??0)+(o??r??0) ||
        (t!==undefined && i!==undefined && o!==undefined && t!==i+o)) return;
    return counts;
  }

  // Never forward a query, file name, argument, tool output or thinking text.
  const activities = new Map([
    ['Searched the web','web.search'], ['Ran code','code_interpreter'],
    ['Analyzed data','code_interpreter'], ['Created image','image_gen'],
    ['Generated image','image_gen'], ['Searched files','file_search'],
  ]);
  const toolNames = new Set([...activities.values(),'web','web.run','python','browser','image_generation']);
  function toolCalls(scope) {
    const calls = [], ids = new Set();
    for (const item of scope.querySelectorAll('[data-tool-name],button[aria-label]')) {
      if (!rendered(item) || item.closest('.markdown,.whitespace-pre-wrap,'+bodies+',[data-testid*="reasoning"],[data-testid*="thinking"]')) continue;
      const read = key=>item.getAttribute(key);
      const activity = activities.get(read('aria-label'));
      const name = read('data-tool-name') || activity;
      if (!toolNames.has(name)) continue;
      const call = {name};
      const id = read('data-tool-call-id');
      if (/^[a-zA-Z0-9_.:-]{1,128}$/.test(id ?? '') && redact(id)===id) {
        if (ids.has(id)) continue;
        ids.add(id);
        call.id = id;
      }
      const state = read('data-tool-state');
      if (['running','complete','failed','cancelled','unknown'].includes(state)) call.state = state;
      else if (activity) call.state = 'complete';
      const start = epoch(read('data-start-ms'));
      const end = epoch(read('data-end-ms'));
      const duration = integer(read('data-duration-ms'),2678400000);
      if (start!==undefined) call.start_ms = start;
      if (end!==undefined && (start===undefined || end>=start)) call.end_ms = end;
      if (duration!==undefined && (start===undefined || end===undefined || end-start===duration)) call.duration_ms = duration;
      calls.push(call);
      if (calls.length===64) break;
    }
    return calls;
  }

  function metadata({element,owner,scope,id,role}) {
    const read = key=>element.getAttribute(key) ?? owner?.getAttribute(key);
    const result = {};
    const parent = read('data-parent-message-id') ?? read('data-parent-id');
    if (uuid.test(parent) && parent.toLowerCase()!==id) result.parent_id = parent.toLowerCase();
    const time = Array.from(scope.querySelectorAll('time[datetime]')).find(item=>
      shown(item) && !item.closest('.markdown,.whitespace-pre-wrap,'+bodies));
    const timestamp = instant(read('data-message-timestamp') ?? read('data-created-at') ?? time?.getAttribute('datetime'));
    if (timestamp) result.provider_timestamp = timestamp;
    if (role==='assistant') {
      const model = read('data-message-model-slug') ?? read('data-model-slug') ?? read('data-model');
      if (model && label(model,128)===model) result.model = model;
      const usage = usageOf(read);
      if (usage) result.usage = usage;
      const duration = integer(read('data-duration-ms'),2678400000);
      if (duration!==undefined) result.duration_ms = duration;
      const calls = toolCalls(scope);
      if (calls.length) result.tool_calls = calls;
    }
    return result;
  }

  function collect(route) {
    // Require a visible account control and a normal conversation. Do not read
    // authentication state, provider APIs, browser storage or other chats.
    if (!Array.from(document.querySelectorAll(profile)).some(rendered)) {
      status = 'Waiting for a signed-in ChatGPT conversation.';
      return;
    }
    const {main,modern} = pane(route);
    if (!main) {
      status = 'Waiting for the open ChatGPT conversation to render.';
      return;
    }
    if (Array.from(main.querySelectorAll(streaming)).some(rendered) ||
        (modern && Array.from(document.querySelectorAll('[data-testid="stop-button"],[data-testid="stop-generating-button"]')).some(rendered))) {
      status = 'Waiting for the current reply to finish.';
      // The last change can be CSS only, outside the mutation filter.
      queue();
      return;
    }
    const body = {...header(route,main),messages:[]};
    const messages = visibleEntries(main,modern,route);
    if (!messages.length) return;
    // The visible tail of a virtualized viewport can be an older turn.
    // Only report the active branch when its end is actually available.
    const tail = messages.at(-1);
    const atEnd = main.clientHeight>0 && main.scrollHeight-main.clientHeight-main.scrollTop<=3;
    if ((!modern || (tail.role==='assistant' && atEnd)) && tail.parts.some(part=>textOf(part))) body.active_leaf_id = tail.id;
    for (const entry of messages) {
      const {id,role,parts} = entry;
      const changedLeaf = body.active_leaf_id===id && lastLeaf.get(route.id)!==id;
      if (received.has(route.id+'/'+id) && !changedLeaf) continue;
      const content = redact(parts.map(part=>textOf(part)).filter(Boolean).join('\n\n'));
      if (!content) continue;
      if (content.length > 100000 || /[\x00\ud800-\udfff]/u.test(content)) {
        if (body.messages.length) break;
        status = 'ChatGPT sync stopped at a message outside the supported text limits.';
        stopped = route.id;
        return;
      }
      body.messages.push({id,role,content,...metadata(entry)});
      if (bytes.encode(JSON.stringify(body)).length > maxBody) {
        body.messages.pop();
        if (!body.messages.length) {
          status = 'ChatGPT sync stopped at a message over the import size limit.';
          stopped = route.id;
          return;
        }
        break;
      }
      if (body.messages.length === 20) break;
    }
    if (body.messages.length) return JSON.stringify(body);
    // A batch may advance only after all the currently rendered turns were
    // acknowledged. Empty, unfamiliar and not-yet-mounted pages must wait.
    if (messages.every(({id})=>received.has(route.id+'/'+id))) return null;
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
  function endBatch(message) {
    if (!batch) return;
    batch = settledAt = undefined;
    moving = false;
    if (tab?.contextShareHistory) {
      delete tab.contextShareHistory;
      GM_saveTab(tab);
    }
    status = message;
  }

  function openNext(job) {
    const from = location.pathname;
    abort();
    batch = job;
    moving = true;
    tab.contextShareHistory = job;
    GM_saveTab(tab);
    GM_getTab(saved=>{
      if (batch!==job || !sameConfiguration()) return;
      if (saved.contextShareHistory?.revision!==job.revision || saved.contextShareHistory.paths[0]!==job.paths[0]) {
        endBatch('History sync stopped because Tampermonkey could not save this tab’s queue.');
        return;
      }
      if (suspended || document.hidden || location.pathname!==from ||
          !routeOf(job.paths[0]) || !Array.from(document.querySelectorAll(profile)).some(rendered)) {
        endBatch('History sync stopped because the active ChatGPT page changed.');
        return;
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
    if (!sameConfiguration() || !config?.enabled || !config.revision || job.revision!==config.revision ||
        job.until<Date.now() || !Array.isArray(job.paths) || !job.paths.length ||
        !job.paths.every(path=>typeof path==='string' && routeOf(path)) ||
        routeOf(job.paths[0]).id!==routeOf(location.pathname)?.id ||
        new URLSearchParams(location.search).has('temporary-chat')) return;
    batch = job;
    moving = false;
    queue();
  }

  function startBatch() {
    if (!sameConfiguration() || !config?.enabled || batch || document.hidden || suspended) return;
    if (!tab || !Array.from(document.querySelectorAll(profile)).some(rendered) ||
        new URLSearchParams(location.search).has('temporary-chat') ||
        (!chat() && !/^\/(?:g\/[a-zA-Z0-9_-]+(?:\/project)?\/?)?$/.test(location.pathname))) {
      window.alert('History sync needs Tampermonkey tab access and a normal signed-in ChatGPT page.');
      return;
    }
    const chats = new Map();
    for (const anchor of document.querySelectorAll(historyLinks)) {
      if (!shown(anchor)) continue;
      const href = anchor.getAttribute('href');
      const path = href?.startsWith(location.origin+'/') ? href.slice(location.origin.length) : href;
      const route = routeOf(path);
      if (!route || chats.has(route.id)) continue;
      const time = anchor.querySelector('time[datetime]');
      const date = instant(anchor.getAttribute('data-updated-at') ?? (shown(time) && time.getAttribute('datetime')));
      chats.set(route.id,{path,date});
    }
    if (!chats.size) {
      window.alert('History sync found no visible conversation links. Open the ChatGPT history sidebar and try again.');
      return;
    }
    const rows = Array.from(chats.values()).reverse();
    const dated = rows.every(row=>row.date);
    if (dated) rows.sort((a,b)=>a.date.localeCompare(b.date));
    const order = dated ? 'by oldest update first' : 'from the bottom of the sidebar up, assuming newest chats are listed first';
    if (!window.confirm('Open and sync '+rows.length+' visible history chats in this tab, '+order+
      '? This imports the same visible messages and metadata as opening each chat. Unloaded history is excluded. Save any drafts first. Use Cancel history sync to stop.') ||
        !sameConfiguration()) return;
    if (!config.revision) save(config);
    openNext({paths:rows.map(row=>row.path),total:rows.length,revision:config.revision,until:Date.now()+30*60*1000});
  }

  function advanceBatch() {
    if (!batch || moving || !sameConfiguration()) return;
    if (batch.until<Date.now() || chat()?.id!==routeOf(batch.paths[0]).id) {
      endBatch('History sync stopped because the chat changed or the batch expired.');
      return;
    }
    if (settledAt===undefined) {
      settledAt = Date.now()+1800;
      queue(1800);
      return;
    }
    if (Date.now()<settledAt) { queue(settledAt-Date.now()); return; }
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
    if (moving || request || stopped === current) return;
    status = 'No new visible messages.';
    bindTurns(route);
    const next = collect(route);
    if (!next) {
      pending = undefined;
      if (stopped===current) endBatch(status);
      else if (next===null) advanceBatch();
      else settledAt = undefined;
      return;
    }
    settledAt = undefined;
    // Require two identical snapshots. Streaming and route transitions restart this check.
    if (pending !== next) {
      pending = next;
      status = 'Waiting for the visible messages to settle.';
      queue(1800);
      return;
    }
    if (!sameConfiguration()) return;
    pending = undefined;
    const body = JSON.parse(next);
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
        for (const {id} of body.messages) received.add(route.id+'/'+id);
        if (body.active_leaf_id) lastLeaf.set(route.id,body.active_leaf_id);
        retryAt = failures = 0;
        status = 'The visible messages synced.';
        queue();
      } else if (response?.status === 401) {
        save({...config,enabled:false});
        status = 'Sync paused because the import token was rejected. Configure a new token.';
      } else if (response?.status >= 400 && response.status < 500 && ![408,429].includes(response.status)) {
        stopped = route.id;
        status = 'ContextShare rejected this conversation ('+response.status+'). Check access and message history before retrying.';
        endBatch(status);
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
    if (!tokenFormat.test(token)) {
      window.alert('ContextShare could not enable ChatGPT sync because this is not an import-only token.');
      return;
    }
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

  function reset(value) {
    endBatch('History sync stopped because the configuration changed.');
    abort();
    observer?.disconnect();
    clearInterval(watch);
    if (value?.token !== config?.token) { received.clear(); lastLeaf.clear(); }
    current = undefined;
    stopped = undefined;
    config = tokenFormat.test(value?.token) && typeof value.enabled === 'boolean' ? value : undefined;
    for (const id of menus.splice(0)) GM_unregisterMenuCommand(id);
    function menu(label,action) {
      menus.push(GM_registerMenuCommand('ContextShare · '+label,action));
    }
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
    menu('Sync this chat now',()=>{
      if (!sameConfiguration()) return;
      const route = chat();
      if (!route) return;
      abort();
      // Ask the server to recheck even acknowledged IDs for edits. Its
      // receipts protect against duplicates and preserve owner changes.
      for (const key of received) if (key.startsWith(route.id+'/')) received.delete(key);
      retryAt = 0;
      stopped = pending = undefined;
      queue(0);
    });
    menu('Sync visible history (oldest first)',startBatch);
    menu('Cancel history sync',()=>{
      if (batch) endBatch('History sync cancelled. Normal sync remains enabled.');
    });
    status = 'Waiting for a normal conversation tab.';
    observer = new MutationObserver(changes=>{
      navigate(changes.some(change=>
        (change.type==='childList' && !change.target?.closest?.(roles)) ||
        change.attributeName==='data-message-id' || change.attributeName==='data-message-author-role'));
      if (current && stopped !== current) queue();
    });
    observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,
      attributeFilter:['data-message-id','data-message-author-role','aria-busy','hidden','aria-hidden','data-is-streaming',
        'data-chatgpt-selection-message-id','data-chatgpt-selection-conversation-id','data-chatgpt-search-message-ids',
        'data-response-body','data-final-response','data-conversation-role','data-message-model-slug','datetime']});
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
  window.addEventListener('pagehide',()=>{suspended=true;abort();current=batch=undefined;moving=false;});
  window.addEventListener('pageshow',()=>{suspended=false;resume();});
  reset(savedConfiguration());
  if (typeof GM_getTab==='function' && typeof GM_saveTab==='function') GM_getTab(restoreBatch);
})();
