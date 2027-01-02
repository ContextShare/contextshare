const postgres = require('postgres');
const { readProjectVersion } = require('../../scripts/project-version');
const { startupVersionCovers } = require('../../scripts/deploy-init');

// Startup skips migrations already in the ledger. Check the installed shape
// and the highest started release in one read-only snapshot. No user data
// or secrets leave the database. Never lower a marker after rollback.
async function runtimeDatabaseReady(sql, version) {
  const [state] = await sql`
    SELECT (SELECT version FROM public.notification_runtime WHERE id='instance_1') AS startup_version,
      EXISTS (SELECT FROM public.app_instance WHERE id='instance_1' AND initialized_at IS NOT NULL AND version=${version})
      AND EXISTS (SELECT FROM public.ui_auth WHERE id='ui_1')
      AND EXISTS (SELECT FROM public.schema_migrations
        WHERE version='048_session_stats_timing' AND checksum='session_stats_timing_v1')
      AND EXISTS (SELECT FROM public.schema_migrations
        WHERE version='055_session_stats_details' AND checksum='session_stats_details_v1')
      AND EXISTS (SELECT FROM pg_catalog.pg_attribute
        WHERE attrelid=to_regclass('public.session_stats') AND attname='detail' AND NOT attisdropped
          AND atttypid='jsonb'::regtype)
      AND (SELECT count(*) FROM public.schema_migrations WHERE (version,checksum) IN (
        ('049_session_health','session_health_v1'),('050_task_assets','task_assets_v1'),
        ('051_conditional_rules','conditional_rules_v1'),('052_notification_providers','notification_providers_v1'),
        ('053_task_bridges','task_bridges_v1'),('056_task_asset_versions','task_asset_versions_v1'),
        ('057_remembered_devices','remembered_devices_v1'),('058_recovery_login','personal_recovery_login_v1'),
        ('059_oidc_provider','oidc_provider_v1'),('060_service_diagnostics','service_diagnostics_v1'),
        ('061_device_maintenance','device_maintenance_v1'),('062_task_rule_decisions','task_rule_decisions_v1'),
        ('063_context_retrievals','context_retrievals_v1'),('064_notification_subscribers','notification_subscribers_v1'),
        ('065_rule_evidence','rule_evidence_v1'),('066_markdown_conditional_rules','markdown_conditional_rules_v1'),
        ('067_task_grouping','task_grouping_v1'),('068_chatgpt_import','chatgpt_import_v1'),
        ('069_approval_branch_numbers','approval_branch_numbers_v1'),
        ('070_approval_html_previews','approval_html_previews_v1'),
        ('071_approval_preview_projects','approval_preview_projects_v1'),
        ('072_chatgpt_web_history','chatgpt_web_history_v1'),
        ('073_chatgpt_web_groups','chatgpt_web_groups_v1'),
        ('074_approval_auto_policy','approval_auto_policy_v1'),
        ('075_rule_change_scope','rule_change_scope_v1'),
        ('076_web_plugin_pairings','web_plugin_pairings_v1'))) = 26
      AND (SELECT count(*) FROM pg_catalog.pg_attribute
        WHERE attrelid=to_regclass('public.web_plugin_pairings') AND NOT attisdropped AND attnotnull
          AND (attname,atttypid) IN (
            ('pair_id','uuid'::regtype),('provider','text'::regtype),('credential_hash','text'::regtype),
            ('device_hash','text'::regtype),('code_hash','text'::regtype),('failed_attempts','integer'::regtype),
            ('poll_interval','integer'::regtype),('expires_at','timestamptz'::regtype))) = 8
      AND EXISTS (SELECT FROM pg_catalog.pg_constraint WHERE conrelid=to_regclass('public.web_plugin_pairings')
        AND contype='f' AND confrelid=to_regclass('public.web_sessions') AND confdeltype='c' AND convalidated)
      AND EXISTS (SELECT FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.rule_revisions')
        AND attname='change_scope' AND NOT attisdropped AND attnotnull AND atttypid='text'::regtype)
      AND EXISTS (SELECT FROM pg_catalog.pg_constraint WHERE conrelid=to_regclass('public.rule_revisions')
        AND conname='rule_revisions_change_scope' AND contype='c' AND convalidated)
      AND EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE tgrelid=to_regclass('public.rule_revisions')
        AND tgname='pcp_rule_scope_default' AND tgenabled IN ('O','A'))
      AND to_regclass('public.chatgpt_web_groups') IS NOT NULL
      AND to_regclass('public.approval_auto_policies') IS NOT NULL
      AND EXISTS (SELECT FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.chatgpt_conversations')
        AND attname='active_leaf_id' AND NOT attisdropped AND atttypid='uuid'::regtype)
      AND to_regclass('public.approval_preview_projects') IS NOT NULL
      AND EXISTS (SELECT FROM pg_catalog.pg_constraint c
        JOIN pg_catalog.pg_attribute a ON a.attrelid=c.conrelid AND c.conkey=ARRAY[a.attnum]
        WHERE c.conrelid=to_regclass('public.approval_preview_projects')
          AND c.contype='p' AND a.attname='approval_id')
      AND EXISTS (SELECT FROM pg_catalog.pg_constraint c
        WHERE c.conrelid=to_regclass('public.approval_preview_projects') AND c.contype='f'
          AND c.confrelid=to_regclass('public.approval_questions') AND c.confdeltype='c' AND c.convalidated)
      AND to_regclass('public.approval_html_previews') IS NOT NULL
      AND to_regclass('public.approval_branch_numbers') IS NOT NULL
      AND to_regclass('public.chatgpt_import_tokens') IS NOT NULL
      AND to_regclass('public.chatgpt_conversations') IS NOT NULL
      AND to_regclass('public.chatgpt_import_receipts') IS NOT NULL
      AND EXISTS (SELECT FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.chatgpt_import_receipts')
        AND attname='ordinal' AND NOT attisdropped AND attnotnull AND atttypid='integer'::regtype)
      AND to_regclass('public.rule_task_grouping') IS NOT NULL
      AND to_regclass('public.rule_condition_checks') IS NOT NULL
      AND to_regclass('public.rule_application_reports') IS NOT NULL
      AND to_regclass('public.rule_source_scans') IS NOT NULL
      AND EXISTS (SELECT FROM pg_catalog.pg_index
        WHERE indexrelid=to_regclass('public.rule_deliveries_identity') AND indisunique AND indisvalid AND indnullsnotdistinct)
      AND (SELECT count(*) FROM pg_catalog.pg_attribute
        WHERE attrelid IN (to_regclass('public.rule_nodes'),to_regclass('public.rule_deliveries'))
          AND attname='project_id' AND NOT attisdropped AND NOT attnotnull)=2
      AND EXISTS (SELECT FROM pg_catalog.pg_constraint WHERE conrelid=to_regclass('public.rule_nodes')
        AND conname='rule_nodes_account_scope' AND contype='c' AND convalidated)
      -- Only source-derived additions have a citation. Original rules and Git mirrors omit it.
      AND EXISTS (SELECT FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.rule_revisions')
        AND attname='citation' AND NOT attisdropped AND NOT attnotnull AND atttypid='jsonb'::regtype)
      AND EXISTS (SELECT FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.projects')
        AND attname='maintenance_device_id' AND NOT attisdropped AND atttypid='text'::regtype)
      AND EXISTS (SELECT FROM public.notification_smtp_server WHERE id=1)
      AND EXISTS (SELECT FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.notification_settings')
        AND attname='email_target' AND NOT attisdropped AND atttypid='text'::regtype)
      AND EXISTS (SELECT FROM public.service_diagnostics WHERE id=1)
      AND EXISTS (SELECT FROM public.oidc_provider_settings WHERE id=1)
      AND EXISTS (SELECT FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.oidc_provider_settings')
        AND attname='required_group' AND NOT attisdropped AND atttypid='text'::regtype)
      AND NOT EXISTS (
        SELECT FROM (VALUES ('session_outcomes','evidence_hash'), ('session_health_revisions','generation'),
          ('web_sessions','device_id'),('web_sessions','device_label'),('web_sessions','auth_method'),
          ('web_sessions','remember_hours'),('oidc_login_states','remember_hours'),
          ('user_recovery_tokens','token_hash'),('user_recovery_tokens','revision'),
          ('oidc_provider_settings','revision'),('oidc_provider_trials','browser_hash'),
          ('service_diagnostics','enabled'),('service_diagnostics','revision'),
          ('task_asset_versions','asset_id'),('task_asset_versions','version'),('task_asset_versions','sha256'),
          ('task_asset_versions','size_bytes'),('task_asset_versions','saved_at'),
          ('approval_html_previews','approval_id'),('approval_html_previews','revision'),
          ('approval_html_previews','option_id'),('approval_html_previews','asset_id'),
          ('approval_html_previews','sha256'),('approval_html_previews','html'),
          ('approval_preview_projects','approval_id'),('approval_preview_projects','project_id'),
          ('approval_preview_projects','legacy_unowned'),('approval_preview_projects','created_at'),
          ('task_assets','written_bytes'),('rule_bodies','body'),('rule_nodes','repository'),
          ('rule_revisions','paths'),('rule_revisions','applicability'),
          ('rule_source_scans','files'),('rule_condition_checks','evidence'),('rule_application_reports','evidence'),
          ('rule_task_decisions','scope_hash'),('rule_session_overrides','expires_at'),('rule_task_projects','project_id'),('rule_deliveries','manifest'),
          ('context_retrievals','receipt'),('context_retrievals','home_hash'),('context_rule_feedback','feedback'),
          ('notification_defaults','subscriptions'),('notification_smtp_server','id'),
          ('notification_settings','follow_defaults'),('context_retrievals','rules_included'),
          ('notification_settings','provider'),('notification_settings','enabled'),('notification_inbox','event_id'),
          ('notification_smtp_rate','last_test_at'),('notification_history','provider'),('notification_runtime','version'),
          ('task_bridges','owner_id'),('task_bridges','reader_task_id'),('task_bridges','source_task_id'),
          ('task_bridges','state'),('task_bridges','revision'),('task_bridges','lineage'),('task_bridges','boundary_hash')
        ) required(rel,col)
        WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_attribute a
          WHERE a.attrelid=to_regclass('public.' || required.rel) AND a.attname=required.col
            AND a.attnum>0 AND NOT a.attisdropped AND a.attnotnull)
      )
      AND to_regprocedure('public.pcp_bridge_endpoint(text,text)') IS NOT NULL
      AND NOT EXISTS (
        SELECT FROM (VALUES ('task_assets','pcp_task_asset_version_capture'),
          ('sessions','pcp_session_creation_notification'),('notification_deliveries','pcp_notification_cancelled'),
          ('web_sessions','pcp_finish_diagnostic_setup'),('ui_auth','pcp_finish_diagnostic_setup'),
          ('plugin_instances','pcp_register_device_project'),('tasks','pcp_bridge_task_move'),('tasks','pcp_bridge_task_delete'),
          ('task_context_policies','pcp_bridge_policy_change'),('task_bridges','pcp_bridge_audit')
        ) required(rel,trig)
        WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_trigger t
          WHERE t.tgrelid=to_regclass('public.' || required.rel) AND t.tgname=required.trig
            AND t.tgenabled IN ('O','A') AND NOT t.tgisinternal)
      )
      AND EXISTS (
        SELECT FROM pg_catalog.pg_attribute a
        JOIN pg_catalog.pg_constraint c ON c.conrelid=a.attrelid AND a.attnum=ANY(c.conkey)
        WHERE a.attrelid=to_regclass('public.session_stats')
          AND a.attname='action' AND a.atttypid='pg_catalog.text'::regtype
          AND a.attnum>0 AND NOT a.attisdropped AND NOT a.attnotnull AND a.attgenerated=''
          AND c.conname='session_stats_timing_action' AND c.contype='c' AND c.convalidated
      ) AS ready`;
  return state?.ready === true && startupVersionCovers(state.startup_version, version);
}

