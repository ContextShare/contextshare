import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

// Each named test owns its fixture and the cleanup registered with its test context.
export function testWith(setup) {
  return (name, run) => test(name, async t => run(await setup(t)));
}

// Check only the listed fields, preserving strict equality even for undefined.
export function assertFields(actual, expected, label) {
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(actual[key], value, label ? label + '.' + key : key);
  }
}

export async function temporaryDirectory(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

export async function loopback(t, reply) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    res.end(await reply(req.url, body, res));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}

const exec = promisify(execFile);
export function runCli(script, args, options) {
  const cli = fileURLToPath(new URL('./bin/' + script + '.mjs', import.meta.url));
  return exec(process.execPath, [cli, ...args], options);
}
