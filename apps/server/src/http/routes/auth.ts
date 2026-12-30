import { sealIp } from '../../lib/ip.js';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { accounts, auditEvents, sessions } from '../../db/schema.js';
import { authSession } from '../../db/auth-schema.js';
import { admittedAccount, resolveAccount } from '../../lib/accounts.js';
import type { Config } from '../../lib/config.js';
import { defaultGoogleOAuth, type GoogleOAuth } from '../../lib/google-oauth.js';
import { handleNativePairCallback } from './pairing.js';
import { createRateLimiter } from '../../lib/rate-limit.js';
import { accountForRequest } from '../../lib/session-account.js';
import type { Auth } from '../../lib/auth.js';

export type { GoogleOAuth };

export type AuthOptions = {
  config: Config;
  database: Database;
  auth: Auth;
  googleOAuth?: GoogleOAuth;
};

type SessionAccount = {
  sessionId: string;
  accountId: string;
  name: string;
  status: string;
  /** The raw cookie value, so a route can push the expiry out. Never logged, never stored. */
  token: string;
};

/**
 * The session window, per the plan (2.2): thirty days, renewed while the session is in use.
 * An idle session dies after a day regardless, so a cookie left on an abandoned machine stops
 * working long before the window closes.
 */
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const IDLE_SESSION_MS = 24 * 60 * 60 * 1000;
const STATE_MS = 10 * 60 * 1000;

function hashToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!header) {
    return cookies;
  }
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) {
      continue;
    }
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (!name) {
      continue;
    }
    try {
      cookies.set(name, decodeURIComponent(value));
    } catch {
      // A value we cannot decode is not a value this server ever set. Skip it rather than
      // throwing: any client can send a broken cookie, and that must cost it a 401, not a 500.
    }
  }
  return cookies;
}

function signState(secret: string): { state: string; cookie: string } {
  const random = randomBytes(32).toString('base64url');
  const issuedAt = Date.now();
  const payload = `${random}.${issuedAt}`;
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  const state = `${payload}.${signature}`;
  return { state, cookie: state };
}

function verifyState(secret: string, state: string, now = Date.now()): boolean {
  const parts = state.split('.');
  if (parts.length !== 3) {
    return false;
  }
  const [random, issuedText, signature] = parts;
  if (!random || !issuedText || !signature) {
    return false;
  }
  const issuedAt = Number(issuedText);
  if (!Number.isFinite(issuedAt) || issuedAt < now - STATE_MS || issuedAt > now + 1000) {
    return false;
  }
  const expected = createHmac('sha256', secret)
    .update(`${random}.${issuedText}`)
    .digest('base64url');
  const supplied = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  return supplied.length === wanted.length && timingSafeEqual(supplied, wanted);
}

function sessionCookieName(config: Config): string {
  return config.NODE_ENV === 'production' ? '__Host-regency_session' : 'regency_session';
}

