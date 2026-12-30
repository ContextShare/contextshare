import { createStatsRecorder } from './stats-sync.mjs';

// Installing this entry point explicitly opts native, registered sessions into
// transcript sync. The device Stats choice is checked again before each send.
export const ContextShareStats = async ({client}, {record} = {}) => {
  const {schedule, cancel, flush, dispose} = createStatsRecorder(client, record);
  return {
    dispose,
    flush,
    event: ({event}) => {
      if (event.type === 'server.instance.disposed') return dispose();
      if (event.type === 'session.deleted') return cancel(event.properties?.info?.id);
      if (event.type === 'session.idle' ||
          (event.type === 'session.status' && event.properties?.status?.type === 'idle')) {
        return schedule(event.properties?.sessionID);
      }
    },
  };
};
