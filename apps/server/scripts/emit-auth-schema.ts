import { getSchema } from 'better-auth/db';
import { authOptions } from '../src/lib/auth.js';
import { loadConfig } from '../src/lib/config.js';

// Prints the table definitions better-auth wants, for scripts/generate-auth-schema.mjs to turn
// into drizzle tables. Kept out of the build: nothing imports it at runtime.
const schema = getSchema(authOptions(loadConfig()) as never);

process.stdout.write(JSON.stringify(schema, (_key, value) => (typeof value === 'function' ? undefined : value), 2));
