import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { accounts, invitedEmails, sessions } from '../../db/schema.js';
import type { Config } from '../../lib/config.js';
import { encryptField } from '../../lib/field-crypto.js';
import { createRateLimiter } from '../../lib/rate-limit.js';

export type GoogleOAuth = {
  exchangeCode(code: string, redirectUri: string): Promise<{ accessToken: string }>;
  getIdentity(
    accessToken: string,
  ): Promise<{ sub: string; email: string; name: string; emailVerified: boolean }>;
};

export type AuthOptions = {
  config: Config;
  database: Database;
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

/**
 * Postgres unique_violation on a named constraint.
 *
 * The driver error arrives wrapped (drizzle rethrows it with `cause`), so this walks the chain
 * rather than trusting the outer object to be the pg error itself.
 */
function isUniqueViolation(error: unknown, constraint: string): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    const code = (current as { code?: unknown }).code;
    const name = (current as { constraint?: unknown }).constraint;
    if (code === '23505' && name === constraint) {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function hashEmail(email: string): string {
  return createHash('sha256').update(normalizeEmail(email)).digest('hex');
}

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

function defaultGoogleOAuth(config: Config): GoogleOAuth {
  return {
    async exchangeCode(code, redirectUri) {
      const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: config.GOOGLE_CLIENT_ID,
          client_secret: config.GOOGLE_CLIENT_SECRET,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });
      if (!response.ok) {
        throw new Error('google token exchange failed');
      }
      const body = (await response.json()) as { access_token?: string };
      if (!body.access_token) {
        throw new Error('google token response has no access token');
      }
      return { accessToken: body.access_token };
    },
    async getIdentity(accessToken) {
      const response = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      if (!response.ok) {
        throw new Error('google identity lookup failed');
      }
      const body = (await response.json()) as {
        sub?: string;
        email?: string;
        name?: string;
        email_verified?: boolean;
      };
      if (!body.sub || !body.email) {
        throw new Error('google identity is incomplete');
      }
      return {
        sub: body.sub,
        email: body.email,
        name: body.name || normalizeEmail(body.email),
        // Google only reports true for an address it has verified. The invite decision rests
        // on this address, so an unverified one must not reach it.
        emailVerified: body.email_verified === true,
      };
    },
  };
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
  const startLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 20 });

  app.get('/api/auth/google', async (request, reply) => {
    if (!startLimiter.check(request.ip)) {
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

    if (!identity.emailVerified) {
      return reply.code(403).send({
        code: 'E_EMAIL_UNVERIFIED',
        message: 'This email address is not verified by the sign-in provider.',
      });
    }

    const invited = await database
      .select({ emailHash: invitedEmails.emailHash })
      .from(invitedEmails)
      .where(eq(invitedEmails.emailHash, hashEmail(identity.email)))
      .limit(1);
    if (!invited.length) {
      return reply.code(403).send({
        code: 'E_NOT_INVITED',
        message: 'This account is not invited.',
      });
    }

    const normalizedEmail = normalizeEmail(identity.email);
    let accountRows: (typeof accounts.$inferSelect)[];
    try {
      accountRows = await database
      .insert(accounts)
      .values({
        googleSub: identity.sub,
        email: encryptField(normalizedEmail, config.EMAIL_ENCRYPTION_KEY),
        emailHash: hashEmail(normalizedEmail),
        name: identity.name,
        status: 'active',
      })
      .onConflictDoUpdate({
        target: accounts.googleSub,
        set: {
          // status is deliberately not here: signing in must never lift a suspension or a
          // disablement. The check below refuses instead.
          email: encryptField(normalizedEmail, config.EMAIL_ENCRYPTION_KEY),
          emailHash: hashEmail(normalizedEmail),
          name: identity.name,
        },
      })
      .returning();
    } catch (error) {
      if (isUniqueViolation(error, 'uq_accounts_email_hash')) {
        return reply.code(409).send({
          code: 'E_EMAIL_IN_USE',
          message: 'This email address is already attached to another sign-in.',
        });
      }
      throw error;
    }

    const account = accountRows[0];
    if (!account) {
      return reply.code(500).send({ code: 'E_INTERNAL', message: 'Sign-in could not be completed.' });
    }

    if (account.status !== 'active') {
      return reply.code(403).send({
        code: 'E_ACCOUNT_INACTIVE',
        message: 'This account is not active.',
      });
    }

    // Other sessions of this account are left alone: the plan revokes on sign-out and on a
    // device change, and this product is meant to be open on the dashboard and a second device
    // at once. revoke-all is the explicit "sign out everywhere".
    const token = randomBytes(32).toString('base64url');
    await database.insert(sessions).values({
      accountId: account.id,
      tokenHash: hashToken(token),
      ua: request.headers['user-agent']?.slice(0, 500),
      ip: typeof request.ip === 'string' ? request.ip : undefined,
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

  app.post('/api/auth/revoke-all', async (request, reply) => {
    const session = await requireSession(database, request.headers.cookie);
    if (!session) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }
    await database
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.accountId, session.accountId), isNull(sessions.revokedAt)));
    reply.header('set-cookie', clearCookie(sessionCookieName(config), config));
    return reply.code(204).send();
  });
};
