import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { accounts, deviceAccounts, devices, pairingRequests } from '../../db/schema.js';
import { admittedAccount, resolveAccount } from '../../lib/accounts.js';
import type { Config } from '../../lib/config.js';
import { isEd25519PublicKey } from '../../lib/ed25519.js';
import type { GoogleOAuth } from '../../lib/google-oauth.js';
import { formatPairCode, issuePairCode, issueShortPairCode, normalizePairCode, peekPairCode, takePairCode } from '../../lib/pairing-codes.js';
import { createRateLimiter } from '../../lib/rate-limit.js';
import { accountForRequest } from '../../lib/session-account.js';
import type { Auth } from '../../lib/auth.js';

/**
 * Pairing: the agent's in-app sign-in, and the device it creates.
 *
 * The plan (4.8) fixes the shape and forbids the obvious shortcuts: no code the site shows for
 * the user to type on the machine, no invitation link, no secret in a file name or a picture.
 * The device generates its own key, the person signs in on the device and confirms on the
 * device, and only then does the server learn the public key. Nothing in this flow is worth
 * stealing, which is why nothing in it needs protecting by secrecy.
 *
 * What this route set is NOT: a second way to sign in to the website. The only thing a pair
 * code can produce is a device row. It never becomes a session cookie.
 */

const PAIR_STATE_COOKIE = 'pair_state';
const PAIR_STATE_MS = 10 * 60 * 1000;
/** The plan's closed beta is one machine per person, with a second allowed and watched. */
const MAX_DEVICES_PER_ACCOUNT = 2;
const DEFAULT_DEVICE_SCOPES = ['fs.read'];

export type PairingOptions = {
  config: Config;
  database: Database;
  auth: Auth;
  googleOAuth?: GoogleOAuth;
};

