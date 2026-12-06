import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { printJob } from '../../contracts/print.ts';
import { renderLabel } from '../../printcore/src/leftovers.ts';
import { Queue } from '../../printcore/src/queue.ts';
import { createPrintServer } from '../../printcore/src/server.ts';

const agent = 'a'.repeat(32);
const submitPath = '/api/v1/print-leftover-label';
const claimPath = '/v1/agent/claim';
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const credentials = [
  { sha256: digest('submit'), printer: 'kitchen', role: 'submit' },
  { sha256: digest('agent'), printer: 'kitchen', role: 'agent' },
  { sha256: digest('other'), printer: 'other', role: 'submit' },
] as const;

async function listen(server: Server, t: TestContext) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

async function setup(t: TestContext, queue = new Queue(':memory:'), pwaUpstream?: URL) {
  const base = await listen(createPrintServer({ queue, credentials: [...credentials], pwaUpstream }), t);
  t.after(() => queue.close());
  const request = (path: string, token: string, value?: unknown, key?: string) => {
    const pdf = Buffer.isBuffer(value);
    return fetch(base + path, {
      method: value === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': pdf ? 'application/pdf' : 'application/json',
        ...(key && { 'Idempotency-Key': key }),
      },
      body: pdf ? new Uint8Array(value) : value === undefined ? undefined : JSON.stringify(value),
    });
  };
  return { base, request, queue };
}

test('Shortcut submission, claim, and per-copy CUPS confirmation share one durable job', async (t) => {
  const { request, queue } = await setup(t);
  const label = { labelText: 'Café soup', date: '2024-02-29', dateDescriptor: 'packed:', quantity: 2 };
  const submissions = await Promise.all(Array.from({ length: 4 }, () => request(submitPath, 'submit', label, 'same')));
  assert.ok(submissions.every((result) => result.status === 202));
  const jobs = await Promise.all(submissions.map(async (result) => printJob.parse(await result.json())));
  const [job] = jobs;
  assert.ok(jobs.every(({ id, state }) => id === job.id && state === 'queued'));
  const jobPath = '/v1/jobs/' + job.id;
  const outcomePath = '/v1/agent/jobs/' + job.id + '/outcome';
  assert.equal((await request(jobPath, 'other')).status, 404);
  assert.equal((await request(claimPath, 'submit', { agent })).status, 403);
  assert.equal((await request(jobPath, 'missing')).status, 401);
  assert.equal((await request(submitPath, 'submit', { ...label, date: '2024-02-28' }, 'same')).status, 409);
  assert.equal((await request(claimPath, 'agent', { agent, job_id: 'f'.repeat(32) })).status, 204);
  const claim = await (await request(claimPath, 'agent', { agent, job_id: job.id })).json();
  assert.equal(claim.id, job.id);
  assert.equal(claim.copies, 2);
  const pdf = Buffer.from(claim.pdf, 'base64').toString();
  assert.match(pdf, /\/MediaBox \[0 0 153 72\]/);
  assert.ok(pdf.includes(Buffer.from('packed: 2024-02-29').toString('hex')));
  assert.ok(pdf.includes('436166e920736f7570'));
  assert.deepEqual(await (await request(claimPath, 'agent', { agent })).json(), claim);
  assert.equal((await request(claimPath, 'agent', { agent: 'b'.repeat(32) })).status, 409);
  assert.equal(printJob.parse(await (await request(jobPath, 'submit')).json()).state, 'claimed');

  const outcome = { agent, state: 'printed', cups_id: 'dymo-2', detail: 'CUPS confirmed 2 of 2 copies',
    completed_copies: 2, cups_ids: ['dymo-1', 'dymo-2'] };
  assert.equal((await request(outcomePath, 'agent', { ...outcome, completed_copies: 1 })).status, 400);
  const finished = printJob.parse(await (await request(outcomePath, 'agent', outcome)).json());
  assert.equal(finished.state, 'printed');
  assert.equal(finished.completed_copies, 2);
  assert.deepEqual(await (await request(outcomePath, 'agent', outcome)).json(), finished);
  assert.deepEqual(await (await request(jobPath, 'submit')).json(), finished);
  assert.deepEqual(queue.readyJobs(), new Map());
});

