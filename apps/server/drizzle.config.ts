import { defineConfig } from 'drizzle-kit';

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
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  dialect: 'postgresql',
  strict: true,
  verbose: true,
  dbCredentials: {
    url: process.env.DATABASE_URL ?? '',
  },
});
