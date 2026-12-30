import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { temporaryDirectory } from './adapter-fixture.mjs';
import { createHash } from 'node:crypto';
import { checkInWithRotation } from './lib/rotation.mjs';

test('rotation recovers a lost response, persists the new secret and rejects stale writers', async t => {
  const root=await temporaryDirectory(t, 'pcp-rotation-');
  const file=join(root,'instance.json'),old='pcpi_'+'a'.repeat(64);
  const cfg={baseUrl:'https://pcp.test',token:old,configFile:file};
  await writeFile(file,JSON.stringify({baseUrl:cfg.baseUrl,token:old}),{mode:0o600});
  let hash=createHash('sha256').update(old).digest('hex'),rotations=0;
  const request=async(url,init)=>{
    if(createHash('sha256').update(init.headers.authorization?.slice(7)||init.headers.Authorization?.slice(7)).digest('hex')!==hash)return Response.json({}, {status:401});
    if(url.endsWith('/rotate')) {hash=JSON.parse(init.body).credential_hash;rotations++;throw Error('lost rotation response');}
    return Response.json({instance_id:'pin_test',client_type:'plugin',credential_expires_at:new Date(Date.now()+(rotations?30:1)*86400000).toISOString()});
  };
  await assert.rejects(()=>checkInWithRotation(cfg,{},request),/lost/);
  assert.equal(JSON.parse(await readFile(file)).token,old);
  await checkInWithRotation(cfg,{},request);
  assert.notEqual(cfg.token,old);assert.equal(rotations,1);
  const stale={...cfg,token:old};await checkInWithRotation(stale,{},request);assert.equal(stale.token,cfg.token);
});
