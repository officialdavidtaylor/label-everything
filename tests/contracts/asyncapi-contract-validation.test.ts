import { deepEqual, equal, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';
import { jobReady } from '../../contracts/print.ts';

test('the print core advertises a retained, at-least-once queue-head hint', () => {
  const spec = parse(readFileSync(new URL('../../contracts/asyncapi.yaml', import.meta.url), 'utf8'));
  deepEqual(Object.keys(spec.channels), ['label-everything/v1/printers/{id}/ready']);
  const { publish } = spec.channels['label-everything/v1/printers/{id}/ready'];
  deepEqual(publish.bindings.mqtt, { qos: 1, retain: true });
  deepEqual(publish.message.payload.required, Object.keys(jobReady.shape));
  const { pattern } = publish.message.payload.properties.jobId;
  ok(new RegExp(pattern).test('a'.repeat(32)));
  equal(jobReady.safeParse({ jobId: 'a'.repeat(31) }).success, false);
});
