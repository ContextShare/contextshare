import { commandLabel, knownActionName, publicSource } from './action-detail-contract.mjs';
export { validActionDetails } from './action-detail-contract.mjs';

const bounded = (s, limit = 32768) => typeof s === 'string' && s.length > 0 && s.length <= limit;
const record = v => v && typeof v === 'object' && !Array.isArray(v);
const shellTools = new Set(['exec_command', 'shell_command', 'shell', 'bash', 'powershell']);
const nativeNames = new Map([
  ['CommandExecution', 'exec_command'], ['exec_command_begin', 'exec_command'], ['exec_command_end', 'exec_command'],
  ['FileChange', 'apply_patch'], ['patch_apply_begin', 'apply_patch'], ['patch_apply_end', 'apply_patch'],
  ['image_generation_call', 'image_generation'], ['ImageGeneration', 'image_generation'],
]);

function toolName(p) {
  const native = nativeNames.get(p.type);
  if (native) return native;
  if (['web_search_call', 'web_search_begin', 'web_search_end', 'WebSearch'].includes(p.type)) {
    const action = p.action?.type;
    return bounded(action, 32) && knownActionName('web.' + action) ? 'web.' + action : 'web_search';
  }
  if (['McpToolCall', 'mcp_tool_call_begin', 'mcp_tool_call_end'].includes(p.type)) {
    const {server, tool} = p.invocation ?? p;
    if (!bounded(server, 64) || !bounded(tool, 64)) return 'mcp';
    const name = 'mcp__' + server + '.' + tool;
    return knownActionName(name) ? name : 'mcp';
  }
  const name = p.type === 'tool' ? p.tool : p.name;
  if (!bounded(name, 64)) return;
  if (p.namespace != null && (!bounded(p.namespace, 64) || name.includes('.'))) return;
  if (p.type !== 'tool' && p.namespace == null && (name === 'exec' || name === 'wait')) return 'functions.' + name;
  const qualified = p.namespace ? p.namespace + '.' + name : name;
  if (knownActionName(qualified)) return qualified;
  if (qualified.startsWith('mcp__')) {
    const normalized = qualified.replace(/^mcp__(\w+?)__/, 'mcp__$1.');
    return knownActionName(normalized) ? normalized : 'mcp';
  }
  if (p.namespace == null || p.namespace === 'functions') {
    const short = name.replace(/^functions\./, '');
    if (knownActionName(short)) return short;
  }
}

