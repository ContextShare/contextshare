  function readConfiguration() {
    try { return GM_getValue(storage,null); } catch { return undefined; }
  }

  function matchesConfiguration(saved,expected) {
    return expected ? !!saved && saved.token===expected.token && saved.enabled===expected.enabled &&
      saved.revision===expected.revision && saved.bindingId===expected.bindingId && saved.expiresAt===expected.expiresAt : saved===null;
  }

  // A failed write may leave the old enabled value in storage. A listener,
  // stale menu command or restored page must not re-enable this document.
  function blockConfiguration(changed=false) {
    storageBlocked = true;
    rememberCancellation();
    reset();
    if (changed) status = 'Binding canceled because another tab changed the connection. Sync stopped in this tab. Check your settings before using Bind again.';
    notifyInterruption(status);
    return false;
  }

  function save(value) {
    let saved;
    try {
      if (value) {
        value = {...value,revision:crypto.randomUUID()};
        GM_setValue(storage,value);
      } else GM_deleteValue(storage);
      // Require the explicit missing-key default, not a failed empty read.
      saved = GM_getValue(storage,null);
    } catch { return blockConfiguration(); }
    if (!matchesConfiguration(saved,value)) return blockConfiguration();
    storageBlocked = false;
    reset(value);
    return true;
  }

  // A restored page can miss a cross-tab event. Never send on an old
  // credential or let a late 401 restore a disconnected or replaced token.
  function sameConfiguration({initial=false,stopping=false}={}) {
    if (storageBlocked) return false;
    const value = readConfiguration();
    if (value===undefined) return blockConfiguration();
    if (!initial && matchesConfiguration(value,config)) return true;
    if (!initial && pairing) {
      pairing.cancelled = true;
      cancelPairing?.();
      return blockConfiguration(true);
    }
    // A binding ID belongs to exactly one credential. A damaged record must
    // never inherit another token's receipt marks.
    if (config?.bindingId && value?.bindingId===config.bindingId && value.token!==config.token) {
      return blockConfiguration();
    }
    // Do not replace a newer credential or silently start using it on Disable.
    if (stopping && value) return blockConfiguration();
    reset(value);
    return false;
  }

  let pairing, pairingStatus, cancelPairing;
  function setPairingStatus(message,cancelFn) {
    pairingStatus = message;
    cancelPairing = cancelFn;
    updateControls(true);
  }

  function enableSync() {
    if (storageBlocked || !config) return bindBrowser();
    if (!config.enabled && sameConfiguration()) save({...config,enabled:true});
  }

  function disableSync() {
    if (config?.enabled && sameConfiguration({stopping:true})) save({...config,enabled:false});
  }

  async function bindBrowser() {
    if (pairing || config || !onChatSurface()) return;
    const before = readConfiguration();
    if (before===undefined) return blockConfiguration();
    if (before && !storageBlocked) return blockConfiguration(true);
    if (!window.confirm('Bind this browser and sync visible user and assistant messages from signed-in ChatGPT conversations to pcp.trance-0.com? '+
      'This includes earlier turns, the title, project, chat link, visible branch and available model, time, usage and tool activity. '+
      'Chats already open in this or other tabs may sync. Full sidebar history requires the separate “Sync all sidebar history (oldest first)” command. '+
      'Administrators can read imports. Redaction can miss secrets. Tampermonkey stores the connection. Disable or unbind at any time.')) return;
    const confirmed = readConfiguration();
    if (!matchesConfiguration(confirmed,before)) return blockConfiguration(confirmed!==undefined);
    const op = pairing = {path:location.pathname};
    setPairingStatus('Waiting for approval in Connections…');
    try {
      const result = await pairBrowser();
      if (!result) return;
      if (!tokenFormat.test(result.token) || !uuid.test(result.bindingId)) {
        return setPairingStatus('The connection could not be verified. Try Bind again.');
      }
      const after = readConfiguration();
      if (op.cancelled || !matchesConfiguration(after,before)) {
        if (!op.cancelled) blockConfiguration(after!==undefined);
        // Only revoke the new orphan. A tab may already own the saved connection.
        if (after?.token!==result.token) await unpairBrowser(result);
        return;
      }
      if (suspended || !signedIn() || temporary() || location.pathname!==op.path) {
        setPairingStatus('Binding stopped because the ChatGPT page changed. Choose Bind to retry.');
        await unpairBrowser(result);
        return;
      }
      pairingStatus = undefined;
      const {token,bindingId,expiresAt} = result;
      if (!save({token,bindingId,expiresAt,enabled:true}) && readConfiguration()?.token!==token) {
        await unpairBrowser(result);
      }
    } catch {
      if (!storageBlocked && !op.cancelled) setPairingStatus('Binding failed. Check Connections and try Bind again.');
    } finally {
      pairing = cancelPairing = undefined;
      updateControls();
    }
  }

  function cancelBinding() {
    if (!pairing || !cancelPairing) return;
    pairing.cancelled = true;
    cancelPairing();
    setPairingStatus('Binding canceled.');
  }

  async function unbindBrowser() {
    if (!config || pairing || !window.confirm('Stop syncing, remove this browser’s connection and revoke it in ContextShare? Imported conversations will remain private in ContextShare.')) return;
    if (!sameConfiguration({stopping:true})) return;
    const previous = config;
    // Disconnect this browser immediately even while revocation is offline.
    if (!save()) return;
    let revoked = false;
    try { revoked = await unpairBrowser(previous); } catch { /* Local removal still succeeded. */ }
    if (!revoked && !config && !storageBlocked) {
      setPairingStatus('Disconnected here. Open Connections to revoke the old connection on the server.');
    }
  }

  let menuGeneration = 0;
  function updateMenu() {
    const generation = ++menuGeneration;
    pairingStatus = undefined;
    for (const id of menus.splice(0)) GM_unregisterMenuCommand(id);
    function menu(label,action) {
      menus.push(GM_registerMenuCommand('ContextShare · '+label,()=>{
        if (generation!==menuGeneration) return;
        const result = action();
        updateControls();
        return result;
      }));
    }
    if (config?.enabled) menu('Disable',disableSync);
    else menu('Enable',enableSync);
    if (config) menu('Unbind',unbindBrowser);
    else menu('Bind',bindBrowser);
  }
