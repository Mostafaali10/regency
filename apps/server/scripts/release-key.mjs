#!/usr/bin/env node
/**
 * Generate the Ed25519 keypair that signs releases, once.
 *
 * The public key is printed as base64: it belongs in the agent's source, because a build that
 * cannot check a signature cannot refuse a forged update. The private key stays on the machine
 * that builds releases and must never be committed or copied to the server.
 *
 *   node scripts/release-key.mjs --out ../secrets/release-key.pem
 */
import { Buffer } from 'node:buffer';
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

function argument(name, fallback) {
  const index = process.argv.indexOf('--' + name);
  if (index === -1) {
    if (fallback === undefined) {
      throw new Error('missing --' + name);
    }
    return fallback;
  }
  return process.argv[index + 1];
}

const out = resolve(argument('out', 'secrets/release-key.pem'));

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const publicRaw = publicKey.export({ type: 'spki', format: 'der' });
// The raw 32-byte key is the last 32 bytes of the DER SPKI, which is what the agent compares.
const publicB64 = Buffer.from(publicRaw.subarray(publicRaw.length - 32)).toString('base64');

await mkdir(dirname(out), { recursive: true });
await writeFile(out, privatePem, { mode: 0o600 });

console.log('private key written to ' + out);
console.log('public key (base64, put this in the agent): ' + publicB64);
