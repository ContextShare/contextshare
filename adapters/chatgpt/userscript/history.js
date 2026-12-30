  const historyNav = 'nav[aria-label="Chat history"]';
  const historyLinks = historyNav+' a[href*="/c/"]';
  const sidebarPanel = 'nav div[class*="sidebar-footer-height"][class*="overflow-x-hidden"]';
  const loadingHistory = '[aria-busy="true"],[role="progressbar"],[data-testid="history-loading"]';
  let scan, pausedPath;

  // A rejected update to an acknowledged turn still needs a fresh receipt.
  // Keep this obligation in memory, separate from the earlier receipts.
  const rejected = new Set();
  const acknowledged = (key,ordered=false)=>!rejected.has(key) && (ordered ? received.get(key) : received.has(key));

  function showStatus() {
    const progress = batch ? 'Chat '+(batch.total-batch.paths.length+1)+' of '+batch.total+'. ' : '';
    window.alert('ContextShare · '+progress+status);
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
    if (!expired && chat()?.id===routeOf(batch.paths[0]).id &&
        (!pausedPath || (location.pathname===pausedPath && signedIn()))) return true;
    const notify = expired || location.pathname===pausedPath;
    stopped = current;
    abort();
    endBatch(expired ? 'History sync stopped at the 30-minute deadline for this chat. Start a new history sync to retry.' :
      'History sync stopped because the chat or account changed. Start a new history sync to retry.');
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

  function sidebarRows(panel) {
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
      rows.push({id:route.id,path,date});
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
    if (!config.revision) save(config);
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
    const rows = sidebarRows(panel);
    const signature = JSON.stringify([panel.scrollHeight,rows]);
    if (signature!==job.signature) {
      job.signature = signature;
      job.bottom = job.stable = undefined;
    }
    if (!job.started) {
      // Let the top replace a potentially stale bottom window before moving.
      if (panel.scrollTop>1) return wait('Waiting to reach the top of the sidebar.');
      job.stable ??= now;
      if (now-job.stable<1000) return wait('Checking the top of the sidebar.');
      job.started = true;
    }
    const merged = joinSidebar(job.rows,rows);
    if (!merged) {
      job.bottom = undefined;
      return wait('Waiting for overlapping sidebar links.');
    }
    if (merged.length>job.rows.length) job.progress = now;
    job.rows = merged;
    job.count = new Set(merged.map(row=>row.id)).size;
    if (end-panel.scrollTop>1) {
      job.bottom = undefined;
      panel.scrollTop = Math.min(end,panel.scrollTop+Math.max(1,Math.floor(panel.clientHeight*0.75)));
      if (panel.scrollTop<=job.top) return wait('Waiting for the sidebar to scroll.');
      job.top = panel.scrollTop;
      job.progress = now;
      return wait('Loading older chats.');
    }
    if (!job.count) return wait('Waiting for visible conversation links.');
    // Successive lazy loads can arrive many seconds apart. Restart the entire
    // quiet interval on any row, timestamp, height or loading-state change.
    if (job.bottom===undefined) job.bottom = job.progress = now;
    const remaining = 20000-(now-job.bottom);
    if (remaining>0) return wait('Checking for more chats for '+Math.ceil(remaining/1000)+' more seconds.');
    confirmBatch(historyChats(merged),job);
  }

  function startBatch(all) {
    if (!sameConfiguration() || !config?.enabled || batch || scan || document.hidden || suspended) return;
    if (!historyPageReady()) {
      return window.alert('History sync needs Tampermonkey tab access and a normal signed-in ChatGPT page.');
    }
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
