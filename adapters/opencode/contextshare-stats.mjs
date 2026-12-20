import { nativeSession } from './stats-events.mjs';
import { syncOpenCode } from './stats-sync.mjs';

// Installing this entry point explicitly opts native, registered sessions into
// transcript sync. The device Stats choice is checked again before each send.
export const ContextShareStats = async ({client}, {record = syncOpenCode} = {}) => {
  const jobs = new Map();
  let disposed = false;
  function dispose() {
    disposed = true;
    jobs.clear();
  }
  return {
    dispose,
    flush: () => Promise.allSettled([...jobs.values()].map(job => job.promise)),
    event: ({event}) => {
      if (event.type === 'server.instance.disposed') return dispose();
      if (event.type === 'session.deleted') {
        jobs.delete(event.properties?.info?.id);
        return;
      }
      const id = event.properties?.sessionID;
      if (disposed || !nativeSession(id)) return;
      if (event.type !== 'session.idle' &&
          !(event.type === 'session.status' && event.properties.status?.type === 'idle')) return;
      const current = jobs.get(id);
      if (current) {
        current.refresh = true;
        return current.promise;
      }
      const job = {};
      jobs.set(id, job);
      const active = () => !disposed && jobs.get(id) === job;
      job.promise = (async () => {
        do {
          job.refresh = false;
          try {
            await record(client, id, {active});
          } catch {
            // Network and SDK errors can contain auth headers or transcript
            // content. Retry unfinished batches on the next idle notification.
            if (active()) console.warn('ContextShare OpenCode sync incomplete. Will retry on the next idle event.');
          }
        } while (active() && job.refresh);
      })().finally(() => {
        if (active()) jobs.delete(id);
      });
      return job.promise;
    },
  };
};