function releaseMatches(health, version, commit) {
  return health?.status === 'ok' && health.version === version
    && typeof commit === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)
    && health.build?.commit === commit;
}

async function main() {
  const response = await fetch('http://127.0.0.1:3000/api/v1/health', {
    signal: AbortSignal.timeout(10000), redirect: 'error',
  });
  const health = await response.json();
  const version = readProjectVersion();
  if (!response.ok || !releaseMatches(health, version, process.env.PCP_BUILD_COMMIT)) {
    throw new Error('Health identity mismatch: PCP.Jenkins/verify — HTTP status, software version or commit differs from deployed image');
  }
  if (!process.env.DATABASE_URL) throw new Error('Missing database connection');
  const sql = postgres(process.env.DATABASE_URL, { max: 1, connect_timeout: 10, onnotice() {} });
  try {
    if (!await runtimeDatabaseReady(sql, version)) throw new Error('Runtime database verification failed');
  } finally {
    await sql.end({ timeout: 5 });
  }
  console.log('Runtime verification passed for health, build identity, database, stored credential, notification startup version and required migrations through 076.');
}

module.exports = { runtimeDatabaseReady, releaseMatches };
if (require.main === module) main().catch(() => {
  console.error('Runtime verification failed. Check health, build identity, database, stored credential, notification startup version and required migrations through 076.');
  process.exitCode = 1;
});