function hmac(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

type PairState = { redirect_uri: string; code_challenge: string; app_state: string };

/**
 * The OAuth state for this flow: our own values, signed, carried in a cookie.
 *
 * It holds the app's loopback redirect and its PKCE challenge, so the callback cannot be
 * pointed at a different listener or bound to a different verifier by whoever lands on it.
 */
function packState(secret: string, state: PairState): string {
  const body = Buffer.from(JSON.stringify(state), 'utf8').toString('base64url');
  return `${body}.${hmac(secret, body)}`;
}

function unpackState(secret: string, packed: string): PairState | null {
  const [body, signature] = packed.split('.');
  if (!body || !signature) {
    return null;
  }
  const expected = hmac(secret, body);
  const supplied = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (supplied.length !== wanted.length || !timingSafeEqual(supplied, wanted)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as PairState;
    if (!parsed.redirect_uri || !parsed.code_challenge || !parsed.app_state) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** A loopback listener on the machine that started the flow, and nothing else. */
function isLoopbackRedirect(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:') {
      return false;
    }
    return url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
  } catch {
    return false;
  }
}

function serializeStateCookie(value: string, config: Config): string {
  const parts = [
    `${PAIR_STATE_COOKIE}=${encodeURIComponent(value)}`,
    // Path=/ on purpose: Google sends the callback to /api/auth/google/callback, and a cookie
    // scoped to /api/pair is never sent there. Scoping it narrower than the callback is how this
    // flow first failed in a real browser while every test passed.
    'Path=/',
    'HttpOnly',
    `Max-Age=${PAIR_STATE_MS / 1000}`,
    'SameSite=Lax',
  ];
  if (config.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function clearStateCookie(config: Config): string {
  const parts = [`${PAIR_STATE_COOKIE}=`, 'Path=/', 'HttpOnly', 'Max-Age=0', 'SameSite=Lax'];
  if (config.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function withQuery(base: string, params: Record<string, string>): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

/** Back to the app, which is the surface that can show the person what happened. */
function backToApp(reply: FastifyReply, state: PairState, params: Record<string, string>): FastifyReply {
  return reply.redirect(withQuery(state.redirect_uri, { ...params, state: state.app_state }), 302);
}

export const pairingRoutes: FastifyPluginAsync<PairingOptions> = async (app, options) => {
  const { config, database } = options;
  // Sign-in makes Google do work and is unauthenticated. Same budget as the browser flow.
  const startLimiter = createRateLimiter({ name: 'pair-start', windowMs: 5 * 60 * 1000, max: 20 });
  // Peeking at which account a code belongs to is cheap, and a client that asks once a second
  // is not a person. Confirming is what creates a device, so it gets the tighter budget.
  const identifyLimiter = createRateLimiter({ name: 'pair-identify', windowMs: 5 * 60 * 1000, max: 60 });
  const confirmLimiter = createRateLimiter({ name: 'pair-confirm', windowMs: 5 * 60 * 1000, max: 10 });
  // A signed-in person asking for a code is cheap, but a loop is a loop.
  const codeLimiter = createRateLimiter({ name: 'pair-codes', windowMs: 5 * 60 * 1000, max: 20 });

  app.get('/api/pair/native/start', async (request, reply) => {
    if (!(await startLimiter.check(request.ip))) {
      return reply.code(429).send({
        code: 'E_RATE_LIMITED',
        message: 'Too many sign-in attempts. Try again shortly.',
      });
    }

    const query = request.query as {
      redirect_uri?: string;
      code_challenge?: string;
      state?: string;
    };

    if (!query.redirect_uri || !isLoopbackRedirect(query.redirect_uri)) {
      return reply.code(400).send({
        code: 'E_BAD_REDIRECT',
        message: 'redirect_uri must be a loopback http URL.',
      });
    }
    if (!query.code_challenge || !/^[A-Za-z0-9_-]{43,128}$/.test(query.code_challenge)) {
      return reply.code(400).send({
        code: 'E_BAD_CHALLENGE',
        message: 'code_challenge must be a base64url SHA-256 of the verifier.',
      });
    }
    if (!query.state || query.state.length < 8 || query.state.length > 200) {
      return reply.code(400).send({ code: 'E_BAD_STATE', message: 'state is required.' });
    }

    const state: PairState = {
      redirect_uri: query.redirect_uri,
      code_challenge: query.code_challenge,
      app_state: query.state,
    };
    const packed = packState(config.SESSION_SECRET, state);

    const authorize = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authorize.searchParams.set('response_type', 'code');
    authorize.searchParams.set('client_id', config.GOOGLE_CLIENT_ID);
    authorize.searchParams.set('redirect_uri', callbackUri(config));
    authorize.searchParams.set('scope', 'openid email profile');
    authorize.searchParams.set('state', packed);
    authorize.searchParams.set('access_type', 'online');
    authorize.searchParams.set('prompt', 'select_account');

    reply.header('set-cookie', serializeStateCookie(packed, config));
    return reply.redirect(authorize.toString(), 302);
  });

  // The callback itself lives in handleNativePairCallback, because Google sends it to the one
  // redirect URI the OAuth client already has registered: /api/auth/google/callback. That route
  // hands it here when the request carries a pairing state cookie, so a pairing attempt needs no
  // second URI in the console and no change to the browser flow.
  /**
   * Which account is this device about to join?
   *
   * The app shows this address and asks the person to confirm it on the machine. The address is
   * displayed, never typed, so a typo cannot attach a machine to someone else's account.
   */
  app.post('/api/pair/identify', async (request, reply) => {
    if (!(await identifyLimiter.check(request.ip))) {
      return reply.code(429).send({
        code: 'E_RATE_LIMITED',
        message: 'Too many pairing attempts. Try again shortly.',
      });
    }
    const body = request.body as { pair_code?: string; code_verifier?: string } | undefined;
    if (!body?.pair_code) {
      return reply.code(400).send({ code: 'E_BAD_REQUEST', message: 'pair_code is required.' });
    }
    const entry = await peekPairCode(normalizePairCode(body.pair_code), body.code_verifier ?? null);
    if (!entry) {
      return reply.code(400).send({ code: 'E_PAIR_CODE_INVALID', message: 'This pairing code is not valid.' });
    }
    const [owner] = await database.select({ id: accounts.id }).from(accounts)
      .where(and(eq(accounts.id, entry.accountId), admittedAccount));
    if (!owner) {
      return reply.code(403).send({ code: 'E_ACCOUNT_INACTIVE', message: 'This account is not active.' });
    }
    return { email: entry.email };
  });

  app.post('/api/pair/confirm', async (request, reply) => {
    if (!(await confirmLimiter.check(request.ip))) {
      return reply.code(429).send({
        code: 'E_RATE_LIMITED',
        message: 'Too many pairing attempts. Try again shortly.',
      });
    }
    const body = request.body as
      | {
          pair_code?: string;
          code_verifier?: string;
          public_key?: string;
          key_alg?: string;
          device?: { name?: string; host?: string; os?: string; arch?: string; agent_version?: string };
        }
      | undefined;

    if (!body?.pair_code || !body.public_key) {
      return reply.code(400).send({
        code: 'E_BAD_REQUEST',
        message: 'pair_code and public_key are required.',
      });
    }
    if ((body.key_alg ?? 'ed25519') !== 'ed25519') {
      return reply.code(400).send({ code: 'E_BAD_KEY_ALG', message: 'Only ed25519 is supported.' });
    }

    let publicKey: Buffer;
    try {
      publicKey = Buffer.from(body.public_key, 'base64');
    } catch {
      return reply.code(400).send({ code: 'E_BAD_PUBLIC_KEY', message: 'public_key is not base64.' });
    }
    if (!isEd25519PublicKey(publicKey)) {
      return reply.code(400).send({
        code: 'E_BAD_PUBLIC_KEY',
        message: 'public_key must be a raw 32-byte Ed25519 key.',
      });
    }

    // Consuming the code here is the whole anti-replay story: one confirm per code, and a
    // second attempt finds nothing.
    const entry = await takePairCode(normalizePairCode(body.pair_code), body.code_verifier ?? null);
    if (!entry) {
      return reply.code(400).send({ code: 'E_PAIR_CODE_INVALID', message: 'This pairing code is not valid.' });
    }

    // One transaction, and the account row locked while it runs. Two confirmations arriving
    // together would otherwise both read the same device count and both insert, ending with
    // three devices on a two-device account. A failure part-way through also cannot leave a
    // device row without its device_accounts or pairing_requests row.
    const outcome = await database.transaction(async (tx) => {
      // Admission can change after the code was issued or the account was identified.
      const [owner] = await tx
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.id, entry.accountId), admittedAccount))
        .for('update');

      if (!owner) {
        return { kind: 'inactive' as const };
      }

      const existing = await tx
        .select({
          id: devices.id,
          name: devices.name,
          status: devices.status,
          publicKey: devices.publicKey,
        })
        .from(devices)
        .where(and(eq(devices.accountId, entry.accountId), isNull(devices.revokedAt)));

      // The same machine pairing again is not a new device. Its key is its identity, so a second
      // confirm with a key that is already on the account answers with the row that exists: the
      // tray can be clicked twice, and that must not leave a duplicate to approve or revoke.
      const sameMachine = existing.find((row) => row.publicKey.equals(publicKey));
      if (sameMachine) {
        return {
          kind: 'existing' as const,
          device: { id: sameMachine.id, status: sameMachine.status, name: sameMachine.name },
        };
      }

      if (existing.length >= MAX_DEVICES_PER_ACCOUNT) {
        return { kind: 'limit' as const };
      }

      // A pair code proves possession of the machine, not account approval of its key.
      const status = 'pending';
      const name = (body.device?.name || body.device?.host || 'Windows PC').slice(0, 100);

      const inserted = await tx
        .insert(devices)
        .values({
          accountId: entry.accountId,
          name,
          publicKey,
          keyAlg: 'ed25519',
          status,
          agentVersion: body.device?.agent_version?.slice(0, 50) ?? null,
        })
        .returning({ id: devices.id, status: devices.status, name: devices.name });

      const device = inserted[0];
      if (!device) {
        throw new Error('device insert returned no row');
      }

      await tx.insert(deviceAccounts).values({
        deviceId: device.id,
        accountId: entry.accountId,
        role: 'owner',
        scope: DEFAULT_DEVICE_SCOPES,
      });

      await tx.insert(pairingRequests).values({
        deviceId: device.id,
        accountId: entry.accountId,
        publicKey,
        status: 'confirmed',
        expiresAt: new Date(Date.now() + PAIR_STATE_MS),
        confirmedAt: new Date(),
      });

      return { kind: 'created' as const, device };
    });

    if (outcome.kind === 'inactive') {
      return reply.code(403).send({
        code: 'E_ACCOUNT_INACTIVE',
        message: 'This account is not active.',
      });
    }

    if (outcome.kind === 'limit') {
      return reply.code(409).send({
        code: 'E_DEVICE_LIMIT',
        message: `This account already has ${MAX_DEVICES_PER_ACCOUNT} devices. Revoke one first.`,
      });
    }

    return reply.code(outcome.kind === 'created' ? 201 : 200).send({
      device_id: outcome.device.id,
      status: outcome.device.status,
      name: outcome.device.name,
      account_email: entry.email,
    });
  });
  /**
   * Issue a short code for a signed-in person to type on the machine.
   *
   * This is the flow a person actually walks: they install the app, it asks for a code, they open
   * the dashboard and press Add device. No Google round trip in the middle of an install.
   *
   * The code is short because a person reads it off a screen. It is bound to nothing but the
   * account: it cannot be redeemed for a session, and it produces at most one pending device.
   */
  app.post('/api/pair/codes', async (request, reply) => {
    if (!(await codeLimiter.check(request.ip))) {
      return reply.code(429).send({
        code: 'E_RATE_LIMITED',
        message: 'Too many pairing codes. Try again shortly.',
      });
    }
    // The dashboard signs in through better-auth, so this route has to read the session the same
    // way every other authenticated route does (D18). Reading the legacy `regency_session` cookie
    // here is what made Add a device answer 401 to a person who was plainly signed in.
    const account = await accountForRequest(options.auth, database, config, request.headers);
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    const code = await issueShortPairCode({ accountId: account.id, email: account.email });
    return reply.code(201).send({ code: formatPairCode(code), expires_in: 600 });
  });

};

/** A random state value for a caller that wants one (tests and the agent's own bookkeeping). */
export function newAppState(): string {
  return randomBytes(16).toString('base64url');
}


function callbackUri(config: Config): string {
  return `${config.PUBLIC_BASE_URL}/api/auth/google/callback`;
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) {
    return null;
  }
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) {
      continue;
    }
    if (part.slice(0, separator).trim() !== name) {
      continue;
    }
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Finish an in-app sign-in, if that is what this callback is.
 *
 * Returns null when the request is an ordinary browser sign-in, so the caller can carry on with
 * it untouched. When it is a pairing attempt, the reply is always a redirect back to the app's
 * loopback listener - success and failure alike, because the app is the surface that can explain
 * what happened.
 */
export async function handleNativePairCallback(
  options: { config: Config; database: Database; googleOAuth: GoogleOAuth },
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply | null> {
  const { config, database, googleOAuth } = options;
  const cookieState = readCookie(request.headers.cookie, PAIR_STATE_COOKIE);
  if (!cookieState) {
    return null;
  }

  const query = request.query as { code?: string; state?: string; error?: string };
  const state = query.state ? unpackState(config.SESSION_SECRET, query.state) : null;
  if (!state || query.state !== cookieState) {
    return reply.code(400).send({ code: 'E_INVALID_STATE', message: 'Pairing state is invalid.' });
  }
  reply.header('set-cookie', clearStateCookie(config));

  if (query.error || !query.code) {
    return backToApp(reply, state, { error: 'E_OAUTH_DENIED' });
  }

  let identity: Awaited<ReturnType<GoogleOAuth['getIdentity']>>;
  try {
    const exchanged = await googleOAuth.exchangeCode(query.code, callbackUri(config));
    identity = await googleOAuth.getIdentity(exchanged.accessToken);
  } catch {
    return backToApp(reply, state, { error: 'E_OAUTH_UPSTREAM' });
  }

  const resolved = await resolveAccount(database, config, identity);
  if (!resolved.ok) {
    return backToApp(reply, state, { error: resolved.code });
  }

  const pairCode = await issuePairCode({
    accountId: resolved.account.id,
    email: identity.email.trim().toLowerCase(),
    codeChallenge: state.code_challenge,
  });

  return backToApp(reply, state, { pair_code: pairCode });
}
