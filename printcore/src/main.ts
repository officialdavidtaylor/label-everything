import { readConfig } from './config.ts';
import { startNotifications } from './notifications.ts';
import { Queue } from './queue.ts';
import { createPrintServer } from './server.ts';

process.umask(0o077);
const { port, database, credentials, pwaUpstream, mqtt } = readConfig(process.env);
const queue = new Queue(database);
const server = createPrintServer({ queue, credentials, pwaUpstream });
const notifications = mqtt ? startNotifications(new Set(credentials.map(({ printer }) => printer)),
  () => queue.readyJobs(), mqtt) : undefined;
if (notifications) queue.onChange = notifications.changed;

server.listen(port, '0.0.0.0', () => console.log(`Print server listening on port ${port}`));

function stop() {
  notifications?.close();
  server.close(() => queue.close());
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
