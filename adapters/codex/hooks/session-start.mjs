import { failedHook, instanceHook } from './instance-hook.mjs';
import { launch, close, updateActivity } from './codex-watch.mjs';
import { settings } from './presence.mjs';
import { register } from './registration.mjs';
export { register } from './registration.mjs';
import { pathToFileURL } from 'node:url';

async function main() {
  let payload;
  try {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    payload = JSON.parse(input);
    // Let stdout drain, including long prompts with both instructions and L1.
    if (await instanceHook(payload)) return;
    const { config, token } = await settings();
    if (payload.hook_event_name === 'SessionEnd') await close(payload.session_id, config, token);
    else if (['Stop', 'UserPromptSubmit'].includes(payload.hook_event_name)) await updateActivity(payload, config, token);
    else if (payload.hook_event_name === 'SessionStart') {
      // Keep a verified thread retrying if PCP was offline at startup. Without
      // an identifiable owner the one-shot hook still surfaces the actual error.
      let remoteId = '';
      try {
        remoteId = await register(payload, config, token);
      } catch (err) {
        if (!(await launch(payload, remoteId, config, token))) throw err;
        return;
      }
      await launch(payload, remoteId, config, token);
    }
  } catch (err) {
    const output = failedHook(payload, err);
    if (output) {
      // Codex consumes additionalContext only on a successful hook exit.
      process.stdout.write(JSON.stringify(output) + '\n');
    } else {
      console.error('Unable to synchronize session: Codex lifecycle / hook - configuration, authorization or transcript processing failed; inspect private sync diagnostics.');
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
