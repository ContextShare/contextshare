  // Pair exactly like a local client. Only a digest is registered, and only
  // an isolated Tampermonkey request can claim the approved credential.
  const webPluginOrigin = 'https://pcp.trance-0.com';
  const webProvider = 'chatgpt';
  const webHex = buffer => Array.from(new Uint8Array(buffer),n=>n.toString(16).padStart(2,'0')).join('');

  function browserRequest(operation,body,token,run) {
    const url = webPluginOrigin+'/api/v1/web-plugins/'+operation;
    return new Promise(resolve=>{
      let done, handle;
      function finish(response) {
        if (done) return;
        done = true;
        clearTimeout(timeoutId);
        if (run) run.abort = undefined;
        resolve(response && (!response.finalUrl || response.finalUrl===url) ? response : undefined);
      }
      function cancel() {
        finish();
        try { handle?.abort(); } catch { /* Already closed. */ }
      }
      const timeoutId = setTimeout(cancel,16000);
      if (run) run.abort = cancel;
      try {
        handle = GM_xmlhttpRequest({
          method:'POST', url, anonymous:true, redirect:'error', nocache:true,
          headers:{'Content-Type':'application/json',...(token && {Authorization:'Bearer '+token})},
          data:JSON.stringify({provider:webProvider,...body}), responseType:'json', timeout:15000,
          onload:finish, onerror:()=>finish(), ontimeout:()=>finish(), onabort:()=>finish(),
        });
      } catch { finish(); }
    });
  }

  async function unpairBrowser(connection) {
    if (!tokenFormat.test(connection?.token)) return false;
    const result = await browserRequest('disconnect',{},connection.token);
    if (result?.status===401 && result.response?.code==='IMPORT_TOKEN_REJECTED') return true;
    return result?.status===200 && result.response?.revoked===true && result.response.ok===true &&
      (!connection.bindingId || connection.bindingId===result.response.id);
  }

  // The owner switches tabs to approve. Wait for the visible chat before
  // claiming access or checking its profile, including an in-flight approval.
  async function waitForChat(run,deadline) {
    if (document.hidden && !run.cancelled && Date.now()<deadline) {
      await new Promise(resolve=>{
        function finish() {
          clearTimeout(timer);
          document.removeEventListener('visibilitychange',visible);
          run.abort = undefined;
          resolve();
        }
        function visible() { if (!document.hidden) finish(); }
        const timer = setTimeout(finish,deadline-Date.now());
        document.addEventListener('visibilitychange',visible);
        run.abort = finish;
      });
    }
    return !run.cancelled && !document.hidden && Date.now()<deadline;
  }

  async function pairBrowser() {
    const run = {};
    const cancel = ()=>{ run.cancelled = true; run.abort?.(); };
    const waiting = message=>setPairingStatus(message,cancel);
    const stop = message=>{ if (!run.cancelled) setPairingStatus(message); };
    window.addEventListener('pagehide',cancel);
    let token,claiming = false;
    try {
      waiting('Starting a secure connection…');
      if (!crypto.subtle) return stop('Secure storage is unavailable. Open ChatGPT over HTTPS and try Bind again.');
      token = 'pcp_cgpt_'+webHex(crypto.getRandomValues(new Uint8Array(32)));
      const credential_hash = webHex(await crypto.subtle.digest('SHA-256',bytes.encode(token)));
      if (run.cancelled) return;
      const started = Date.now();
      const result = await browserRequest('pair',{credential_hash},undefined,run);
      if (run.cancelled) return;
      const info = result?.response;
      const path = '/settings/web-plugins?pair_id='+info?.pair_id;
      if (result?.status!==201 || typeof info?.pair_id!=='string' || !uuid.test(info.pair_id) ||
        !/^[a-f0-9]{64}$/.test(info.device_code) || !/^[A-F0-9]{4}(?:-[A-F0-9]{4}){2}$/.test(info.user_code) ||
        info.verification_uri!==path || !Number.isInteger(info.expires_in) || info.expires_in<1 ||
        info.expires_in>600 || info.interval!==5) {
        return stop('Could not start a secure connection. Check ContextShare and try Bind again.');
      }
      const deadline = started+info.expires_in*1000;
      const poll = {pair_id:info.pair_id,device_code:info.device_code};
      // Keep the code visible in this tab. No token, approval code or poll
      // secret is present in the destination URL, DOM attributes or history.
      waiting('Enter '+info.user_code+' in the new ContextShare tab within 10 minutes.');
      GM_openInTab(webPluginOrigin+path,{active:false,insert:true,setParent:true});
      let seconds = info.interval;
      while (!run.cancelled && Date.now()<deadline) {
        await new Promise(resolve=>{
          const timer = setTimeout(resolve,Math.min(seconds*1000,deadline-Date.now()));
          run.abort = ()=>{ clearTimeout(timer); resolve(); };
        });
        if (!await waitForChat(run,deadline)) break;
        claiming = true;
        const response = await browserRequest('poll',poll,undefined,run);
        if (run.cancelled) break;
        const data = response?.response;
        if (response?.status===200 && data?.status==='paired' && data.provider===webProvider &&
            uuid.test(data.token_id) && typeof data.expires_at==='string' && Date.parse(data.expires_at)>Date.now()) {
          if (!await waitForChat(run,deadline)) break;
          claiming = false;
          return {token,bindingId:data.token_id,expiresAt:data.expires_at};
        }
        if (response?.status===410) { claiming=false; break; }
        if ((response?.status===202 && data?.status==='pending') ||
            (response?.status===429 && data?.code==='SLOW_DOWN')) {
          claiming = false;
          if (Number.isInteger(data.interval) && data.interval>=5 && data.interval<=60) {
            seconds = data.interval;
            continue;
          }
        }
        if (!response || response.status>=500) {
          seconds = Math.min(60,seconds*2);
          continue;
        }
        return stop('Approval could not be verified. Check Connections and start a new binding.');
      }
      stop('The connection request expired. Choose Bind to start again.');
    } catch {
      stop('Binding could not open ContextShare. Check Tampermonkey access and try again.');
    } finally {
      window.removeEventListener('pagehide',cancel);
      // A canceled or lost claim might already have committed. Revoke only
      // the newly generated credential. Never touch another tab's binding.
      if (claiming) await unpairBrowser({token});
    }
  }
