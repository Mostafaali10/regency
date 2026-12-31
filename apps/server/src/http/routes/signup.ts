import type { FastifyPluginAsync } from 'fastify';
import { eq } from 'drizzle-orm';
import { authUser } from '../../db/auth-schema.js';
import type { Database } from '../../db/client.js';
import type { Config } from '../../lib/config.js';
import type { Auth } from '../../lib/auth.js';
import { createRateLimiter } from '../../lib/rate-limit.js';
import { headersFrom, signedInAccount } from '../../lib/session-account.js';
import { hashEmail, normalizeEmail } from '../../lib/accounts.js';
import { decryptField } from '../../lib/field-crypto.js';
import { clearInviteCookie, readInviteCookie } from '../../lib/invite-cookie.js';
import {
  joinWaitlist,
  landSignup,
  looksLikeEmail,
  waitlistStanding,
} from '../../lib/admission.js';

export type SignupOptions = {
  database: Database;
  config: Config;
  auth: Auth;
};

/**
 * Getting in, in three requests.
 *
 * `POST /api/waitlist` is the landing page's own form: an address, no session, no sign-in. It is
 * the only unauthenticated write this feature adds, so it carries a rate limit and stores nothing
 * but the sealed address and its hash.
 *
 * `POST /api/signup/landing` is what happens once Google has answered: the person is signed in,
 * the invite code is in a cookie, and this decides between admitted and waitlisted. It is the one
 * place a new account is created with `admission = 'waiting'`, and the one place an invite is
 * spent.
 *
 * `GET /api/signup/waitlist` is the waitlist page reading its own place. It is behind a session
 * but not behind admission, which is why it uses `signedInAccount` rather than the gated helper.
 */
export const signupRoutes: FastifyPluginAsync<SignupOptions> = async (app, options) => {
  const { database, config, auth } = options;

  // Ten addresses an hour from one caller. The form is public and writes a row, and a person
  // typing their own address twice is nowhere near this.
  const waitlistLimiter = createRateLimiter({ name: 'waitlist-join', windowMs: 60 * 60 * 1000, max: 10 });

  app.post('/api/waitlist', async (request, reply) => {
    if (!(await waitlistLimiter.check(request.ip))) {
      return reply.code(429).send({
        code: 'E_RATE_LIMITED',
        message: 'Too many requests. Try again later.',
      });
    }

    const body = (request.body ?? {}) as { email?: unknown };
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    if (!looksLikeEmail(email)) {
      return reply.code(400).send({ code: 'E_BAD_ARGS', message: 'A valid email address is required.' });
    }

    const standing = await joinWaitlist(database, config, { email, source: 'landing' });
    return { position: standing.position, total: standing.total };
  });

  app.post('/api/signup/landing', async (request, reply) => {
    const session = await auth.api.getSession({ headers: headersFrom(request.headers) });
    if (!session?.user) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    const code = readInviteCookie(request.headers.cookie);
    const outcome = await database.transaction(async tx => {
      // Two first landings can precede the account row. Serialize on the identity
      // that already exists, then commit the spend, admission and waitlist together.
      const [user] = await tx.select({ id: authUser.id, email: authUser.email, name: authUser.name })
        .from(authUser).where(eq(authUser.id, session.user.id)).for('no key update');
      if (!user) return null;
      return landSignup(tx, config, { user, code });
    });

    // Spent or not, the code does not stay in the browser: a landing is the only moment it could
    // be used, and leaving it there would let a reload replay a link the person has moved past.
    if (code) {
      reply.header('set-cookie', clearInviteCookie());
    }

    if (!outcome) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }
    return outcome;
  });

  app.get('/api/signup/waitlist', async (request, reply) => {
    const account = await signedInAccount(auth, database, config, request.headers);
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    if (account.admission === 'admitted') {
      return { admitted: true, position: 0, total: 0 };
    }

    const standing = await waitlistStanding(database, hashEmail(normalizeEmail(openEmail(account.email, config))));
    return {
      admitted: false,
      position: standing?.position ?? 0,
      total: standing?.total ?? 0,
    };
  });
};

/**
 * The address of an account row, unsealed.
 *
 * The waitlist is keyed by the hash of the address and the account row keeps it sealed, so this is
 * the one read that needs it back. A row sealed with a key that has left the ring answers with an
 * empty string, and the standing lookup then finds nothing rather than failing the page.
 */
function openEmail(stored: string, config: Config): string {
  try {
    return decryptField(stored, config.keyRing);
  } catch {
    return '';
  }
}
