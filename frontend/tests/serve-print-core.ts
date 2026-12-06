import { createHash } from 'node:crypto';
import { Queue } from '../../printcore/src/queue.ts';
import { createPrintServer } from '../../printcore/src/server.ts';

const sha256 = (token: string) => createHash('sha256').update(token).digest('hex');
const server = createPrintServer({
  queue: new Queue(':memory:'),
  credentials: [
    { printer: 'test-dymo', role: 'submit', sha256: sha256('test-submit') },
    { printer: 'test-dymo', role: 'agent', sha256: sha256('test-agent') },
  ],
});
server.listen(8097, '127.0.0.1');
