import { z } from 'zod';
import type { FieldKey, KeyRing } from './field-crypto.js';

/** Version reported by /api/health. Bumped with the package. */
export const SERVER_VERSION = '0.1.0';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  HOST: z.string().min(1).default('0.0.0.0'),
  DATABASE_URL: z.string().min(1),
  /** Set when more than one process serves the beta: pending pairing state lives there. */
  REDIS_URL: z.string().url().optional(),
  /** Comma-separated addresses that may read the operator overview. Unset means the route is absent. */
  OPERATOR_EMAILS: z.string().optional(),
  /** Where the dashboard is served, when it is not the same origin as the API. */
  WEB_BASE_URL: z.string().url().optional(),
  /**
   * What a scraper presents to read /metrics. Unset keeps the numbers on the machine that serves
   * them; set it as soon as anything scrapes from another host.
   */
  METRICS_TOKEN: z.string().min(16).optional(),
  SESSION_SECRET: z.string().min(32),
  /**
   * 32 bytes, base64. Encrypts the account email at rest (AES-256-GCM in lib/field-crypto.ts).
   * Required: an account row is written on the first sign-in, and a deployment that silently
   * stored the address in plain text would be the exact gap the schema comment warns about.
   */
  EMAIL_ENCRYPTION_KEY: z
    .string()
    .refine((value) => Buffer.from(value, 'base64').length === 32, {
      message: 'EMAIL_ENCRYPTION_KEY must be 32 bytes, base64 encoded',
    }),
  /**
   * Which key seals new writes. Changing it starts a rotation: the old key stays in
   * EMAIL_ENCRYPTION_KEYS so stored rows still open, and the sweep re-seals them.
   */
  EMAIL_ENCRYPTION_KEY_ID: z.string().min(1).max(32).default('k1'),
  /** Previous keys that may still open a stored value, as comma-separated id:base64 pairs. */
  EMAIL_ENCRYPTION_KEYS: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  PUBLIC_BASE_URL: z.string().url(),
  MCP_BASE_URL: z.string().url(),
  /**
   * Where the signed release manifest lives: a directory holding manifest.json and
   * manifest.json.sig. The agent verifies the signature against a key built into it, so this
   * server can withhold a release but cannot invent one.
   */
  UPDATES_DIR: z.string().min(1).default('updates'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /**
   * Behind Caddy every request arrives from the proxy. Without this, request.ip is the proxy's
   * address and the session audit trail records the same useless value for everyone.
   */
  /**
   * The single test token the MCP endpoint accepts, and the device it acts on. This is not OAuth:
   * it is the smallest thing that lets a real tool call be made end to end before the
   * authorization server exists (D16). Unset means the endpoint answers 501.
   */
  MCP_TEST_TOKEN: z.string().min(16).optional(),
  MCP_TEST_DEVICE_ID: z.string().uuid().optional(),
  TRUST_PROXY: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * Further origins allowed to make write requests, comma separated. In development the
   * dashboard runs on :3000 while the API runs on :3001, so the browser's Origin is not
   * PUBLIC_BASE_URL; in production one host serves both and this stays empty.
   */
  ALLOWED_ORIGINS: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
});

export type Config = z.infer<typeof EnvSchema> & { version: string; keyRing: KeyRing };

let envFileLoaded = false;

/**
 * A local run reads the repository .env; a container gets real environment variables.
 *
 * Nothing loaded the file before this, so `pnpm dev` on a machine with a filled-in .env still
 * failed every required key: the process only ever saw what the shell exported. Production is
 * excluded on purpose, so a stray .env inside an image can never override the platform's values.
 */
function loadLocalEnvFile(): void {
  if (process.env.NODE_ENV === 'production') {
    return;
  }
  try {
    process.loadEnvFile(new URL('../../../../.env', import.meta.url));
  } catch {
    // No file, or a runtime without loadEnvFile: the environment is whatever the caller set.
  }
}

/**
 * Validated environment. Fails loudly at boot rather than serving with a half-configured
 * process. The error names the missing keys and never prints their values.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (!envFileLoaded) {
    loadLocalEnvFile();
    envFileLoaded = true;
  }

  const parsed = EnvSchema.safeParse(env);

  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || '(root)'))];
    throw new Error(`invalid environment: ${keys.join(', ')}`);
  }

  if (parsed.data.NODE_ENV === 'production' && parsed.data.MCP_TEST_TOKEN) {
    throw new Error('invalid environment: MCP_TEST_TOKEN is forbidden in production');
  }
  const previous: FieldKey[] = (parsed.data.EMAIL_ENCRYPTION_KEYS ?? '')
    .split(',')
    .map((pair) => pair.trim())
    .filter((pair) => pair.length > 0)
    .map((pair) => {
      const at = pair.indexOf(':');
      if (at <= 0) {
        throw new Error('invalid environment: EMAIL_ENCRYPTION_KEYS must be id:base64 pairs');
      }
      const key = pair.slice(at + 1);
      if (Buffer.from(key, 'base64').length !== 32) {
        throw new Error('invalid environment: every EMAIL_ENCRYPTION_KEYS entry must be 32 bytes, base64');
      }
      return { id: pair.slice(0, at), key };
    });
  const keyRing: KeyRing = {
    current: { id: parsed.data.EMAIL_ENCRYPTION_KEY_ID, key: parsed.data.EMAIL_ENCRYPTION_KEY },
    previous,
  };
  return { ...parsed.data, version: SERVER_VERSION, keyRing };
}
