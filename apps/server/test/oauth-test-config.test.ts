import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('uses the shared provider secret in every OAuth token exchange suite', () => {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const issuers = readdirSync(root, { recursive: true }).filter(file => {
    if (!file.endsWith('.test.ts')) return false;
    const source = readFileSync(join(root, file), 'utf8');
    return source.includes('/oauth2/token') && /\bgrant_type\s*:/.test(source);
  });
  expect(issuers).toContain('oauth-round-trip.test.ts');
  expect(issuers).toContain('mcp-client-compatibility.test.ts');
  for (const file of issuers) {
    const source = readFileSync(join(root, file), 'utf8');
    expect(source.match(/SESSION_SECRET\s*:[^\n,]*/g), file).toEqual(['SESSION_SECRET: oauthTestSecret']);
    expect(source, file).toContain("import { oauthTestSecret } from './oauth-test-config.js'");
  }
});
