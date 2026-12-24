/**
 * The dashboard's own read: a signed-in person reading a text file on their own machine.
 *
 * The channel is a stand-in here, so what this proves is the route around it: who is allowed to
 * ask, which device the question reaches, and that the machine's answer is what comes back.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { deviceAccounts, devices, invitedEmails } from '../src/db/schema.js';
import { accountForUser } from '../src/lib/session-account.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'device-read-secret-00000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'error',
});

const database = createDb(config.DATABASE_URL);

const asked: { deviceId: string; message: { tool: string; args: { path?: string } } }[] = [];

const channel = {
  async request(deviceId: string, message: { tool: string; args: { path?: string } }) {
    asked.push({ deviceId, message });
    return {
      ok: true,
      result: { path: message.args.path, text: 'hello from the device', bytes: 20, sha256: 'abc123' },
      elapsed_ms: 9,
    };
  },
  isConnected: () => true,
  close: () => {},
};

const app = await buildApp(config, {
  checkDatabase: () => database.ping(),
  database: database.db,
  getChannel: () => channel as never,
});

afterAll(async () => {
  await app.close();
  await database.close();
});

async function signedIn(): Promise<{ cookie: string; accountId: string }> {
  const email = 'device-read-' + Date.now() + '-' + randomUUID().slice(0, 8) + '@example.test';
  await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) });
  const password = 'device-read-password-123456';

  await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    payload: { email, password, name: 'Device Read' },
  });

  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    payload: { email, password },
  });
  expect(response.statusCode, response.body).toBe(200);

  const cookies = ([] as string[])
    .concat(response.headers['set-cookie'] as string | string[])
    .map((raw) => raw.split(';')[0])
    .join('; ');

  // The account row devices hang from is the one the session maps to, not the better-auth user.
  const account = await accountForUser(database.db, config, {
    id: randomUUID(),
    email,
  });

  return { cookie: cookies, accountId: account.id };
}

describe('reading a file from the dashboard', () => {
  it('asks the machine the account owns and returns what it answered', async () => {
    const { cookie, accountId } = await signedIn();

    const [device] = await database.db
      .insert(devices)
      .values({ accountId, name: 'Read PC', publicKey: Buffer.alloc(32), status: 'active' })
      .returning();

    await database.db
      .insert(deviceAccounts)
      .values({ deviceId: device!.id, accountId, scope: ['fs.read'] });

    const response = await app.inject({
      method: 'POST',
      url: '/api/devices/' + device!.id + '/read',
      headers: { cookie },
      payload: { path: 'C:\\Users\\aa683\\Desktop\\notes.txt' },
    });

    expect(response.statusCode, response.body).toBe(200);
    const body = response.json() as { text: string; bytes: number; sha256: string; elapsed_ms: number };
    expect(body.text).toBe('hello from the device');
    expect(body.sha256).toBe('abc123');
    expect(typeof body.elapsed_ms).toBe('number');

    const last = asked[asked.length - 1];
    expect(last?.deviceId).toBe(device!.id);
    expect(last?.message.tool).toBe('fs_read');
    expect(last?.message.args.path).toBe('C:\\Users\\aa683\\Desktop\\notes.txt');
  });

  it('refuses without a session', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/devices/' + randomUUID() + '/read',
      payload: { path: 'C:\\anything.txt' },
    });

    expect(response.statusCode).toBe(401);
  });

  it('answers 404 for a device the account does not own', async () => {
    const { cookie } = await signedIn();

    const response = await app.inject({
      method: 'POST',
      url: '/api/devices/' + randomUUID() + '/read',
      headers: { cookie },
      payload: { path: 'C:\\anything.txt' },
    });

    expect(response.statusCode).toBe(404);
  });
});
