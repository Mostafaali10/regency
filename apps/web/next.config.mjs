import path from 'node:path';
import { env } from 'node:process';

/** @type {import('next').NextConfig} */
const nextConfig = {
  // The container runs the standalone server rather than `next start` over the repository: the
  // build emits exactly the files the app needs, and tracing from the monorepo root is what brings
  // the workspace package it imports into that output.
  output: 'standalone',
  outputFileTracingRoot: path.resolve(import.meta.dirname, '../../'),
  reactStrictMode: true,
  // Next records these headers in its routes manifest at build time.
  async headers() {
    const sha = env.REGENCY_BUILD_SHA ?? '';
    return [{
      source: '/',
      headers: [{ key: 'X-Regency-Revision', value: /^[0-9a-f]{40}$/.test(sha) ? sha : 'unknown' }],
    }];
  },
  // The protocol package is built to dist before the web app builds; transpiling it keeps
  // the app's own type imports working in dev without a second build step.
  transpilePackages: ['@regency/protocol'],
  // /api is proxied by app/api/[...path]/route.ts, not by a rewrite. A rewrite's destination is
  // baked into routes-manifest.json when the image is built, so the container shipped with
  // http://localhost:3001 in it and every proxied call failed. A route handler reads the
  // environment at request time.
  // The dev server is reached through the tunnel while testing the connector, so that origin has
  // to be allowed; production serves one host and needs none of this.
  allowedDevOrigins: ['regencyx.me'],
};

export default nextConfig;
