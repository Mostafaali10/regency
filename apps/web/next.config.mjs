/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The protocol package is built to dist before the web app builds; transpiling it keeps
  // the app's own type imports working in dev without a second build step.
  transpilePackages: ['@regency/protocol'],
  // /api is proxied by app/api/[...path]/route.ts, not by a rewrite. A rewrite's destination is
  // baked into routes-manifest.json when the image is built, so the container shipped with
  // http://localhost:3001 in it and every proxied call failed. A route handler reads the
  // environment at request time.
  // The dev server is reached through the tunnel while testing the connector, so that origin has
  // to be allowed; production serves one host and needs none of this.
  allowedDevOrigins: ['mcp.wolfx.store'],
};

export default nextConfig;