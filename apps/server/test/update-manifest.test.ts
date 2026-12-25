import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { loadConfig } from '../src/lib/config.js';

/**
 * The update endpoint, end to end on the half that can be proven here.
 *
 * What matters is not that it serves a file: it is that the bytes it serves are the bytes that
 * were signed, so an agent checking the signature is checking the manifest it actually received.
 * A server that parsed and re-serialised the JSON would pass a naive test and fail this one.
 */
const directory = await mkdtemp(join(tmpdir(), 'regency-updates-'));

const { publicKey, privateKey } = generateKeyPairSync('ed25519');

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'update-manifest-secret-0000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  UPDATES_DIR: directory,
  LOG_LEVEL: 'silent',
});

const database = createDb(config.DATABASE_URL);
const app = await buildApp(config, { checkDatabase: () => database.ping(), database: database.db });

const manifest = JSON.stringify({
  version: '9.9.9',
  channel: 'beta',
  url: 'https://example.test/agent.exe',
  sha256: 'a'.repeat(64),
  size: 1234,
  published_at: '2026-12-25T00:00:00.000Z',
});

beforeAll(async () => {
  await writeFile(join(directory, 'manifest.json'), manifest);
  await writeFile(
    join(directory, 'manifest.json.sig'),
    sign(null, Buffer.from(manifest, 'utf8'), privateKey).toString('base64') + '\n',
  );
});

afterAll(async () => {
  await app.close();
  await database.close();
  await rm(directory, { recursive: true, force: true });
});

describe('the agent update manifest', () => {
  it('serves the exact bytes that were signed, with a signature that verifies', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/agent/update' });
    expect(response.statusCode, response.body).toBe(200);

    const body = response.json() as { manifest: string; signature: string };
    expect(body.manifest).toBe(manifest);
    expect(
      verify(
        null,
        Buffer.from(body.manifest, 'utf8'),
        publicKey,
        Buffer.from(body.signature, 'base64'),
      ),
    ).toBe(true);
  });

  it('says there is no release instead of failing when nothing is published', async () => {
    await rm(join(directory, 'manifest.json'));
    const response = await app.inject({ method: 'GET', url: '/api/agent/update' });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'E_NO_RELEASE' });
  });
});