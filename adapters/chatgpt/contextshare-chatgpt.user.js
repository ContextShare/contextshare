// ==UserScript==
// @name         ContextShare for ChatGPT
// @namespace    https://pcp.trance-0.com/
// @version      1.0.0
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
  const omitted = [
    '[hidden]', '[inert]', '[aria-hidden="true"]', '.sr-only', 'button', '[role="button"]', 'input',
    'script', 'style', 'template', 'svg', 'canvas', 'iframe', 'form', 'textarea', 'select', '[contenteditable="true"]',
    '[role="dialog"]', '[data-testid*="thinking"]', '[data-testid*="reasoning"]', '[data-message-author-role="tool"]',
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
  // Remember IDs, never transcript text, even when a single-page navigation
  // replaces the old elements with copies before rendering the new chat.
  const bindings = new Map();
  const titleOwners = new WeakMap();
  let config, timer, watch, observer, request, timeout;
  let suspended = false;
  let current, pending, stopped, retryAt = 0, failures = 0;
  let status = 'Not configured.';

  function chat() {
    if (suspended || document.hidden || location.origin !== 'https://chatgpt.com') return;
    const path = /^\/(?:g\/([a-zA-Z0-9_-]+)\/)?c\/([a-f\d-]+)\/?$/i.exec(location.pathname);
    if (!path || !uuid.test(path[2]) || new URLSearchParams(location.search).has('temporary-chat')) return;
    return {id:path[2].toLowerCase(), group:path[1]};
  }

  function bindTurns(route) {
    if (suspended || document.hidden) return;
    // A new conversation can render before the browser title changes.
    // Identify the old text node without reading an excluded page's title.
    const heading = document.querySelector('title')?.firstChild;
    if (heading && !titleOwners.has(heading)) titleOwners.set(heading,route?.id);
    // A new conversation can get its URL after its first turn mounts.
    // Shared and temporary chats must never inherit that exception.
    if (!route && /^\/(?:g\/[a-zA-Z0-9_-]+(?:\/project)?\/?)?$/.test(location.pathname) &&
        !new URLSearchParams(location.search).has('temporary-chat')) return;
    const main = document.querySelector('main');
    if (!main) return;
    for (const element of main.querySelectorAll(roles)) {
      const id = element.getAttribute('data-message-id')?.toLowerCase();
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

  // Message controls, hidden alternatives and collapsed UI are never part of the
  // transcript. Read text nodes only inside the rendered message body.
  function textOf(root) {
    let text = '';
    function newline() {
      if (text && !text.endsWith('\n')) text += '\n';
    }
    function walk(node) {
      if (node.nodeType === 3) { text += node.nodeValue; return; }
      if (node.nodeType !== 1 || node.matches(omitted)) return;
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

  function header(route) {
    const result = {conversation_id:route.id};
    const heading = document.querySelector('title')?.firstChild;
    if (heading && titleOwners.get(heading) === route.id) {
      const title = label(document.title.replace(/\s+[-–—]\s+ChatGPT$/i,''),200);
      if (title && title !== 'ChatGPT') result.title = title;
    }
    if (route.group?.startsWith('g-p-')) {
      // Never guess a project from a slug or inspect unrelated sidebar links.
      const anchor = document.querySelector('header a[href="/g/'+route.group+'/project"]');
      const project = shown(anchor) ? textOf(anchor) : '';
      if (project && label(project,256) === project) result.project_label = project;
      else result.project_label_unavailable = true;
    }
    return result;
  }

  function collect(route) {
    const main = document.querySelector('main');
    // Require a visible account control and a normal conversation. Do not read
    // authentication state, provider APIs, browser storage or other chats.
    if (!main || !Array.from(document.querySelectorAll(profile)).some(rendered)) {
      status = 'Waiting for a signed-in ChatGPT conversation.';
      return;
    }
    if (Array.from(main.querySelectorAll(streaming)).some(rendered)) {
      status = 'Waiting for the current reply to finish.';
      // The last change can be CSS only, outside the mutation filter.
      queue();
      return;
    }
    const body = {...header(route),messages:[]};
    const ids = new Set();
    for (const element of main.querySelectorAll(roles)) {
      const role = element.getAttribute('data-message-author-role');
      const id = element.getAttribute('data-message-id')?.toLowerCase();
      if (!['user','assistant'].includes(role) || !uuid.test(id) || ids.has(id) || !shown(element)) continue;
      if (bindings.get(id) !== route.id) continue;
      if (received.has(route.id+'/'+id)) continue;
      const selector = role === 'user' ? '.whitespace-pre-wrap' : '.markdown';
      const parts = Array.from(element.querySelectorAll(selector)).filter(part =>
        part.closest(roles) === element && !part.parentElement.closest(selector) && shown(part));
      const content = redact(parts.map(textOf).filter(Boolean).join('\n\n'));
      if (!content) continue;
      if (content.length > 100000 || /[\x00\ud800-\udfff]/u.test(content)) {
        if (body.messages.length) break;
        status = 'ChatGPT sync stopped at a message outside the supported text limits.';
        stopped = route.id;
        return;
      }
      ids.add(id);
      body.messages.push({id,role,content});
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
    return body.messages.length ? JSON.stringify(body) : undefined;
  }

  function abort() {
    const running = request;
    request = undefined;
    clearTimeout(timeout);
    try { running?.handle?.abort(); } catch { /* A completed request may have already closed. */ }
    clearTimeout(timer);
    timer = pending = undefined;
  }

  function queue(delay=500) {
    if (!config?.enabled || request || timer || suspended || document.hidden) return;
    timer = setTimeout(check,Math.max(delay,retryAt-Date.now()));
  }

  function navigate(renderedTurnsChanged = false) {
    const route = chat();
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
    if (request || stopped === current) return;
    status = 'No new visible messages.';
    bindTurns(route);
    const next = collect(route);
    if (!next) { pending = undefined; return; }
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
        retryAt = failures = 0;
        status = 'The visible messages synced.';
        queue();
      } else if (response?.status === 401) {
        save({...config,enabled:false});
        status = 'Sync paused because the import token was rejected. Configure a new token.';
      } else if (response?.status >= 400 && response.status < 500 && ![408,429].includes(response.status)) {
        stopped = route.id;
        status = 'ContextShare rejected this conversation ('+response.status+'). Check access and message history before retrying.';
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
    const value = window.prompt('Paste a ContextShare ChatGPT import token. Leave blank to open ContextShare settings. Never paste your ChatGPT credentials.');
    if (value === null) return;
    const token = value.trim();
    if (!token) { GM_openInTab(settings,{active:true}); return; }
    if (!tokenFormat.test(token)) {
      window.alert('ContextShare could not enable ChatGPT sync because this is not an import-only token.');
      return;
    }
    if (!window.confirm('Sync rendered user and assistant messages from signed-in ChatGPT conversations you open, including earlier turns on the page, to pcp.trance-0.com? This includes the chat title and visible project name. ContextShare administrators can read imported sessions. Automatic redaction can miss secrets. The token is saved in Tampermonkey. You can pause or disconnect in this menu.')) return;
    save({token,enabled:true});
  }

  function save(value) {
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
    if (value?.token === config?.token && value?.enabled === config?.enabled) return true;
    reset(value);
    return false;
  }

  function reset(value) {
    abort();
    observer?.disconnect();
    clearInterval(watch);
    if (value?.token !== config?.token) received.clear();
    current = undefined;
    stopped = undefined;
    config = tokenFormat.test(value?.token) && typeof value.enabled === 'boolean' ? value : undefined;
    for (const id of menus.splice(0)) GM_unregisterMenuCommand(id);
    function menu(label,action) {
      menus.push(GM_registerMenuCommand('ContextShare · '+label,action));
    }
    menu('Configure',configure);
    if (config) {
      menu(config.enabled?'Pause sync':'Resume sync',()=>{
        if (sameConfiguration()) save({...config,enabled:!config.enabled});
      });
      menu('Disconnect',()=>{
        if (window.confirm('Stop syncing and remove this token from Tampermonkey? Disconnecting preserves imported messages. Revoke the token in ContextShare settings.') && sameConfiguration()) save();
      });
    }
    menu('Status',()=>window.alert('ContextShare · '+status));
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
    status = 'Waiting for a normal conversation tab.';
    observer = new MutationObserver(changes=>{
      navigate(changes.some(change=>
        (change.type==='childList' && !change.target?.closest?.(roles)) ||
        change.attributeName==='data-message-id' || change.attributeName==='data-message-author-role'));
      if (current && stopped !== current) queue();
    });
    observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,
      attributeFilter:['data-message-id','data-message-author-role','aria-busy','hidden','aria-hidden','data-is-streaming']});
    watch = setInterval(navigate,750);
    navigate(true);
  }

  GM_addValueChangeListener(storage,(_key,_old,_value,remote)=>{if (remote) sameConfiguration();});
  function resume() {
    if (sameConfiguration() && config?.enabled) navigate(true);
  }
  document.addEventListener('visibilitychange',resume);
  window.addEventListener('pagehide',()=>{suspended=true;abort();current=undefined;});
  window.addEventListener('pageshow',()=>{suspended=false;resume();});
  reset(savedConfiguration());
})();