test('independent PDF submissions and uncertain output keep each printer scoped', async (t) => {
  const { request, queue } = await setup(t);
  const pdf = renderLabel({ labelText: 'Soup' }, '2026-12-06');
  assert.ok(pdf.includes(Buffer.from(Buffer.from('made: 2026-12-06').toString('hex'))));
  const result = await request('/v1/documents', 'submit', pdf, 'pdf');
  assert.equal(result.status, 202);
  const first = printJob.parse(await result.json());
  const next = printJob.parse(await (await request(submitPath, 'submit', { labelText: 'Tomato soup' })).json());
  const other = printJob.parse(await (await request('/v1/documents', 'other', pdf, 'pdf')).json());
  assert.deepEqual(queue.readyJobs(), new Map([['kitchen', first.id], ['other', other.id]]));
  await request(claimPath, 'agent', { agent });
  const outcome = await request('/v1/agent/jobs/' + first.id + '/outcome', 'agent', {
    agent, state: 'uncertain', cups_id: 'dymo-1', detail: 'Unknown output',
    completed_copies: 0, cups_ids: ['dymo-1'],
  });
  assert.equal(outcome.status, 200);
  assert.equal(printJob.parse(await outcome.json()).state, 'uncertain');
  assert.equal(queue.readyJobs().get('kitchen'), next.id);
  for (const date of [null, 20240229, '20230228', '2023-W05-3', '2026-02-29', '2026-12-06T00:00:00Z']) {
    assert.equal((await request(submitPath, 'submit', { labelText: 'Soup', date })).status, 400);
  }
  assert.equal((await request('/v1/documents', 'submit', Buffer.from('invalid'), 'bad-pdf')).status, 400);
});

test('a pre-upgrade SQLite queue preserves claims, idempotency, and outcome replay', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'label-everything-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'existing.sqlite');
  const id = 'b'.repeat(32);
  const previous = new DatabaseSync(path);
  previous.exec(`
    CREATE TABLE jobs (
      id TEXT PRIMARY KEY, printer TEXT NOT NULL, request_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL, pdf BLOB, copies INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued', agent TEXT, cups_id TEXT, detail TEXT,
      created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      UNIQUE(printer, request_key)
    );
  `);
  const signature = digest(submitPath + '/1/{"labelText":"Caf\\u00e9 soup"}');
  previous.prepare('INSERT INTO jobs (id,printer,request_key,fingerprint,pdf,copies,state,agent) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, 'kitchen', 'existing-key', signature, Buffer.from('%PDF-old'), 1, 'claimed', agent);
  previous.close();

  const migrated = new Queue(path);
  assert.deepEqual(migrated.claim('kitchen', agent), { id, copies: 1, pdf: Buffer.from('%PDF-old').toString('base64') });
  migrated.close();

  const existing = new DatabaseSync(path);
  existing.prepare("UPDATE jobs SET state='printed', cups_id='dymo-é', detail='', completed_copies=1, cups_ids=?").run('["dymo-\\u00e9"]');
  existing.close();

  const { request } = await setup(t, new Queue(path));
  const replay = await request(submitPath, 'submit', { labelText: 'Café soup' }, 'existing-key');
  assert.equal(replay.status, 202);
  assert.equal(printJob.parse(await replay.json()).id, id);
  const outcome = await request('/v1/agent/jobs/' + id + '/outcome', 'agent', {
    agent, state: 'printed', cups_id: 'dymo-é', detail: '', completed_copies: 1, cups_ids: ['dymo-é'],
  });
  assert.equal(outcome.status, 200);
});

test('only the app routes proxy to the separate static upstream', async (t) => {
  const hits: string[] = [];
  const upstream = await listen(createServer((req, res) => {
    hits.push(req.url ?? '');
    assert.equal(req.headers.authorization, undefined);
    res.writeHead(200, { 'Content-Type': 'text/html', ETag: '"site-version"' });
    res.end('<h1>Print labels</h1>');
  }), t);
  const { base } = await setup(t, new Queue(':memory:'), new URL(upstream));
  const redirect = await fetch(base + '/app?from=home', { redirect: 'manual' });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('location'), '/app/?from=home');
  const page = await fetch(base + '/app/', { headers: { Authorization: 'Bearer submit' } });
  assert.equal(page.headers.get('etag'), '"site-version"');
  assert.match(await page.text(), /Print labels/);
  assert.equal((await fetch(base + '/app/assets/app.js', { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(base + '/app/', { method: 'POST' })).status, 404);
  assert.equal((await fetch(base + '/healthz')).status, 200);
  assert.deepEqual(hits, ['/app/', '/app/assets/app.js']);
});
