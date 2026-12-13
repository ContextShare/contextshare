// Evidence only. External keys are not an authorization mechanism.
function nativeId({ device_id: device, agent_name: agent, external_key: key }) {
  const prefix = `${device}:${agent}:`;
  if (!device?.trim() || !key?.startsWith(prefix)) return null;
  const id = key.slice(prefix.length);
  if (agent === 'opencode') return /^ses_[a-zA-Z0-9_-]{5,100}$/.test(id) ? id : null;
  if (!['codex', 'claude'].includes(agent)) return null;
  return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ? id.toLowerCase() : null;
}

function credentials(db, now) {
  /** @type {Record<string, {current: number, revoked: number, expired: number, idleExpired: number}>} */
  const counts = {};
  function count(kind, row) {
    const group = counts[kind] ??= { current: 0, revoked: 0, expired: 0, idleExpired: 0 };
    if (row.revoked) group.revoked++;
    else if (row.expires_at !== null && !(Date.parse(row.expires_at) > now)) group.expired++;
    else if (row.last_used_at !== undefined && !(Date.parse(row.last_used_at) >= now - 3600000)) group.idleExpired++;
    else group.current++;
  }
  for (const row of db.prepare('SELECT id, revoked, expires_at FROM session_tokens ORDER BY id').iterate()) {
    count(row.id.startsWith('resume_') ? 'transcriptHandoff' : 'sessionToken', row);
  }
  for (const row of db.prepare('SELECT scope, revoked, expires_at FROM scoped_tokens').iterate()) {
    count(row.scope === 'session' ? 'sessionScoped' : 'managerReview', row);
  }
  for (const row of db.prepare('SELECT revoked, expires_at, last_used_at FROM access_codes').iterate()) {
    count('temporaryLink', row);
  }
  for (const row of db.prepare('SELECT expires_at FROM task_context_grants').iterate()) {
    count('preserveContextRead', row);
  }
  return counts;
}

// The documented Codex baseline is a triage signal, not proof of compatibility.
function versionStatus(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return 'unknown';
  const [major, minor, patch] = version.split('.').map(Number);
  return major === 0 && (minor < 4 || (minor === 4 && patch < 11)) ? 'legacy' : 'baselineOrNewer';
}

function connections(db, now) {
  const instances = new Map();
  const clients = [];
  const grants = [];
  for (const row of db.prepare(`SELECT id, owner_user_id, device_id, client_type, purpose,
    scope_session_id, revoked, credential_expires_at, report, desired_config FROM plugin_instances ORDER BY id`).iterate()) {
    const account = !row.scope_session_id && row.purpose === 'upload' && ['plugin', 'helper'].includes(row.client_type);
    const report = JSON.parse(row.report);
    const current = !row.revoked && Date.parse(row.credential_expires_at) > now;
    const version = account ? versionStatus(report.plugin_version) : 'manualOrScoped';
    const syncReady = JSON.parse(row.desired_config).sync_enabled === true && report.sync_pending === 0;
    clients.push({ id: row.id, type: row.client_type, purpose: row.purpose, current, version, syncReady });
    instances.set(row.id, { ...row, current, account, syncReady, version });
    if (row.scope_session_id) grants.push({ instance_id: row.id, session_id: row.scope_session_id,
      purpose: row.purpose, local_key: null, expires_at: null, direct: true });
  }
  grants.push(...db.prepare(`SELECT instance_id, session_id, purpose, local_key, expires_at
    FROM connection_sessions ORDER BY session_id, instance_id, purpose`).all());
  const bySession = new Map();
  const evidence = grants.map(grant => {
    const client = instances.get(grant.instance_id);
    if (!client) throw Error('Cannot inventory grants: recording readiness / missing client');
    const current = client.current && (grant.expires_at === null || Date.parse(grant.expires_at) > now);
    if (current && grant.purpose === 'upload') {
      if (!bySession.has(grant.session_id)) bySession.set(grant.session_id, []);
      bySession.get(grant.session_id).push({ client, grant });
    }
    return { session: grant.session_id, client: grant.instance_id, purpose: grant.purpose,
      source: grant.direct ? 'scope' : 'grant', current };
  });
  return { clients, evidence, bySession };
}

