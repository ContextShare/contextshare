// Shared by the agent and the receiving endpoint. Every label comes from this
// finite vocabulary. Do not allow arbitrary tool names or shell arguments.
const words = text => text.trim().split(/\s+/);
const tools = new Set(words(
  'exec_command write_stdin apply_patch shell shell_command read_file write_file edit_file list_dir grep_files ' +
  'search web browser agent approval plan mcp image view_image image_gen image_generation ' +
  'update_plan list_mcp_resources list_mcp_resource_templates read_mcp_resource ' +
  'functions.exec functions.wait functions.list_agent_models ' +
  'clock.sleep clock.curr_time multi_tool_use.parallel ' +
  'mcp__cua_repl.js mcp__cua_repl.js_reset mcp__node_repl.js mcp__node_repl.js_reset ' +
  'mcp__codex_app.update_up_next mcp__node_repl.js_add_node_module_dir ' +
  'bash powershell read edit write multiedit multi_edit list glob grep webfetch websearch ' +
  'cd patch subagent wait todo image_generate video_generate session_interrupt codemode execute ' +
  'artifact automation cancel classify file_diff mcp_resource bark_state cpa_quota invalid ' +
  'codesearch task question todoread todowrite skill lsp batch plan_enter plan_exit ' +
  'session_search session_read session_list session_status session_scan session_register_projects ' +
  'task_list cpa_usage plugins_status plugins_set plugins_action plugins_dashboard ' +
  'web_search web_fetch web.run web.open_page web.search web.find_in_page web.open web.find web.click ' +
  'web.screenshot web.image_query web.search_query web.fetch',
));
for (const name of words('spawn_agent wait_agent close_agent resume_agent send_input send_message followup_task interrupt_agent list_agents')) {
  for (const ns of ['', 'functions.', 'collaboration.', 'multi_agent_v1.']) tools.add(ns + name);
}
for (const name of words('request_user_input request_user_input_async send_message_to_user_async')) {
  for (const ns of ['', 'functions.', 'message_user.']) tools.add(ns + name);
}
export const knownActionName = name => tools.has(name);

const programs = words(
  'ls dir cd pwd cat grep rg ag find fd which where tree head tail less more sed awk wc sort uniq cut ' +
  'diff cmp tr jq xargs echo printf tee mkdir touch cp mv rm chmod ln stat du df tar unzip zip sh bash ' +
  'zsh cmd powershell pwsh wsl python python3 py pip pip3 pipx uv pytest ruff black mypy node npm npx ' +
  'yarn pnpm bun bunx deno tsc vite vitest jest playwright eslint prettier next test build make cmake gcc ' +
  'clang cargo go dotnet java javac gradle mvn ruby bundle php perl git gh ssh scp rsync curl wget ' +
  'docker podman kubectl systemctl ps top kill sleep date timeout env apply_patch exec_command write_stdin ' +
  'view_image read_file list_dir write_file edit_file file_write ' +
  'Get-ChildItem Get-Content Get-Location Set-Location Push-Location Pop-Location Get-Item Get-ItemProperty ' +
  'Get-Command Get-Process Get-Date Get-FileHash Test-Path Resolve-Path Join-Path Split-Path ' +
  'Select-String Select-Object Where-Object Sort-Object Measure-Object ForEach-Object Write-Output ' +
  'Write-Host Set-Content Add-Content Out-File Copy-Item Move-Item Remove-Item New-Item Rename-Item ' +
  'ConvertTo-Json ConvertFrom-Json Invoke-WebRequest Invoke-RestMethod Start-Process Start-Sleep',
);
const labels = new Map(programs.map(key => [key.toLowerCase(), key]));
function subcommands(bases, verbs) {
  for (const base of bases) {
    for (const verb of words(verbs)) {
      const label = base + ' ' + verb;
      labels.set(label.toLowerCase(), label);
    }
  }
}
subcommands(['git'], 'status log diff show add commit push pull fetch clone checkout branch merge rebase restore switch submodule ls-files ls-remote rev-parse config worktree grep blame tag remote');
subcommands(['npm', 'pnpm', 'yarn', 'bun'], 'install ci add remove pack publish run start test dev build lint typecheck exec audit list');
subcommands(['npm run', 'pnpm run', 'yarn run', 'bun run'], 'dev start build test test:run test:unit test:e2e lint typecheck check preview');
subcommands(['npx', 'pnpm exec', 'bunx'], 'vitest jest playwright eslint prettier tsc next vite');
subcommands(['vitest', 'npx vitest'], 'run');
subcommands(['playwright', 'npx playwright'], 'test');
subcommands(['python -m', 'python3 -m', 'py -m'], 'pytest unittest pip compileall venv ruff');
subcommands(['node'], '--test --check');
subcommands(['docker', 'podman'], 'compose run ps inspect build exec logs pull push port images cp version');
subcommands(['docker compose'], 'up down build config logs ps exec run');
subcommands(['go', 'cargo', 'dotnet', 'make'], 'build test run check fmt');
subcommands(['pip', 'pip3'], 'install list show');
subcommands(['uv'], 'run sync pip');
subcommands(['next'], 'dev build start');

