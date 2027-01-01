import { AsyncLocalStorage } from 'node:async_hooks';
import { activeGrant, scopesFromGrant } from '../policy/device-grant.js';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { jwt } from 'better-auth/plugins';
import { mcp } from '@better-auth/mcp';
import type { BetterAuthPlugin } from 'better-auth';
import { APIError } from 'better-auth/api';
import { authSchema } from '../db/auth-schema.js';
import type { Database } from '../db/client.js';
import type { Config } from './config.js';

/**
 * The options both the running server and the schema generator read.
 *
 * Split out so a script can ask for the table definitions without opening a pool: the generator
 * calls getSchema(authOptions(config)) and writes the drizzle tables from the answer, which is
 * the only way the committed schema and the library cannot drift apart.
 *
 * D18: better-auth owns sign-in and the OAuth 2.1 endpoints. Its `user.email` holds the address
 * in clear, because it looks users up by that column's value; the encrypted copy stays in
 * `accounts` and `email_hash` stays the key this product's own queries use.
 */
/** How long a session may sit unused before it is gone (D14). */
export const SESSION_IDLE_SECONDS = 60 * 60 * 24;

// Keep simultaneous consent tabs independent. The provider persists this choice
// on the consent, authorization code and refresh grant.
export const consentDevice = new AsyncLocalStorage<string>();

