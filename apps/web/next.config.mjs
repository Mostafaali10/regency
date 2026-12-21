/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The protocol package is built to dist before the web app builds; transpiling it keeps
  // the app's own type imports working in dev without a second build step.
  transpilePackages: ['@regency/protocol'],
};

export default nextConfig;
