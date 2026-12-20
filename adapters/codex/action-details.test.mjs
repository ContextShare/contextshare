import assert from 'node:assert/strict';
import test from 'node:test';
import { actionDetails, validActionDetails } from './lib/action-details.mjs';
import { publicSource } from './lib/action-detail-contract.mjs';

function check(input, expected) {
  const value = actionDetails(input);
  assert.deepEqual(value, expected);
  assert.ok(validActionDetails(value));
}

function shell(cmd, commands) {
  check({type:'function_call', name:'functions.exec_command', arguments:JSON.stringify({cmd, cwd:'private'})},
    {name:'exec_command', ...(commands && {commands})});
}

test('classifies command names and a short set of safe subcommands without arguments', () => {
  shell('cd /private && ls -a | grep SECRET; git -C /private status && npm --prefix app run dev',
    ['cd', 'ls', 'grep', 'git status', 'npm run dev']);
  shell('API_KEY=private /env/bin/python3.12 -m pytest test_secret.py && npm test && python private.py',
    ['python3 -m pytest', 'npm test', 'python']);
  shell('git -c user.name=private commit -m "secret" && npm run my-private-name', ['git commit', 'npm run']);
  shell('npx playwright test && node --check a.mjs && node --test private.mjs', ['npx playwright test', 'node --check', 'node --test']);
  shell('ls; ls && rg abc; git log; date; docker compose up; cargo test; npm test',
    ['ls', 'rg', 'git log', 'date', 'docker compose up', 'cargo test']);
  shell('printf "%s" "private" > secret.txt', ['printf', 'file_write']);
  shell('my-private-binary --password=hidden', undefined);
});

test('native shell argv, Windows files and completed items expose no command output or paths', () => {
  const command = ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', '-Command',
    '& "C:\\Program Files\\nodejs\\npm.cmd" run build; Get-ChildItem -Force | Select-String -Pattern api; set-content private sensitive'];
  check({type:'item_completed', item:{type:'CommandExecution', command, cwd:'sensitive',
    aggregated_output:'private', parsed_cmd:[{type:'unknown', cmd:'private'}]}},
    {name:'exec_command', commands:['npm run build', 'Get-ChildItem', 'Select-String', 'Set-Content']});
  check({type:'exec_command_end', command:['/bin/bash', '-lc', 'cd /repo && git diff --stat']},
    {name:'exec_command', commands:['cd', 'git diff']});
  check({type:'CommandExecution', command:['/usr/bin/python', '-m', 'unittest', 'private']},
    {name:'exec_command', commands:['python -m unittest']});
  check({type:'FileChange', changes:{private:'secret data'}}, {name:'apply_patch'});
  check({type:'patch_apply_begin', changes:{}}, {name:'apply_patch'});
});

test('native PowerShell fills missing labels without changing earlier labels or exposing arguments', () => {
  const native = (cmd, label) => check({type:'CommandExecution', command:['pwsh.exe', '-Command', cmd]},
    {name:'exec_command', commands:[label]});
  native("[IO.File]::WriteAllText($file, @'\nls; git push\n'@)", 'file_write');
  native("[System.IO.File]::AppendAllLines('private', $lines)", 'file_write');
  native('& "$env:HOME/private.ps1" -password private', 'pwsh');
  native("'[IO.File]::WriteAllText(secret, secret)'", 'pwsh');
  native("custom-tool '[IO.File]::WriteAllText(secret, secret)'", 'pwsh');
  native("custom-tool @'\n[IO.File]::WriteAllText(secret, secret)\n'@", 'pwsh');
  native("[IO.File]::WriteAllText($file, $data); git status", 'git status');
  check({type:'CommandExecution', command:['private', 'pwsh', '-Command', 'ls']}, {name:'exec_command'});
});