function argumentsObject(p) {
  const value = p.type === 'tool' ? p.state?.input : p.arguments ?? p.input;
  if (record(value)) return value;
  if (bounded(value) && /^\s*\{/.test(value)) {
    try { return JSON.parse(value); } catch { /* Incomplete tool call. */ }
  }
}

function webSources(p, args) {
  const sources = new Set();
  const add = value => {
    if (sources.size >= 4) return;
    const source = publicSource(value);
    if (source) sources.add(source);
  };
  // Never scan query text, page contents, tool output, or opaque reference IDs.
  for (const object of [p, p.action, args, p.state?.metadata]) {
    if (!record(object)) continue;
    add(object.url);
    for (const group of [object.sources, object.results, object.open, object.find, object.click]) {
      if (!Array.isArray(group)) continue;
      for (const entry of group.slice(0, 32)) add(record(entry) ? entry.url ?? entry.ref_id : entry);
    }
  }
  return [...sources];
}

function executable(word) {
  return word.split(/[\\/]/).pop().replace(/\.(exe|cmd|bat|ps1)$/i, '').replace(/^python3\.\d+$/i, 'python3');
}

function commandNames(value, native = false) {
  const commands = new Set();
  let shellLabel, writesFile = false;
  function command(argv, depth, literalFileAt) {
    let i = 0;
    while (i < argv.length && (/^[A-Za-z_]\w*=/.test(argv[i]) || ['env', 'sudo', 'command', 'time'].includes(argv[i]))) i++;
    if (argv[i]?.startsWith('$') && argv[i + 1] === '=') i += 2;
    if (i >= argv.length) return;
    // PowerShell can write a file without invoking an executable. Only
    // recognize the method at the command position, never its arguments.
    if (i === literalFileAt && /^\[(?:System\.)?IO\.File\]::(?:WriteAll(?:Text|Bytes|Lines)|AppendAll(?:Text|Lines))\(/i.test(argv[i])) {
      writesFile = true;
    }
    const program = executable(argv[i++]);
    if (depth < 2 && /^(?:sh|bash|zsh|pwsh|powershell|cmd)$/i.test(program)) {
      const option = argv.findIndex((v, n) => n >= i && /^(?:-l?c|-command|\/c)$/i.test(v));
      if (option >= 0 && argv[option + 1]) {
        shellLabel ??= commandLabel(program);
        return shell(argv[option + 1], depth + 1);
      }
    }
    if (/^(?:git|npm|pnpm|yarn)$/i.test(program)) {
      while (i < argv.length && argv[i].startsWith('-')) {
        i += /^(?:-C|-c|--git-dir|--work-tree|--prefix|--cwd|--dir|-w|--workspace)$/.test(argv[i]) ? 2 : 1;
      }
    }
    const label = commandLabel(program, argv.slice(i, i + 2));
    if (label && commands.size < 6) commands.add(label);
  }
  // Split simple shell commands at unquoted operators. Stop before a heredoc
  // body and treat quoted scripts as data except for explicit shell -c argv.
  function shell(text, depth) {
    if (!bounded(text)) return;
    const argv = [];
    let word = '', quote = '', redirect = false, literalFileAt;
    function flush() {
      if (word && argv.length < 32) argv.push(word);
      word = '';
    }
    function run() {
      flush();
      command(argv, depth, literalFileAt);
      if (redirect && commands.size < 6) commands.add('file_write');
      argv.length = 0;
      redirect = false;
      literalFileAt = undefined;
    }
    for (let i = 0; i < text.length && commands.size < 6; i++) {
      const ch = text[i], next = text[i + 1];
      if (ch === '\\' && quote !== "'" && next && /[\s'"&|;#]/.test(next)) {
        word += text[++i];
      } else if (quote) {
        if (ch === quote) quote = '';
        else word += ch;
      } else if (ch === '@' && (next === '"' || next === "'") && /[\r\n]/.test(text[i + 2])) {
        // PowerShell here-strings can contain arbitrary scripts, patches or
        // examples. Only resume at the literal terminator before a pipeline.
        const end = text.indexOf('\n' + next + '@', i + 2);
        if (end < 0) break;
        i = end + 2;
        word += '@';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '#' && !word) {
        i = text.indexOf('\n', i);
        if (i < 0) break;
        run();
      } else if (ch === '<' && next === '<') break;
      else if (ch === '>' && next === '&') i++;
      else if (ch === '>') { flush(); redirect = true; }
      else if (/[&|;\n]/.test(ch)) run();
      else if (/\s/.test(ch)) flush();
      else {
        if (!word && ch === '[' && literalFileAt === undefined) literalFileAt = argv.length;
        word += ch;
      }
    }
    if (!quote) run();
  }
  if (Array.isArray(value) && value.length <= 128 && Array.from(value).every(v => bounded(v) || v === '') &&
      value.reduce((total, arg) => total + arg.length, 0) <= 32768) command(value, 0);
  else shell(value, 0);
  // Previously uploaded labels are immutable. Fill only empty native
  // records, preserving existing arrays and direct wrapper projections.
  if (native && !commands.size && (writesFile || shellLabel)) return [writesFile ? 'file_write' : shellLabel];
  return [...commands];
}

// Only a direct call with a literal first argument can establish a command.
// Stored helpers, interpolation and other JavaScript require native item data.
function wrapper(input) {
  if (!bounded(input)) return [];
  const call = /^\s*(?:\/\/ @exec:[^\n]*\n\s*)?(?:(?:const|let|var)\s+\w+\s*=\s*|(?:text|image)\s*\(\s*)?(?:await\s+)?tools\.(exec_command|apply_patch|write_stdin|view_image)\s*\(/.exec(input);
  if (!call) return [];
  if (call[1] !== 'exec_command') return [call[1]];
  const start = /^\s*\{\s*(?:cmd|["']cmd["'])\s*:\s*(["'\x60])/.exec(input.slice(call[0].length));
  if (!start) return ['exec_command'];
  const quote = start[1];
  let cmd = '';
  for (let i = call[0].length + start[0].length; i < input.length; i++) {
    const ch = input[i];
    if (ch === quote) {
      if (!/^\s*[,}]/.test(input.slice(i + 1))) break;
      const labels = commandNames(cmd);
      if (labels.length) return labels;
      break;
    }
    if (quote === '\x60' && ch === '$' && input[i + 1] === '{') break;
    if (ch === '\\') {
      const code = input[++i];
      if (!code || !/^[\\'"\x60nrt]$/.test(code)) break;
      cmd += ({n:'\n', r:'\r', t:'\t'})[code] ?? code;
    } else cmd += ch;
  }
  return ['exec_command'];
}

export function actionDetails(payload) {
  if (!record(payload) || payload.channel === 'analysis') return;
  const p = ['item_started', 'item_completed'].includes(payload.type) ? payload.item : payload;
  if (!record(p) || p.channel === 'analysis' || ['Reasoning', 'reasoning', 'message', 'AgentMessage', 'UserMessage'].includes(p.type)) return;
  const name = toolName(p);
  if (!name) return;
  const detail = {name};
  if (name.startsWith('web')) {
    const sources = webSources(p, argumentsObject(p));
    if (sources.length) detail.sources = sources;
  } else if (shellTools.has(name) || name === 'functions.exec') {
    const args = argumentsObject(p);
    const commands = name === 'functions.exec' ? wrapper(p.input)
      : commandNames(p.command ?? args?.cmd ?? args?.command ?? (p.type === 'custom_tool_call' ? p.input : undefined),
        p.type === 'CommandExecution');
    if (commands.length) detail.commands = commands;
  }
  return detail;
}
