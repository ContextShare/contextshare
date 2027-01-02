  const codeBlock = '[data-code-block]:is([data-language],[data-markdown-copy])';
  const copyCode = '[data-chatgpt-copy-code]';
  const copyButton = 'button[aria-label^="Copy code"]';
  const editor = '.cm-editor,.monaco-editor';
  const codeUI = '.line-number,.line-numbers-rows,[data-line-number],.cm-gutters,'+editor;

  // A rendered attachment group can replace the user bubble entirely.
  // Compare labels in place. Only the count ever becomes message content.
  function imageCount(main,route,{turn,element:scope,heading,id},reply) {
    if (reply?.role!=='assistant' || !rendered(heading) || scope.closest('[data-turn-key]')!==turn ||
        only(scope.querySelectorAll('h4[data-conversation-role]'))!==heading ||
        only(Array.from(main.querySelectorAll('[data-turn-key]')).filter(item=>item.closest(timeline)===main &&
          item.getAttribute('data-turn-key')?.toLowerCase()===id && shown(item)))!==turn) return;
    const order = turn.querySelectorAll(userHeading+',[data-response-body]');
    if (order.length!==2 || order[0]!==heading || order[1]!==reply.element) return;
    const selections = Array.from(turn.querySelectorAll(selection));
    if (!selections.some(shown) || selections.some(item=>
        item.getAttribute('data-chatgpt-selection-conversation-id')?.toLowerCase()!==route.id)) return;
    const target = only(scope.querySelectorAll(acceptedPrompt));
    const key = turn.getAttribute('data-turn-key');
    const blocked = '[data-user-message-bubble],[data-response-body],textarea,input,dialog,[role="dialog"],[contenteditable]:not([contenteditable="false" i])';
    const otherContent = 'pre,code,video,a,canvas,audio,iframe,form,select,[data-code-block],[data-chatgpt-copy-code],.markdown,.whitespace-pre-wrap,'+
      '[role="progressbar"],[aria-busy="true"],[data-loading="true"],.animate-pulse,'+editor;
    if (!shown(target) || target.closest('[data-transcript-key]')!==scope ||
        target.closest('[data-turn-key]')!==turn || target.closest(timeline)!==main ||
        target.getAttribute('data-chatgpt-search-message-ids')!==key || target.getAttribute('data-accepted-prompt-id')!==key ||
        scope.closest(blocked) || scope.querySelector(blocked+',[data-transcript-key]') ||
        target.matches(otherContent) || target.querySelector(otherContent) ||
        target.innerText?.trim()!=='' || !heading.innerText?.trim() || scope.innerText?.trim()!==heading.innerText.trim()) return;
    // Reject unresolved gallery slots, including a second group of content.
    // An optional, separate action row contains only the native edit icon.
    const images = scope.querySelectorAll('img');
    const [gallery,actions] = target.children;
    if (!images.length || images.length>100 || target.children.length>2 || gallery?.tagName!=='DIV' ||
        gallery.children.length!==images.length) return;
    if (actions) {
      const edit = only(actions.querySelectorAll('button'));
      if (!actions.matches('div[data-content-search-unit-key]') ||
          !edit?.matches('button[type="button"][aria-label="Edit message"]:not([aria-haspopup])') ||
          edit.childNodes.length!==1 || !edit.firstElementChild?.matches('svg')) return;
    }
    for (const [index,image] of images.entries()) {
      const button = gallery.children[index];
      if (!button.matches('button[aria-haspopup]') || button.childNodes.length!==1 || image.parentElement!==button ||
          !rendered(button) || !rendered(image) || button.parentElement.closest(omitted) || image.closest('.sr-only') || !image.complete) return;
      const {width,height} = image.getBoundingClientRect();
      if (!(width>10 && height>10) || !image.getAttribute('alt')?.trim() ||
          image.getAttribute('alt')!==button.getAttribute('aria-label')) return;
    }
    return images.length;
  }

  // ChatGPT marks native buttons contenteditable="false". Still reject an
  // editing host anywhere above them, including plaintext-only and bare attributes.
  const unsafeControl = 'a,[role="link"],form,[form],[formaction],dialog,[role="dialog"],[aria-disabled="true"],'+
    '[contenteditable]:not([contenteditable="false" i]),[data-user-message-bubble],.sr-only,[data-reasoning],'+
    '[data-testid*="thinking"],[data-testid*="reasoning"],[data-turn-disclosure-button]';

  const unsafeContents = unsafeControl+',pre,code,input,textarea,select,[role="button"]:not(button)';

  function nativeControl(button,block,wrapper=null,label=null) {
    const type = button?.getAttribute('type');
    return button?.tagName==='BUTTON' && (type===null || type.toLowerCase()==='button') &&
      rendered(button) && !button.disabled && !button.form && !button.isContentEditable &&
      !button.matches(':disabled') && button.closest('[data-code-block]')===block && button.closest(copyCode)===wrapper &&
      !button.closest(unsafeControl+',code,'+codeUI) && !button.parentElement.closest(omitted) &&
      button.querySelector(unsafeContents)===label;
  }

  // Only a native preview in a verified final response can switch views.
  // Inspect the toolbar and visible preview, never the inactive source contents.
  function sourceControl(block,{element,turn}) {
    const [toolbar,,preview] = block.children;
    const local = node=>node.closest('[data-code-block]')===block && node.closest('[data-response-body]')===element &&
      node.closest('[data-turn-key]')===turn && node.closest(timeline)===element.closest(timeline) &&
      node.closest('[data-transcript-key]')===element.closest('[data-transcript-key]') && !node.closest(copyCode);
    if (!turn || !local(block) ||
        block.children.length!==3 || !Array.from(block.children).every(child=>child.tagName==='DIV') ||
        !shown(toolbar) || !shown(preview)) return;
    // Older queues only asked to reveal math.
    const marker = preview.querySelector('math') ??
      (batch?.showCodeSource===true && only(Array.from(preview.querySelectorAll('code')).filter(shown)));
    if (!marker || !local(marker) || marker.closest(unsafeControl+','+codeUI)) return;
    const buttons = Array.from(toolbar.querySelectorAll('button'));
    if (buttons.length!==3) return;
    const [show,wrap,copy] = buttons;
    // An icon button can carry its name in one screen-reader-only span.
    // No other flagged descendant is allowed, even alongside that label.
    const flagged = toolbar.querySelectorAll(unsafeContents);
    const label = flagged[0] ?? null;
    if (flagged.length>1 || (label && (show.getAttribute('type')!=='button' || !label.matches('span.sr-only') ||
        label.parentElement!==show || label.childElementCount!==0 ||
        Array.from(label.attributes).some(attr=>attr.name!=='class' &&
          !(attr.name==='data-tooltip-enablement-target' && attr.value==='true')) ||
        !local(label) || !rendered(label) || label.innerText!=='Show source' || label.textContent!=='Show source'))) return;
    if (!buttons.every(button=>local(button) && !button.closest('pre') &&
        nativeControl(button,block,null,button===show?label:null))) return;
    if (show.innerText==='Show source' && (!show.getAttribute('aria-label') || show.getAttribute('aria-label')==='Show source') &&
        (wrap.getAttribute('aria-label') || wrap.innerText)==='Enable word wrap' &&
        copy.getAttribute('aria-label')==='Copy code' && only(block.querySelectorAll(copyButton))===copy) return show;
  }

  // Only an assistant's rendered code block can supply a copy value. A hydrated
  // editor contains just a viewport of text, so never walk its lines or toolbar.
  function textOf(root,mode,entry) {
    let text = '', firstCodeStart, lastCodeEnd, incomplete = false;
    function newline() {
      if (text && !text.endsWith('\n')) text += '\n';
    }
    function appendCode(node) {
      if (!shown(node)) return;
      const wrapper = node.matches(copyCode);
      const blocks = wrapper ? Array.from(node.querySelectorAll(':scope > '+codeBlock)).filter(shown) : [node];
      const assistant = mode==='assistant';
      if (assistant && !blocks.length) return;
      entry.codeCount = (entry.codeCount ?? 0)+1;
      if (blocks.length!==1 || !blocks[0].matches(codeBlock)) {
        incomplete = true;
        return;
      }
      const block = blocks[0];
      const [toolbar,source,preview] = block.children ?? [];
      if (source?.matches('[inert]')) {
        if (assistant && !wrapper && block.matches('[data-code-block][data-language][data-markdown-copy]')) {
          entry.preview ??= {key:entry.id+'/source/'+entry.codeCount,button:sourceControl(block,entry)};
        }
        incomplete = true;
        return;
      }
      if (assistant) {
        const copy = only(block.querySelectorAll(copyButton));
        if (!nativeControl(copy,block,wrapper?node:null) ||
            !['Copy code','Copy code to clipboard'].includes(copy.getAttribute('aria-label')) ||
            (wrapper && !node.matches('[data-language]') && !block.matches('[data-markdown-copy]'))) {
          incomplete = true;
          return;
        }
      }
      newline();
      const start = text.length;
      firstCodeStart ??= start;
      if (assistant && wrapper) {
        text += node.getAttribute('data-chatgpt-copy-code') ?? '';
      } else {
        // A prompt must expose its actual text. Never switch its panels or
        // use a copy attribute, hidden source or virtualized editor viewport.
        // During a view change the preview can still contain visible code
        // after inert disappears. Only the source pane supplies text.
        const root = preview?.querySelector('math,code') && toolbar.querySelector('button') ? source : block;
        const sources = Array.from(root.querySelectorAll('code')).filter(item=>
          shown(item) && item.closest('[data-code-block]')===block && !item.closest(codeUI));
        if (sources.length===1) walk(sources[0],true);
      }
      if (start===text.length) incomplete = true;
      lastCodeEnd = text.length;
      newline();
    }
    function walk(node,raw=false) {
      if (node.nodeType === 3) { text += node.nodeValue; return; }
      if (node.nodeType !== 1 || (!(mode==='menu' && node===root) && node.matches(omitted))) return;
      if (node.tagName === 'BR') { text += '\n'; return; }
      const style = getComputedStyle(node);
      if (style.visibility !== 'visible' || style.display === 'none' || style.opacity === '0' ||
          style.contentVisibility === 'hidden') return;
      if (mode==='user' && (style.overflowY==='hidden' || style.overflowY==='clip' || Number(style.webkitLineClamp)>0) &&
          node.clientHeight>0 && node.scrollHeight>node.clientHeight+1) entry.clipped = true;
      if (mode==='user' && node.matches(editor)) {
        if (!raw) entry.codeCount = (entry.codeCount ?? 0)+1;
        incomplete = true;
        return;
      }
      if ((mode==='assistant' || mode==='user') && !raw && (node.matches(copyCode) || node.matches('[data-code-block]'))) {
        // The panel can mount before ChatGPT adds its language or copy marker.
        appendCode(node);
        return;
      }
      if ((mode==='assistant' || mode==='user') && node.matches(codeUI)) return;
      const block = !raw && /^(block|list-item|table-row|flex|grid|pre)/.test(style.display);
      if (block) newline();
      for (const child of node.childNodes) {
        if (node.tagName === 'DETAILS' && !node.open && child.tagName !== 'SUMMARY') continue;
        walk(child,raw);
      }
      if (block) newline();
    }
    walk(root);
    if (incomplete) return;
    if (firstCodeStart===undefined) return text.trim();
    // Trim only the surrounding prose. A code-only answer may start with
    // indentation and end with significant spaces or line breaks.
    return text.slice(0,firstCodeStart).trimStart()+text.slice(firstCodeStart,lastCodeEnd)+text.slice(lastCodeEnd).trimEnd();
  }

  function messageText(entry) {
    if (!('text' in entry)) {
      const parts = entry.parts.map(part=>textOf(part,entry.role,entry));
      entry.text = parts.includes(undefined) ? undefined : parts.filter(Boolean).join('\n\n');
    }
    return entry.text;
  }

  function importText(entry) {
    return entry.redacted ??= redact(messageText(entry) ?? '');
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

  function validMessageContent(content) {
    // UTF-16 length is a lower bound. Check the full UTF-8 JSON body after
    // adding metadata, escaping and any other messages in the batch.
    return content.length<=maxBody && !/[\x00\ud800-\udfff]/u.test(content);
  }

  function label(value,limit) {
    const clean = redact(value?.trim() ?? '');
    if (clean && clean.length <= limit && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(clean)) return clean;
  }

  function integer(value,max,min=0) {
    if (/^\d{1,13}$/.test(value) && +value>=min && +value<=max) return +value;
  }

  const epoch = value=>integer(value,4102444800000,946684800000);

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

  const promptTitles = new WeakSet();
  const titleKey = value=>value.normalize('NFC').trim().replace(/\s+/g,' ').toLowerCase();

  function conversationTitle(route,mounted) {
    const heading = document.querySelector('title')?.firstChild;
    const menu = document.querySelector(titleMenu);
    const explicit = rendered(menu) && titleOwners.get(menu.firstChild)===route.id && label(textOf(menu,'menu'),200);
    const page = heading && titleOwners.get(heading)===route.id &&
      label(document.title.trim().replace(/\s+[-–—]\s+ChatGPT$/i,''),200);
    if (!explicit && !page) return;
    const prompt = mounted.find(entry=>entry.role==='user');
    const opening = prompt && titleKey(importText(prompt));
    function safeTitle(node,title) {
      if (!title || promptTitles.has(node)) return;
      const key = titleKey(title);
      if (key===opening) promptTitles.add(node);
      else if (key!=='chatgpt' && key!=='new chat') return title;
    }
    // Check the page even when the menu wins. Either can outlive the opening
    // prompt or the other title. Retain only a weak reference to the node.
    const fallback = safeTitle(heading,page);
    return explicit ? safeTitle(menu.firstChild,explicit) : fallback;
  }

  function header(route,main,mounted) {
    const result = {conversation_id:route.id,source_url:'https://chatgpt.com/c/'+route.id};
    const created = instant(main.getAttribute('data-conversation-created-at'));
    const updated = instant(main.getAttribute('data-conversation-updated-at'));
    if (created) result.created_at = created;
    if (updated && (!created || updated>=created)) result.updated_at = updated;
    const title = conversationTitle(route,mounted);
    if (title) result.title = title;
    if (route.group?.startsWith('g-p-')) {
      const project = projectOf(route.group);
      if (project) result.project_id = project;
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
  const controls = '[data-tool-name],button[aria-label]';
  const excludedMetadata = '.markdown,.whitespace-pre-wrap,'+bodies+','+markdownTarget+
    ',[data-testid*="reasoning"],[data-testid*="thinking"],[data-reasoning],[role="dialog"],.sr-only';

  // A turn can contain several transcripts. Its leading clock belongs only to
  // the first user bubble. Activity between transcripts precedes a final reply.
  // Keep invalid or unavailable bodies as boundaries so they never lend their
  // metadata to another message.
  function turnDetails(main,turn,imagePrompt) {
    const details = new Map();
    let firstUser = true, timestamp, clocks = 0, upcoming = [];
    const selector = bodies+',time[datetime],'+controls+(imagePrompt?','+userHeading:'');
    for (const item of turn.querySelectorAll(selector)) {
      if (item.closest(timeline)!==main || item.closest('[data-turn-key]')!==turn) continue;
      if (item.matches('[data-user-message-bubble]') || (imagePrompt && item.matches(userHeading))) {
        if (firstUser && timestamp && (!imagePrompt || clocks===1)) details.set(imagePrompt ?? item,{timestamp});
        firstUser = false;
        upcoming = [];
      } else if (item.matches('[data-response-body]')) {
        if (upcoming.length) details.set(item,{tools:upcoming});
        upcoming = [];
      } else {
        const transcript = item.closest('[data-transcript-key]');
        if (imagePrompt && transcript===imagePrompt) continue;
        if (item.matches('time[datetime]')) {
          if (firstUser && !transcript && shown(item) && !item.closest(excludedMetadata)) {
            clocks++;
            timestamp ??= instant(item.getAttribute('datetime'));
          }
        } else if (!transcript || (!transcript.matches(finalTranscript) && !transcript.querySelector(bodies))) {
          // An activity can occupy a separate transcript before the reply.
          // Controls inside a message transcript stay with its own scope.
          upcoming.push(item);
        }
      }
    }
    return details;
  }

  function toolCalls(items) {
    const calls = [], ids = new Set();
    for (const item of new Set(items)) {
      if (!rendered(item) || item.closest(excludedMetadata)) continue;
      const read = key=>item.getAttribute(key);
      const activity = activities.get(read('aria-label'));
      if (!read('data-tool-name') && item.closest('[data-tool-name]')) continue;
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

  function metadata({element,owner,scope,id,role,turn},details) {
    const read = key=>element.getAttribute(key) ?? owner?.getAttribute(key);
    const local = selector=>Array.from(scope.querySelectorAll(selector)).filter(item=>!turn ||
      (item.closest('[data-turn-key]')===turn && item.closest(timeline)===element.closest(timeline) &&
       item.closest('[data-transcript-key]')===element.closest('[data-transcript-key]')));
    const result = {};
    const parent = read('data-parent-message-id') ?? read('data-parent-id');
    if (uuid.test(parent) && parent.toLowerCase()!==id) result.parent_id = parent.toLowerCase();
    const time = local('time[datetime]').find(item=>shown(item) && !item.closest(excludedMetadata));
    const timestamp = instant(read('data-message-timestamp')) ?? instant(read('data-created-at')) ??
      instant(time?.getAttribute('datetime')) ?? details?.timestamp;
    if (timestamp) result.provider_timestamp = timestamp;
    if (role==='assistant') {
      const model = read('data-message-model-slug') ?? read('data-model-slug') ?? read('data-model');
      if (model && label(model,128)===model) result.model = model;
      const usage = usageOf(read);
      if (usage) result.usage = usage;
      const duration = integer(read('data-duration-ms'),2678400000);
      if (duration!==undefined) result.duration_ms = duration;
      const calls = toolCalls([...(details?.tools ?? []),...local(controls)]);
      if (calls.length) result.tool_calls = calls;
    }
    return result;
  }

  function messageMetadata(main,turns,entry) {
    if (entry.turn && !turns.has(entry.turn)) turns.set(entry.turn,turnDetails(main,entry.turn,entry.imagePrompt));
    const details = turns.get(entry.turn)?.get(entry.element);
    if (entry.heading) return details?.timestamp ? {provider_timestamp:details.timestamp} : {};
    return metadata(entry,details);
  }

  // Allow one late addition per recent receipt. The account may have edited
  // this turn since import. Only replay the identical redacted text and role.
  const supplements = new Map();
  async function digestContent(content) {
    try {
      return new Uint8Array(await crypto.subtle.digest('SHA-256',bytes.encode(content)));
    } catch {
      // Metadata can still be recovered with an explicit sync.
    }
  }

  function rememberMetadata({id,role,content,...fields}) {
    if (!crypto.subtle) return;
    const receipt = {role,fields:Object.keys(fields),usage:fields.usage,calls:fields.tool_calls,until:Date.now()+60000};
    if (supplements.size>=64) supplements.delete(supplements.keys().next().value);
    supplements.set(id,receipt);
    digestContent(content).then(digest=>{
      if (supplements.get(id)!==receipt) return;
      if (!digest) return supplements.delete(id);
      receipt.digest = digest;
      queue();
    });
  }

  // Accept a complete superset of the same observations, never a union of
  // unrelated partial renders. A terminal tool state cannot move backwards.
  function gainsDetails(previous,next) {
    return next && Object.keys(next).length>Object.keys(previous).length &&
      Object.entries(previous).every(([key,value])=>next[key]===value);
  }

  function advancesCalls(previous,next) {
    if (!next || next.length<previous.length || next.some(call=>!call.id)) return false;
    let changed = next.length>previous.length;
    for (const [index,before] of previous.entries()) {
      const after = next[index];
      if (!before.id || before.id!==after.id || before.name!==after.name) return false;
      for (const [field,value] of Object.entries(before)) {
        if (after[field]===value) continue;
        if (field!=='state' || !['running','unknown'].includes(value) ||
            !['complete','failed','cancelled'].includes(after.state)) return false;
        changed = true;
      }
      if (Object.keys(after).length>Object.keys(before).length) changed = true;
    }
    return changed;
  }

  function lateMetadata(main,messages,turns,body) {
    for (const entry of messages) {
      const {id,role} = entry;
      const update = historyUpdates.get(id);
      if (update?.leaf) continue;
      const receipt = update?.receipt ?? supplements.get(id);
      // Only an already attempted, identical update may outlive the window
      // for discovering new fields. Never extend the conversation deadline.
      if (!receipt?.digest || receipt.role!==role || (!update && Date.now()>receipt.until) || expandControl(entry)) continue;
      const additions = messageMetadata(main,turns,entry);
      for (const name of receipt.fields) {
        if (name==='usage' && gainsDetails(receipt.usage,additions.usage)) continue;
        if (name==='tool_calls' && advancesCalls(receipt.calls,additions.tool_calls)) continue;
        delete additions[name];
      }
      // A new top-level field can appear during backoff. Retry only the
      // original addition and verify its complete values, including arrays.
      if (update) for (const name of Object.keys(additions)) {
        if (!update.fields.includes(name)) delete additions[name];
      }
      if (!Object.keys(additions).length) continue;
      const content = importText(entry);
      if (!content || entry.clipped || !validMessageContent(content)) continue;
      const json = JSON.stringify({...body,messages:[{id,role,content,...additions}]});
      if (bytes.encode(json).length<=maxBody) return json;
    }
  }

  async function verifySupplement(route,next,body) {
    const {id,content} = body.messages[0];
    const history = batch;
    const update = historyUpdates.get(id);
    const receipt = update?.receipt ?? supplements.get(id);
    const job = {};
    request = job;
    const [digest,fingerprint] = await Promise.all([
      digestContent(content),history && digestContent(JSON.stringify(body.messages[0])),
    ]);
    if (request!==job || !sameConfiguration()) return;
    request = undefined;
    if (chat()?.id!==route.id) return navigate();
    if (batch!==history) return queue();
    if (history && !checkHistoryPage()) return;
    const matches = (value,expected)=>value && expected && value.length===expected.length &&
      value.every((byte,i)=>expected[i]===byte);
    if (update && !matches(fingerprint,update.fingerprint)) return waitForHistory(waitingForUpdate);
    if (!matches(digest,receipt?.digest) || (history && !fingerprint)) {
      if (update) return waitForHistory(waitingForUpdate);
      supplements.delete(id);
      return queue();
    }
    // A page or its account can change while the browser computes a digest.
    if (collect(route,bindTurns(route,true))!==next) return queue();
    const verified = update ?? (history && {receipt,fingerprint,fields:Object.keys(body.messages[0])});
    if (verified) historyUpdates.set(id,verified);
    send(route,next,body,verified);
  }
