import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { createId } from './auth';
import { db } from './db';
import { events } from './schema';
import { readOidcConfig, type OidcConfig, type OidcConfigResult } from './oidc-config';
import {
  buildAuthorizationRequest, decideGroups, discover, exchangeCode, randomUrlToken, safeEqual,
  verifyIdToken, type FetchLike,
} from './oidc';
import { sha256Hex } from './web-session';

const field=z.string().trim().min(1).max(300).regex(/^[^\u0000-\u001f\u007f]+$/);
const fields=z.object({
  clientId:field, clientSecret:z.string().min(1).max(2048).regex(/^[^\u0000-\u001f\u007f]+$/),
  requiredGroup:field, adminGroup:field,
}).strict();
const revision=z.number().int().min(0).max(2147483646);
export const providerChange=z.union([
  fields.extend({clientSecret:fields.shape.clientSecret.optional(),revision}).strict(),
  z.object({revision,reset:z.literal(true)}).strict(),
]);
export class ProviderError extends Error {
  constructor(public code:string,public status=409){super(code);}
}
type Stored={revision:number;encrypted_config:string|null};
const forced=()=>process.env.PCP_OIDC_USE_ENV==='1';
function key() {
  const secret=process.env.PCP_INSTANCE_SECRET?.trim();
  if (!secret || secret.length<32 || /^(?:local-compose-secret|replace-with-random)/i.test(secret)) {
    throw new ProviderError('PROVIDER_KEY_UNAVAILABLE',503);
  }
  return createHmac('sha256',secret).update('contextshare:oidc-client:v1').digest();
}
function context(config:OidcConfig) {
  // Secrets cannot be reused after a change of issuer or callback origin.
  return Buffer.from(JSON.stringify([config.issuer,config.redirectUri]));
}
export function sealProvider(config:OidcConfig) {
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key(),iv);
  cipher.setAAD(context(config));
  const {clientId,clientSecret,requiredGroup,adminGroup}=config;
  const data=Buffer.concat([cipher.update(JSON.stringify({clientId,clientSecret,requiredGroup,adminGroup}),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64url');
}
export function openProvider(base:OidcConfig,encrypted:string|null):OidcConfig {
  if (encrypted===null) return base;
  const data=Buffer.from(encrypted,'base64url');
  const decipher=createDecipheriv('aes-256-gcm',key(),data.subarray(0,12));
  decipher.setAAD(context(base));
  decipher.setAuthTag(data.subarray(12,28));
  const plain=Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString('utf8');
  return {...base,...fields.parse(JSON.parse(plain))};
}

async function stored():Promise<Stored> {
  const [row]=await db.execute<Stored>(sql`SELECT revision,encrypted_config FROM oidc_provider_settings WHERE id=1`);
  if (!row) throw new ProviderError('PROVIDER_UNAVAILABLE',503);
  return row;
}

export async function effectiveOidcConfig():Promise<OidcConfigResult> {
  const base=readOidcConfig();
  if (!base.enabled || forced()) return base;
  try {
    const row=await stored();
    return {enabled:true,config:{...openProvider(base.config,row.encrypted_config),providerRevision:row.revision}};
  } catch {
    // Never silently switch back to a different access policy.
    return {enabled:false,problems:['The sign-in configuration is unavailable']};
  }
}

export async function providerForProfile(admin:boolean, browser:string) {
  const base=readOidcConfig();
  if (!base.enabled) return {enabled:false};
  const settings=await stored();
  const config=openProvider(base.config,forced() ? null : settings.encrypted_config);
  if (!admin) return {enabled:true,issuer:config.issuer};
  const [fresh]=await db.execute(sql`SELECT FROM web_sessions WHERE id_hash=${sha256Hex(browser)}
    AND auth_method='oidc' AND expires_at>clock_timestamp()
    AND created_at BETWEEN clock_timestamp()-interval '10 minutes' AND clock_timestamp()`);
  return {enabled:true,issuer:config.issuer,canManage:!!fresh && !forced(),redirectUri:config.redirectUri,clientId:config.clientId,
    requiredGroup:config.requiredGroup,adminGroup:config.adminGroup,revision:settings.revision,
    override:!!settings.encrypted_config,managed:forced()};
}

// Staging has no effect on the active sign-in path. The owner session,
// candidate, nonce and verifier are single-use and bound to the same browser.
export async function beginProviderChange(input:z.infer<typeof providerChange>,browser:string,userId:string,fetchImpl:FetchLike=fetch) {
  const base=readOidcConfig();
  if (forced() || !base.enabled) throw new ProviderError('PROVIDER_MANAGED',403);
  const current=await stored();
  if (current.revision!==input.revision) throw new ProviderError('PROVIDER_CHANGED');
  const prior=openProvider(base.config,current.encrypted_config);
  if (!('reset' in input) && input.clientId!==prior.clientId && !input.clientSecret)
    throw new ProviderError('NEW_CLIENT_SECRET_REQUIRED',400);
  const next='reset' in input ? base.config : {...base.config,clientId:input.clientId,
    clientSecret:input.clientSecret ?? prior.clientSecret,requiredGroup:input.requiredGroup,adminGroup:input.adminGroup};
  const sealed='reset' in input ? null : sealProvider(next);
  const discovery=await discover(next,fetchImpl);
  const request=buildAuthorizationRequest(next,discovery);
  const cookie='trial_'+randomUrlToken();
  const hash=sha256Hex(browser);
  await db.transaction(async tx=>{
    const [allowed]=await tx.execute(sql`SELECT FROM web_sessions w JOIN users u ON u.id=w.user_id
      WHERE w.id_hash=${hash} AND u.id=${userId} AND u.is_admin AND w.auth_method='oidc'
        AND w.expires_at>clock_timestamp() AND w.created_at BETWEEN clock_timestamp()-interval '10 minutes' AND clock_timestamp()
        AND u.oidc_issuer=${next.issuer} FOR SHARE OF w,u`);
    if (!allowed) throw new ProviderError('FRESH_SIGN_IN_REQUIRED',403);
    await tx.execute(sql`DELETE FROM oidc_provider_trials WHERE browser_hash=${hash} OR expires_at<=now()`);
    await tx.execute(sql`INSERT INTO oidc_provider_trials
      (cookie_hash,browser_hash,revision,state,nonce,verifier,encrypted_config,expires_at)
      VALUES (${sha256Hex(cookie)},${hash},${input.revision},${request.state},${request.nonce},
        ${request.codeVerifier},${sealed},now()+interval '10 minutes')`);
  });
  return {url:request.url,cookie};
}

export async function finishProviderChange(cookie:string,browser:string,params:URLSearchParams,fetchImpl:FetchLike=fetch) {
  const base=readOidcConfig();
  if (!base.enabled || forced() || !browser) return false;
  const hash=sha256Hex(browser);
  const [trial]=await db.execute<Stored & {state:string;nonce:string;verifier:string;created_at:Date}>(sql`
    DELETE FROM oidc_provider_trials WHERE cookie_hash=${sha256Hex(cookie)} AND browser_hash=${hash}
      AND expires_at>clock_timestamp() RETURNING state,nonce,verifier,encrypted_config,revision,created_at`);
  const code=params.get('code');
  if (!trial || params.has('error') || !code || !safeEqual(params.get('state')??'',trial.state)) return false;
  const config=openProvider(base.config,trial.encrypted_config);
  const discovery=await discover(config,fetchImpl);
  const token=await exchangeCode(config,discovery,code,trial.verifier,fetchImpl);
  const identity=await verifyIdToken(config,discovery,token,trial.nonce,fetchImpl);
  const decision=decideGroups(config,identity.groups);
  if (!decision.allowed || !decision.isAdmin ||
      (identity.authTime!==undefined && identity.authTime*1000<new Date(trial.created_at).getTime()-60000)) return false;
  return db.transaction(async tx=>{
    const [active]=await tx.execute<Stored>(sql`SELECT revision,encrypted_config FROM oidc_provider_settings WHERE id=1 FOR UPDATE`);
    if (!active || active.revision!==trial.revision) return false;
    const [owner]=await tx.execute<{id:string}>(sql`SELECT u.id FROM web_sessions w JOIN users u ON u.id=w.user_id
      WHERE w.id_hash=${hash} AND w.auth_method='oidc' AND w.expires_at>clock_timestamp()
      AND u.is_admin AND u.oidc_issuer=${config.issuer} AND u.oidc_sub=${identity.sub} FOR SHARE OF w,u`);
    if (!owner) return false;
    await tx.execute(sql`UPDATE users SET groups_json=${JSON.stringify(identity.groups.slice(0,200))}::jsonb
      WHERE id=${owner.id}`);
    const prior=openProvider(base.config,active.encrypted_config);
    const changeGroups=prior.adminGroup!==config.adminGroup || prior.requiredGroup!==config.requiredGroup;
    await tx.execute(sql`UPDATE oidc_provider_settings SET revision=revision+1,
      encrypted_config=${trial.encrypted_config},required_group=${trial.encrypted_config===null ? null : config.requiredGroup},
      updated_at=now() WHERE id=1`);
    await tx.execute(sql`DELETE FROM oidc_login_states`);
    if (changeGroups) {
      // Old group snapshots must not authorize a newly configured policy.
      await tx.execute(sql`UPDATE users SET is_admin=false WHERE id<>${owner.id} AND is_admin`);
      await tx.execute(sql`DELETE FROM web_sessions WHERE id_hash<>${hash}`);
    }
    if (changeGroups || prior.clientId!==config.clientId) {
      await tx.execute(sql`DELETE FROM user_recovery_tokens`);
    }
    await tx.insert(events).values({id:createId('evt'),actor:'human:'+owner.id,action:'oidc.provider_updated',
      detailsJson:{revision:trial.revision+1,reset:trial.encrypted_config===null,groups_changed:changeGroups}});
    return true;
  });
}
