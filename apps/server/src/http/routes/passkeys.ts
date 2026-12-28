import { randomUUID } from 'node:crypto';
import { sealIp } from '../../lib/ip.js';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { Database } from '../../db/client.js';
import { auditEvents, passkeys, revocations, stepUps } from '../../db/schema.js';
import type { Config } from '../../lib/config.js';
import type { Auth } from '../../lib/auth.js';
import { createRateLimiter } from '../../lib/rate-limit.js';
import { accountForRequest, type SessionAccount } from '../../lib/session-account.js';
import {
  actions, authorized, bindingFor, checkProof, digest, keyName, lockAccount,
  refuse, sessionTag, SIGN_IN_PROOF_PREFIX, signedInRecently, type Intent, type Transaction,
} from './step-up.js';

const FIVE_MINUTES = 300_000;

/**
 * Verification is asked for, not demanded.
 *
 * A browser can hold a passkey it cannot prove the user unlocked: Chrome on Windows keeps them in
 * the password manager and unlocks them with a PIN, and that ceremony reports no user verification.
 * Demanding it there locks the owner out of their own dashboard, so the flag is recorded in the
 * audit trail instead of being a condition of entry.
 */
const expired = () => refuse(400, 'E_NO_CHALLENGE', 'That challenge expired. Start again.');
const rejected = () => refuse(400, 'E_PASSKEY_REJECTED', 'That passkey could not be verified.');

async function registrationBinding(tx: Transaction, account: SessionAccount, request: FastifyRequest,
  name: string, spend: boolean) {
  const [existing] = await tx.select({ id: passkeys.id }).from(passkeys)
    .where(eq(passkeys.accountId, account.id)).limit(1);
  const binding = await bindingFor(tx, account, { action: 'passkey.add', name });
  let authorization = 'bootstrap';
  if (existing) {
    authorization = await checkProof(tx, account, request, 'passkey.add', binding, spend);
  } else if (!account.verifiedEmail || !(account.signedInAt.getTime() > Date.now() - FIVE_MINUTES)) {
    refuse(403, 'E_FRESH_SIGN_IN', 'Sign in again with a verified account to add your first passkey.');
  }
  return sessionTag(account) + digest([binding, authorization]);
}

