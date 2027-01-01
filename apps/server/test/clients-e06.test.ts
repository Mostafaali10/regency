import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { accounts, invitedEmails, revocations } from '../src/db/schema.js';
import {
  authOauthAccessToken,
  authOauthClient,
  authOauthConsent,
  authUser,
} from '../src/db/auth-schema.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';
import { revokeClient, setClientScopes } from '../src/http/routes/clients.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'e06-session-secret-00000000000000',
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

describe('E06: a connection can be revoked per client, which is what the consent screen promised', () => {
  it('lists the connection, refuses an unconfirmed revoke, and ends the tokens when it is done', async () => {
    const email = 'e06-' + Date.now() + '@example.test';
    const password = 'e06-password-123456';
    const target = randomUUID();
    const clientId = 'connector-' + randomUUID();
    await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) }).onConflictDoNothing();
    await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      payload: { email, password, name: 'Connector Owner' },
    });
    const signIn = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in/email',
      payload: { email, password },
    });
    expect(signIn.statusCode, signIn.body).toBe(200);
    const cookie = cookieHeader(signIn.headers['set-cookie'], 'better-auth.session_token');
    expect(cookie).not.toBe('');

    const [user] = await database.db
      .select({ id: authUser.id })
      .from(authUser)
      .where(eq(authUser.email, email))
      .limit(1);
    expect(user?.id, 'no auth user').toBeTruthy();

    await database.db.insert(accounts).values({
      googleSub: 'google-e06-' + randomUUID(),
      email: 'not-read-here',
      emailHash: hashEmail(email),
      name: 'Connector Owner',
      status: 'active',
      authUserId: user!.id,
    });

    await database.db.insert(authOauthClient).values({
      id: randomUUID(),
      clientId,
      name: 'Test Connector',
      clientSecret: 'secret-' + randomUUID(),
      redirectUris: ['https://client.example/callback'],
      grantTypes: ['authorization_code', 'refresh_token'],
      authMethod: 'client_secret_basic',
      public: false,
      type: 'web',
      requirePKCE: true,
      subjectType: 'public',
      scopes: ['devices.read', 'devices.control'],
      disabled: false,
      skipConsent: false,
      enableEndSession: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await database.db.insert(authOauthConsent).values({
      id: randomUUID(),
      clientId,
      userId: user!.id,
      referenceId: target,
      scopes: ['devices.read', 'devices.control'],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await database.db.insert(authOauthAccessToken).values({
      id: randomUUID(),
      token: 'access-' + randomUUID(),
      clientId,
      userId: user!.id,
      referenceId: target,
      scopes: ['devices.read', 'devices.control'],
      expiresAt: new Date(Date.now() + 3_600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const list = await app.inject({ method: 'GET', url: '/api/clients', headers: { cookie } });
    expect(list.statusCode, list.body).toBe(200);
    const connections = JSON.parse(list.body) as { client_id: string; scopes: string[] }[];
    const mine = connections.find(row => row.client_id === clientId);
    expect(mine, 'the connection is not listed').toBeTruthy();
    expect(mine!.scopes).toContain('devices.control');

    const refused = await app.inject({
      method: 'POST',
      url: '/api/clients/' + clientId + '/revoke?device_id=' + target,
      headers: { cookie, origin: config.PUBLIC_BASE_URL },
    });
    expect(refused.statusCode, refused.body).toBe(428);
    const stillThere = await database.db
      .select({ id: authOauthAccessToken.id })
      .from(authOauthAccessToken)
      .where(and(eq(authOauthAccessToken.userId, user!.id), eq(authOauthAccessToken.clientId, clientId)));
    expect(stillThere).toHaveLength(1);

    const headers = { cookie, origin: config.PUBLIC_BASE_URL };
    const missing = await app.inject({ method: 'POST', url: '/api/clients/' + clientId + '/revoke', headers });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().code).toBe('E_DEVICE_REQUIRED');
    const proof = await app.inject({ method: 'POST', url: '/api/step-up/sign-in', headers,
      payload: { action: 'client.revoke', resourceId: clientId, deviceId: target } });
    expect(proof.statusCode, proof.body).toBe(200);
    const revoked = await app.inject({
      method: 'POST', url: '/api/clients/' + clientId + '/revoke?device_id=' + target,
      headers: { ...headers, 'x-regency-step-up': proof.json().proof },
    });
    expect(revoked.statusCode, revoked.body).toBe(200);
    const outcome = revoked.json();
    // The ledger stores the pair as one plain token, so the exported CSV row and the shape check
    // in restore.sh both accept it.
    const subject = clientId + ':' + target;
    expect(subject).toMatch(/^[A-Za-z0-9_:-]+$/);
    const rows = await database.db.select().from(revocations).where(eq(revocations.subjectId, subject));
    expect(rows).toHaveLength(1);
    expect(outcome.tokens).toBe(1);
    expect(outcome.consents).toBe(1);

    const after = await app.inject({ method: 'GET', url: '/api/clients', headers: { cookie } });
    const remaining = JSON.parse(after.body) as { client_id: string }[];
    expect(remaining.find(row => row.client_id === clientId)).toBeUndefined();
    const tokensLeft = await database.db
      .select({ id: authOauthAccessToken.id })
      .from(authOauthAccessToken)
      .where(and(eq(authOauthAccessToken.userId, user!.id), eq(authOauthAccessToken.clientId, clientId)));
    expect(tokensLeft).toHaveLength(0);
  });

  it('narrows what one connection may do, and brings its live token down with it', async () => {
    const email = 'e06-scopes-' + Date.now() + '@example.test';
    const password = 'e06-password-123456';
    const target = randomUUID();
    const clientId = 'connector-' + randomUUID();
    await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) }).onConflictDoNothing();
    await app.inject({ method: 'POST', url: '/api/auth/sign-up/email', payload: { email, password, name: 'Scopes Owner' } });
    const signIn = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email, password } });
    expect(signIn.statusCode, signIn.body).toBe(200);
    const cookie = cookieHeader(signIn.headers['set-cookie'], 'better-auth.session_token');

    const [user] = await database.db.select({ id: authUser.id }).from(authUser).where(eq(authUser.email, email)).limit(1);
    await database.db.insert(accounts).values({
      googleSub: 'google-e06b-' + randomUUID(),
      email: 'not-read-here',
      emailHash: hashEmail(email),
      name: 'Scopes Owner',
      status: 'active',
      authUserId: user!.id,
    });
    await database.db.insert(authOauthClient).values({
      id: randomUUID(),
      clientId,
      name: 'Scoped Connector',
      clientSecret: 'secret-' + randomUUID(),
      redirectUris: ['https://client.example/callback'],
      grantTypes: ['authorization_code', 'refresh_token'],
      authMethod: 'client_secret_basic',
      subjectType: 'public',
      scopes: ['devices.read', 'devices.control'],
      disabled: false,
      skipConsent: false,
      enableEndSession: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await database.db.insert(authOauthConsent).values({
      id: randomUUID(),
      clientId,
      userId: user!.id,
      referenceId: target,
      scopes: ['devices.read', 'devices.control'],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await database.db.insert(authOauthAccessToken).values({
      id: randomUUID(),
      token: 'access-' + randomUUID(),
      clientId,
      userId: user!.id,
      referenceId: target,
      scopes: ['devices.read', 'devices.control'],
      expiresAt: new Date(Date.now() + 3_600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Nothing changes without the passkey.
    const refused = await app.inject({
      method: 'PUT',
      url: '/api/clients/' + clientId + '/scopes?device_id=' + target,
      headers: { cookie, origin: config.PUBLIC_BASE_URL },
      payload: { scopes: ['devices.read'] },
    });
    expect(refused.statusCode, refused.body).toBe(428);
    const [untouched] = await database.db
      .select({ scopes: authOauthConsent.scopes })
      .from(authOauthConsent)
      .where(and(eq(authOauthConsent.userId, user!.id), eq(authOauthConsent.clientId, clientId)));
    expect(untouched!.scopes).toEqual(['devices.read', 'devices.control']);

    // The confirmed path: the consent row is what every call is filtered through, so it narrows.
    const change = await setClientScopes(database.db, user!.id, clientId, ['devices.read'], target);
    expect(change).toEqual({ before: ['devices.read', 'devices.control'], after: ['devices.read'] });

    const [consentAfter] = await database.db
      .select({ scopes: authOauthConsent.scopes })
      .from(authOauthConsent)
      .where(and(eq(authOauthConsent.userId, user!.id), eq(authOauthConsent.clientId, clientId)));
    expect(consentAfter!.scopes).toEqual(['devices.read']);
    const [tokenAfter] = await database.db
      .select({ scopes: authOauthAccessToken.scopes })
      .from(authOauthAccessToken)
      .where(and(eq(authOauthAccessToken.userId, user!.id), eq(authOauthAccessToken.clientId, clientId)));
    expect(tokenAfter!.scopes).toEqual(['devices.read']);

    // A second consent for the same client is independent of the first device.
    const deviceId = randomUUID();
    await database.db.insert(authOauthConsent).values({
      id: randomUUID(), clientId, userId: user!.id, referenceId: deviceId,
      scopes: ['devices.read', 'devices.control', 'profile'], createdAt: new Date(), updatedAt: new Date(),
    });
    await database.db.insert(authOauthAccessToken).values({
      id: randomUUID(), token: randomUUID(), clientId, userId: user!.id, referenceId: deviceId,
      scopes: ['devices.read', 'devices.control'], createdAt: new Date(), expiresAt: new Date(Date.now() + 3600000),
    });
    await setClientScopes(database.db, user!.id, clientId, ['devices.read'], deviceId);
    const missing = await app.inject({
      method: 'PUT', url: '/api/clients/' + clientId + '/scopes',
      headers: { cookie, origin: config.PUBLIC_BASE_URL }, payload: { scopes: ['devices.control'] },
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().code).toBe('E_DEVICE_REQUIRED');
    const [narrowed] = await database.db.select().from(authOauthConsent)
      .where(eq(authOauthConsent.referenceId, deviceId));
    expect(narrowed!.scopes).toEqual(['devices.read', 'profile']);
    const [limited] = await database.db.select().from(authOauthAccessToken)
      .where(eq(authOauthAccessToken.referenceId, deviceId));
    expect(limited!.scopes).toEqual(['devices.read']);
    await expect(setClientScopes(database.db, user!.id, clientId, ['devices.read', 'devices.control'], deviceId))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(await revokeClient(database.db, user!.id, clientId, deviceId)).toEqual({ tokens: 1, consents: 1 });
    const remaining = await database.db.select().from(authOauthConsent)
      .where(eq(authOauthConsent.clientId, clientId));
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.scopes).toEqual(['devices.read']);

    // An unknown connection is a 404, not a silent success.
    expect(await setClientScopes(database.db, user!.id, 'no-such-client', ['devices.read'], target)).toBeNull();
  });
});
