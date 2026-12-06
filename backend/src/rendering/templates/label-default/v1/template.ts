import { z } from 'zod';

import type { PdfTemplateDefinition } from '../../../template-types.ts';
import { labelDefaultV1Assets } from './assets.ts';

const labelDefaultV1PayloadSchema = z.object({
  itemName: z.string().trim().min(1).max(64),
  datePrepared: z.string().trim().pipe(z.iso.date({ error: 'expected YYYY-MM-DD' })).optional(),
}).strict();

type LabelDefaultV1Payload = z.infer<typeof labelDefaultV1PayloadSchema>;

export const labelDefaultV1Template: PdfTemplateDefinition<
  LabelDefaultV1Payload,
  typeof labelDefaultV1Assets
> = {
  templateId: 'label-default',
  templateVersion: 'v1',
  payloadSchema: labelDefaultV1PayloadSchema,
  assets: labelDefaultV1Assets,
  layout: labelDefaultV1Assets.layout,
  buildLines(payload) {
    return [payload.itemName, `prepared: ${payload.datePrepared ?? todayIsoDate()}`];
  },
};

function todayIsoDate(): string {
  const today = new Date();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const day = String(today.getDate()).padStart(2, '0');
  return `${today.getFullYear()}-${month}-${day}`;
}
