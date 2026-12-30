import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';

// Each simulated provider owns a fresh signing key. The suites control the token exchange and claims.
export async function oidcIssuer(issuer: string, kid: string, { authorize = '/authorize', keys = '/jwks' } = {}) {
  const pair = await generateKeyPair('RS256');
  const header = { alg: 'RS256', kid };
  const jwks = { keys: [{ ...await exportJWK(pair.publicKey), ...header }] };
  const discovery = { issuer, authorization_endpoint: issuer + authorize, token_endpoint: issuer + '/token', jwks_uri: issuer + keys };
  const sign = (subject: string, audience: string, expiresIn: string, claims: JWTPayload) =>
    new SignJWT(claims).setProtectedHeader(header).setSubject(subject).setIssuer(issuer)
      .setAudience(audience).setIssuedAt().setExpirationTime(expiresIn).sign(pair.privateKey);
  return { discovery, jwks, sign };
}