export const passkeyRoutes: FastifyPluginAsync<{
  database: Database;
  config: Config;
  auth: Auth;
}> = async (app, options) => {
  const { database, config, auth } = options;
  const limiter = createRateLimiter({ name: 'passkeys', windowMs: FIVE_MINUTES, max: 30 });
  const rpID = new URL(config.PUBLIC_BASE_URL).hostname;
  const expectedOrigin = new URL(config.PUBLIC_BASE_URL).origin;
  async function whoami(request: FastifyRequest) {
    const account = await accountForRequest(auth, database, config, request.headers);
    if (!account) refuse(401, 'E_UNAUTHENTICATED', 'Sign-in required.');
    if (request.method === 'POST' && !(await limiter.check(account.id))) {
      refuse(429, 'E_RATE_LIMITED', 'Too many confirmations. Try again shortly.');
    }
    return account;
  }

  app.get('/api/passkeys', async request => {
    const account = await whoami(request);
    return database.select({
      id: passkeys.id, name: passkeys.name, device_type: passkeys.deviceType,
      backed_up: passkeys.backedUp, created_at: passkeys.createdAt, last_used_at: passkeys.lastUsedAt,
    }).from(passkeys).where(eq(passkeys.accountId, account.id)).orderBy(desc(passkeys.createdAt));
  });

  // A dedicated inbox keeps security notices visible even after heavy tool activity.
  app.get('/api/passkeys/notifications', async request => {
    const account = await whoami(request);
    return database.select({ id: auditEvents.id, action: auditEvents.action, at: auditEvents.createdAt })
      .from(auditEvents).where(and(eq(auditEvents.accountId, account.id),
        inArray(auditEvents.action, ['passkey.added', 'passkey.removed'])))
      .orderBy(desc(auditEvents.createdAt));
  });

  app.post('/api/passkeys/options', async request => {
    const account = await whoami(request);
    const name = keyName((request.body as { name?: unknown } | undefined)?.name);
    return database.transaction(async tx => {
      await lockAccount(tx, account);
      const binding = await registrationBinding(tx, account, request, name, false);
      const existing = await tx.select({ id: passkeys.credentialId, transports: passkeys.transports })
        .from(passkeys).where(eq(passkeys.accountId, account.id));
      const generated = await generateRegistrationOptions({
        rpName: 'Regency', rpID, userName: account.name, userDisplayName: account.name,
        userID: new TextEncoder().encode(account.id), attestationType: 'none',
        excludeCredentials: existing,
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
      });
      await tx.insert(stepUps).values({ accountId: account.id, action: 'passkey.register', binding,
        challenge: generated.challenge, expiresAt: new Date(Date.now() + FIVE_MINUTES) });
      return generated;
    });
  });

  async function pending(account: SessionAccount, action: string, challenge: unknown) {
    if (typeof challenge !== 'string') return expired();
    const [row] = await database.select().from(stepUps).where(and(
      eq(stepUps.accountId, account.id), eq(stepUps.action, action), eq(stepUps.challenge, challenge),
      isNull(stepUps.consumedAt), gt(stepUps.expiresAt, new Date()),
    ));
    if (!row?.binding?.startsWith(sessionTag(account))) return expired();
    return row;
  }

  async function consume(tx: Transaction, id: string, signerId?: string) {
    const rows = await tx.update(stepUps).set({ consumedAt: new Date(), signerId })
      .where(and(eq(stepUps.id, id), isNull(stepUps.consumedAt), gt(stepUps.expiresAt, new Date())))
      .returning({ id: stepUps.id });
    if (!rows.length) expired();
  }

  app.post('/api/passkeys', async (request, reply) => {
    const account = await whoami(request);
    const body = request.body as { response?: RegistrationResponseJSON; challenge?: string; name?: unknown };
    if (!body?.response) return rejected();
    const row = await pending(account, 'passkey.register', body.challenge);
    const verified = await verifyRegistrationResponse({
      response: body.response, expectedChallenge: row.challenge, expectedOrigin,
      expectedRPID: rpID, requireUserVerification: false,
    }).catch(rejected);
    if (!verified.verified || !verified.registrationInfo) return rejected();
    const { credential, credentialDeviceType, credentialBackedUp } = verified.registrationInfo;
    const name = keyName(body.name);
    await database.transaction(async tx => {
      await lockAccount(tx, account);
      const binding = await registrationBinding(tx, account, request, name, true);
      if (row.binding !== binding) expired();
      await consume(tx, row.id);
      const [added] = await tx.insert(passkeys).values({
        accountId: account.id, credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey).toString('base64url'),
        counter: credential.counter, transports: credential.transports ?? [],
        deviceType: credentialDeviceType, backedUp: credentialBackedUp, name: name || null,
      }).onConflictDoNothing().returning({ id: passkeys.id });
      if (!added) rejected();
      await tx.insert(auditEvents).values({
        accountId: account.id, actor: 'user', action: 'passkey.added', subjectType: 'account',
        subjectId: account.id, ip: sealIp(request.ip, config.keyRing), meta: { deviceType: credentialDeviceType, backedUp: credentialBackedUp },
      });
    });
    return reply.code(201).send({ ok: true });
  });

  app.delete('/api/passkeys/:id', async request => {
    const account = await whoami(request);
    const { id } = request.params as { id: string };
    return authorized(database, account, request, { action: 'passkey.remove', resourceId: id }, async tx => {
      await tx.delete(passkeys).where(and(eq(passkeys.id, id), eq(passkeys.accountId, account.id)));
      // The ledger outlives a restore; the passkey row does not.
      await tx.insert(revocations).values({
        accountId: account.id,
        subjectType: 'passkey',
        subjectId: id,
        reason: 'passkey.removed',
      });
      await tx.insert(auditEvents).values({ accountId: account.id, actor: 'user',
        action: 'passkey.removed', subjectType: 'account', subjectId: account.id, ip: sealIp(request.ip, config.keyRing) });
      return { ok: true };
    });
  });

  app.post('/api/step-up/options', async request => {
    const account = await whoami(request);
    const intent = request.body as Intent;
    if (!actions.safeParse(intent?.action).success) refuse(400, 'E_BAD_ARGS', 'Unknown action.');
    return database.transaction(async tx => {
      await lockAccount(tx, account);
      const binding = await bindingFor(tx, account, intent);
      const keys = await tx.select({ id: passkeys.credentialId, transports: passkeys.transports })
        .from(passkeys).where(eq(passkeys.accountId, account.id));
      if (!keys.length) refuse(409, 'E_NO_PASSKEY', 'Add a passkey before confirming this.');
      const generated = await generateAuthenticationOptions({
        rpID, userVerification: 'preferred', allowCredentials: keys,
      });
      await tx.insert(stepUps).values({ accountId: account.id, action: intent.action,
        challenge: generated.challenge, binding, expiresAt: new Date(Date.now() + FIVE_MINUTES) });
      return generated;
    });
  });

  app.post('/api/step-up/verify', async request => {
    const account = await whoami(request);
    const body = request.body as { response?: AuthenticationResponseJSON; action: string; challenge: string };
    if (!actions.safeParse(body?.action).success || typeof body?.response?.id !== 'string') return rejected();
    const row = await pending(account, body.action, body.challenge);
    const [stored] = await database.select().from(passkeys).where(and(
      eq(passkeys.accountId, account.id), eq(passkeys.credentialId, body.response.id),
    ));
    if (!stored) return rejected();
    const verified = await verifyAuthenticationResponse({
      response: body.response, expectedChallenge: row.challenge, expectedOrigin,
      expectedRPID: rpID, requireUserVerification: false,
      credential: { id: stored.credentialId, publicKey: Buffer.from(stored.publicKey, 'base64url'),
        counter: stored.counter, transports: stored.transports },
    }).catch(rejected);
    if (!verified.verified) return rejected();
    await database.transaction(async tx => {
      await lockAccount(tx, account);
      const updated = await tx.update(passkeys)
        .set({ counter: verified.authenticationInfo.newCounter, lastUsedAt: new Date() })
        .where(and(eq(passkeys.id, stored.id), eq(passkeys.counter, stored.counter)))
        .returning({ id: passkeys.id });
      if (!updated.length) rejected();
      await consume(tx, row.id, stored.id);
      await tx.insert(auditEvents).values({ accountId: account.id, actor: 'user', action: 'step_up.confirmed',
        subjectType: 'account', subjectId: account.id, ip: sealIp(request.ip, config.keyRing),
        meta: { action: body.action, uv: verified.authenticationInfo.userVerified } });
    });
    return { ok: true, action: body.action, proof: row.id };
  });

  /**
   * A confirmation without a passkey.
   *
   * Passkeys are optional. A sign-in from the last five minutes is the same assurance: Google
   * verified the person, and the session it made is newer than the window. It mints a proof the
   * dashboard spends exactly once, so the action it authorizes is bound to the same session, the
   * same target and the same payload a passkey proof would be.
   */
  app.post('/api/step-up/sign-in', async request => {
    const account = await whoami(request);
    const intent = request.body as Intent;
    if (!actions.safeParse(intent?.action).success) refuse(400, 'E_BAD_ARGS', 'Unknown action.');
    if (!signedInRecently(account)) refuse(428, 'E_STEP_UP_REQUIRED', 'Sign in again to confirm this.');
    return database.transaction(async tx => {
      await lockAccount(tx, account);
      const binding = await bindingFor(tx, account, intent);
      const [row] = await tx.insert(stepUps).values({
        accountId: account.id, action: intent.action,
        challenge: SIGN_IN_PROOF_PREFIX + randomUUID(), binding,
        expiresAt: new Date(Date.now() + FIVE_MINUTES), consumedAt: new Date(),
      }).returning({ id: stepUps.id });
      await tx.insert(auditEvents).values({
        accountId: account.id, actor: 'user', action: 'step_up.confirmed',
        subjectType: 'account', subjectId: account.id, ip: sealIp(request.ip, config.keyRing),
        meta: { action: intent.action, method: 'sign-in' },
      });
      return { proof: row!.id };
    });
  });
};
