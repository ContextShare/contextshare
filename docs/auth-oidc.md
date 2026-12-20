# Human sign-in and identity claims

Sign in at `/login` with your organization's OpenID Connect (OIDC) provider.
ContextShare uses Casdoor for the examples below. A signed-in member can
set up [personal recovery](#personal-recovery) in advance of an outage.
Session recording tokens, agent credentials and manager tokens cannot sign
a person in.

## Environment variables

The deployment must supply all six provider values, including when an
administrator has saved an override in Profile. Missing or invalid values
disable provider sign-in and personal recovery. Configuration details on
public pages depend on [debug mode](security.md#diagnostics).

| Variable | Purpose |
|---|---|
| `PCP_OIDC_ISSUER` | Pinned HTTPS issuer. Discovery at `<issuer>/.well-known/openid-configuration` must return the same issuer. |
| `PCP_OIDC_REDIRECT_URI` | Pinned HTTPS callback, such as `https://context.example.org/auth/callback`. Register this exact URI with the provider. Its origin is used for sign-in and security changes. |
| `PCP_OIDC_CLIENT_ID` | Application client ID and expected ID token audience. |
| `PCP_OIDC_CLIENT_SECRET` | Private credential used for code exchange. |
| `PCP_OIDC_REQUIRED_GROUP` | Group required for every member, including administrators. |
| `PCP_OIDC_ADMIN_GROUP` | Additional group required for administrator access. |

Use the same private, randomly generated `PCP_INSTANCE_SECRET` of at least
32 characters on every replica. It protects encrypted provider settings.
Keep a secure backup separate from the database. The optional
`PCP_OIDC_USE_ENV=1` switch forces the deployment values and disables
Profile edits. The independent `PCP_BREAK_GLASS_ADMIN_LOGIN=1` switch
enables [emergency administrator access](#break-glass-admin-login).

## Casdoor application setup

1. Register the public URL ending in `/auth/callback` on the application.
   HTTP is accepted only for loopback development.
2. Enable authorization code flow with PKCE (S256). Use an asymmetric
   signing certificate such as RS256. Unsigned ID tokens and symmetric
   signatures are rejected.
3. Include a `groups` array of strings in the ID token. For example, a
   member might have `example/app` and an administrator would also have
   `example/admin`. Match the configured group names exactly.

## Login flow

1. Choose **Continue with Casdoor** on `/login`. The same-origin form
   posts the requested browser lifetime to `/auth/login`. A direct
   `GET /auth/login` uses a fixed 12-hour session.
2. ContextShare stores the selected lifetime, state, nonce, PKCE verifier
   and return path in a single-use row for ten minutes. An HttpOnly
   `__Host-pcp_oidc` cookie holds the random value that identifies it.
3. `GET /auth/callback` consumes the row, checks state, exchanges the
   code and verifies the ID token against the provider's signing keys,
   issuer, audience, authorized party where required, validity and nonce.
   ContextShare requests `prompt=login` and rejects stale `auth_time`
   claims. If the provider omits this claim, a fresh challenge depends on
   the provider honoring the login prompt.
4. On success, ContextShare matches the account by issuer and subject,
   refreshes its group snapshot and role, and replaces the previous
   browser session. No provider password or refresh token is stored.

Group membership is checked at OIDC sign-in. An administrator removing
someone at the provider should account for existing browser sessions
and any unused recovery token. Activity renewal does not contact the
provider. If a verified login lacks the required group, ContextShare
rejects it, clears that account's cached groups and administrator role,
and revokes all its browser sessions and recovery token.

## Remembered devices

| Sign-in choice | Expiration |
|---|---|
| Default | 12 hours from sign-in, even with activity |
| **Remember this device** | 12, 24, 48 or 72 hours of inactivity, with reauthentication within 30 days of the original sign-in |
| Personal recovery | One hour, with no extension |

Use **Remember this device** only in a private browser. Its default idle
window is 72 hours. Pointer presses, key presses and scrolling in a
focused, visible tab can renew the session. The browser normally sends
at most one renewal every five minutes. Background polling and passive
page reads leave the deadline unchanged. Reopening the same browser
profile can reuse the remaining time if it retained the cookies.

The account menu shows the remaining time. In **Profile → Security →
Signed-in devices**, check browser labels, expiration times and the
latest date for reauthentication. **Change sign-in duration** starts a
new provider login for this browser. To end another browser's session,
select **Sign out** on its row and confirm. Sign out of the current
browser through the account menu.

## Personal recovery

1. Within ten minutes of an OIDC sign-in, open **Profile → Security →
   Recovery token** and select **Generate token**. Choose a lifetime of
   1, 7, 14 or 30 days. The default is seven days.
2. Move your mouse or finger inside the box, or focus it and press Space
   repeatedly. When the progress bar is full, select **Create token**.
   The browser combines interaction samples with Web Crypto randomness.
   Only a digest goes to the server, which adds independent randomness.
3. Save the token in a password manager. It appears once and disappears
   after 90 seconds. Each account can have one active token. Replacing
   or revoking it requires a recent provider sign-in and immediately
   invalidates the old token.
4. During a provider outage, use a signed-out browser at
   `/login?method=recovery`. Enter the token in **Use a recovery token**.
   A successful sign-in consumes it and opens a one-hour session.
   Generate a new token after your next provider sign-in.

The database and active provider configuration must still be available.
Recovery checks your last verified membership and role locally. A recovery
session cannot change account security, issue another credential, manage
devices or extend its lifetime. Repeated failures can pause attempts for
up to 15 minutes.

## Changing the identity provider

An administrator who signed in through OIDC within the last ten minutes
can open **Profile → Security → Identity provider (OIDC)**. Other OIDC
members can see the issuer. The deployment pins both the issuer and
callback URL.

1. Select **Edit provider**. Set the client ID, required group and
   administrator group. Supply the matching secret when changing client
   IDs. For the same client, leave the secret blank to keep it or enter
   a replacement. The saved secret is never displayed.
2. Select **Verify and save** and sign in as the same administrator in
   the same browser within ten minutes. The proposed provider settings
   must verify the original issuer and subject and grant both required
   and administrator membership.
3. Check the confirmation on Profile. A failed or expired verification
   leaves the active configuration unchanged. **Restore deployment
   settings** uses the same verification before removing an override.

Every successful change closes pending login attempts. A group change
signs out every other browser on the instance. Changing either group or
the client ID revokes all unused personal recovery tokens. A secret-only
rotation leaves existing browser sessions and recovery tokens in place.

Saved overrides are encrypted and bound to the configured issuer and
callback. Before changing either URL or rotating the instance secret,
restore the deployment settings while the old values still work. If a
saved override cannot be read, provider sign-in fails closed. To recover,
verify the six deployment values, set `PCP_OIDC_USE_ENV=1` and redeploy.
The switch bypasses the saved override without erasing it. Restore the
original key and URL settings or otherwise resolve the unreadable override
before removing the switch.

## CSRF

Browser sessions use a random 256-bit identifier in the HttpOnly
`__Host-pcp_session` cookie. The database stores its SHA-256 digest.
Session and CSRF cookies are Secure, host-only, `Path=/` and
`SameSite=Lax`. Cookie-authenticated API writes must echo the readable
`__Host-pcp_csrf` cookie in `X-PCP-CSRF`. The server checks the digest
against the current session and returns `403 CSRF_REJECTED` on mismatch.
`POST /auth/logout` ends the current server-side session.

## Authorization model

| Caller | Sees |
|---|---|
| Admin group member | Instance-wide resource access and administrator settings, subject to owner-only and recent sign-in checks |
| Required-group member | Their sessions and linked principals, accessible tasks and projects, personal security and workspace activity |
| Break-glass administrator | Emergency instance administration without a personal account or Profile security controls |
| Signed-out visitor | Public pages, basic setup status and explicitly shared read-only content |

Sessions carry `owner_user_id`, `principal` (platform identity such as
`telegram:100000001`, `openclaw-weixin:<id>`, `astrbot:qq:<id>`) and `class`:

- `trusted` — a verified one-to-one identity, or a session created by a
  signed-in user who becomes its owner.
- `unattributed` — a session without a verified identity.
- `group` — a shared group chat. Admin-only, never claimable.

Members of the required group can open the board, use task search and suggestions,
manage their own tasks, categories, and projects, and edit or export sessions they
can access. A task or category imported before ownership was recorded is visible
when it contains an accessible session. Board names are private to each member.
Counts, activity, token lists and exports follow the same resource scope. Members
can issue session-scoped credentials. Instance credentials, identity grants and
deployment settings require administrator access.

## Identity claims

A claim links a platform principal to a signed-in user:

1. A claim is issued for a session and principal (today by an admin through
   `POST /api/v1/sessions/:id/claims`; in a later phase by the OpenClaw plugin
   in the first reply of a new trusted DM). The response contains the code and
   a `https://<pcp-host>/claim?code=...` link, once.
2. The user opens the link (or types the code on `/claim`) after signing in
   and confirms. PCP links the principal to the user, makes them the owner of
   that session and marks the claim redeemed.
3. Later sessions with the same principal are visible to that user, and a
   session that later gets the principal attached is owned automatically.

Codes are 20 Crockford base32 characters (100 random bits), stored only as a
SHA-256 hash, expire after 15 minutes, work once, and redemption is limited to
10 failed attempts per user per 15 minutes. A principal already linked to
someone else cannot be claimed (an admin can unlink it with
`DELETE /api/v1/identities`). Codes grant nothing outside the signed-in web UI;
pasting one into a chat does nothing.

## Break-glass admin login

A deployment operator can enable the separate admin token by setting
`PCP_BREAK_GLASS_ADMIN_LOGIN=1` and redeploying. Use `/login?method=admin`,
sign out after the repair, then remove the flag and redeploy. When the
flag is off, the server rejects this bearer token with
`401 BREAK_GLASS_DISABLED` and the login page clears any saved copy.
See [Admin token recovery](deployment-vercel-neon.md#admin-token-recovery)
for the token source and rotation rules.
