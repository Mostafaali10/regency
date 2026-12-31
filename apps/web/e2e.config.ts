import { defineConfig } from 'e2e';
import { web } from '@e2e-dev/web';

// R30: the browser journey runs in a real Chromium against the real Next.js build.
// Locator tests only, so there is no model and no key, and the same commit gives the same result.
// The app is started by the runner (CI starts it, then sets APP_URL); nothing here reaches the
// network beyond that.
export default defineConfig({
  targets: [
    {
      engine: web(),
      app: { url: process.env.APP_URL ?? 'http://localhost:3100' },
    },
  ],
});