// Only return map values. A dynamic argument matching an unknown script name
// cannot be used to construct a new label.
export function commandLabel(program, args = []) {
  if (typeof program !== 'string' || !/^[a-z0-9_-]{1,48}$/i.test(program)) return;
  for (let count = Math.min(args.length, 2); count >= 0; count--) {
    const words = args.slice(0, count);
    if (words.some(word => !/^[a-z0-9_:-]{1,48}$/i.test(word))) continue;
    const value = labels.get([program, ...words].join(' ').toLowerCase());
    if (value) return value;
  }
}

const sensitive = /(?:^|[./_-])(?:access[-_]?token|api[-_]?key|auth|bearer|token|secrets?|private|credentials?|passwd|password|invite|reset|sessions?|sign(?:in|up)|oauth2?|login|webhooks?|hooks|keys?|env|gh[pousr]|github_pat|sk|xox[baprs])(?:$|[./_-])|pcp[isbc]?_[\w-]{8,}|[a-z0-9]{24,}|[a-f0-9]{8}-[a-f0-9]{4}-|[0-9]{10,}|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[\w-]{8,}/i;
const internal = /(?:^|\.)(?:localhost|internal|localdomain|local|home|lan|invalid|test|example|onion|intranet|corp|arpa|nip\.io|sslip\.io|localtest\.me|lvh\.me)$/;

// Keep only directly supplied public-looking HTTP(S) destinations. No DNS,
// page fetch, query, fragment, credentials, ports or opaque trackable paths.
export function publicSource(raw) {
  if (typeof raw !== 'string' || raw.length > 4096 || !/^https?:\/\/[a-z0-9.-]+(?:[/?#]|$)/i.test(raw) ||
      /[\x00-\x20\x7f\\]/.test(raw)) return;
  let url;
  try { url = new URL(raw); } catch { return; }
  const host = url.hostname, path = url.pathname;
  if (url.username || url.password || url.port || !/\.[a-z]{2,20}$/.test(host) || host.length > 253 || internal.test(host) ||
      host.split('.').some(s => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s) || s.startsWith('xn--')) ||
      !/^\/[A-Za-z0-9_./~-]*$/.test(path) || path.includes('//') ||
      // A terminal /hooks documentation page has no webhook identifier.
      sensitive.test(host + path.replace(/\/hooks(?:\.md)?\/?$/, ''))) return;
  const source = url.origin + path;
  if (source.length <= 300) return source;
}

function distinct(values, limit, valid) {
  return Array.isArray(values) && values.length > 0 && values.length <= limit &&
    new Set(values).size === values.length && Array.from(values).every(v => typeof v === 'string' && valid(v));
}

export function validActionDetails(detail) {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail) || !knownActionName(detail.name) ||
      !Object.hasOwn(detail, 'name') || Object.keys(detail).some(k => !['name', 'commands', 'sources'].includes(k))) return false;
  if (Object.hasOwn(detail, 'commands') && !distinct(detail.commands, 6,
    value => value.length <= 48 && labels.get(value.toLowerCase()) === value)) return false;
  if (Object.hasOwn(detail, 'sources') && (!detail.name.startsWith('web') ||
      !distinct(detail.sources, 4, value => publicSource(value) === value))) return false;
  return true;
}
