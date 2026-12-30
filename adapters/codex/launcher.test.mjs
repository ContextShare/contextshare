import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { runCli, temporaryDirectory } from './adapter-fixture.mjs';
import { main as instance } from './bin/pcp-instance.mjs';

test('the plugin ships no browser launch listener or terminal launcher', async () => {
  for (const path of ['bin/pcp-launcher.mjs','lib/native-launch.mjs'])
    await assert.rejects(access(new URL(path,import.meta.url)),{code:'ENOENT'});
});

test('legacy output paths are rejected before any configuration or transcript is written', async t => {
  const dir = await temporaryDirectory(t, 'pcp-no-export-');
  await assert.rejects(instance(['handoff','--key','device:codex:id',
    '--output',join(dir,'history.md'),'--config',join(dir,'missing.json')]),
    {code:'ERR_PARSE_ARGS_UNKNOWN_OPTION'});
  for (const [script, ...args] of [
    ['pcp-sync','resume','--session','ses_test'],
    ['pcp-resume','--key','device:codex:id'],
  ]) {
    await assert.rejects(runCli(script, [...args, '--output', join(dir, 'history.md'),
      '--config',join(dir,'missing.json')]), /Unknown option.*--output/);
  }
  assert.deepEqual(await readdir(dir),[]);
});
