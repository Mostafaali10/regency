import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const here = fileURLToPath(new URL('.', import.meta.url));
const routesDir = join(here, '..', 'src', 'http', 'routes');
const mcpSource = readFileSync(join(here, '..', 'src', 'mcp', 'server.ts'), 'utf8');

/**
 * Every route this server registers, and the test file that owns it.
 *
 * The gate is the map: a route added without an entry here fails this test, and an entry that
 * points at a file which never mentions the route fails it too.
 */
const OWNERS: Record<string, string> = {
  'GET /api/auth/google': 'auth.test.ts',
  'GET /api/auth/google/callback': 'auth.test.ts',
  'GET /api/auth/me': 'auth.test.ts',
  'POST /api/auth/signout': 'auth.test.ts',
  'POST /api/auth/revoke-all': 'revoke-all-b02.test.ts',
  'GET /api/sessions': 'session-d15.test.ts',
  'POST /api/sessions/:id/end': 'session-d15.test.ts',
  'GET /api/me': 'step-up.test.ts',
  'GET /api/devices': 'two-accounts-e04.test.ts',
  'POST /api/devices/:id/read': 'two-accounts-e04.test.ts',
  'POST /api/devices/:id/approve': 'step-up.test.ts',
  'POST /api/devices/:id/revoke': 'two-accounts-e04.test.ts',
  'PUT /api/devices/:id/scopes': 'two-accounts-e04.test.ts',
  'GET /health': 'health.test.ts',
  'GET /api/health': 'health.test.ts',
  'GET /metrics': 'metrics-e11.test.ts',
  'GET /api/health/ready': 'health.test.ts',
  'GET /api/pair/native/start': 'pairing.test.ts',
  'POST /api/pair/identify': 'pairing.test.ts',
  'POST /api/pair/confirm': 'pairing.test.ts',
  'POST /api/pair/codes': 'pairing.test.ts',
  'GET /api/passkeys': 'step-up.test.ts',
  'GET /api/passkeys/notifications': 'step-up.test.ts',
  'POST /api/passkeys/options': 'step-up.test.ts',
  'POST /api/passkeys': 'step-up.test.ts',
  'DELETE /api/passkeys/:id': 'two-accounts-e04.test.ts',
  // Driven from step-up.test.ts through this helper, which is where the paths are written.
  'POST /api/step-up/options': 'authenticator.ts',
  'POST /api/step-up/verify': 'authenticator.ts',
  'POST /api/step-up/sign-in': 'step-up.test.ts',
  'GET /api/pause': 'revoke-all-b02.test.ts',
  'POST /api/pause': 'revoke-all-b02.test.ts',
  'GET /api/audit': 'audit-history.test.ts',
  'POST /api/audit/export': 'audit-export-e03.test.ts',
  'GET /api/agent/update': 'update-manifest.test.ts',
  'GET /api/clients': 'clients-e06.test.ts',
  'POST /api/clients/:clientId/revoke': 'clients-e06.test.ts',
  'PUT /api/clients/:clientId/scopes': 'clients-e06.test.ts',
  'GET /api/operator/invitations': 'invites-signup.test.ts',
  'POST /api/operator/invitations': 'invites-signup.test.ts',
  'POST /api/operator/invitations/:id/revoke': 'invites-signup.test.ts',
  'GET /api/operator/overview': 'operator-e08.test.ts',
  'GET /api/operator/waitlist': 'invites-signup.test.ts',
  'POST /api/operator/waitlist/:id/admit': 'invites-signup.test.ts',
  'POST /api/waitlist': 'invites-signup.test.ts',
  'POST /api/signup/landing': 'invites-signup.test.ts',
  'GET /api/signup/waitlist': 'invites-signup.test.ts',
};

/** Routes registered by a loop, so the source names a prefix rather than each path. */
const LOOPS: Record<string, string[]> = {
  'POST /api/devices/:id/': ['POST /api/devices/:id/approve', 'POST /api/devices/:id/revoke'],
};

function scan(source: string): { method: string; path: string }[] {
  const found: { method: string; path: string }[] = [];
  const pattern = /app\.(get|post|put|delete|patch)\(\s*'([^']+)'/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    found.push({ method: match[1]!.toUpperCase(), path: match[2]! });
  }
  return found;
}

describe('E04: every route has a test that owns it', () => {
  it('finds no route without an owner, and no owner that does not test it', () => {
    const routes: string[] = [];
    for (const file of readdirSync(routesDir)) {
      if (!file.endsWith('.ts')) continue;
      for (const { method, path } of scan(readFileSync(join(routesDir, file), 'utf8'))) {
        const key = method + ' ' + path;
        if (path.endsWith('/')) {
          routes.push(...(LOOPS[key] ?? [key]));
        } else {
          routes.push(key);
        }
      }
    }
    for (const { method, path } of scan(mcpSource)) {
      routes.push(method + ' ' + path);
    }

    const unowned = routes.filter(route => OWNERS[route] === undefined);
    expect(unowned, 'routes with no owning test: ' + unowned.join(', ')).toEqual([]);

    const missing: string[] = [];
    for (const [route, file] of Object.entries(OWNERS)) {
      const target = join(here, file);
      if (!existsSync(target)) {
        missing.push(route + ' -> ' + file + ' (no such file)');
        continue;
      }
      const source = readFileSync(target, 'utf8');
      // Tests build URLs from a device id, so the literal path is not always in the file. What is
      // always there is the endpoint it drives: the last fixed segment of the route.
      const fixed = route
        .split(' ')[1]!
        .split('/')
        .filter(segment => segment !== '' && !segment.startsWith(':'));
      const endpoint = fixed[fixed.length - 1] ?? '';
      if (endpoint === '' || !source.includes('/' + endpoint)) {
        missing.push(route + ' -> ' + file + ' (never drives /' + endpoint + ')');
      }
    }
    expect(missing, 'owner does not test the route: ' + missing.join(', ')).toEqual([]);
  });
});
