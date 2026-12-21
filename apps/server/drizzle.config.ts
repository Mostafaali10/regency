import { defineConfig } from 'drizzle-kit';

// Same rule as src/lib/config.ts: a local command reads the repository .env, a deploy does not.
// Without this, `db:studio` and `db:migrate` see no DATABASE_URL unless the shell exported one.
if (process.env.NODE_ENV !== 'production') {
  try {
    process.loadEnvFile(new URL('../../.env', import.meta.url));
  } catch {
    // No file: the caller's environment is the configuration.
  }
}

/**
 * Migration generation and application for the control-plane schema.
 *
 * `db:generate` reads schema.ts and writes SQL into src/db/migrations. `db:migrate` applies
 * what is pending, and is a deploy step, never a startup step: a server that migrates itself
 * on boot turns a rollback into a data event.
 *
 * DATABASE_URL is only read by migrate; generate works offline.
 */
export default defineConfig({
  // Two files, one schema: this product's own tables, and the ones better-auth brings for
  // sign-in and the OAuth 2.1 endpoints. auth-schema.ts is generated (scripts/generate-auth-schema.mjs)
  // so the library's tables cannot drift from the version that is installed.
  schema: ['./src/db/schema.ts', './src/db/auth-schema.ts'],
  out: './src/db/migrations',
  dialect: 'postgresql',
  strict: true,
  verbose: true,
  dbCredentials: {
    url: process.env.DATABASE_URL ?? '',
  },
});
