import { z } from 'zod';

export const jobId = z.string().regex(/^[a-f0-9]{32}$/);
export const printerId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
export const requestKey = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
export const maxCopies = 20;
export const defaultDatePrefix = 'made:';
export const labelDate = z.iso.date().refine((date) => !date.startsWith('0000'), 'Choose a valid date.');

const terminalState = z.enum(['printed', 'failed', 'uncertain']);
const copyCount = z.number().int().min(1).max(maxCopies);
const completedCount = z.number().int().min(0).max(maxCopies);
const stringLength = (value: string) => [...value].length;

export const leftoverLabel = z.strictObject({
  labelText: z.string().refine((text) => {
    const count = stringLength(text.trim());
    return count >= 1 && count <= 80;
  }, 'Enter 1 to 80 characters for the label.'),
  quantity: copyCount.optional(),
  dateDescriptor: z.string().refine((value) => stringLength(value) <= 20, 'Use up to 20 characters.').optional(),
  date: labelDate.optional(),
});

export const claimRequest = z.object({ agent: jobId, job_id: jobId.nullish() });
export const outcomeRequest = z.object({
  agent: jobId,
  state: terminalState,
  cups_id: z.string().max(120),
  detail: z.string().max(240),
  completed_copies: completedCount.nullish(),
  cups_ids: z.array(z.string().min(1).max(120)).max(maxCopies).nullish(),
});

export const printJob = z.object({
  id: jobId,
  printer: printerId,
  state: z.enum(['queued', 'claimed', ...terminalState.options]),
  copies: copyCount,
  created: z.iso.datetime(),
  cups_id: z.string().nullable(),
  detail: z.string().nullable(),
  completed_copies: completedCount.nullish(),
  cups_ids: z.array(z.string()).nullish(),
});

export const jobReady = z.strictObject({ jobId });
export type PrintJob = z.infer<typeof printJob>;
export type LeftoverLabel = z.infer<typeof leftoverLabel>;
export type Outcome = z.infer<typeof outcomeRequest>;