test('quoted payloads, comments, here documents and stdin are not input commands', () => {
  shell("echo 'do not run; git push | npm dev' # ; git clone", ['echo']);
  shell('python -c "print(42); npm test" && echo "secret" 2>&1', ['python', 'echo']);
  shell("python <<'PY'\nls\nnpm run dev\nPY", ['python']);
  shell("@'\r\n'quoted' ; git push\r\nls\r\n'@ | node --test", ['node --test']);
  shell('@\"\n  npm run dev\n\"@ | python -m unittest', ['python -m unittest']);
  shell("npm 'run dev' && npm run 'script with spaces'", ['npm', 'npm run']);
  shell("bash -lc 'cd secret; npm run dev'", ['cd', 'npm run dev']);
  check({name:'write_stdin', arguments:{chars:'python -m pytest\n'}}, {name:'write_stdin'});
  check({type:'custom_tool_call', name:'apply_patch', input:'*** Begin Patch\n+ls; rm file'}, {name:'apply_patch'});
});

test('static direct functions.exec wrappers only, without evaluating JavaScript', () => {
  const wrapper = (input, commands) => check({type:'custom_tool_call', name:'exec', input},
    {name:'functions.exec', ...(commands && {commands})});
  wrapper('text(await tools.exec_command({cmd:"cd project\\nls && npm run dev"}))', ['cd', 'ls', 'npm run dev']);
  wrapper("const result = await tools.exec_command({ 'cmd' : 'python -m pytest' })", ['python -m pytest']);
  wrapper('await tools.apply_patch("patch")', ['apply_patch']);
  wrapper('text(await tools.write_stdin({chars:"ls"}))', ['write_stdin']);
  wrapper('await tools.exec_command({cmd:\x60npm run \x24{script}\x60})', ['exec_command']);
  wrapper('await tools.exec_command({cmd:"npm run dev" + input})', ['exec_command']);
  wrapper('globalThis.shouldNeverRun = true; text(await tools.exec_command({cmd:"git push"}))');
  wrapper('text("tools.exec_command({cmd: \\"git push\\"})")');
  wrapper('await eval(load("run"))("npm run dev")');
  assert.equal(globalThis.shouldNeverRun, undefined);
});

test('known call identities and namespaces are preserved, private tool names are not', () => {
  check({type:'function_call', namespace:'collaboration', name:'wait_agent'}, {name:'collaboration.wait_agent'});
  check({type:'function_call', name:'wait'}, {name:'functions.wait'});
  check({type:'function_call', namespace:'clock', name:'sleep'}, {name:'clock.sleep'});
  check({type:'McpToolCall', server:'cua_repl', tool:'js', arguments:{code:'private'}}, {name:'mcp__cua_repl.js'});
  check({type:'function_call', name:'mcp__node_repl__js'}, {name:'mcp__node_repl.js'});
  check({type:'function_call', name:'mcp__private__handler'}, {name:'mcp'});
  check({type:'mcp_tool_call_begin', invocation:{server:'private', tool:'handler'}}, {name:'mcp'});
  assert.equal(actionDetails({name:'private'}), undefined);
  assert.equal(actionDetails({name:'send_message', namespace:'private'}), undefined);
});

test('web searches include recorded sources and omit queries, snippets and opaque references', () => {
  const url = 'https://Docs.Example.com/guide/hooks?token=private#private';
  const safe = 'https://docs.example.com/guide/hooks';
  check({type:'web_search_call', action:{type:'open_page', url}}, {name:'web.open_page', sources:[safe]});
  check({type:'item_completed', item:{type:'WebSearch', action:{type:'find_in_page', url, pattern:'secret'}}},
    {name:'web.find_in_page', sources:[safe]});
  check({type:'WebSearch', action:{type:'search', query:'https://secret-query.com/', queries:['private']}},
    {name:'web.search'});
  check({type:'web_search_call', action:{type:'search', sources:[{url}, {url:safe}, {url:'turn0search1'}]}},
    {name:'web.search', sources:[safe]});
  check({type:'function_call', namespace:'web', name:'run', arguments:JSON.stringify({
    search_query:[{q:'https://secret-query.com/'}], open:[{ref_id:url}], find:[{ref_id:'turn2search1'}]})},
    {name:'web.run', sources:[safe]});
});

