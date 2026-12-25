#!/usr/bin/env node
/**
 * Build and sign a release manifest.
 *
 * The private key never touches the server. Run this where the build happens, copy
 * manifest.json and manifest.json.sig to the server's updates directory, and the server can only
 * hand them out.
 *
 *   node scripts/sign-release.mjs \
 *     --version 0.1.1 \
 *     --file ../agent/installer/out/Regency-Agent-Setup.exe \
 *     --url https://mcp.wolfx.store/downloads/Regency-Agent-Setup-0.1.1.exe \
 *     --key ../secrets/release-key.pem \
 *     --out ../updates
 */
import { Buffer } from 'node:buffer';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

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

const version = argument('version');
const file = resolve(argument('file'));
const url = argument('url');
const keyPath = resolve(argument('key'));
const outDir = resolve(argument('out', 'updates'));
const channel = argument('channel', 'beta');

const bytes = await readFile(file);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const { size } = await stat(file);

// The manifest is written with one fixed serialisation, and those exact bytes are what gets
// signed. JSON.stringify over a literal is stable here because the key order is written by hand.
const manifest = {
  version,
  channel,
  url,
  sha256,
  size,
  published_at: new Date().toISOString(),
};

const text = JSON.stringify(manifest);
const privateKey = createPrivateKey(await readFile(keyPath, 'utf8'));
const signature = sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64');

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, 'manifest.json'), text);
await writeFile(join(outDir, 'manifest.json.sig'), signature + '\n');

console.log('signed ' + version + ' -> ' + outDir);
console.log('sha256 ' + sha256);
console.log('bytes  ' + size);
