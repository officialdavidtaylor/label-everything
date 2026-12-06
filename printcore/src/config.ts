import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { printerId } from '../../contracts/print.ts';

const credentialList = z.array(z.object({
  printer: printerId,
  role: z.enum(['submit', 'agent']),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
})).min(1).refine((list) => new Set(list.map(({ sha256 }) => sha256)).size === list.length,
  'Credential digests must be unique');

const port = z.coerce.number().int().min(1).max(65535);
const envSchema = z.object({
  PORT: port.default(8080),
  LABEL_DATABASE: z.string().min(1),
  LABEL_CREDENTIALS: z.string().min(1),
  LABEL_MQTT_HOST: z.string().min(1).optional(),
  LABEL_MQTT_PORT: port.default(1883),
  LABEL_MQTT_USER: z.string().min(1).optional(),
  LABEL_MQTT_PASSWORD_FILE: z.string().min(1).optional(),
  LABEL_PWA_UPSTREAM: z.url({ protocol: /^https?$/ }).transform((url) => new URL(url)).refine((url) =>
    url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash, 'Use an HTTP origin').optional(),
});

export type Credentials = z.infer<typeof credentialList>;

export function readConfig(environment: NodeJS.ProcessEnv) {
  const env = envSchema.parse(environment);
  const credentials = credentialList.parse(JSON.parse(readFileSync(env.LABEL_CREDENTIALS, 'utf8')));
  const { LABEL_MQTT_HOST: host, LABEL_MQTT_USER: username, LABEL_MQTT_PASSWORD_FILE: passwordFile } = env;
  if (host && !(username && passwordFile)) {
    throw new Error('LABEL_MQTT_USER and LABEL_MQTT_PASSWORD_FILE are required with LABEL_MQTT_HOST');
  }
  return {
    port: env.PORT,
    database: env.LABEL_DATABASE,
    credentials,
    pwaUpstream: env.LABEL_PWA_UPSTREAM,
    mqtt: host && username && passwordFile ? {
      host, port: env.LABEL_MQTT_PORT, username, password: readFileSync(passwordFile, 'utf8').trim(),
    } : undefined,
  };
}
