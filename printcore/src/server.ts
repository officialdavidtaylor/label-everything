import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { ZodType } from 'zod';
import { claimRequest, leftoverLabel, maxCopies, outcomeRequest, requestKey } from '../../contracts/print.ts';
import { renderLabel } from './leftovers.ts';
import { check, Problem } from './problem.ts';
import { proxyApp } from './proxy.ts';
import type { Queue } from './queue.ts';
import type { Credentials } from './config.ts';

const claimPath = '/v1/agent/claim';
const submitPath = '/api/v1/print-leftover-label';
const documentPath = '/v1/documents';
const statusPath = /^\/v1\/jobs\/([a-f0-9]{32})$/;
const outcomePath = /^\/v1\/agent\/jobs\/([a-f0-9]{32})\/outcome$/;

function reply(res: ServerResponse, status: number, value?: unknown) {
  if (status === 204) {
    res.writeHead(status, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }
  const body = value === undefined ? '' : JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body), 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}

function parse<T>(schema: ZodType<T>, input: unknown, message: string) {
  const result = schema.safeParse(input);
  check(result.success, 400, message);
  return result.data;
}

async function readBody(req: IncomingMessage, type: string, limit: number) {
  const mediaType = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
  check(mediaType === type, 415, type === 'application/json' ? 'JSON required' : 'PDF required');
  const length = req.headers['content-length'];
  check(length && /^\d+$/.test(length), 411, 'Content-Length required');
  const size = Number(length);
  check(size > 0 && size <= limit, 413, 'Body is empty or too large');
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of req) {
    received += chunk.length;
    check(received <= size, 400, 'Body exceeds Content-Length');
    chunks.push(chunk);
  }
  check(received === size, 400, 'Incomplete body');
  return Buffer.concat(chunks, size);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const body = await readBody(req, 'application/json', 8192);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    throw new Problem(400, 'Invalid JSON');
  }
}

function fingerprint(path: string, copies: number, content: string | Buffer) {
  return createHash('sha256').update(`${path}/${copies}/`).update(content).digest('hex');
}

// Preserve the stored submission fingerprints across the server upgrade.
function canonicalLabel(payload: Record<string, unknown>) {
  return JSON.stringify(payload, Object.keys(payload).sort()).replace(/[\x7f-\uffff]/g, (char) =>
    '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function createPrintServer({ queue, credentials, pwaUpstream }: {
  queue: Queue; credentials: Credentials; pwaUpstream?: URL;
}) {
  const authorized = credentials.map(({ sha256, ...credential }) => ({ ...credential, digest: Buffer.from(sha256, 'hex') }));

  function identity(req: IncomingMessage, role: 'submit' | 'agent') {
    const header = req.headers.authorization;
    check(header !== undefined && header.startsWith('Bearer ') && header.length <= 512, 401, 'Bearer credential required');
    const digest = createHash('sha256').update(header.slice(7)).digest();
    const credential = authorized.find((entry) => timingSafeEqual(entry.digest, digest));
    check(credential, 401, 'Invalid credential');
    check(credential.role === role, 403, 'Credential has a different role');
    return credential.printer;
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = req.url ?? '/';
    const path = url.split('?', 1)[0];
    const method = req.method;
    if (pwaUpstream && (method === 'GET' || method === 'HEAD')) {
      if (path === '/app') {
        res.writeHead(308, { Location: '/app/' + url.slice(path.length) });
        return res.end();
      }
      if (path.startsWith('/app/')) {
        try {
          return await proxyApp(req, res, pwaUpstream);
        } catch {
          throw new Problem(502, 'Label app unavailable');
        }
      }
    }
    if (method === 'GET' && path === '/healthz') {
      queue.ping();
      return reply(res, 200, { ok: true });
    }
    const status = statusPath.exec(path);
    if (method === 'GET' && status) {
      return reply(res, 200, queue.get(identity(req, 'submit'), status[1]));
    }
    if (method === 'POST' && (path === submitPath || path === documentPath)) {
      const printer = identity(req, 'submit');
      const key = parse(requestKey, req.headers['idempotency-key'] ??
        (path === submitPath ? randomUUID().replaceAll('-', '') : undefined), 'Invalid Idempotency-Key');
      if (path === submitPath) {
        const payload = parse(leftoverLabel, await readJson(req), 'Enter valid label text, quantity, date prefix, and date');
        const copies = payload.quantity ?? 1;
        const pdf = renderLabel(payload);
        return reply(res, 202, queue.submit(printer, key, fingerprint(path, copies, canonicalLabel(payload)), pdf, copies));
      }
      const pdf = await readBody(req, 'application/pdf', 1024 * 1024);
      const header = req.headers['x-copies'] ?? '1';
      const copies = Number(header);
      check(typeof header === 'string' && /^[+-]?\d+$/.test(header.trim()) && copies >= 1 && copies <= maxCopies &&
        pdf.subarray(0, 5).toString() === '%PDF-' && pdf.subarray(-1024).includes('%%EOF'), 400, 'Expected a PDF and 1 to 20 copies');
      return reply(res, 202, queue.submit(printer, key, fingerprint(path, copies, pdf), pdf, copies));
    }
    const outcome = outcomePath.exec(path);
    if (method === 'POST' && (path === claimPath || outcome)) {
      const printer = identity(req, 'agent');
      const json = await readJson(req);
      if (!outcome) {
        const input = parse(claimRequest, json, 'Invalid agent identity or job ID');
        const claim = queue.claim(printer, input.agent, input.job_id);
        return claim ? reply(res, 200, claim) : reply(res, 204);
      }
      const input = parse(outcomeRequest, json, 'Invalid outcome');
      check(input.state !== 'printed' || input.cups_id, 400, 'Printed jobs require a spool ID');
      const { completed_copies: completed, cups_ids: receipts } = input;
      if (completed != null || receipts != null) {
        check(completed != null && receipts != null && completed <= receipts.length &&
          (receipts.at(-1) ?? '') === input.cups_id, 400, 'Invalid copy counts or spool IDs');
      }
      return reply(res, 200, queue.finish(printer, outcome[1], input));
    }
    return reply(res, 404, { error: 'Route not found' });
  }

  return createServer({ requestTimeout: 15_000, headersTimeout: 10_000, connectionsCheckingInterval: 1000 },
    (req, res) => {
      void handle(req, res).catch((error: unknown) => {
        if (res.destroyed) return;
        if (res.headersSent) {
          res.destroy();
        } else if (error instanceof Problem) {
          reply(res, error.status, { error: error.message });
        } else {
          console.error('Print request failed', error);
          reply(res, 500, { error: 'Internal server error' });
        }
      });
    });
}
