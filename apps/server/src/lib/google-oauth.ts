import type { Config } from './config.js';

/**
 * The slice of Google this server needs: exchange a code, read the identity.
 *
 * Kept apart from the routes so the browser flow and the agent's in-app flow share one
 * implementation, and so a test can inject a fake instead of reaching Google.
 */
export type GoogleOAuth = {
  exchangeCode(code: string, redirectUri: string): Promise<{ accessToken: string }>;
  getIdentity(
    accessToken: string,
  ): Promise<{ sub: string; email: string; name: string; emailVerified: boolean }>;
};

export function defaultGoogleOAuth(config: Config): GoogleOAuth {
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
        name: body.name || body.email.trim().toLowerCase(),
        // Google only reports true for an address it has verified. The invite decision rests
        // on this address, so an unverified one must not reach it.
        emailVerified: body.email_verified === true,
      };
    },
  };
}
