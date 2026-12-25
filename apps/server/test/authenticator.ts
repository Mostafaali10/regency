import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import type { Database } from '../src/db/client.js';
import { passkeys } from '../src/db/schema.js';

const hash = (data: Buffer | string) => createHash('sha256').update(data).digest();
const hex = (value: string) => Buffer.from(value, 'hex');

// A software authenticator for localhost. Real WebAuthn verification runs on the server.
export function authenticator() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const cose = Buffer.concat([
    hex('a5010203262001215820'), Buffer.from(x!, 'base64url'), hex('225820'), Buffer.from(y!, 'base64url'),
  ]);
  const raw = randomBytes(32);
  const id = raw.toString('base64url');
  const base = { id, rawId: id, type: 'public-key' };
  const client = (challenge: string, type: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin: 'http://localhost:3000' }));

  function registration(challenge: string) {
    // None attestation, user present and verified, with attested credential data.
    const data = Buffer.concat([hash('localhost'), hex('4500000000'), Buffer.alloc(16), hex('0020'), raw, cose]);
    const attestation = Buffer.concat([
      hex('a363666d74646e6f6e656761747453746d74a068617574684461746158'), Buffer.of(data.length), data,
    ]);
    return { ...base, response: {
      clientDataJSON: client(challenge, 'webauthn.create').toString('base64url'),
      attestationObject: attestation.toString('base64url'), transports: ['internal'],
    } };
  }

  function assertion(challenge: string) {
    const data = Buffer.concat([hash('localhost'), hex('0500000000')]);
    const json = client(challenge, 'webauthn.get');
    return { ...base, response: {
      clientDataJSON: json.toString('base64url'), authenticatorData: data.toString('base64url'),
      signature: sign('sha256', Buffer.concat([data, hash(json)]), privateKey).toString('base64url'),
    } };
  }

  async function enrol(db: Database, accountId: string) {
    const [row] = await db.insert(passkeys).values({
      accountId, credentialId: id, publicKey: cose.toString('base64url'),
    }).returning();
    return row!.id;
  }

  async function confirm(app: FastifyInstance, cookie: string, action: string, resourceId?: string, scopes?: string[], name?: string) {
    const options = await app.inject({ method: 'POST', url: '/api/step-up/options', headers: { cookie },
      payload: { action, resourceId, scopes, name } });
    expect(options.statusCode, options.body).toBe(200);
    const { challenge } = options.json();
    const verified = await app.inject({ method: 'POST', url: '/api/step-up/verify', headers: { cookie },
      payload: { action, challenge, response: assertion(challenge) } });
    expect(verified.statusCode, verified.body).toBe(200);
    return verified.json().proof as string;
  }
  return { enrol, confirm, registration, assertion };
}