export function authOptions(config: Config, database?: Database) {
  return {
    baseURL: config.PUBLIC_BASE_URL,
    /**
     * Which origins may start a sign-in. better-auth trusts only its own baseURL unless told
     * otherwise, and in development the dashboard is on :3000 while the API is on :3001, so the
     * browser's Origin is never the baseURL: the sign-in button answered "Invalid origin" until
     * these were listed. ALLOWED_ORIGINS is the same list CORS already uses, so the two cannot
     * drift apart.
     */
    trustedOrigins: [config.PUBLIC_BASE_URL, ...config.ALLOWED_ORIGINS],
    secret: config.SESSION_SECRET,
    /**
     * better-auth logs through its own logger, not the Fastify one. Without this, the test that
     * makes the database fail on purpose prints a Better Auth ERROR line that reads like a
     * product failure. LOG_LEVEL silent is the same signal the app logger already obeys, so it
     * silences both and nothing else changes.
     */
    logger: { disabled: config.LOG_LEVEL === 'silent' },
    socialProviders: {
      google: {
        clientId: config.GOOGLE_CLIENT_ID,
        clientSecret: config.GOOGLE_CLIENT_SECRET,
      },
    },
    /**
     * D14, expressed in better-auth's two knobs.
     *
     * The decision asks for a window renewed on every authenticated request, a 24-hour idle
     * timeout, and no absolute cap. better-auth refreshes `expiresAt` to now + expiresIn once
     * `updateAge` has passed, so updateAge 0 means "renew on every use" and expiresIn is the
     * longest a session may sit idle. Setting it to 24 hours is therefore the idle rule itself:
     * a session used daily lives indefinitely, and one left alone for a day is gone.
     *
     * The thirty-day figure in D14 is not enforced separately, because it can never bind: the
     * 24-hour idle rule always fires first. If the owner wants the literal thirty-day expiry as
     * a second, independent limit, that needs a hook that better-auth does not provide by
     * default, and it would log out nobody the idle rule has not already logged out.
     */
    session: {
      expiresIn: SESSION_IDLE_SECONDS,
      updateAge: 0,
    },
    /**
     * A test-only sign-in. The suites need a real session cookie to call an authenticated route,
     * and Google cannot be driven from a test; email and password is the smallest door that
     * produces the same session row the real flow produces. It is switched on by NODE_ENV, which
     * the production config cannot be: `production` is its own value, and a deployment that
     * somehow ran as `test` would still have no way to reach it.
     */
    ...(config.NODE_ENV === 'test' ? { emailAndPassword: { enabled: true } } : {}),
    /**
     * The JWT plugin's own /token route would hand out a session JWT that a resource server
     * could mistake for an access token. The MCP plugin needs the plugin's signing key and its
     * /jwks endpoint, not that route, so it is switched off.
     */
    disabledPaths: ['/token'],
    /**
     * The cast is a version skew, not a design choice: @better-auth/mcp 1.7.31 types its plugin
     * against a different copy of the core plugin type than better-auth 1.7.31 exports, so the
     * two refuse to be the same array. Both packages are pinned to 1.7.31 and their own tests
     * cover the pairing; this only tells the compiler what the runtime already accepts.
     */
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        // D30: the two tool scopes are YourHand's. `fs.admin` is not here on purpose: it is a
        // device grant the privileged broker requires and never a token scope.
        scopes: ['openid', 'profile', 'email', 'offline_access', 'devices.read', 'devices.control'],
        // A connector that registers without naming scopes still has to work: the default
        // registration is what a client gets when it asks for nothing, and a client that gets no
        // tool scope is refused at every call. Consent and the device grant still decide what any
        // of them may actually do.
        clientRegistrationDefaultScopes: ['openid', 'profile', 'email', 'offline_access', 'devices.read', 'devices.control'],
        clientRegistrationAllowedScopes: ['devices.read', 'devices.control'],
        postLogin: {
          page: '/consent',
          shouldRedirect: () => false,
          consentReferenceId: async ({ user, scopes }) => {
            const selected = consentDevice.getStore();
            // No earlier consent may silently choose a device for a new authorization.
            if (selected === undefined) return 'select-device';
            const device = database && await activeGrant(database, selected);
            const permitted: readonly string[] = device ? scopesFromGrant(device.grant) : [];
            if (!device || device.authUserId !== user.id || scopes.some(scope =>
              (scope === 'devices.read' || scope === 'devices.control') && !permitted.includes(scope)
            )) {
              throw new APIError('BAD_REQUEST', { message: 'Choose an active device and allowed scopes.' });
            }
            return device.deviceId;
          },
        },
        customAccessTokenClaims: ({ referenceId }) => ({ device_id: referenceId }),
        loginPage: '/signin',
        consentPage: '/consent',
        resource: `${config.MCP_BASE_URL}/mcp`,
        /**
         * Dynamic client registration, on purpose and for the beta only.
         *
         * The library would rather use Client ID Metadata Documents and treats DCR as the older
         * path, but the MCP clients people actually have today register themselves and nothing
         * else. Without this the endpoint is reachable only by a client somebody added by hand,
         * which is not the product. Registering a client still grants nothing: the person has to
         * sign in and consent before a token exists, and the token is bound to this resource.
         */
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: 'infer',
      }),
    ] as unknown as BetterAuthPlugin[],
  };
}

/** The instance the server uses. One per process. */
export function createAuth(config: Config, database: Database) {
  return betterAuth({
    ...authOptions(config, database),
    // The schema map is not optional: the pool was built with this product's tables, and
    // without the map the adapter looks for `user`, `session` and the rest there and finds
    // nothing. authSchema is the generated map from better-auth's own definitions.
    database: drizzleAdapter(database, { provider: 'pg', schema: authSchema }),
    /**
     * The invitation rule used to live here, as a `user.create.before` hook that refused any
     * address not on the allowlist (D13). It has moved to `lib/admission.ts` and is enforced by
     * `accountForRequest`, for one reason: a person who signs in without an invite is no longer
     * refused. They get a user row and a session, because the waitlist page is behind a session
     * and has to show them their place, and what they do not get is an account that can do
     * anything.
     *
     * Keeping the hook as well would mean the waitlist could never be reached: better-auth would
     * still refuse to create the user. So the hook is gone, and the same question is asked one
     * step later, in one place, on every route.
     */
  });
}

export type Auth = ReturnType<typeof createAuth>;
