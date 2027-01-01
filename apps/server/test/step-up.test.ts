import { randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { authSession, authUser } from '../src/db/auth-schema.js';
import { accounts, devices, deviceAccounts, invitedEmails, stepUps } from '../src/db/schema.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';
import { authenticator } from './authenticator.js';

const config = loadConfig({
  NODE_ENV: 'test', DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'step-up-session-secret-0000000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id', GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000', MCP_BASE_URL: 'http://localhost:3001', LOG_LEVEL: 'silent',
});
const database = createDb(config.DATABASE_URL);
const db = database.db;
const app = await buildApp(config, { database: db, checkDatabase: database.ping });
const email = randomUUID() + '@example.test';
const password = randomUUID();
const key = authenticator();
let cookie = '', second = '', accountId = '', active = '', pending = '', userId = '';

async function signIn() {
  const res = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email, password } });
  expect(res.statusCode).toBe(200);
  return res.cookies.map(c => c.name + '=' + c.value).join('; ');
}

function call(url: string, method: 'GET' | 'PUT' | 'POST' | 'DELETE' = 'POST', payload?: object, proof?: string, session = cookie) {
  return app.inject({ method, url, payload, headers: { cookie: session, ...(proof ? { 'x-regency-step-up': proof } : {}) } });
}

async function machine(status: string) {
  const [row] = await db.insert(devices).values({ accountId, status, name: 'PC', publicKey: randomBytes(32) }).returning();
  await db.insert(deviceAccounts).values({ accountId, deviceId: row!.id, scope: ['devices.read'] });
  return row!.id;
}

beforeAll(async () => {
  await db.insert(invitedEmails).values({ emailHash: hashEmail(email) });
  const signup = await call('/api/auth/sign-up/email', 'POST', { email, password, name: 'Step Up' });
  userId = signup.json().user.id;
  cookie = await signIn();
  accountId = (await call('/api/me', 'GET')).json().id;
  active = await machine('active');
  pending = await machine('pending');
});

afterAll(async () => {
  await db.delete(accounts).where(eq(accounts.id, accountId));
  await app.close();
  await database.close();
});

const change = (id: string, scopes: string[], proof?: string, session?: string) =>
  call('/api/devices/' + id + '/scopes', 'PUT', { scopes }, proof, session);

async function locked() {
  const responses = [
    await change(active, ['devices.control']),
    await call('/api/devices/' + pending + '/approve'),
    await call('/api/devices/' + active + '/revoke'),
    await call('/api/audit/export', 'POST'),
  ];
  expect(responses.map(r => r.statusCode)).toEqual([428, 428, 428, 428]);
}

