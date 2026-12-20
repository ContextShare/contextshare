import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { deviceLogin } from './lib/device-login.mjs';

test('standalone OAuth login retries offline and slow polling without invoking Codex or exposing the credential', async () => {
  const root = await mkdtemp(join(tmpdir(),'pcp-device-login-'));
  try {
    const file = join(root,'helper.json'), announcements = [], delays = [], token = 'pcpi_' + 'a'.repeat(64);
    let polls = 0, time = 0;
    const request = async (url, init) => {
      const fields = new URLSearchParams(init.body);
      assert.equal(fields.get('client_id'),'pcp-sync');
      assert.equal(init.redirect,'error');
      if (url.endsWith('/device_authorization')) return Response.json({device_code:'pbr_test.'+'b'.repeat(64),user_code:'AAAA-BBBB-CCCC',verification_uri_complete:'https://pcp.test/settings/plugin-bind#code=AAAA-BBBB-CCCC',expires_in:600,interval:5});
      assert.equal(fields.get('grant_type'),'urn:ietf:params:oauth:grant-type:device_code');
      polls++;
      if (polls === 1) throw Error('offline');
      if (polls === 2) return Response.json({error:'authorization_pending'},{status:400});
      if (polls === 3) return Response.json({error:'slow_down'},{status:400});
      return Response.json({access_token:token,scope:'upload',token_type:'Bearer'});
    };
    await deviceLogin('https://pcp.test',file,{request,announce:x=>announcements.push(x),openBrowser:false,now:()=>time,wait:async ms=>{time+=ms;delays.push(ms);}});
    assert.equal(JSON.parse(await readFile(file,'utf8')).token,token);
    const saved = await stat(file);
    assert.ok(saved.isFile());
    // Windows stat exposes read-only attributes, not NTFS permission bits.
    if (process.platform !== 'win32') assert.equal(saved.mode & 0o777,0o600);
    assert.equal(announcements.join('\n').includes(token),false);
    assert.deepEqual(delays,[5000,10000,5000,10000]);
  } finally { await rm(root,{recursive:true,force:true}); }
});
