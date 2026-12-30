import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { generateToken } from '@/lib/auth';
import { instanceTokenHash } from '@/lib/plugin-auth';
import { beginEnrollment, BIND_TTL_MS } from '@/lib/plugin-bind';
import { deviceForm, oauthError, sealCredential } from '@/lib/device-authorization';

export async function POST(request:NextRequest) {
  const body=await deviceForm(request);
  if(!body || body.client_id!=='pcp-sync')return oauthError('invalid_client');
  if(body.scope && body.scope!=='upload')return oauthError('invalid_scope');
  if(body.label && body.label.length>80)return oauthError('invalid_request');
  const code=randomBytes(6).toString('hex').toUpperCase().match(/.{4}/g)!.join('-');
  const token='pcpi_'+generateToken();
  let encrypted:string;try{encrypted=sealCredential(token);}catch{return oauthError('temporarily_unavailable',503);}
  const accepted = await beginEnrollment(request, {
    credentialHash: instanceTokenHash(token), deviceId: 'device-'+randomBytes(8).toString('hex'),
    label: body.label || 'Standalone sync client', pluginVersion: '0.0.0', platform: 'unknown',
    clientType: 'helper', oauthClientId: body.client_id, pendingCredential: encrypted,
  }, code);
  if(!accepted)return oauthError('temporarily_unavailable',429);
  return NextResponse.json({device_code: accepted.id+'.'+accepted.pollCode, user_code: code, verification_uri: accepted.verification,
    verification_uri_complete: accepted.complete, expires_in: BIND_TTL_MS / 1000, interval: 5}, {headers:{'Cache-Control':'no-store'}});
}
