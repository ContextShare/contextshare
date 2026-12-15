#!/usr/bin/env node
/**
 * Exercise the legacy session-manager sync contract over HTTP against the
 * disposable test stack. Use PCP_BASE_URL and PCP_ADMIN_TOKEN in CI. The
 * default credential belongs only to docker-compose.test.yml on loopback.
 *
 *   node deploy/docker/test-session-sync.mjs [baseURL]
 */
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const BASE = (process.argv[2] ?? process.env.PCP_BASE_URL ?? 'http://localhost:3100').replace(/\/+$/, '')
const ADMIN = process.argv[3] ?? process.env.PCP_ADMIN_TOKEN ?? 'pcp-test-admin-token-at-least-32-characters'
let passed = 0
let step = 'loopback test configuration'
let status

function check(name, condition) {
  if (!condition) {
    step = name
    throw Error('Unexpected response')
  }
  passed++
  console.log(`  PASS  ${name}`)
}

async function api(name, path, { token, body } = {}) {
  step = name
  status = undefined
  const response = await fetch(`${BASE}/api/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    signal: AbortSignal.timeout(15000),
    redirect: 'error',
    headers: {
      accept: 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  status = response.status
  return { status, body: await response.json() }
}

async function waitForReady() {
  const deadline = Date.now() + 180000
  while (Date.now() < deadline) {
    try {
      const health = await api('health probe', '/health')
      if (health.status === 200) {
        // The setup probe triggers schema bootstrap on a fresh test stack.
        const setup = await api('schema bootstrap', '/setup/status')
        if (setup.status === 200 && setup.body?.initialized === true) return
      }
    } catch {
      // An app starting up can close the connection before sending JSON.
    }
    await delay(3000)
  }
  throw Error('Application unavailable')
}

async function main() {
  const url = new URL(BASE)
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || BASE !== url.origin || !ADMIN) {
    throw Error('Isolated test stack required')
  }
  await waitForReady()

  const minted = await api('manager token request', '/tokens', {
    token: ADMIN,
    body: {
      name: `session-sync-test-${randomUUID()}`,
      scope: 'global',
      permissions: { read_all: true, create_sessions: true, mint_tokens: true },
    },
  })
  const token = minted.body?.token
  check('mint a global scoped token', minted.status === 200 && minted.body?.success && token && minted.body.scope === 'global')

  const externalKey = `test-device:codex:${randomUUID()}`
  const body = { external_key: externalKey, title: 'Verify legacy transcript sync', mode: 'exact' }
  const first = await api('first manager push', '/manager/sessions', { token, body })
  const sessionId = first.body?.session_id
  const accessToken = first.body?.access_token
  check('create a session with an external key', first.status === 200 && first.body?.success && sessionId)
  check('first push reports created:true', first.body.created === true)
  check('mint a session access token', Boolean(accessToken))

  const retry = await api('retry manager push', '/manager/sessions', { token, body })
  check('retry reports created:false', retry.status === 200 && retry.body?.success && retry.body.created === false)
  check('retry returns the original session', retry.body.session_id === sessionId)

  const byKey = key => '/manager/sessions/by-key/' + encodeURIComponent(key)
  const before = await api('initial cursor', byKey(externalKey), { token })
  check('find the session by key', before.status === 200 && before.body?.found === true && before.body.session_id === sessionId)
  check('cursor starts at zero', before.body.message_count === 0 && before.body.last_ordinal === 0)
  check('lookup omits topic and folder IDs', before.body.topic_id === undefined && before.body.folder_id === undefined)

  const append = await api('session token append', `/agent/sessions/${sessionId}/messages`, {
    token: accessToken,
    body: {
      messages: [
        { role: 'user', content: 'first turn from the sync test' },
        { role: 'assistant', content: 'second turn from the sync test' },
      ],
    },
  })
  check('append two messages', append.status === 200 && append.body?.ok && append.body.messages?.length === 2)
  const after = await api('updated cursor', byKey(externalKey), { token })
  check('cursor advances to two', after.status === 200 && after.body?.session_id === sessionId &&
    after.body.message_count === 2 && after.body.visible_message_count === 2)
  check('last ordinal matches the count', after.body.last_ordinal === 2)

  for (const [name, key] of [['empty key', '   '], ['over-long key', 'x'.repeat(201)]]) {
    const bad = await api(name, '/manager/sessions', {
      token, body: { external_key: key, title: 'Reject invalid external key' },
    })
    check(`reject ${name}`, bad.status === 400 && bad.body?.code === 'VALIDATION_ERROR')
  }

  const missing = await api('unknown key', byKey(`test-device:codex:${randomUUID()}`), { token })
  check('unknown key reports found:false', missing.status === 200 && missing.body?.found === false)
  const plain = await api('keyless session', '/manager/sessions', {
    token, body: { title: 'Verify keyless session creation' },
  })
  check('session without a key still creates', plain.status === 200 && plain.body?.success &&
    plain.body.created === true && plain.body.session_id && plain.body.session_id !== sessionId)
  console.log(`Session sync passed ${passed} checks.`)
}

main().catch(() => {
  // Manager responses contain bearer tokens. Only log fixed steps and HTTP statuses.
  const cause = status ? `unexpected HTTP ${status} response` : 'request or configuration failed'
  console.error(`Unable to verify session sync: session manager / ${step} - ${cause}`)
  process.exitCode = 1
})
