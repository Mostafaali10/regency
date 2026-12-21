import { z } from 'zod';

/** Version reported by /api/health. Bumped with the package. */
export const SERVER_VERSION = '0.1.0';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  HOST: z.string().min(1).default('0.0.0.0'),
  DATABASE_URL: z.string().min(1),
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
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  PUBLIC_BASE_URL: z.string().url(),
  MCP_BASE_URL: z.string().url(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /**
   * Behind Caddy every request arrives from the proxy. Without this, request.ip is the proxy's
   * address and the session audit trail records the same useless value for everyone.
   */
  TRUST_PROXY: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});

export type Config = z.infer<typeof EnvSchema> & { version: string };

/**
 * Validated environment. Fails loudly at boot rather than serving with a half-configured
 * process. The error names the missing keys and never prints their values.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);

  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || '(root)'))];
    throw new Error(`invalid environment: ${keys.join(', ')}`);
  }

  return { ...parsed.data, version: SERVER_VERSION };
}