function sessionEvidence(row, uploads) {
  const reasons = [];
  if (!row.owner_user_id?.trim()) reasons.push('unowned');
  if (!row.task_id) reasons.push('taskless');
  else if (row.task_owner !== row.owner_user_id) reasons.push('taskOwnerMismatch');
  if (row.class === 'group') reasons.push('group');
  if (row.archived || row.mode === 'locked') reasons.push('historicalOnly');
  if (!row.device_id?.trim() || !row.agent_name?.trim() || !row.external_key?.trim()) reasons.push('unbound');
  else if (!nativeId(row)) reasons.push('ambiguousKey');
  if (!uploads.length) reasons.push('noCurrentUpload');
  if (uploads.length > 1) reasons.push('multipleUploads');
  if (new Set(uploads.map(u => u.client.device_id)).size > 1) reasons.push('multipleDevices');
  for (const { client, grant } of uploads) {
    if (client.owner_user_id !== row.owner_user_id) reasons.push('foreignGrant');
    if (client.device_id !== row.device_id) reasons.push('alternateDevice');
    if (!client.account || grant.expires_at !== null) reasons.push('compatibilityUpload');
    if (!grant.local_key || grant.local_key !== row.external_key) reasons.push('unmatchedKey');
    if (!client.syncReady || client.version !== 'baselineOrNewer') reasons.push('clientReview');
  }
  return { id: row.id, reasons: [...new Set(reasons)] };
}

export function inventory(db, asOf) {
  const now = Date.parse(asOf);
  if (!db.memory || !db.pragma('query_only', { simple: true }) || !Number.isFinite(now)) {
    throw Error('Cannot inventory recording readiness: expected query-only memory fixture and fixed time');
  }
  const { clients, evidence, bySession } = connections(db, now);
  const sessions = [];
  const identities = new Map();
  for (const row of db.prepare(`SELECT s.*, t.owner_user_id AS task_owner FROM sessions s
    LEFT JOIN tasks t ON t.id=s.task_id ORDER BY s.id`).iterate()) {
    const item = sessionEvidence(row, bySession.get(row.id) ?? []);
    sessions.push(item);
    const native = nativeId(row);
    if (!native || !row.owner_user_id?.trim() || row.class === 'group') continue;
    const group = JSON.stringify([row.owner_user_id, row.agent_name, native]);
    if (!identities.has(group)) identities.set(group, []);
    identities.get(group).push({ device: row.device_id, item });
  }
  const duplicates = [];
  for (const group of identities.values()) {
    if (group.length < 2) continue;
    const reason = new Set(group.map(entry => entry.device)).size > 1 ? 'copiedNativeId' : 'duplicateNativeId';
    for (const { item } of group) item.reasons.push(reason);
    duplicates.push({ reason, sessions: group.map(entry => entry.item.id) });
  }
  const resumes = db.prepare(`SELECT c.source_id, c.destination_id, c.parent_id,
    s.task_id AS source_task, d.task_id AS destination_task, t.parent_id AS destination_parent,
    CASE WHEN s.owner_user_id=c.owner_user_id AND d.owner_user_id=c.owner_user_id
      AND t.owner_user_id=c.owner_user_id AND p.owner_user_id=c.owner_user_id
      AND s.task_id=c.parent_id AND t.parent_id=c.parent_id THEN 'historicalChild'
      ELSE 'review' END AS status
    FROM session_continuations c LEFT JOIN sessions s ON s.id=c.source_id
    LEFT JOIN sessions d ON d.id=c.destination_id LEFT JOIN tasks t ON t.id=d.task_id
    LEFT JOIN tasks p ON p.id=c.parent_id ORDER BY c.destination_id`).all();
  return { asOf, sessions, duplicates, clients, grants: evidence, credentials: credentials(db, now), resumes };
}
