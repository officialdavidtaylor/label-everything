import { useRef, useState } from 'react';
import type { LeftoverLabel, PrintJob } from '../../contracts/print.ts';
import { credentialDigest, getPrintStatus, pendingPrint, PrintApiError, readLocal, submitLabel, writeLocal, type PendingPrint } from './api';

const pendingKey = 'leftover-labels.active-print';
const wait = (delay: number) => new Promise((resolve) => window.setTimeout(resolve, delay));

export type PrintDialog =
  | { kind: 'working' | 'paused' | 'error'; message: string; needsToken?: boolean }
  | { kind: 'printed' | 'failed' | 'uncertain'; message: string; detail?: string };

function terminalDialog(job: PrintJob): PrintDialog | undefined {
  if (job.state === 'printed') {
    return { kind: 'printed', message: job.copies === 1 ? 'The printer confirmed 1 label.' :
      `The printer confirmed all ${job.copies} labels.` };
  }
  if (job.state === 'failed' || job.state === 'uncertain') {
    const count = job.completed_copies;
    const confirmed = count == null ? '' : `The printer confirmed ${count} of ${job.copies} labels. `;
    return { kind: job.state, message: confirmed + 'Check the printer before sending this label again.',
      detail: job.detail ?? undefined };
  }
}

function isDefinitive(error: unknown) {
  return error instanceof PrintApiError && [400, 401, 403, 404, 409, 411, 413, 415, 422].includes(error.status);
}

export function usePrint(token: string) {
  const [pending, setPending] = useState(() => readLocal(pendingKey, pendingPrint));
  const [dialog, setDialog] = useState<PrintDialog>();
  const running = useRef(false);

  function persist(attempt: PendingPrint | undefined) {
    writeLocal(pendingKey, attempt);
    setPending(attempt);
  }

  async function print(payload?: LeftoverLabel) {
    if (!token || running.current || (!pending && !payload)) return;
    running.current = true;
    let attempt = pending;
    setDialog({ kind: 'working', message: attempt?.id ? 'Checking the printer…' : 'Sending your label…' });

    try {
      let job: PrintJob | undefined;
      if (!attempt?.id) {
        const credential = await credentialDigest(token);
        if (attempt && attempt.credential !== credential) {
          setDialog({ kind: 'paused', needsToken: true,
            message: 'Use the original submission token to recover this print.' });
          return;
        }
        if (!attempt && payload) {
          attempt = { key: crypto.randomUUID(), payload, credential };
          persist(attempt);
        }
        if (!attempt) return;
        try {
          job = await submitLabel(token, attempt.payload, attempt.key);
        } catch (error) {
          if (isDefinitive(error)) {
            const rejectedInput = error instanceof PrintApiError && [400, 411, 413, 415, 422].includes(error.status);
            if (!pending || rejectedInput) persist(undefined);
            throw error;
          }
          setDialog({ kind: 'paused',
            message: 'The server may have received the label. Check again to recover the same print.' });
          return;
        }
        attempt = { ...attempt, id: job.id };
        persist(attempt);
      }

      const id = attempt.id;
      if (!id) return;
      let statusUnavailable = false;
      let delay = 1250;
      const deadline = Date.now() + 55_000;
      while (true) {
        if (job) {
          const terminal = terminalDialog(job);
          if (terminal) {
            persist(undefined);
            setDialog(terminal);
            return;
          }
          setDialog({ kind: 'working', message: job.state === 'claimed' ?
            'Waiting for the printer to confirm output…' : 'Waiting for the printer to pick up your label…' });
        }
        if (Date.now() >= deadline) {
          setDialog({ kind: 'paused', message: statusUnavailable ?
            'The latest printer status is unavailable. Your job may still finish.' :
            job?.state === 'queued' ? 'Your job is still in the queue.' : 'The printer is still processing your label.' });
          return;
        }
        if (job || statusUnavailable) await wait(delay);
        try {
          job = await getPrintStatus(token, id);
          statusUnavailable = false;
          delay = Math.min(delay + 250, 2500);
        } catch (error) {
          if (isDefinitive(error)) throw error;
          job = undefined;
          statusUnavailable = true;
          delay = Math.min(delay * 2, 5000);
          setDialog({ kind: 'working', message: 'Reconnecting to check the printer…' });
        }
      }
    } catch (error) {
      const needsToken = error instanceof PrintApiError && [401, 403].includes(error.status);
      setDialog({ kind: 'error', needsToken, message: needsToken ? 'The printer rejected this submission token.' :
        error instanceof PrintApiError ? error.message : 'Couldn’t check the print. Try again.' });
    } finally {
      running.current = false;
    }
  }

  return { pending, dialog, print, dismiss: () => setDialog(undefined) };
}
