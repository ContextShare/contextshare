  // A mark records one acknowledged branch end, never permission to skip
  // a read or a POST. The only persisted value is a local receipt timestamp.
  const visitReceipts = new Map(), marks = new Map();
  let liveReceipt, turnRevision = 0, refreshMarks = true, nextMarksRead = 0, marksUnavailable = false;
  const savedTimes = new Map();
  const receiptKey = id=>storage+'-receipt-'+config.bindingId+'-'+id;
  const markOwner = ()=>config?.enabled && uuid.test(config.bindingId);

  function matchesReceipt(id,body,{receipt,session_id}) {
    return (!importedChats.has(id) || importedChats.get(id)===session_id) &&
      receipt?.conversation_id===id && receipt.active_leaf_id===(body.active_leaf_id ?? null) &&
      Array.isArray(receipt.message_ids) && receipt.message_ids.length===body.messages.length &&
      body.messages.every((message,index)=>message.id===receipt.message_ids[index]);
  }

  function resetReceipts(next) {
    liveReceipt = undefined;
    savedTimes.clear();
    refreshMarks = true;
    if (!next || next.bindingId!==config?.bindingId || next.token!==config?.token) {
      visitReceipts.clear();
      marksUnavailable = false;
      clearMarks();
    }
  }

  function recordReceipt(route,leaf,revision) {
    if (!signedIn() || chat()?.id!==route.id || !uuid.test(leaf)) return;
    const at = Date.now();
    visitReceipts.set(route.id,at);
    // A branch can change or be edited while delivery is in flight. Keep
    // the historical fact, but require a new check before showing green.
    liveReceipt = revision===turnRevision ? {id:route.id,leaf,verified:false} : undefined;
    refreshMarks = true;
    if (!markOwner()) return; // Connections from before browser binding stay local to this visit.
    try {
      const key = receiptKey(route.id);
      GM_setValue(key,at);
      if (GM_getValue(key)!==at) marksUnavailable = true;
    } catch { marksUnavailable = true; }
  }

  function verifyLiveReceipt(route,view,next) {
    if (!liveReceipt || route.id!==liveReceipt.id) return;
    const {main,mounted,modern} = view;
    const tail = mounted?.at(-1);
    liveReceipt.verified = next===null && tail?.id===liveReceipt.leaf &&
      (!modern || (tail.role==='assistant' && main.scrollHeight-main.clientHeight-main.scrollTop<=3)) &&
      !historyUpdates.size && !unresolved.size && !rejected.size &&
      mounted.every(({id})=>acknowledged(route.id+'/'+id));
    refreshMarks = true;
  }

  function liveConfirmed(id) {
    return id && liveReceipt?.verified && liveReceipt.id===id &&
      !pending && !request && !stopped && !pausedPath && !moving && status===idleStatus;
  }

  function receiptTime(id) {
    const at = visitReceipts.get(id);
    if (!markOwner()) return at;
    try {
      if (!savedTimes.has(id)) {
        const saved = GM_getValue(receiptKey(id));
        savedTimes.set(id,Number.isSafeInteger(saved) && saved>0 && saved<=Date.now() ? saved : undefined);
      }
      const saved = savedTimes.get(id);
      if (saved) return Math.max(saved,at ?? 0);
    } catch { marksUnavailable = true; }
    return at;
  }

  function clearMarks() {
    for (const {host} of marks.values()) host.remove();
    marks.clear();
    refreshMarks = true;
  }

  function markFor(anchor) {
    const old = marks.get(anchor);
    if (old?.host.parentNode===anchor) return old;
    const host = document.createElement('span');
    const root = host.attachShadow({mode:'closed'});
    const rule = document.createElement('style');
    rule.textContent = ':host{display:inline-flex;flex:none;align-self:center;vertical-align:middle;margin-inline-start:5px}'+
      'span{display:block;width:8px;height:8px;border-radius:50%;box-sizing:border-box;border:1.5px solid #929298}'+
      '.fresh{background:#10a37f;border-color:#10a37f}.changed{background:#d97706;border-color:#d97706}';
    const dot = document.createElement('span');
    dot.setAttribute('role','img');
    root.append(rule,dot);
    anchor.append(host);
    const item = {host,dot};
    marks.set(anchor,item);
    return item;
  }

  function showReceipts() {
    if (!config?.enabled || (!markOwner() && !visitReceipts.size)) return clearMarks();
    if (Date.now()>=nextMarksRead) {
      savedTimes.clear();
      nextMarksRead = Date.now()+30000;
    } else if (!refreshMarks) return;
    refreshMarks = false;
    const kept = new Set(), times = new Map();
    const panel = historySidebar();
    if (!panel) {
      if (marks.size) clearMarks();
      return;
    }
    // Never rely on position or a previously recycled sidebar node.
    for (const {id,anchor,date} of sidebarRows(panel,true)) {
      if (!times.has(id)) times.set(id,receiptTime(id));
      const at = times.get(id);
      if (!at) continue;
      kept.add(anchor);
      const {dot} = markFor(anchor);
      const changed = date && Date.parse(date)>at;
      const fresh = !changed && chat()?.id===id && liveConfirmed(id);
      const label = changed ? 'Chat updated after the last receipt' :
        fresh ? 'Visible branch confirmed' : 'Earlier receipt, current branch unverified';
      dot.className = changed ? 'changed' : fresh ? 'fresh' : '';
      dot.title = 'ContextShare · '+label+' · '+new Date(at).toLocaleString();
      dot.setAttribute('aria-label',dot.title);
    }
    for (const [anchor,{host}] of marks) {
      if (kept.has(anchor)) continue;
      host.remove();
      marks.delete(anchor);
    }
  }