function serializeCookie(
  name: string,
  value: string,
  config: Config,
  maxAgeSeconds: number,
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
    'SameSite=Lax',
  ];
  if (config.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/** Push the session cookie's own expiry out, so the browser keeps it as long as the row lives. */
export function setSessionCookie(reply: FastifyReply, config: Config, token: string): void {
  reply.header(
    'set-cookie',
    serializeCookie(sessionCookieName(config), token, config, SESSION_MS / 1000),
  );
}

function clearCookie(name: string, config: Config): string {
  const parts = [
    `${name}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    'SameSite=Lax',
  ];
  if (config.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export async function requireSession(
  database: Database,
  cookieHeader: string | undefined,
  now = new Date(),
): Promise<SessionAccount | null> {
  const cookieName = 'regency_session';
  const cookies = parseCookies(cookieHeader);
  let token = cookies.get(cookieName);
  if (!token) {
    token = cookies.get('__Host-regency_session');
  }
  if (!token) {
    return null;
  }

  const idleCutoff = new Date(now.getTime() - IDLE_SESSION_MS);
  const rows = await database
    .select({
      sessionId: sessions.id,
      accountId: accounts.id,
      name: accounts.name,
      status: accounts.status,
      deletedAt: accounts.deletedAt,
    })
    .from(sessions)
    .innerJoin(accounts, eq(sessions.accountId, accounts.id))
    .where(
      and(
        eq(sessions.tokenHash, hashToken(token)),
        admittedAccount,
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, now),
        gt(sessions.lastUsedAt, idleCutoff),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row || row.status !== 'active' || row.deletedAt) {
    return null;
  }

  // Renewed on use: the row and the cookie both move forward, so an active session does not
  // expire thirty days after sign-in. The idle cutoff above is what ends an abandoned one.
  await database
    .update(sessions)
    .set({ lastUsedAt: now, expiresAt: new Date(now.getTime() + SESSION_MS) })
    .where(eq(sessions.id, row.sessionId));

  return {
    sessionId: row.sessionId,
    accountId: row.accountId,
    name: row.name,
    status: row.status,
    token,
  };
}

export const authRoutes: FastifyPluginAsync<AuthOptions> = async (app, options) => {
  const { config, database } = options;
  const googleOAuth = options.googleOAuth ?? defaultGoogleOAuth(config);

  // Starting a sign-in makes Google do work and is unauthenticated. Twenty attempts per IP per
  // five minutes is far above a person signing in and far below a script.
  const startLimiter = createRateLimiter({ name: 'auth-start', windowMs: 5 * 60 * 1000, max: 20 });

  app.get('/api/auth/google', async (request, reply) => {
    if (!(await startLimiter.check(request.ip))) {
      return reply.code(429).send({
        code: 'E_RATE_LIMITED',
        message: 'Too many sign-in attempts. Try again shortly.',
      });
    }

    const signed = signState(config.SESSION_SECRET);
    const redirectUri = `${config.PUBLIC_BASE_URL}/api/auth/google/callback`;
    const authorize = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authorize.searchParams.set('response_type', 'code');
    authorize.searchParams.set('client_id', config.GOOGLE_CLIENT_ID);
    authorize.searchParams.set('redirect_uri', redirectUri);
    authorize.searchParams.set('scope', 'openid email profile');
    authorize.searchParams.set('state', signed.state);
    authorize.searchParams.set('access_type', 'online');
    authorize.searchParams.set('prompt', 'select_account');

    reply.header(
      'set-cookie',
      serializeCookie('oauth_state', signed.cookie, config, 600),
    );
    return reply.redirect(authorize.toString(), 302);
  });

  app.get('/api/auth/google/callback', async (request, reply) => {
    // A pairing attempt comes back to this same registered URI; see pairing.ts. It is decided by
    // its own state cookie, so the browser flow below never sees a request that is not its own.
    const pairing = await handleNativePairCallback(
      { config, database, googleOAuth },
      request,
      reply,
    );
    if (pairing) {
      return pairing;
    }

    const query = request.query as { code?: string; state?: string; error?: string };
    if (query.error) {
      return reply.code(400).send({ code: 'E_OAUTH_DENIED', message: 'Google sign-in was cancelled.' });
    }

    const cookies = parseCookies(request.headers.cookie);
    const stateCookie = cookies.get('oauth_state');
    if (
      !query.state ||
      !stateCookie ||
      query.state !== stateCookie ||
      !verifyState(config.SESSION_SECRET, stateCookie)
    ) {
      return reply.code(400).send({
        code: 'E_INVALID_STATE',
        message: 'Sign-in state is invalid.',
      });
    }
    reply.header('set-cookie', clearCookie('oauth_state', config));

    if (!query.code) {
      return reply.code(400).send({ code: 'E_MISSING_CODE', message: 'Authorization code is missing.' });
    }

    const redirectUri = `${config.PUBLIC_BASE_URL}/api/auth/google/callback`;
    let identity: { sub: string; email: string; name: string; emailVerified: boolean };
    try {
      const exchanged = await googleOAuth.exchangeCode(query.code, redirectUri);
      identity = await googleOAuth.getIdentity(exchanged.accessToken);
    } catch {
      return reply.code(502).send({
        code: 'E_OAUTH_UPSTREAM',
        message: 'Google sign-in could not be completed.',
      });
    }

    const resolved = await resolveAccount(database, config, identity);
    if (!resolved.ok) {
      const messages: Record<string, string> = {
        E_EMAIL_UNVERIFIED: 'This email address is not verified by the sign-in provider.',
        E_NOT_INVITED: 'This account is not invited.',
        E_EMAIL_IN_USE: 'This email address is already attached to another sign-in.',
        E_ACCOUNT_INACTIVE: 'This account is not active.',
      };
      // E_EMAIL_IN_USE answered 409 before this refactor; a test pins that, so it stays.
      const status = resolved.code === 'E_EMAIL_IN_USE' ? 409 : 403;
      return reply.code(status).send({ code: resolved.code, message: messages[resolved.code] });
    }

    const account = resolved.account;

    // Other sessions of this account are left alone: the plan revokes on sign-out and on a
    // device change, and this product is meant to be open on the dashboard and a second device
    // at once. revoke-all is the explicit "sign out everywhere".
    const token = randomBytes(32).toString('base64url');
    await database.insert(sessions).values({
      accountId: account.id,
      tokenHash: hashToken(token),
      ua: request.headers['user-agent']?.slice(0, 500),
      ip: typeof request.ip === 'string' ? sealIp(request.ip, config.keyRing) : null,
      lastUsedAt: new Date(),
      expiresAt: new Date(Date.now() + SESSION_MS),
    });

    reply.header('set-cookie', [
      clearCookie('oauth_state', config),
      serializeCookie(sessionCookieName(config), token, config, SESSION_MS / 1000),
    ]);
    return reply.redirect('/dashboard', 302);
  });

  app.get('/api/auth/me', async (request, reply) => {
    const session = await requireSession(database, request.headers.cookie);
    if (!session) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }
    setSessionCookie(reply, config, session.token);
    return { id: session.accountId, name: session.name, status: session.status };
  });

  app.post('/api/auth/signout', async (request, reply) => {
    const session = await requireSession(database, request.headers.cookie);
    if (!session) {
      reply.header('set-cookie', clearCookie(sessionCookieName(config), config));
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }
    await database
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(eq(sessions.id, session.sessionId));
    reply.header('set-cookie', clearCookie(sessionCookieName(config), config));
    return reply.code(204).send();
  });

  /**
   * Sign out everywhere.
   *
   * There are two cookie surfaces: the pairing pages still carry this server's own session, and
   * the dashboard carries better-auth's (D18). "Everywhere" means both, or the person who
   * clicked it keeps a live dashboard session behind them, which is exactly what B02 found.
   */
  app.post('/api/auth/revoke-all', async (request, reply) => {
    const legacy = await requireSession(database, request.headers.cookie);
    const dashboard = legacy
      ? null
      : await accountForRequest(options.auth, database, config, request.headers);
    const accountId = legacy?.accountId ?? dashboard?.id;
    if (!accountId) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    await database.transaction(async tx => {
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.accountId, accountId), isNull(sessions.revokedAt)));

      const [account] = await tx
        .select({ authUserId: accounts.authUserId })
        .from(accounts)
        .where(eq(accounts.id, accountId))
        .limit(1);
      if (account?.authUserId) {
        await tx.delete(authSession).where(eq(authSession.userId, account.authUserId));
      }

      await tx.insert(auditEvents).values({
        accountId,
        actor: 'user',
        action: 'account.signed_out_everywhere',
        subjectType: 'account',
        subjectId: accountId,
        ip: sealIp(request.ip, config.keyRing),
      });
    });

    reply.header('set-cookie', clearCookie(sessionCookieName(config), config));
    return reply.code(204).send();
  });
};
