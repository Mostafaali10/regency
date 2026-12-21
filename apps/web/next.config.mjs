import process from 'node:process';

/** @type {import('next').NextConfig} */
const serverUrl = process.env.SERVER_INTERNAL_URL ?? 'http://localhost:3001';

const nextConfig = {
  reactStrictMode: true,
  // The protocol package is built to dist before the web app builds; transpiling it keeps
  // the app's own type imports working in dev without a second build step.
  transpilePackages: ['@regency/protocol'],
  async rewrites() {
    // The browser talks to this origin only. Everything under /api is the Fastify server, so
    // the session cookie stays same-origin and the API never needs CORS in the browser.
    // app/api/health keeps its own route handler, which wins over this rewrite.
    return [{ source: '/api/:path*', destination: `${serverUrl}/api/:path*` }];
  },
};

export default nextConfig;
