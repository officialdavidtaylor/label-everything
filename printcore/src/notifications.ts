import { connect, type IClientOptions } from 'mqtt';
import { jobReady } from '../../contracts/print.ts';

export function startNotifications(printers: ReadonlySet<string>, readyJobs: () => ReadonlyMap<string, string>,
  options: Pick<IClientOptions, 'host' | 'port' | 'username' | 'password'>) {
  const client = connect({ ...options, protocol: 'mqtt', protocolVersion: 5, reconnectPeriod: 5000 });
  const published = new Map<string, string | undefined>();
  let generation = 0;
  let changed = false;
  let busy = false;
  let stopped = false;
  let next: ReturnType<typeof setTimeout> | undefined;

  function schedule(delay = 0) {
    changed = true;
    if (stopped || busy || next || !client.connected) return;
    next = setTimeout(() => {
      next = undefined;
      void flush();
    }, delay);
  }

  async function flush() {
    if (stopped || !client.connected) return;
    changed = false;
    busy = true;
    const session = generation;
    let retryDelay = 0;
    try {
      const heads = readyJobs();
      for (const printer of printers) {
        if (stopped || !client.connected || session !== generation) break;
        const id = heads.get(printer);
        if (published.has(printer) && published.get(printer) === id) continue;
        const message = id ? JSON.stringify(jobReady.parse({ jobId: id })) : '';
        const topic = `label-everything/v1/printers/${printer}/ready`;
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            client.publishAsync(topic, message, { qos: 1, retain: true }),
            new Promise((_, reject) => {
              timeout = setTimeout(() => {
                if (session === generation) client.stream.destroy();
                reject(new Error('MQTT acknowledgement timed out'));
              }, 5000);
            }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
        if (session === generation) published.set(printer, id);
      }
    } catch (error) {
      if (!stopped) console.error('Retrying print queue notifications', error);
      changed = true;
      retryDelay = 5000;
    } finally {
      busy = false;
      if (changed) schedule(retryDelay);
    }
  }

  client.on('error', (error) => console.error('MQTT connection error', error.message));
  client.on('connect', () => {
    generation += 1;
    published.clear();
    schedule();
  });

  return {
    changed: () => schedule(),
    close: () => {
      stopped = true;
      clearTimeout(next);
      client.end(true);
    },
  };
}
