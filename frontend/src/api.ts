import { z, type ZodType } from 'zod';
import { jobId, leftoverLabel, printJob, requestKey, type LeftoverLabel } from '../../contracts/print.ts';

export const tokenSchema = z.string().min(1).max(505).regex(/^[\x21-\x7e]+$/);
const errorBody = z.object({ error: z.string() });
export const pendingPrint = z.object({
  key: requestKey,
  payload: leftoverLabel,
  credential: z.string().regex(/^[0-9a-f]{64}$/),
  id: jobId.optional(),
});
export type PendingPrint = z.infer<typeof pendingPrint>;

export class PrintApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function call(path: string, token: string, options: RequestInit = {}) {
  const timeout = new AbortController();
  const timer = window.setTimeout(() => timeout.abort(), 8000);
  try {
    const res = await fetch(path, {
      ...options,
      headers: { ...options.headers, Authorization: `Bearer ${token}` },
      signal: timeout.signal,
      cache: 'no-store',
      redirect: 'error',
    });
    const data: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const problem = errorBody.safeParse(data);
      throw new PrintApiError(res.status, problem.success ? problem.data.error : 'The print service is unavailable.');
    }
    return printJob.parse(data);
  } finally {
    window.clearTimeout(timer);
  }
}

export function submitLabel(token: string, payload: LeftoverLabel, key: string) {
  return call('/api/v1/print-leftover-label', token, {
    method: 'POST',
    body: JSON.stringify(payload),
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
  });
}

export function getPrintStatus(token: string, id: string) {
  return call(`/v1/jobs/${id}`, token);
}

export async function credentialDigest(token: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function readLocal<T>(key: string, schema: ZodType<T>): T | undefined {
  try {
    const value = localStorage.getItem(key);
    if (value !== null) return schema.parse(JSON.parse(value));
  } catch {
    return undefined;
  }
}

export function writeLocal(key: string, value: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
