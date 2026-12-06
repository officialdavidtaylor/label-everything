import { deepEqual, equal, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import SwaggerParser from '@apidevtools/swagger-parser';
import { parse } from 'yaml';
import { leftoverLabel, maxCopies, printJob } from '../../contracts/print.ts';

const contract = new URL('../../contracts/openapi.yaml', import.meta.url);

test('the deployed print API contract is valid OpenAPI', async () => {
  await SwaggerParser.validate(contract.pathname);
});

test('the shared browser schemas describe the Shortcut and the durable outcomes', () => {
  const spec = parse(readFileSync(contract, 'utf8'));
  const label = spec.paths['/api/v1/print-leftover-label'].post.requestBody.content['application/json'].schema;
  deepEqual(Object.keys(label.properties), Object.keys(leftoverLabel.shape));
  equal(label.properties.date.format, 'date');
  equal(maxCopies, label.properties.quantity.maximum);
  deepEqual(spec.components.schemas.Job.properties.state.enum, printJob.shape.state.options);
  ok(leftoverLabel.safeParse({ labelText: 'Soup', date: '2024-02-29' }).success);
  equal(leftoverLabel.safeParse({ labelText: 'Soup', date: '2026-02-29' }).success, false);
});
