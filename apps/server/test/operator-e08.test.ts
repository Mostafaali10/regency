import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { like } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { accounts, invitedEmails, devices, toolCalls, auditEvents } from '../src/db/schema.js';
import { authUser } from '../src/db/auth-schema.js';
import { hashEmail } from '../src/lib/accounts.js';
import { encryptField } from '../src/lib/field-crypto.js';
import { loadConfig } from '../src/lib/config.js';
import { eq } from 'drizzle-orm';

const OPERATOR = 'operator-' + Date.now() + '@example.test';
const NORMAL = 'operator-normal-' + Date.now() + '@example.test';

const baseEnv = {
  NODE_ENV: 'test' as const,
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'operator-secret-000000000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'error' as const,
};

const config = loadConfig({ ...baseEnv, OPERATOR_EMAILS: OPERATOR });
const database = createDb(config.DATABASE_URL);
const online = new Set<string>();
const app = await buildApp(config, {
  checkDatabase: () => database.ping(), database: database.db,
  getChannel: () => ({
    isConnected: id => online.has(id),
    request: async () => { throw new Error('Unexpected dispatch'); },
    close() {},
  }),
});

// A second app with no OPERATOR_EMAILS at all: the route must not exist there.
const closedConfig = loadConfig(baseEnv);
const closedApp = await buildApp(closedConfig, { checkDatabase: () => database.ping(), database: database.db });

function cookieHeader(setCookie: string | string[] | undefined, name: string): string {
  const list = setCookie === undefined ? [] : Array.isArray(setCookie) ? setCookie : [setCookie];
  for (const raw of list) {
    const pair = raw.split(';')[0] ?? '';
    if (pair.startsWith(name + '=')) {
      return pair;
    }
  }
  return '';
}

async function signedIn(email: string, target = app): Promise<string> {
  const password = 'operator-password-123456';
  await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) }).onConflictDoNothing();
  await target.inject({ method: 'POST', url: '/api/auth/sign-up/email', payload: { email, password, name: 'Operator Person' } });
  const signIn = await target.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email, password } });
  expect(signIn.statusCode, signIn.body).toBe(200);
  const [user] = await database.db.select({ id: authUser.id }).from(authUser).where(eq(authUser.email, email)).limit(1);
  const existing = await database.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.emailHash, hashEmail(email)));
  if (existing.length === 0) {
    await database.db.insert(accounts).values({
      googleSub: 'google-operator-' + randomUUID(),
      email: encryptField(email, config.keyRing),
      emailHash: hashEmail(email),
      name: 'Operator Person',
      status: 'active',
      authUserId: user!.id,
    });
  }
  return cookieHeader(signIn.headers['set-cookie'], 'better-auth.session_token');
}

afterAll(async () => {
  await database.db.delete(accounts).where(like(accounts.emailHash, '%operator-%'));
  await database.db.delete(invitedEmails).where(like(invitedEmails.emailHash, '%operator-%'));
  await app.close();
  await closedApp.close();
  await database.close();
});

describe('E08: the operator overview exists only for the listed addresses', () => {
  it('shows the accounts to an operator and hides itself from everyone else', async () => {
    const operatorCookie = await signedIn(OPERATOR);
    const normalCookie = await signedIn(NORMAL);

    const asOperator = await app.inject({
      method: 'GET',
      url: '/api/operator/overview',
      headers: { cookie: operatorCookie },
    });
    expect(asOperator.statusCode, asOperator.body).toBe(200);
    const body = JSON.parse(asOperator.body) as { invites: number; accounts: { email: string; devices: number }[] };
    expect(body.accounts.map(entry => entry.email)).toContain(OPERATOR);
    expect(typeof body.invites).toBe('number');

    const asNormal = await app.inject({
      method: 'GET',
      url: '/api/operator/overview',
      headers: { cookie: normalCookie },
    });
    expect(asNormal.statusCode, asNormal.body).toBe(404);

    const anonymous = await app.inject({ method: 'GET', url: '/api/operator/overview' });
    expect(anonymous.statusCode).toBe(401);
  });

  it('R25 counts live approved devices and only recent failures and operator invitations', async () => {
    const cookie = await signedIn(OPERATOR);
    const read = async () => (await app.inject({ method: 'GET', url: '/api/operator/overview', headers: { cookie } })).json();
    const before = await read();
    const [owner] = await database.db.select().from(accounts).where(eq(accounts.emailHash, hashEmail(OPERATOR)));
    const accountId = owner!.id;
    const old = new Date(Date.now() - 25 * 3600000);
    const added = await database.db.insert(devices).values(['active', 'active', 'revoked'].map(status => ({
      accountId, id: randomUUID(), name: 'Fixture PC', status, publicKey: Buffer.alloc(32), keyAlg: 'ed25519',
    }))).returning();
    online.add(added[0]!.id);
    online.add(added[2]!.id);
    const call = { accountId, tool: 'fs_read', deviceId: added[0]!.id };
    await database.db.insert(toolCalls).values([
      { ...call, outcome: 'failed' }, { ...call, outcome: 'failed', createdAt: old },
      { ...call, outcome: 'unknown' }, { ...call, outcome: 'ok' },
    ]);
    const event = { accountId, actor: 'operator', action: 'invitation.issued', subjectType: 'invitation' };
    await database.db.insert(auditEvents).values([event, { ...event, createdAt: old }]);
    const after = await read();
    expect(after.accountCount).toBe(after.accounts.length);
    expect(after.connectedDevices).toBe(1);
    expect(after.failedCalls24h).toBe(before.failedCalls24h + 1);
    expect(after.invitationsIssued24h).toBe(before.invitationsIssued24h + 1);
  });

  it('does not exist at all when no operator is configured', async () => {
    const operatorCookie = await signedIn(OPERATOR);
    const response = await closedApp.inject({
      method: 'GET',
      url: '/api/operator/overview',
      headers: { cookie: operatorCookie },
    });
    expect(response.statusCode, response.body).toBe(404);
  });
});
