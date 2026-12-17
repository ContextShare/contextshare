import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { main as instance } from './bin/pcp-instance.mjs';

const exec = promisify(execFile);
test('the plugin ships no browser launch listener or terminal launcher', async () => {
  for (const path of ['bin/pcp-launcher.mjs','lib/native-launch.mjs'])
    await assert.rejects(access(new URL(path,import.meta.url)),{code:'ENOENT'});
});

test('legacy output paths are rejected before any configuration or transcript is written', async t => {
  const dir = await mkdtemp(join(tmpdir(),'pcp-no-export-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await assert.rejects(instance(['handoff','--key','device:codex:id',
    '--output',join(dir,'history.md'),'--config',join(dir,'missing.json')]),
    {code:'ERR_PARSE_ARGS_UNKNOWN_OPTION'});
  for (const [script, ...args] of [
    ['pcp-sync','resume','--session','ses_test'],
    ['pcp-resume','--key','device:codex:id'],
  ]) {
    const cli = fileURLToPath(new URL('./bin/'+script+'.mjs',import.meta.url));
    await assert.rejects(exec(process.execPath,[cli,...args,'--output',join(dir,'history.md'),
      '--config',join(dir,'missing.json')]), /Unknown option.*--output/);
  }
  assert.deepEqual(await readdir(dir),[]);
});
