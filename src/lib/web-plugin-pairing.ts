import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { generateToken } from './auth';
import { ImportFailure, importResponse, uuid } from './chatgpt-import-http';
import { withImportOwner } from './chatgpt-import-tokens';
import { db } from './db';
import { activeAccount } from './oidc-access';
import { bindCodeHash, BIND_TTL_MS } from './plugin-bind';
import { pluginBody, providerSchema, webPluginRoute, webPlugins } from './web-plugins';
import { z } from 'zod';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const start = providerSchema.extend({credential_hash:digest});
const pair = providerSchema.extend({pair_id:uuid});
const confirm = pair.extend({user_code:z.string().trim().toUpperCase().regex(/^[A-F0-9]{4}(?:-[A-F0-9]{4}){2}$/)});
const poll = pair.extend({device_code:digest});
const missing = () => new ImportFailure(404,'PAIR_NOT_FOUND','Start a new pairing in the requesting browser.');
const expired = () => new ImportFailure(410,'PAIR_EXPIRED','The pairing expired. Start again in the requesting browser.');

export const startWebPairing = webPluginRoute(async request => {
  const {provider,credential_hash} = await pluginBody(request,start);
  const pair_id = randomUUID(), device_code = generateToken();
  const user_code = randomBytes(6).toString('hex').toUpperCase().match(/.{4}/g)!.join('-');
  const expires_in = BIND_TTL_MS / 1000;
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('web-plugin-pairing-limit'))`);
    await tx.execute(sql`DELETE FROM web_plugin_pairings WHERE expires_at<=clock_timestamp()`);
    const [full] = await tx.execute(sql`SELECT 1 FROM web_plugin_pairings LIMIT 1 OFFSET 999`);
    if (full) throw new ImportFailure(429,'PAIR_LIMIT','Too many browsers are waiting. Try again later.');
    const [created] = await tx.execute(sql`INSERT INTO web_plugin_pairings
      (pair_id,provider,credential_hash,device_hash,code_hash,expires_at)
      VALUES (${pair_id}::uuid,${provider},${credential_hash},${bindCodeHash(device_code)},
        ${bindCodeHash(pair_id+':'+user_code)},clock_timestamp()+${expires_in}::int*interval '1 second')
      ON CONFLICT DO NOTHING RETURNING pair_id`);
    if (!created) throw new ImportFailure(409,'PAIR_EXISTS','Start a new pairing with a fresh browser credential.');
  });
  return importResponse({pair_id,device_code,user_code,expires_in,interval:5,
    verification_uri:'/settings/web-plugins?pair_id='+pair_id},201);
});

// A person must sign in and type the code from the initiating browser. The
// verification link alone cannot choose a user or grant access to an uploader.
export const confirmWebPairing = webPluginRoute(request => withImportOwner(request,
  ()=>pluginBody(request,confirm),async (tx,owner,{provider,pair_id,user_code},sessionHash)=>{
    const [row] = await tx.execute<{matches:boolean; expired:boolean; approved:boolean; failed_attempts:number}>(sql`
      SELECT code_hash=${bindCodeHash(pair_id+':'+user_code)} AS matches,expires_at<=clock_timestamp() AS expired,
        approved_at IS NOT NULL AS approved,failed_attempts
      FROM web_plugin_pairings WHERE pair_id=${pair_id}::uuid AND provider=${provider} FOR UPDATE`);
    if (!row) throw missing();
    if (row.expired) throw expired();
    if (row.approved) throw new ImportFailure(409,'ALREADY_CONFIRMED','This request was already confirmed.');
    if (!row.matches) {
      if (row.failed_attempts>=4) {
        await tx.execute(sql`DELETE FROM web_plugin_pairings WHERE pair_id=${pair_id}::uuid`);
        return new ImportFailure(429,'ATTEMPTS_EXCEEDED','Too many wrong codes. Start pairing again.');
      }
      await tx.execute(sql`UPDATE web_plugin_pairings SET failed_attempts=failed_attempts+1 WHERE pair_id=${pair_id}::uuid`);
      return new ImportFailure(400,'INVALID_CODE','Enter the code shown in the requesting browser.');
    }
    const [approved] = await tx.execute(sql`UPDATE web_plugin_pairings
      SET owner_id=${owner},approved_session_hash=${sessionHash},approved_at=clock_timestamp()
      WHERE pair_id=${pair_id}::uuid AND expires_at>clock_timestamp() RETURNING pair_id`);
    if (!approved) throw expired();
    return {ok:true,provider};
  }));

type Pending = {
  owner_id: string | null;
  approved_session_hash: string | null;
  credential_hash: string;
  expired: boolean;
  early: boolean;
  poll_interval: number;
};

export const pollWebPairing = webPluginRoute(async request => {
  const {provider,pair_id,device_code} = await pluginBody(request,poll);
  return db.transaction(async tx => {
    const [row] = await tx.execute<Pending>(sql`SELECT owner_id,approved_session_hash,credential_hash,
      expires_at<=clock_timestamp() AS expired,COALESCE(next_poll_at>clock_timestamp(),false) AS early,poll_interval
      FROM web_plugin_pairings WHERE pair_id=${pair_id}::uuid AND provider=${provider}
        AND device_hash=${bindCodeHash(device_code)} FOR UPDATE`);
    if (!row) throw missing();
    if (row.expired) throw expired();
    if (row.early || !row.owner_id || !row.approved_session_hash) {
      const interval = Math.min(60,row.poll_interval+(row.early ? 5 : 0));
      await tx.execute(sql`UPDATE web_plugin_pairings SET poll_interval=${interval},
        next_poll_at=clock_timestamp()+${interval}::int*interval '1 second' WHERE pair_id=${pair_id}::uuid`);
      return row.early ? importResponse({code:'SLOW_DOWN',interval},429) :
        importResponse({status:'pending',interval},202);
    }
    // Honor sign-out and group changes after approval. Claim and activation
    // commit together. A replay can never issue or transfer a second token.
    const account = await activeAccount(tx,row.owner_id,row.approved_session_hash,'share');
    if (!account?.allowed || !account.oidc) {
      await tx.execute(sql`DELETE FROM web_plugin_pairings WHERE pair_id=${pair_id}::uuid`);
      return importResponse({code:'ACCESS_DENIED',error:'Recheck your account and start pairing again.'},403);
    }
    const [claimed] = await tx.execute(sql`DELETE FROM web_plugin_pairings
      WHERE pair_id=${pair_id}::uuid AND expires_at>clock_timestamp() RETURNING pair_id`);
    if (!claimed) throw expired();
    const token = await webPlugins[provider].activate(tx,row.owner_id,row.credential_hash);
    return importResponse({status:'paired',provider,token_id:token.id,expires_at:token.expires_at});
  });
});