test('OpenCode tool parts use structured inputs and source metadata', () => {
  check({type:'tool', tool:'bash', state:{input:{command:'npm dev'}, output:'secret'}}, {name:'bash', commands:['npm dev']});
  check({type:'tool', tool:'shell', state:{input:{cmd:'npm test'}}}, {name:'shell', commands:['npm test']});
  for (const tool of ['read', 'write', 'edit', 'glob', 'question', 'skill', 'session_read', 'session_search', 'plugins_status',
    'cd', 'patch', 'subagent', 'wait', 'todo', 'file_diff', 'mcp_resource']) {
    check({type:'tool', tool, state:{input:{path:'private', command:'ls'}, output:'secret'}}, {name:tool});
  }
  check({type:'tool', tool:'webfetch', state:{input:{url:'https://example.org/docs#anchor'}}},
    {name:'webfetch', sources:['https://example.org/docs']});
  check({type:'tool', tool:'websearch', state:{input:{query:'private'}, metadata:{
    sources:['https://example.org/docs?secret', {url:'https://example.org/docs'}],
    results:[{url:'https://example.org/b', snippet:'private'}, {url:'https://example.org/c'},
      {url:'https://example.org/d'}, {url:'https://example.org/e'}]}, output:'https://private-output.org/'}},
    {name:'websearch', sources:['https://example.org/docs', 'https://example.org/b', 'https://example.org/c', 'https://example.org/d']});
});

test('rejects malformed, local, identifying or credential-bearing URLs', () => {
  for (const url of [
    'turn0search1', 'javascript:alert(1)', 'file:///secret', 'https://alice:password@example.org/path',
    'https://localhost/page', 'http://foo.internal/page', 'http://server/', 'https://192.168.0.1/',
    'https://127.0.0.1.nip.io/', 'https://0x7f000001/', 'https://[::1]/', 'https://example.org:8000/',
    'https://example.org/hooks/secret', 'https://example.org/api-key/hidden', 'https://example.org/pcps_0123456789abcdef',
    'https://example.org/auth/reset', 'https://example.org/ghp_abcdefghijklmnop', 'https://example.org/%41secret',
    'https://example.org//extra', 'https://example.org/a b', 'https://example.org/0123456789',
    'https://example.org/' + 'part/'.repeat(80), 'https://example.org/?' + 'a'.repeat(4200),
  ]) assert.equal(publicSource(url), undefined, url);
  assert.equal(publicSource('https://pcp.trance-0.com/dashboard?session=secret'), 'https://pcp.trance-0.com/dashboard');
});

test('rejects untrusted detail shapes and noncanonical labels at the receiving boundary', () => {
  for (const invalid of [
    undefined, null, 1, [], {}, {name:'mysecret'}, {name:'bash', output:'sensitive'},
    {name:'bash', commands:'ls'}, {name:'bash', commands:[]}, {name:'bash', commands:['ls', 'ls']},
    {name:'bash', commands:['ls', 'cd', 'dir', 'git', 'test', 'npm', 'rg']},
    {name:'bash', commands:['npm run customer-specific-script']}, {name:'bash', commands:['LS']},
    {name:'web', sources:['https://example.org/?private']}, {name:'web', sources:['https://example.org']},
    {name:'web', sources:['https://example.org/', 'https://example.org/']}, {name:'web', sources:new Array(2)},
    {name:'web', sources:['a', 'b', 'c', 'd', 'e'].map(s => 'https://example.org/' + s)},
    {name:'read', sources:['https://example.org/']}, Object.create({name:'bash'}),
  ]) assert.equal(validActionDetails(invalid), false);
});

test('bounds malformed or oversized parser inputs and excludes analysis records', () => {
  for (const p of [null, false, {}, [], {name:'exec_command', channel:'analysis'}, {type:'item_completed', item:null},
    {type:'reasoning', name:'exec_command', command:'ls'}, {type:'message', name:'exec_command'},
    {name:[]}, {name:'a'.repeat(64000)}, {type:'item_completed', item:{channel:'analysis', type:'FileChange'}}]) {
    assert.equal(actionDetails(p), undefined);
  }
  check({name:'exec_command', arguments:'{bad'}, {name:'exec_command'});
  check({name:'exec_command', command:['node', null]}, {name:'exec_command'});
  check({name:'exec_command', command:new Array(3)}, {name:'exec_command'});
  check({name:'exec_command', command:Array(130).fill('ls')}, {name:'exec_command'});
  check({name:'exec_command', command:'ls;'.repeat(16000)}, {name:'exec_command'});
  check({name:'exec', input:'x'.repeat(64000)}, {name:'functions.exec'});
});