describe('passkey lifecycle', () => {
  it('D01 locks all four actions before enrolment', locked);

  it('D23 keeps an active device reachable before any passkey is enrolled', async () => {
    // D23 made passkeys optional, so the grant no longer needs one. The device passes the
    // ownership and scope checks and stops at the agent channel, which this harness does not
    // run: the refusal that matters here is that it is no longer a 404.
    const read = await call('/api/devices/' + active + '/read', 'POST', { path: 'notes.txt' });
    expect(read.statusCode).toBe(503);
    expect(read.json().code).toBe('E_CHANNEL_DOWN');
  });

  it('D02 rejects an unverified or stale bootstrap, then verifies a real registration', async () => {
    expect((await call('/api/passkeys/options')).statusCode).toBe(403);
    await db.update(authUser).set({ emailVerified: true }).where(eq(authUser.id, userId));
    await db.update(authSession).set({ createdAt: new Date(Date.now() - 600_000) }).where(eq(authSession.userId, userId));
    expect((await call('/api/passkeys/options')).statusCode).toBe(403);
    cookie = await signIn();
    second = await signIn();
    const { challenge } = (await call('/api/passkeys/options', 'POST', { name: 'first' })).json();
    const payload = { challenge, response: key.registration(challenge), name: 'first' };
    expect((await call('/api/passkeys', 'POST', payload, undefined, second)).statusCode).toBe(400);
    const created = await call('/api/passkeys', 'POST', payload);
    expect(created.statusCode, created.body).toBe(201);
    expect((await call('/api/passkeys', 'POST', payload)).statusCode).toBe(400);
  });

  it('D01 locks all four actions after enrolment without confirmation', locked);

  it('D02 requires an existing key, prevents last-key removal and notifies the owner', async () => {
    const id = (await call('/api/passkeys', 'GET')).json()[0].id;
    expect((await call('/api/passkeys/' + id, 'DELETE')).statusCode).toBe(409);
    expect((await call('/api/passkeys/options')).statusCode).toBe(428);
    const proof = await key.confirm(app, cookie, 'passkey.add', undefined, undefined, 'backup');
    const options = await call('/api/passkeys/options', 'POST', { name: 'backup' }, proof);
    expect(options.statusCode, options.body).toBe(200);
    const { challenge } = options.json();
    const payload = { name: 'backup', challenge, response: authenticator().registration(challenge) };
    // Failure after the conditional proof update must roll back that update too.
    const wrongName = await key.confirm(app, cookie, 'passkey.add', undefined, undefined, 'other');
    expect((await call('/api/passkeys', 'POST', { ...payload, name: 'other' }, wrongName)).statusCode).toBe(400);
    const [unused] = await db.select().from(stepUps).where(eq(stepUps.id, wrongName));
    expect(unused!.usedForAt).toBeNull();
    expect((await call('/api/passkeys', 'POST', payload, proof)).statusCode).toBe(201);
    const backup = (await call('/api/passkeys', 'GET')).json().find((k: { id: string }) => k.id !== id);
    const remove = await key.confirm(app, cookie, 'passkey.remove', backup.id);
    expect((await call('/api/devices/' + active + '/revoke', 'POST', undefined, remove)).statusCode).toBe(428);
    expect((await call('/api/passkeys/' + backup.id, 'DELETE', undefined, remove)).statusCode).toBe(200);
    const notices = await call('/api/passkeys/notifications', 'GET', undefined, undefined, second);
    expect(notices.json().map((n: { action: string }) => n.action).sort())
      .toEqual(['passkey.added', 'passkey.added', 'passkey.removed']);
  });

  it('D03 binds the session, target, action and payload and spends once under contention', async () => {
    const other = await machine('active');
    const proof = await key.confirm(app, cookie, 'device.scopes', active, ['devices.control']);
    expect(proof).toBeTruthy();
    expect((await change(other, ['devices.control'], proof)).statusCode).toBe(428);
    expect((await change(active, ['devices.read'], proof)).statusCode).toBe(428);
    expect((await change(active, ['devices.control'], proof, second)).statusCode).toBe(428);
    expect((await change(randomUUID(), ['devices.control'], proof)).statusCode).toBe(404);
    const attempts = await Promise.all([change(active, ['devices.control'], proof), change(active, ['devices.control'], proof)]);
    expect(attempts.map(r => r.statusCode).sort()).toEqual([200, 428]);
    expect(attempts.find(r => r.statusCode === 200)!.json().scopes).toEqual(['devices.read', 'devices.control']);
  });

  it('D03 refuses expired confirmations and permits a single export', async () => {
    const old = await key.confirm(app, cookie, 'audit.export');
    await db.update(stepUps).set({ consumedAt: new Date(Date.now() - 600_000) }).where(eq(stepUps.id, old));
    const download = (proof: string) => call('/api/audit/export', 'POST', undefined, proof);
    expect((await download(old)).statusCode).toBe(428);
    const proof = await key.confirm(app, cookie, 'audit.export');
    expect((await download(proof)).statusCode).toBe(200);
    expect((await download(proof)).statusCode).toBe(428);
  });

  it('D04 binds activation to the exact pending device key', async () => {
    const proof = await key.confirm(app, cookie, 'device.add', pending);
    await db.update(devices).set({ publicKey: randomBytes(32) }).where(eq(devices.id, pending));
    const approve = (id: string) => call('/api/devices/' + pending + '/approve', 'POST', undefined, id);
    expect((await approve(proof)).statusCode).toBe(428);
    expect((await approve(await key.confirm(app, cookie, 'device.add', pending))).statusCode).toBe(200);
    const revoke = await key.confirm(app, cookie, 'device.revoke', pending);
    expect((await call('/api/devices/' + pending + '/revoke', 'POST', undefined, revoke)).statusCode).toBe(200);
  });

  it('R08 refuses sign-in proofs after enrollment, including a proof minted just before it', async () => {
    const address = randomUUID() + '@example.test';
    await db.insert(invitedEmails).values({ emailHash: hashEmail(address) });
    const signup = await call('/api/auth/sign-up/email', 'POST', { email: address, password, name: 'R08' });
    expect(signup.statusCode).toBe(200);
    const session = signup.cookies.map(c => c.name + '=' + c.value).join('; ');
    const owner = (await call('/api/me', 'GET', undefined, undefined, session)).json().id;
    const [target] = await db.insert(devices).values({
      accountId: owner, status: 'pending', name: 'PC', publicKey: randomBytes(32),
    }).returning();
    const id = target!.id;
    await db.insert(deviceAccounts).values({ accountId: owner, deviceId: id, scope: ['devices.read'] });
    const mint = (action: string) => call('/api/step-up/sign-in', 'POST', { action, resourceId: id }, undefined, session);
    try {
      const before = await mint('device.add');
      expect(before.statusCode).toBe(200);
      await authenticator().enrol(db, owner);
      for (const action of ['device.add', 'audit.export', 'passkey.add', 'account.resume', 'client.revoke']) {
        const denied = await mint(action);
        expect.soft(denied.statusCode, action).toBe(403);
        expect.soft(denied.json()).not.toHaveProperty('proof');
      }
      const approve = await call('/api/devices/' + id + '/approve', 'POST', undefined, before.json().proof, session);
      expect.soft(approve.statusCode).toBe(428);
      expect(await db.select({ status: devices.status }).from(devices).where(eq(devices.id, id)))
        .toEqual([{ status: 'pending' }]);
    } finally {
      await db.delete(accounts).where(eq(accounts.id, owner));
    }
  });

  it('D05 confirms a fresh sign-in without a passkey, and refuses an old one', async () => {
    // Its own account: the passkey limiter allows thirty confirmations per five minutes, and this
    // file spends most of them before it reaches here.
    const email2 = randomUUID() + '@example.test';
    const password2 = randomUUID();
    await db.insert(invitedEmails).values({ emailHash: hashEmail(email2) });
    const signup2 = await call('/api/auth/sign-up/email', 'POST', { email: email2, password: password2, name: 'Fresh Sign In' });
    const userId2 = signup2.json().user.id as string;
    const signed2 = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: email2, password: password2 } });
    const cookie2 = signed2.cookies.map(c => c.name + '=' + c.value).join('; ');
    const account2 = (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: cookie2 } })).json().id as string;
    const call2 = (url: string, payload?: object, proof?: string) => app.inject({
      method: 'POST', url, payload, headers: { cookie: cookie2, ...(proof ? { 'x-regency-step-up': proof } : {}) },
    });
    const mine = async () => {
      const [row] = await db.insert(devices).values({ accountId: account2, status: 'pending', name: 'PC', publicKey: randomBytes(32) }).returning();
      await db.insert(deviceAccounts).values({ accountId: account2, deviceId: row!.id, scope: ['devices.read'] });
      return row!.id;
    };

    try {
      const target = await mine();
      const minted = await call2('/api/step-up/sign-in', { action: 'device.add', resourceId: target });
      expect(minted.statusCode, minted.body).toBe(200);
      const approved = await call2('/api/devices/' + target + '/approve', undefined, minted.json().proof);
      expect(approved.statusCode, approved.body).toBe(200);

      // Bound to the device it was minted for, like a passkey proof.
      const other = await mine();
      const second = await call2('/api/step-up/sign-in', { action: 'device.add', resourceId: other });
      expect((await call2('/api/devices/' + target + '/approve', undefined, second.json().proof)).statusCode).toBe(404);

      // A sign-in older than the window is not a confirmation.
      await db.update(authSession).set({ createdAt: new Date(Date.now() - 600_000) }).where(eq(authSession.userId, userId2));
      const stale = await mine();
      expect((await call2('/api/step-up/sign-in', { action: 'device.add', resourceId: stale })).statusCode).toBe(428);
    } finally {
      await db.delete(accounts).where(eq(accounts.id, account2));
    }
  });
});
