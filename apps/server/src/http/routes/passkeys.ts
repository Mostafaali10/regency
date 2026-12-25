import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { and, desc, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { Database } from '../../db/client.js';
import { createRateLimiter } from '../../lib/rate-limit.js';
import { auditEvents, passkeys, stepUps } from '../../db/schema.js';
import type { Config } from '../../lib/config.js';
import type { Auth } from '../../lib/auth.js';
import { accountForRequest } from '../../lib/session-account.js';

/**
 * The four account actions a session alone may not perform (plan 2.3).
 *
 * A stolen session cookie is enough to read a dashboard. It must not be enough to add a machine,
 * widen what a machine allows, cut the owner off from their machine, or walk away with the audit
 * trail. Each of those asks for a passkey, which is a key that never leaves the authenticator and
 * cannot be copied out of a browser profile.
 */
export const STEP_UP_ACTIONS = [
  'device.add',
  'device.scopes',
  'device.revoke',
  'audit.export',
] as const;

export type StepUpAction = (typeof STEP_UP_ACTIONS)[number];

/** How long a completed step-up may be spent on the action it was taken for. */
const STEP_UP_WINDOW_MS = 2 * 60 * 1000;

/** How long a challenge stays answerable: long enough for a fingerprint, short enough to matter. */
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/**
 * Whether this account has to step up before the action, and then whether it actually did.
 *
 * An account with no passkey cannot step up, so the gate opens: refusing every action until a
 * passkey exists would lock a beta user out of the dashboard they already have. The moment one is
 * enrolled the gate closes, and it stays closed, because removing the last passkey is itself one
 * of the actions that needs one.
 */
export async function takeStepUp(
  database: Database,
  accountId: string,
  action: StepUpAction,
): Promise<boolean> {
  const enrolled = await database
    .select({ id: passkeys.id })
    .from(passkeys)
    .where(eq(passkeys.accountId, accountId))
    .limit(1);

  if (enrolled.length === 0) {
    return true;
  }

  const [candidate] = await database
    .select({ id: stepUps.id })
    .from(stepUps)
    .where(
      and(
        eq(stepUps.accountId, accountId),
        eq(stepUps.action, action),
        isNotNull(stepUps.consumedAt),
        isNull(stepUps.usedForAt),
        gt(stepUps.consumedAt, new Date(Date.now() - STEP_UP_WINDOW_MS)),
      ),
    )
    .orderBy(desc(stepUps.consumedAt))
    .limit(1);

  if (!candidate) {
    return false;
  }

  // The conditional update is the race: two requests arriving together must not both spend one
  // confirmation, and only one of them can win the row.
  const spent = await database
    .update(stepUps)
    .set({ usedForAt: new Date() })
    .where(and(eq(stepUps.id, candidate.id), isNull(stepUps.usedForAt)))
    .returning({ id: stepUps.id });

  return spent.length > 0;
}

/** What the dashboard answers when the passkey step was skipped. */
export const STEP_UP_REQUIRED = {
  code: 'E_STEP_UP_REQUIRED',
  message: 'Confirm with your passkey first.',
} as const;

/**
 * Enrolling a passkey, and the step-up it makes possible.
 *
 * The challenge is stored server-side against the account and the action it was issued for. The
 * browser gets an opaque string and hands back a signature; nothing the browser holds can be
 * replayed, because the row it names is consumed by the answer.
 */
export const passkeyRoutes: FastifyPluginAsync<{
  database: Database;
  config: Config;
  auth: Auth;
}> = async (app, options) => {
  const whoami = async (request: FastifyRequest) =>
    accountForRequest(options.auth, options.database, options.config, request.headers);

  // The relying party: the site a passkey is bound to. A credential enrolled here is useless on
  // any other domain, which is the whole point of binding it.
  // Both of these check a signature, which is the expensive thing on this server. Keyed by
  // account rather than address: a person with two browsers is still one person.
  const stepUpLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 30 });

  const rpID = new URL(options.config.PUBLIC_BASE_URL).hostname;
  const expectedOrigin = new URL(options.config.PUBLIC_BASE_URL).origin;

  app.get('/api/passkeys', async (request, reply) => {
    const account = await whoami(request);
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    const rows = await options.database
      .select({
        id: passkeys.id,
        name: passkeys.name,
        deviceType: passkeys.deviceType,
        backedUp: passkeys.backedUp,
        createdAt: passkeys.createdAt,
        lastUsedAt: passkeys.lastUsedAt,
      })
      .from(passkeys)
      .where(eq(passkeys.accountId, account.id))
      .orderBy(desc(passkeys.createdAt));

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      deviceType: row.deviceType,
      backedUp: row.backedUp,
      created_at: row.createdAt.toISOString(),
      last_used_at: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    }));
  });

  /** What the browser hands to navigator.credentials.create(). */
  app.post('/api/passkeys/options', async (request, reply) => {
    const account = await whoami(request);
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    const existing = await options.database
      .select({ credentialId: passkeys.credentialId, transports: passkeys.transports })
      .from(passkeys)
      .where(eq(passkeys.accountId, account.id));

    const generated = await generateRegistrationOptions({
      rpName: 'Regency',
      rpID,
      userName: account.name,
      userDisplayName: account.name,
      // The account id as bytes: stable, and not the address, so renaming an account does not
      // orphan the credential.
      userID: new TextEncoder().encode(account.id),
      attestationType: 'none',
      excludeCredentials: existing.map((row) => ({
        id: row.credentialId,
        transports: row.transports,
      })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'required',
      },
    });

    await options.database.insert(stepUps).values({
      accountId: account.id,
      action: 'passkey.register',
      challenge: generated.challenge,
      expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
    });

    return generated;
  });

  /** The answer, checked and stored. */
  app.post('/api/passkeys', async (request, reply) => {
    const account = await whoami(request);
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    const body = (request.body ?? {}) as { response?: RegistrationResponseJSON; name?: unknown };
    if (!body.response) {
      return reply
        .code(400)
        .send({ code: 'E_BAD_ARGS', message: 'A registration response is required.' });
    }

    const [pending] = await options.database
      .select({ id: stepUps.id, challenge: stepUps.challenge })
      .from(stepUps)
      .where(
        and(
          eq(stepUps.accountId, account.id),
          eq(stepUps.action, 'passkey.register'),
          isNull(stepUps.consumedAt),
          gt(stepUps.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(stepUps.createdAt))
      .limit(1);

    if (!pending) {
      return reply
        .code(400)
        .send({ code: 'E_NO_CHALLENGE', message: 'That registration expired. Start again.' });
    }

    let verified;
    try {
      verified = await verifyRegistrationResponse({
        response: body.response,
        expectedChallenge: pending.challenge,
        expectedOrigin,
        expectedRPID: rpID,
        requireUserVerification: true,
      });
    } catch {
      return reply
        .code(400)
        .send({ code: 'E_PASSKEY_REJECTED', message: 'That passkey could not be verified.' });
    }

    if (!verified.verified || !verified.registrationInfo) {
      return reply
        .code(400)
        .send({ code: 'E_PASSKEY_REJECTED', message: 'That passkey could not be verified.' });
    }

    const { credential, credentialDeviceType, credentialBackedUp } = verified.registrationInfo;
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';

    await options.database.transaction(async (tx) => {
      await tx.insert(passkeys).values({
        accountId: account.id,
        credentialId: credential.id,
        // The library hands back the COSE key as bytes; the column keeps it base64url so the row
        // reads in psql without a decoder.
        publicKey: Buffer.from(credential.publicKey).toString('base64url'),
        counter: credential.counter,
        transports: credential.transports ?? [],
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
        name: name || null,
      });
      await tx.update(stepUps).set({ consumedAt: new Date() }).where(eq(stepUps.id, pending.id));
      await tx.insert(auditEvents).values({
        accountId: account.id,
        actor: 'user',
        action: 'passkey.added',
        subjectType: 'account',
        subjectId: account.id,
        ip: request.ip,
        meta: { deviceType: credentialDeviceType, backedUp: credentialBackedUp },
      });
    });

    return reply.code(201).send({ ok: true });
  });

  /** Removing one. It needs a step-up, or a stolen session could strip the account of its keys. */
  app.delete('/api/passkeys/:id', async (request, reply) => {
    const account = await whoami(request);
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    if (!(await takeStepUp(options.database, account.id, 'device.revoke'))) {
      return reply.code(428).send(STEP_UP_REQUIRED);
    }

    const { id } = request.params as { id: string };
    const removed = await options.database
      .delete(passkeys)
      .where(and(eq(passkeys.id, id), eq(passkeys.accountId, account.id)))
      .returning({ id: passkeys.id });

    if (removed.length === 0) {
      return reply.code(404).send({ code: 'E_NOT_FOUND', message: 'No such passkey.' });
    }

    await options.database.insert(auditEvents).values({
      accountId: account.id,
      actor: 'user',
      action: 'passkey.removed',
      subjectType: 'account',
      subjectId: account.id,
      ip: request.ip,
    });

    return { ok: true };
  });

  /** What the browser hands to navigator.credentials.get() when an action asks to be confirmed. */
  app.post('/api/step-up/options', async (request, reply) => {
    const account = await whoami(request);
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    if (!stepUpLimiter.check(account.id)) {
      return reply.code(429).send({
        code: 'E_RATE_LIMITED',
        message: 'Too many confirmations. Try again shortly.',
      });
    }
    const body = (request.body ?? {}) as { action?: unknown };
    const action = body.action;
    if (typeof action !== 'string' || !STEP_UP_ACTIONS.includes(action as StepUpAction)) {
      return reply.code(400).send({ code: 'E_BAD_ARGS', message: 'Unknown action.' });
    }

    const enrolled = await options.database
      .select({ credentialId: passkeys.credentialId, transports: passkeys.transports })
      .from(passkeys)
      .where(eq(passkeys.accountId, account.id));

    if (enrolled.length === 0) {
      return reply
        .code(409)
        .send({ code: 'E_NO_PASSKEY', message: 'Add a passkey before confirming this.' });
    }

    const generated = await generateAuthenticationOptions({
      rpID,
      userVerification: 'required',
      allowCredentials: enrolled.map((row) => ({
        id: row.credentialId,
        transports: row.transports,
      })),
    });

    await options.database.insert(stepUps).values({
      accountId: account.id,
      action,
      challenge: generated.challenge,
      expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
    });

    return generated;
  });

  /** The signature that answers it. One use, one action, two minutes. */
  app.post('/api/step-up/verify', async (request, reply) => {
    const account = await whoami(request);
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    if (!stepUpLimiter.check(account.id)) {
      return reply.code(429).send({
        code: 'E_RATE_LIMITED',
        message: 'Too many confirmations. Try again shortly.',
      });
    }
    const body = (request.body ?? {}) as {
      action?: unknown;
      response?: AuthenticationResponseJSON;
    };
    const action = body.action;
    if (typeof action !== 'string' || !STEP_UP_ACTIONS.includes(action as StepUpAction)) {
      return reply.code(400).send({ code: 'E_BAD_ARGS', message: 'Unknown action.' });
    }
    if (!body.response) {
      return reply.code(400).send({ code: 'E_BAD_ARGS', message: 'A response is required.' });
    }

    const credentialId = body.response.id;
    const [stored] = await options.database
      .select({
        id: passkeys.id,
        publicKey: passkeys.publicKey,
        counter: passkeys.counter,
        transports: passkeys.transports,
      })
      .from(passkeys)
      .where(and(eq(passkeys.credentialId, credentialId), eq(passkeys.accountId, account.id)))
      .limit(1);

    if (!stored) {
      return reply
        .code(400)
        .send({ code: 'E_PASSKEY_REJECTED', message: 'That passkey is not enrolled here.' });
    }

    const [pending] = await options.database
      .select({ id: stepUps.id, challenge: stepUps.challenge })
      .from(stepUps)
      .where(
        and(
          eq(stepUps.accountId, account.id),
          eq(stepUps.action, action),
          isNull(stepUps.consumedAt),
          gt(stepUps.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(stepUps.createdAt))
      .limit(1);

    if (!pending) {
      return reply
        .code(400)
        .send({ code: 'E_NO_CHALLENGE', message: 'That confirmation expired. Start again.' });
    }

    let verified;
    try {
      verified = await verifyAuthenticationResponse({
        response: body.response,
        expectedChallenge: pending.challenge,
        expectedOrigin,
        expectedRPID: rpID,
        requireUserVerification: true,
        credential: {
          id: credentialId,
          publicKey: Buffer.from(stored.publicKey, 'base64url'),
          counter: stored.counter,
          transports: stored.transports,
        },
      });
    } catch {
      return reply
        .code(400)
        .send({ code: 'E_PASSKEY_REJECTED', message: 'That confirmation could not be verified.' });
    }

    if (!verified.verified) {
      return reply
        .code(400)
        .send({ code: 'E_PASSKEY_REJECTED', message: 'That confirmation could not be verified.' });
    }

    const now = new Date();
    await options.database.transaction(async (tx) => {
      await tx
        .update(passkeys)
        .set({ counter: verified.authenticationInfo.newCounter, lastUsedAt: now })
        .where(eq(passkeys.id, stored.id));
      await tx.update(stepUps).set({ consumedAt: now }).where(eq(stepUps.id, pending.id));
      await tx.insert(auditEvents).values({
        accountId: account.id,
        actor: 'user',
        action: 'step_up.confirmed',
        subjectType: 'account',
        subjectId: account.id,
        ip: request.ip,
        meta: { action },
      });
    });

    return { ok: true, action };
  });
};