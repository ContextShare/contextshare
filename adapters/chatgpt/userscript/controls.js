  let syncControls;
  const onChatSurface = ()=>!suspended && !document.hidden && !temporary() &&
    (chat() || draft()) && signedIn();

  function createControls() {
    const host = document.createElement('span');
    const root = host.attachShadow({mode:'closed'});
    const make = (tag,parent,text)=>{
      const el = document.createElement(tag);
      if (text) el.textContent = text;
      parent.append(el);
      return el;
    };
    const css = make('style',root);
    css.textContent = `
      :host{all:initial;display:inline-flex;align-items:center;flex:none;position:relative;z-index:50;
        font:14px/1.45 ui-sans-serif,system-ui,sans-serif;color:var(--text-primary,CanvasText);
        --paper:var(--bg-primary,Canvas);--line:color-mix(in srgb,currentColor 13%,transparent);
        --muted:color-mix(in srgb,currentColor 72%,transparent);color-scheme:light dark}
      :host([data-floating]){position:fixed;top:58px;inset-inline-end:12px}
      *{box-sizing:border-box}[hidden]{display:none!important}
      button{display:flex;align-items:center;gap:9px;min-height:36px;width:100%;padding:7px 10px;
        font:inherit;text-align:start;color:inherit;cursor:pointer;border:0;border-radius:10px;background:none}
      button:enabled:hover{background:color-mix(in srgb,currentColor 7%,transparent)}
      button:focus-visible{outline:2px solid currentColor;outline-offset:1px}button:disabled{opacity:.46;cursor:default}
      #trigger{border-radius:30px;width:auto;border:1px solid var(--line);background:var(--paper);font-weight:500;
        font-size:13px;padding:7px 12px;gap:7px}#trigger:hover,#trigger[aria-expanded=true]{background:color-mix(in srgb,currentColor 8%,var(--paper))}
      #trigger::before{content:'';width:8px;height:8px;border-radius:50%;background:#96969a}
      #trigger[data-state=done]::before{background:#10a37f}
      #trigger[data-state=busy]::before{background:#3986ed}
      #trigger[data-state=attention]::before{background:#d97706}
      section{position:fixed;inset-inline-end:12px;top:56px;width:min(314px,calc(100vw - 24px));max-height:calc(100dvh - 68px);
        overflow:auto;overscroll-behavior:contain;background:var(--paper);border:1px solid var(--line);
        border-radius:17px;box-shadow:0 8px 32px #0002,0 1px 5px #0001;padding:7px}
      :host([data-floating]) section{top:104px;max-height:calc(100dvh - 116px)}
      p{margin:0;padding:9px 10px;font-size:13px;color:var(--muted);overflow-wrap:anywhere;white-space:pre-line}
      p[role=status]{color:inherit;border-bottom:1px solid var(--line);padding-bottom:12px;margin-bottom:4px}
      #history{border-block:1px solid var(--line);padding-block:4px;margin-block:4px}
      #heading{display:flex;align-items:center;justify-content:space-between;padding-inline-start:10px;font-weight:600}
      #heading button{justify-content:center;width:36px;font-size:19px}#footer{font-size:12px;color:var(--muted)}
      @media (pointer:coarse),(max-width:640px){button{min-height:44px;min-width:44px}#trigger{justify-content:center}
        :host([data-floating]) section{top:108px;max-height:calc(100dvh - 120px)}}
    `;
    function action(parent,label,run,text=label) {
      const button = make('button',parent,text);
      button.type = 'button';
      button.setAttribute('aria-label',label);
      button.addEventListener('click',event=>{
        if (!event.isTrusted || !host.isConnected || !onChatSurface() || button.disabled || button.hidden) return;
        event.stopPropagation();
        if (!storageBlocked && !sameConfiguration()) return updateControls();
        const result = run();
        updateControls();
        return result;
      });
      return button;
    }
    function toggle(open,restore=false) {
      panel.hidden = !open;
      trigger.setAttribute('aria-expanded',String(open));
      if (restore) trigger.focus();
    }
    const trigger = action(root,'ContextShare sync',()=>toggle(panel.hidden),'Sync');
    trigger.id = 'trigger';
    trigger.setAttribute('aria-controls','panel');
    const panel = make('section',root);
    panel.id = 'panel';
    panel.setAttribute('aria-label','ContextShare sync');
    const heading = make('div',panel,'ContextShare');
    heading.id = 'heading';
    action(heading,'Close sync controls',()=>toggle(false,true),'×');
    const detail = make('p',panel);
    detail.setAttribute('role','status');
    detail.setAttribute('aria-live','polite');
    const note = make('p',panel);
    const stopPair = action(panel,'Cancel pairing',cancelBinding);
    const bind = action(panel,'Bind',bindBrowser,'Bind this browser');
    const enable = action(panel,'Enable',enableSync,'Enable sync');
    const sync = action(panel,'Sync this chat now',syncCurrent,'Sync this chat');
    const recovery = action(panel,'Recover history queue',recoverTab);
    const retry = action(panel,'Retry paused history sync',retryHistory,'Retry paused history sync');
    const cancel = action(panel,'Cancel history sync',cancelHistory);
    const history = make('div',panel);
    history.id = 'history';
    action(history,'Sync all sidebar history (oldest first)',()=>startBatch(true),'Sync all sidebar history');
    action(history,'Sync visible history (oldest first)',()=>startBatch(false),'Sync visible history');
    make('p',history,'Oldest first. You’ll confirm before any chats open.');
    const footer = make('div',panel);
    footer.id = 'footer';
    action(footer,'Open Connections',()=>GM_openInTab(settings,{active:true}));
    root.addEventListener('keydown',event=>{
      if (event.key==='Escape' && !panel.hidden) {
        event.stopPropagation();
        toggle(false,true);
      }
    });
    toggle(false);
    const setText = (node,value)=>{if (node.textContent!==value) node.textContent = value;};
    function refresh(reveal) {
      const active = config?.enabled, id = chat()?.id;
      const busy = !!(batch || scan || handoff);
      const attention = !!(pausedPath || stopped || tabError || storageBlocked || retryAt || pairingStatus);
      const confirmed = liveConfirmed(id);
      trigger.setAttribute('data-state',attention?'attention':busy || request?'busy':confirmed?'done':'idle');
      setText(trigger,pausedPath || tabError ? 'Paused' : batch ? (batch.total-batch.paths.length+1)+' / '+batch.total :
        scan ? 'Scanning' : request ? 'Syncing' : confirmed ? 'Confirmed' : 'Sync');
      trigger.title = pairingStatus ? 'ContextShare · Browser binding' : 'ContextShare · '+status;
      if (reveal) toggle(true);
      if (panel.hidden) return;
      setText(detail,pairingStatus || statusMessage());
      note.hidden = !active;
      if (active) setText(note,marksUnavailable ? 'Some receipt marks could not be saved on this browser.' :
        'Green confirms the visible branch. A ring marks an earlier receipt. Amber means the chat changed since then.'+
        (!config.bindingId ? ' Bind again for marks across visits.' : ''));
      stopPair.hidden = !cancelPairing;
      bind.hidden = !!(config || pairing);
      enable.hidden = !config || !!active;
      sync.hidden = !active || !!tabError || busy;
      sync.disabled = !id;
      setText(sync,stopped || retryAt ? 'Retry this chat' : 'Sync this chat');
      recovery.hidden = !active || !tabError || !!handoff;
      retry.hidden = !active || !pausedPath;
      cancel.hidden = !active || !busy;
      history.hidden = !active || busy || !!tabError;
    }
    return {host,refresh,close:()=>toggle(false)};
  }

  function updateControls(reveal=false) {
    if (!onChatSurface()) {
      syncControls?.host.remove();
      syncControls = undefined;
      clearMarks();
      if (!suspended && !document.hidden && !signedIn()) {
        clearReport();
        liveReceipt = undefined;
        visitReceipts.clear();
      }
      return;
    }
    const mount = !syncControls;
    syncControls ??= createControls();
    const {host,refresh} = syncControls;
    const header = document.querySelector('#page-header,header[data-chat-header]');
    const inline = rendered(header) && !header.closest(timeline+',form,nav,[role="dialog"]');
    const parent = inline ? header : document.body;
    if (host.parentNode!==parent) {
      host.toggleAttribute('data-floating',!inline);
      parent.append(host);
    }
    refresh(reveal || (mount && !!pairingStatus));
    showReceipts();
  }

  document.addEventListener('pointerdown',event=>{
    if (syncControls && !event.composedPath().includes(syncControls.host)) syncControls.close();
  },true);
