import { eq } from 'drizzle-orm';
import { authenticator } from './authenticator.js';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { invitedEmails, auditEvents, accounts } from '../src/db/schema.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'e03-session-secret-00000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'error',
});

const database = createDb(config.DATABASE_URL);
const app = await buildApp(config, { checkDatabase: () => database.ping(), database: database.db });

afterAll(async () => {
  await app.close();
  await database.close();
});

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

describe('Audit history', () => {
  it('GET /api/audit returns only the signed-in account history and pages exports', async () => {
    const email = 'history-' + Date.now() + '@example.test';
    const payload = { email, password: 'example-password-1234', name: 'History' };
    await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) });
    await app.inject({ method: 'POST', url: '/api/auth/sign-up/email', payload });
    const signed = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload });
    const cookie = cookieHeader(signed.headers['set-cookie'], 'better-auth.session_token');
    const history = () => app.inject({ method: 'GET', url: '/api/audit', headers: { cookie } });
    expect((await history()).statusCode).toBe(200);
    const [owner] = await database.db.select().from(accounts).where(eq(accounts.emailHash, hashEmail(email)));
    const [other] = await database.db.insert(accounts).values({
      name: 'Other', email: 'fixture', emailHash: hashEmail('other-' + email),
    }).returning();
    const event = { actor: 'user', subjectType: 'account' };
    await database.db.insert(auditEvents).values([
      { ...event, accountId: other!.id, action: 'other.private' },
      { ...event, accountId: owner!.id, action: 'mine.visible' },
    ]);
    const response = await history();
    expect(response.json().events).toContainEqual(expect.objectContaining({
      kind: 'event', action: 'mine.visible', at: expect.any(String),
    }));
    expect(response.body).not.toContain('other.private');
    const auth = authenticator();
    await auth.enrol(database.db, owner!.id);
    const tied = new Date();
    await database.db.insert(auditEvents).values(Array.from({ length: 5001 }, (_, n) =>
      ({ ...event, createdAt: tied, accountId: owner!.id, action: 'page.' + n })));
    const page = async (cursor?: string) => {
      const proof = await auth.confirm(app, cookie, 'audit.export');
      const r = await app.inject({ method: 'POST', url: '/api/audit/export', payload: { cursor },
        headers: { cookie, origin: config.PUBLIC_BASE_URL, 'x-regency-step-up': proof } });
      expect(r.statusCode).toBe(200);
      return r.json();
    };
    const first = await page();
    expect(first.complete).toBe(false);
    expect(first.nextCursor).toBeTruthy();
    const last = await page(first.nextCursor);
    expect(last.complete).toBe(true);
    expect(last.nextCursor).toBeNull();
    expect(new Set([...first.events, ...last.events].map(row => row.id)).size).toBe(first.counts.events);
    const actions = [...first.events, ...last.events].map(e => e.action);
    expect(actions).not.toContain('other.private');
    expect(new Set(actions.filter(a => a.startsWith('page.'))).size).toBe(5001);
    expect(actions.length).toBe(first.counts.events);
  });
});
