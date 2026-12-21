import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { accounts, invitedEmails, sessions } from '../../db/schema.js';
import type { Config } from '../../lib/config.js';

export type GoogleOAuth = {
  exchangeCode(code: string, redirectUri: string): Promise<{ accessToken: string }>;
  getIdentity(accessToken: string): Promise<{ sub: string; email: string; name: string }>;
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
};

const ABSOLUTE_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const IDLE_SESSION_MS = 24 * 60 * 60 * 1000;
const STATE_MS = 10 * 60 * 1000;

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
    if (name) {
      cookies.set(name, decodeURIComponent(value));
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
      };
      if (!body.sub || !body.email) {
        throw new Error('google identity is incomplete');
      }
      return {
        sub: body.sub,
        email: body.email,
        name: body.name || normalizeEmail(body.email),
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

  await database
    .update(sessions)
    .set({ lastUsedAt: now })
    .where(eq(sessions.id, row.sessionId));

  return {
    sessionId: row.sessionId,
    accountId: row.accountId,
    name: row.name,
    status: row.status,
  };
}

export const authRoutes: FastifyPluginAsync<AuthOptions> = async (app, options) => {
  const { config, database } = options;
  const googleOAuth = options.googleOAuth ?? defaultGoogleOAuth(config);

  app.get('/api/auth/google', async (_request, reply) => {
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
    let identity: { sub: string; email: string; name: string };
    try {
      const exchanged = await googleOAuth.exchangeCode(query.code, redirectUri);
      identity = await googleOAuth.getIdentity(exchanged.accessToken);
    } catch {
      return reply.code(502).send({
        code: 'E_OAUTH_UPSTREAM',
        message: 'Google sign-in could not be completed.',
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
    const accountRows = await database
      .insert(accounts)
      .values({
        googleSub: identity.sub,
        email: normalizedEmail,
        emailHash: hashEmail(normalizedEmail),
        name: identity.name,
        status: 'active',
      })
      .onConflictDoUpdate({
        target: accounts.googleSub,
        set: {
          email: normalizedEmail,
          emailHash: hashEmail(normalizedEmail),
          name: identity.name,
          status: 'active',
          deletedAt: null,
        },
      })
      .returning();

    const account = accountRows[0];
    if (!account) {
      return reply.code(500).send({ code: 'E_INTERNAL', message: 'Sign-in could not be completed.' });
    }

    await database
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.accountId, account.id), isNull(sessions.revokedAt)));

    const token = randomBytes(32).toString('base64url');
    await database.insert(sessions).values({
      accountId: account.id,
      tokenHash: hashToken(token),
      ua: request.headers['user-agent']?.slice(0, 500),
      ip: typeof request.ip === 'string' ? request.ip : undefined,
      lastUsedAt: new Date(),
      expiresAt: new Date(Date.now() + ABSOLUTE_SESSION_MS),
    });

    reply.header('set-cookie', [
      clearCookie('oauth_state', config),
      serializeCookie(sessionCookieName(config), token, config, ABSOLUTE_SESSION_MS / 1000),
    ]);
    return reply.redirect('/dashboard', 302);
  });

  app.get('/api/auth/me', async (request, reply) => {
    const session = await requireSession(database, request.headers.cookie);
    if (!session) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }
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
