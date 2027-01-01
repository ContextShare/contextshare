import { createOpenCodeRuns } from '../core/task-context.mjs';

export const PcpTaskContext = async ({client,directory}) => {
  const runs = createOpenCodeRuns();
  return {
    'experimental.chat.system.transform': async ({sessionID:id},output) => {
      if (!id) return;
      try {
        const {data} = await client.session.get({path:{id}});
        if (!data || data.metadata?.imported) return;
        const text = await runs.read(id, data.parentID, data.directory || directory);
        output.system.push(text);
      } catch {
        runs.reset(id);
        output.system.push(runs.unavailable);
        console.warn('Unable to load shared goals: OpenCode / PCP connection or lease unavailable.');
      }
    },
    event: async ({event}) => {
      if (event.type === 'session.compacted') runs.reset(event.properties.sessionID);
      if (event.type === 'session.deleted') await runs.close(event.properties.info.id);
      if (event.type === 'server.instance.disposed') await runs.dispose();
    },
  };
};
