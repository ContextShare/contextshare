  const historyNav = 'nav[aria-label="Chat history"]';
  const historyLinks = historyNav+' a[href*="/c/"]';
  const sidebarPanel = 'nav div[class*="sidebar-footer-height"][class*="overflow-x-hidden"]';
  const loadingHistory = '[aria-busy="true"],[role="progressbar"],[data-testid="history-loading"]';
  let scan, pausedPath;
  const tabStorage = typeof GM_getTab==='function' && typeof GM_saveTab==='function';
  let handoff, tabError, departure, pendingNotice;
  const awaitingTab = ()=>handoff || (tabStorage && !tab);

  // Serialize storage operations. Until a pending save settles, cancellation
  // must not race it with another queue or commit an approved navigation.
  function beginHandoff() {
    const op = {from:location.pathname,deadline:Date.now()+10000};
    handoff = op;
    op.timer = setTimeout(()=>failHandoff(op),10000);
    return op;
  }

  function finishHandoff(op) {
    clearTimeout(op.timer);
    handoff = undefined;
  }

  function failHandoff(op) {
    if (handoff!==op) return;
    abort();
    tabError = 'Sync stopped because Tampermonkey could not verify this tab’s history queue. Use Recover history queue to start over. Reload the tab if recovery fails.';
    endBatch(tabError);
    finishHandoff(op);
    // A save can have committed despite a lost callback or corrupt readback.
    // Best-effort cleanup never authorizes navigation or releases the gate.
    if (op.outgoing || op.removing) discardLateWrite(op);
    tab = undefined;
    if (config?.enabled && !document.hidden && !suspended) showStatus();
  }

  function discardQueue(value) {
    const clean = {...value};
    delete clean.contextShareHistory;
    try { GM_saveTab(clean,()=>{}); } catch { /* The tab remains stopped. */ }
  }

  // Even the first cleanup read can be stale when its callback arrives.
  // Check ownership again and remove from the newest snapshot.
  function removeOwnedQueue(readOwned,remove) {
    readOwned(()=>readOwned(remove));
  }

  // The previous read may be stale, or the failed write may have corrupted
  // the list. A fresh per-write identifier distinguishes a replacement job.
  function discardLateWrite(op) {
    const deadline = Date.now()+10000;
    function readOwned(next) {
      let checked = false;
      try {
        GM_getTab(value=>{
          // The same document can change routes while the timed-out save finishes.
          if (checked || suspended || Date.now()>=deadline) return;
          checked = true;
          const saved = value?.contextShareHistory;
          if (op.outgoing ? saved?.transfer===op.outgoing.transfer :
              JSON.stringify(saved)===JSON.stringify(op.removing)) next(value);
        });
      } catch { /* The tab remains stopped. */ }
    }
    removeOwnedQueue(readOwned,discardQueue);
  }

  function tabCall(op,invoke,done,late) {
    let called = false;
    try {
      invoke(value=>{
        if (called) return;
        called = true;
        if (handoff!==op) return late?.();
        // Throttled tabs can deliver callbacks before an overdue timer.
        if (Date.now()>=op.deadline) return failHandoff(op);
        done(value);
      });
    } catch {
      failHandoff(op);
    }
  }

  function readTab(op,done) {
    tabCall(op,callback=>GM_getTab(callback),value=>{
      if (!value || typeof value!=='object' || Array.isArray(value)) return failHandoff(op);
      tab = value;
      done();
    });
  }

  function writeTab(op,value,done) {
    tabCall(op,callback=>GM_saveTab(value,callback),()=>readTab(op,done),
      value.contextShareHistory ? ()=>discardLateWrite(op) : undefined);
  }

  function removeQueue(op,done) {
    op.removing = tab.contextShareHistory;
    // A late callback from the previous document can finish its own cleanup
    // while our save is pending. Remember any cancellation we already saw.
    if (op.arrival) checkCancellation(op);
    const value = {...tab};
    delete value.contextShareHistory;
    writeTab(op,value,()=>{
      if ('contextShareHistory' in tab) return failHandoff(op);
      finishHandoff(op);
      checkCancellation(op,true);
      done?.();
      queue();
    });
  }

  function consumeQueue(op,job,done) {
    // The first callback can arrive after another document has updated the
    // tab. Re-read before consuming even an expired or obsolete list.
    readTab(op,()=>{
      if (JSON.stringify(tab.contextShareHistory)!==JSON.stringify(job)) return failHandoff(op);
      removeQueue(op,done);
    });
  }

  function validPaths(paths) {
    if (!Array.isArray(paths) || !paths.length) return false;
    // Array.every skips holes. A missing first or later route is never valid.
    const keys = Object.keys(paths);
    return keys.length===paths.length && keys.every((key,i)=>
      key===String(i) && typeof paths[i]==='string' && routeOf(paths[i]));
  }

  const counters = ['confirmedMessages','addedMessages','rejectedUploads'];
  function validCounters(job) {
    // A queue started on an older version has no message totals.
    if (!counters.some(key=>key in job)) return true;
    const done = job.total-job.paths.length;
    return done>0 && counters.every(key=>Number.isSafeInteger(job[key]) && job[key]>=0) &&
      job.confirmedMessages>=done && job.addedMessages<=job.confirmedMessages;
  }

  function validQueue(job,{allowExpired=false}={}) {
    return job?.scroll===true && typeof job.revision==='string' && job.revision &&
      Number.isSafeInteger(job.until) && (allowExpired || job.until>=Date.now()) &&
      Number.isSafeInteger(job.total) && validPaths(job.paths) && job.total>=job.paths.length &&
      ['showSource','showCodeSource'].every(key=>!(key in job) || typeof job[key]==='boolean') &&
      (!('transfer' in job) || (typeof job.transfer==='string' && /^[a-f0-9]{32}$/.test(job.transfer))) &&
      validCounters(job) && Object.keys(job).every(key=>
        ['paths','total','revision','until','scroll','showSource','showCodeSource','transfer',...counters].includes(key));
  }

  function sameQueue(saved,job,options) {
    return validQueue(saved,options) && Object.keys(saved).length===Object.keys(job).length &&
      Object.keys(job).every(key=>key==='paths' ?
        saved.paths.length===job.paths.length && job.paths.every((path,i)=>saved.paths[i]===path) :
        job[key]===saved[key]);
  }

  // Pagehide can interrupt tab cleanup after the owner pressed Cancel.
  // A second document can check that decision without seeing another tab's
  // routes. Bound abandoned entries and reuse them only after expiry.
  function cancellationSlot(transfer) {
    let free;
    const start = parseInt(transfer[0],16);
    for (let i=0;i<16;i++) {
      const key = storage+'-cancel-'+((start+i)%16);
      const saved = GM_getValue(key);
      if (saved?.transfer===transfer) return {key,matched:true};
      if (!saved || saved.until<Date.now()) free ??= key;
    }
    return {key:free};
  }

  function rememberCancellation() {
    const job = departure ? batch : handoff?.outgoing ?? handoff?.cleanup ?? handoff?.arrival;
    if (job?.transfer && validQueue(job)) {
      const {transfer,until} = job;
      try {
        const {key,matched} = cancellationSlot(transfer);
        if (key && !matched) GM_setValue(key,{transfer,until});
        const saved = key && GM_getValue(key);
        return saved?.transfer===transfer && saved.until===until;
      } catch { return false; }
    }
    return true;
  }

  function cancelHistory() {
    const verified = rememberCancellation();
    endBatch('History sync cancelled. Normal sync remains enabled.');
    if (!verified && (handoff || tabError)) {
      notifyInterruption('Tampermonkey could not save the cancellation. If another chat opens, cancel history sync there.');
    }
  }

  // Only release the marker once tab storage confirms the queue is gone.
  function checkCancellation(op,removed=false) {
    const job = op.removing;
    if (!job?.transfer || !validQueue(job,{allowExpired:true}) || op.markerError) return;
    try {
      const {key,matched} = cancellationSlot(job.transfer);
      if (!matched) return;
      op.cancelled = true;
      if (removed) GM_deleteValue(key);
    } catch {
      op.cancelled = op.markerError = true;
      if (config?.enabled) notifyInterruption('History sync stopped because Tampermonkey could not verify cancellation. Start history sync again to retry.');
    }
  }

  function notifyInterruption(message) {
    if (document.hidden || suspended) {
      pendingNotice = message;
      return;
    }
    pendingNotice = undefined;
    status = message;
    if (storageBlocked) return showStatus();
    window.alert('ContextShare · '+message);
  }

  function clearDeparture() {
    clearTimeout(departure?.timer);
    departure = undefined;
  }

  // A navigation may be declined or intercepted without throwing. Only a
  // pagehide hands ownership of the saved list to another document.
  function checkDeparture(job) {
    if (!departure || batch!==job || suspended || document.hidden ||
        Date.now()<departure.until || !sameConfiguration()) return;
    endBatch('History sync stopped because the next chat did not open. Start history sync again to retry.',true);
  }

  function cancelDeparture(job,notice) {
    clearDeparture();
    const op = beginHandoff();
    op.cleanup = job;
    const done = ()=>{
      if (notice && !op.cancelled && sameConfiguration() && config?.enabled) notifyInterruption(notice);
    };
    const readOwned = next=>readTab(op,()=>{
      // A hidden tab may return after the job expired. It can still be removed.
      if (sameQueue(tab.contextShareHistory,job,{allowExpired:true})) return next();
      finishHandoff(op);
      done();
      queue();
    });
    removeOwnedQueue(readOwned,()=>removeQueue(op,done));
  }

  function saveQueue(job) {
    const op = beginHandoff();
    const interrupted = ()=>op.cancelled || batch!==job || !sameConfiguration() ||
      !historyPageReady() || op.from!==location.pathname;
    const stop = ()=>{
      endBatch('History sync stopped because the active ChatGPT page changed.');
      finishHandoff(op);
      if (op.outgoing) cancelDeparture(job);
      else queue();
    };
    // An entire conversation may have elapsed since the previous tab read.
    readTab(op,()=>{
      if (interrupted()) return stop();
      if ('contextShareHistory' in tab) return failHandoff(op);
      job.transfer = Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,'0')).join('');
      op.outgoing = job;
      writeTab(op,{...tab,contextShareHistory:job},()=>{
        if (!sameQueue(tab.contextShareHistory,job)) return failHandoff(op);
        if (interrupted()) return stop();
        finishHandoff(op);
        depart(job);
      });
    });
  }

  function depart(job) {
    status = 'Opening the next chat.';
    const pending = departure = {until:Date.now()+30000};
    pending.timer = setTimeout(()=>checkDeparture(job),30000);
    try { location.assign('https://chatgpt.com'+job.paths[0]); }
    catch {
      pending.until = 0;
      checkDeparture(job);
    }
  }

  // Bare links can open inside a project. A project link may change its
  // display slug but must still open under the approved project ID.
  function matchesHistoryRoute(destination,active) {
    if (active?.id!==destination.id) return false;
    if (!destination.group || destination.group===active.group) return true;
    const project = projectOf(destination.group);
    return Boolean(project && project===projectOf(active.group));
  }

  const changedProject = 'History sync stopped because the chat no longer matches the approved project link. Check the project before restarting history sync.';

  function restoreBatch() {
    const op = beginHandoff();
    op.hidden = document.hidden;
    readTab(op,()=>{
      if (!('contextShareHistory' in tab)) {
        finishHandoff(op);
        return queue();
      }
      const job = tab.contextShareHistory;
      op.arrival = job;
      consumeQueue(op,job,()=>{
        // A redirect during tab I/O also cancels the handoff. Check its
        // project before releasing ordinary sync, without reviving the job.
        const moved = op.from!==location.pathname;
        if ((op.cancelled && !moved) || !sameConfiguration() || !config?.enabled ||
            !validQueue(job) || config.revision!==job.revision) return;
        const destination = routeOf(job.paths[0]);
        const active = routeOf(location.pathname);
        if (suspended || temporary() || active?.id!==destination.id) return;
        if (!matchesHistoryRoute(destination,active)) {
          // Queue removal also wakes ordinary sync. Do not let it import the
          // same conversation under an unverified project on the first POST.
          stopped = destination.id;
          return notifyInterruption(changedProject);
        }
        if (moved) return;
        if (op.hidden || document.hidden) {
          return notifyInterruption('History sync stopped because the tab was hidden while opening a chat. Keep the tab visible and start history sync again.');
        }
        batch = job;
      });
    });
  }

  // A repeat must earn its own receipt, even if its request is interrupted
  // before the server can reject it. Keep no text across retries.
  const historyUpdates = new Map();
  const waitingForUpdate = 'Waiting for an unconfirmed message update to return and sync.';
  const rejected = new Set();
  const acknowledged = (key,ordered=false)=>!rejected.has(key) && (ordered ? received.get(key)?.ordered : received.has(key));

  // Share two markers per visit across all message IDs. Older receipts still
  // protect ordering and deduplication, but cannot appear in a new report.
  const receiptMarkers = ()=>({plain:{ordered:false},ordered:{ordered:true}});
  const rechecking = receiptMarkers();
  const idleStatus = 'No new visible messages.';
  let confirmed = receiptMarkers(), reportChat, completedHistory;
  let chatAdded = 0, chatRejected = 0;

  // Only a finished chat contributes to the saved totals. Its ID set is
  // unique across chunks, branch updates, metadata additions and retries.
  function afterCurrentChat() {
    const next = {...batch,paths:batch.paths.slice(1)};
    if (batch.total!==batch.paths.length && !('confirmedMessages' in batch)) return next;
    Object.assign(next,{
      confirmedMessages:(batch.confirmedMessages ?? 0)+historyIds.size,
      addedMessages:(batch.addedMessages ?? 0)+chatAdded,
      rejectedUploads:(batch.rejectedUploads ?? 0)+chatRejected,
    });
    // A malformed receipt total cannot justify a false count or change the
    // owner's approved route list. Keep the chat progress alone in that case.
    if (!validCounters(next)) for (const key of counters) delete next[key];
    return next;
  }

  function historyTotals({confirmedMessages,addedMessages,rejectedUploads=0},currentRejected=0) {
    const count = rejectedUploads+currentRejected;
    const attempts = count ? ' '+count+' rejected upload '+(count===1?'attempt.':'attempts.') : '';
    const messages = confirmedMessages ? ' '+confirmedMessages+(confirmedMessages===1?' message':' messages')+
      ' in completed chats ('+addedMessages+' new, '+(confirmedMessages-addedMessages)+' already recorded).' : '';
    return messages+attempts;
  }

  function queueProgress() {
    if (!batch || document.hidden || suspended || !signedIn()) return '';
    const remaining = batch.paths.length, done = batch.total-remaining;
    return 'Chat '+(done+1)+' of '+batch.total+'. '+done+(done===1?' chat':' chats')+
      ' confirmed, '+remaining+' remaining.'+historyTotals(batch,chatRejected)+' ';
  }

  function clearReport() {
    if (!reportChat) return;
    confirmed = receiptMarkers();
    reportChat = completedHistory = undefined;
  }

  function receiptSummary() {
    if (!config?.enabled || !reportChat || current!==reportChat || chat()?.id!==reportChat) return '';
    if (!signedIn()) {
      clearReport();
      return '';
    }
    let count = 0;
    for (const [key,receipt] of received) {
      if ((receipt===confirmed.plain || receipt===confirmed.ordered) &&
          key.startsWith(current+'/') && !rejected.has(key)) count++;
    }
    const messages = count ? count+(count===1?' message':' messages')+' confirmed in this chat.' : '';
    return [completedHistory,messages].filter(Boolean).join(' ');
  }

  function statusMessage() {
    const progress = queueProgress();
    const waiting = handoff && !batch && !storageBlocked ? 'Checking this tab’s history queue.' : status;
    const detail = config?.enabled && tabError || waiting;
    const summary = receiptSummary();
    const message = summary && detail===idleStatus ? summary : [detail,summary].filter(Boolean).join(' ');
    return 'ContextShare v'+scriptVersion+' · '+progress+message;
  }

  function showStatus() {
    updateControls(true);
    window.alert(statusMessage());
  }

  function rejectionReason(http,code) {
    const message = 'ContextShare rejected this conversation ('+http+'). ';
    if (http===409 && code==='MESSAGE_CONFLICT') {
      return message+'A message conflicts with the original import. Check the displayed content and the saved message before retrying.';
    }
    if (http===409 && code==='SESSION_LOCKED') return message+'Wait for the registered writer to release this session.';
    if (http===403 && code==='SESSION_UNAVAILABLE') return message+'Check that the session is private, available and writable by your account.';
    if (http===413) return message+'The request exceeds the import size limit. A complete message must fit within 500 KiB.';
    return message+'Check access and message history before retrying.';
  }

  function checkHistoryPage() {
    const expired = batch.until<Date.now();
    const destination = routeOf(batch.paths[0]), active = chat();
    const mismatch = active?.id===destination.id && !matchesHistoryRoute(destination,active);
    if (!expired && !mismatch && active?.id===destination.id &&
        (!pausedPath || (location.pathname===pausedPath && signedIn()))) return true;
    const notify = expired || mismatch || location.pathname===pausedPath;
    stopped = mismatch ? destination.id : current;
    abort();
    endBatch(expired ? 'History sync stopped at the 30-minute deadline for this chat. Start a new history sync to retry.' :
      mismatch ? changedProject : 'History sync stopped because the chat or account changed. Start a new history sync to retry.');
    if (notify) showStatus();
    return false;
  }

  function stopSync(message) {
    stopped = current;
    if (!batch) {
      status = 'ChatGPT sync stopped. '+message;
      return;
    }
    // Hold the approved queue in this document only. Re-probe the page on
    // retry without forgetting any missing turn, receipt or original deadline.
    abort();
    walk = waitingSince = undefined;
    pausedPath = location.pathname;
    if (!checkHistoryPage()) return;
    const deadline = new Date(batch.until).toLocaleTimeString();
    status = 'History sync paused. '+message+' Use Retry paused history sync here before '+deadline+' or Cancel history sync.';
    showStatus();
  }

  function recoverTab() {
    if (!tabError || handoff || !tabStorage || !sameConfiguration() || !config?.enabled) return;
    if (!window.confirm('Clear this tab’s interrupted history queue and check storage? Start a new history sync to choose the chats again.')) return;
    const op = beginHandoff();
    readTab(op,()=>{
      const done = ()=>{
        tabError = undefined;
        status = 'Tab access restored. Start history sync again.';
      };
      if ('contextShareHistory' in tab) return consumeQueue(op,tab.contextShareHistory,done);
      finishHandoff(op);
      done();
      queue();
    });
  }

  function retryHistory() {
    if (!sameConfiguration() || document.hidden || suspended) return;
    if (!pausedPath) return window.alert('No history sync is paused in this tab.');
    if (!checkHistoryPage()) return;
    pausedPath = stopped = undefined;
    retryAt = failures = 0;
    status = 'Rechecking this chat before continuing history sync.';
    queue(0);
  }

  function historySidebar() {
    const panels = selector=>Array.from(document.querySelectorAll(selector)).filter(el=>shown(el) && el.clientHeight);
    const sidebars = panels(sidebarPanel);
    if (sidebars.length) return only(sidebars);
    const nav = only(panels(historyNav));
    if (!nav) return;
    // Older layouts label the whole nav and scroll a descendant inside it.
    const link = Array.from(nav.querySelectorAll('a[href*="/c/"]')).find(shown);
    for (let el=link?.parentElement; el && el!==nav; el=el.parentElement) {
      if (el.clientHeight && /^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowY)) return el;
    }
    return nav;
  }

  function sidebarRows(panel,includeAnchors=false) {
    // Only a recognized sidebar may supply the alternate section layout.
    const links = panel ? panel.querySelectorAll(historyLinks+',nav section a[href*="/c/"]') :
      document.querySelectorAll(historyLinks);
    const rows = [];
    for (const anchor of links) {
      if (!shown(anchor)) continue;
      const href = anchor.getAttribute('href');
      const path = href?.startsWith(location.origin+'/') ? href.slice(location.origin.length) : href;
      const route = routeOf(path);
      if (!route) continue;
      const time = anchor.querySelector('time[datetime]');
      const date = instant(anchor.getAttribute('data-updated-at') ?? (shown(time) && time.getAttribute('datetime')));
      rows.push({id:route.id,path,date,...(includeAnchors && {anchor})});
    }
    return rows;
  }

  function historyChats(links) {
    const chats = new Map();
    // Visit the regular position before a duplicate in a pinned group, even
    // when the regular row was loaded much later than its pinned shortcut.
    for (let i=links.length-1; i>=0; i--) {
      const {id,path,date} = links[i];
      const previous = chats.get(id);
      if (!previous) chats.set(id,{path,date});
      else {
        previous.date ??= date;
        if (routeOf(path).group?.startsWith('g-p-') && !routeOf(previous.path).group) previous.path = path;
      }
    }
    return Array.from(chats.values());
  }

  function historyPageReady() {
    return tab && !document.hidden && !suspended && !temporary() && (chat() || draft()) && signedIn();
  }

  function onScanPage(job) {
    return location.pathname===job.from && historyPageReady() && job.panel.isConnected && shown(job.panel);
  }

  function stopScan(message,alert=false) {
    const {panel,initial,top,timeout:handle} = scan;
    clearTimeout(handle);
    if (onScanPage(scan) && historySidebar()===panel && Math.abs(panel.scrollTop-top)<=1) panel.scrollTop = initial;
    scan = undefined;
    status = message;
    if (alert) window.alert(message);
    if (current) queue();
  }

  function confirmBatch(rows,job) {
    if (!rows.length) return window.alert('History sync found no visible conversation links. Open the ChatGPT history sidebar and try again.');
    const dated = rows.every(row=>row.date);
    if (dated) rows.sort((a,b)=>a.date.localeCompare(b.date));
    const order = dated ? 'by oldest update first' : 'from the bottom of the sidebar up, assuming newest chats are listed first';
    const from = location.pathname;
    const scope = job ? ' discovered sidebar' : ' visible history';
    const approved = window.confirm('Open and sync '+rows.length+scope+' chats in this tab, '+order+
      '? This scrolls each chat from the top and uses Show more on collapsed user prompts and Show source on supported code and math previews in final replies. It imports rendered messages and metadata. Chats absent from the sidebar are excluded. Save any drafts first. Use Cancel history sync to stop.');
    if (!sameConfiguration() || scan!==job) return;
    if (!approved || !historyPageReady() || location.pathname!==from || (job && historySidebar()!==job.panel)) {
      if (job) stopScan('History sync cancelled. Normal sync remains enabled.');
      return;
    }
    if (job) stopScan('Starting history sync.');
    if (!config.revision && !save(config)) return;
    openNext({paths:rows.map(row=>row.path),total:rows.length,revision:config.revision,
      scroll:true,showSource:true,showCodeSource:true});
  }

  // Most sidebars append to a single list. If earlier rows unmount, join
  // overlapping windows below any fixed pinned rows. A gap is never success.
  function joinSidebar(previous,rows) {
    let fixed = 0;
    while (fixed<previous.length && previous[fixed].id===rows[fixed]?.id) fixed++;
    if (fixed===previous.length) return rows;
    const length = previous.length;
    for (let overlap=Math.min(length,rows.length)-fixed; overlap>0; overlap--) {
      const start = length-overlap;
      if (previous[start].id!==rows[fixed].id) continue;
      if (previous.slice(start).every(({id},i)=>id===rows[fixed+i].id)) {
        return rows.slice(0,fixed).concat(previous.slice(fixed,start),rows.slice(fixed));
      }
    }
  }

  function scanSidebar(job) {
    if (scan!==job || !sameConfiguration()) return;
    const {panel} = job;
    if (!onScanPage(job) || historySidebar()!==panel) {
      return stopScan('Sidebar scan stopped because the ChatGPT page or sidebar changed.');
    }
    // Removing a loading row can clamp the old scroll position to a shorter
    // list. Respect all other movement and leave that position untouched.
    const end = Math.max(0,panel.scrollHeight-panel.clientHeight);
    if (Math.abs(panel.scrollTop-Math.min(job.top,end))>1) {
      return stopScan('Sidebar scan stopped because the scroll position changed.');
    }
    job.top = panel.scrollTop;
    const now = Date.now();
    const expired = now-job.since>=10*60*1000;
    if (expired || now-job.progress>=45000) {
      const limit = expired ? '10 minutes' : '45 seconds without progress';
      return stopScan('Sidebar scan stopped after '+limit+'. '+job.count+' chats found. '+job.phase+' Check the sidebar and retry when it has loaded.',true);
    }
    function wait(phase) {
      job.phase = phase;
      status = 'Scanning sidebar. '+job.count+' chats found. '+phase+' Use Cancel history sync to stop.';
      job.timeout = setTimeout(()=>scanSidebar(job),500);
    }

    if (panel.matches(loadingHistory) || Array.from(panel.querySelectorAll(loadingHistory)).some(shown)) {
      job.bottom = job.stable = undefined;
      return wait('Waiting for the sidebar to finish loading.');
    }
    // A virtual list may still expose the old links long after scrollTop
    // changes. Read their positions in this frame, but never keep the nodes
    // across windows. A recycler can repurpose the very same anchors.
    const links = sidebarRows(panel,true);
    if (!links.length) {
      job.bottom = job.stable = undefined;
      return wait('Waiting for visible conversation links.');
    }
    const edge = panel.getClientRects()[0]?.top;
    const first = links[0].anchor.getClientRects()[0]?.top-edge;
    const last = links.at(-1).anchor.getClientRects()[0]?.bottom-edge;
    const rows = links.map(({id,path,date})=>({id,path,date}));
    const signature = JSON.stringify([panel.scrollHeight,rows]);
    if (signature!==job.signature) {
      job.signature = signature;
      job.bottom = job.stable = undefined;
    }
    if (!job.started) {
      // Let the top replace a potentially stale bottom window before moving.
      if (panel.scrollTop>1 || (job.initial>1 && first>=panel.clientHeight)) {
        return wait('Waiting to reach the top of the sidebar.');
      }
      job.stable ??= now;
      if (now-job.stable<1000) return wait('Checking the top of the sidebar.');
      job.started = true;
    }
    const merged = joinSidebar(job.rows,rows);
    if (!merged) {
      job.bottom = undefined;
      return wait('Waiting for overlapping sidebar links.');
    }
    if (merged.length>rows.length) job.virtual = true;
    if (merged.length>job.rows.length) job.progress = now;
    job.rows = merged;
    job.count = new Set(merged.map(row=>row.id)).size;
    const stride = Math.max(1,Math.floor(panel.clientHeight*0.75));
    if (end-panel.scrollTop>1) {
      job.bottom = undefined;
      const step = Math.min(end-panel.scrollTop,stride);
      // Keep at least one previous row in the next viewport. An unchanged
      // full list can advance immediately, even over many screens.
      if (last<=step) return wait('Waiting for the next sidebar links to render.');
      job.previousTail = rows.at(-1).id;
      panel.scrollTop += step;
      if (panel.scrollTop<=job.top) return wait('Waiting for the sidebar to scroll.');
      job.top = panel.scrollTop;
      job.progress = now;
      return wait('Loading older chats.');
    }
    // The final scroll can reach the spacer before it mounts the oldest
    // window. Do not start the quiet interval on the previous overlap alone.
    if (job.virtual && rows.at(-1).id===job.previousTail && last<stride) {
      return wait('Waiting for the oldest sidebar links to render.');
    }
    // Successive lazy loads can arrive many seconds apart. Restart the entire
    // quiet interval on any row, timestamp, height or loading-state change.
    if (job.bottom===undefined) job.bottom = job.progress = now;
    const remaining = 20000-(now-job.bottom);
    if (remaining>0) return wait('Checking for more chats for '+Math.ceil(remaining/1000)+' more seconds.');
    confirmBatch(historyChats(merged),job);
  }

  function startBatch(all) {
    if (!sameConfiguration() || !config?.enabled || batch || scan || document.hidden || suspended) return;
    if (awaitingTab()) return showStatus();
    if (!historyPageReady()) {
      return window.alert('History sync needs Tampermonkey tab access and a normal signed-in ChatGPT page.');
    }
    completedHistory = undefined;
    const panel = historySidebar();
    if (!all) return confirmBatch(historyChats(sidebarRows(panel)));
    if (!panel) return window.alert('Open a single ChatGPT history sidebar and try again.');
    abort();
    const now = Date.now();
    scan = {panel,initial:panel.scrollTop,from:location.pathname,since:now,progress:now,rows:[],count:0};
    panel.scrollTop = 0;
    scan.top = panel.scrollTop;
    scanSidebar(scan);
  }
