# Shared synthetic browser fixtures. The caller supplies psql_test, sha and
# fresh cookie values for this run. Never use with a persistent database.
psql_test <<SQL
INSERT INTO users (id, oidc_issuer, oidc_sub, display_name, is_admin) VALUES
  ('usr_ui_admin', 'https://idp.test', 'ui-admin', 'UI Admin', true),
  ('usr_ui_member', 'https://idp.test', 'ui-member', 'UI Member', false)
ON CONFLICT (id) DO NOTHING;
DELETE FROM web_sessions WHERE user_id IN ('usr_ui_admin', 'usr_ui_member');
INSERT INTO web_sessions (id_hash, user_id, csrf_hash, expires_at) VALUES
  ('$(sha "$ADMIN_SESSION")', 'usr_ui_admin', '$(sha "$ADMIN_CSRF")', now() + interval '1 hour'),
  ('$(sha "$MEMBER_SESSION")', 'usr_ui_member', '$(sha "$MEMBER_CSRF")', now() + interval '1 hour');
INSERT INTO topics (id, title) VALUES ('top_ui', 'UI topic') ON CONFLICT (id) DO NOTHING;
INSERT INTO sessions (id, topic_id, title, owner_user_id, class) VALUES
  ('ses_ui_owned', 'top_ui', 'Member owned session', 'usr_ui_member', 'trusted'),
  ('ses_ui_admin', NULL, 'Unowned admin-only session', NULL, 'unattributed'),
  ('ses_ui_project', NULL, 'Project session', NULL, 'unattributed')
ON CONFLICT (id) DO NOTHING;
SQL
# Projects exist from migration 013 on; seed one when the table is there.
if psql_test -Atc "SELECT to_regclass('public.projects') IS NOT NULL" | grep -qx t; then
  psql_test <<SQL
INSERT INTO projects (id, canonical_key, display_name, git_remotes_json) VALUES
  ('prj_ui', 'git:github.com/example/circtime', 'circtime', '["github.com/example/circtime"]')
ON CONFLICT (id) DO NOTHING;
INSERT INTO project_workspaces (id, project_id, device_id, device_label, device_kind, directory, default_branch, last_seen_at) VALUES
  ('pws_ui_win', 'prj_ui', 'win-00000000', 'Windows desktop', 'windows', 'D:/Documents/Github/circtime', 'main', now()),
  ('pws_ui_claw', 'prj_ui', 'openclaw-gateway', 'OpenClaw gateway', 'openclaw-container', '/home/node/.openclaw/workspace/git/circtime', 'main', now())
ON CONFLICT (id) DO NOTHING;
UPDATE sessions SET project_id = 'prj_ui', context_title = 'Deploy page via GitHub Actions' WHERE id = 'ses_ui_project';
SQL
fi
if psql_test -Atc "SELECT to_regprocedure('pcp_ensure_maintenance_project(text,text,text)') IS NOT NULL" | grep -qx t; then
  psql_test <<SQL
SELECT pcp_ensure_maintenance_project('usr_ui_member','win-ui-check','Test laptop');
INSERT INTO tasks(id,title,owner_user_id) VALUES
  ('tsk_ui_unlinked','Review offline workspace','usr_ui_member'),
  ('tsk_ui_assigned','Maintain local drives','usr_ui_member')
ON CONFLICT (id) DO NOTHING;
INSERT INTO task_projects(task_id,project_id,is_primary)
SELECT 'tsk_ui_assigned',id,true FROM projects
WHERE maintenance_device_id='win-ui-check' AND owner_user_id='usr_ui_member' ON CONFLICT DO NOTHING;
SQL
fi
