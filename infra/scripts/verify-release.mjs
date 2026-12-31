#!/usr/bin/env node
/**
 * Release integrity (R31).
 *
 * The download page tells a person to compare a SHA-256 with the installer they just received.
 * That promise only holds if the digest in `apps/web/agent-release.json` belongs to the artifact
 * that was actually published, under the name the page links to.
 *
 * Static mode (always): the version is a version, the digest is a 64-character hex string, and
 * the file name the page builds is the one the release publishes.
 * Asset mode (--asset): hash the real file and compare it with the published digest.
 *
 * A file that cannot be read is a failure to verify, never a pass. The process exits through
 * process.exitCode rather than process.exit(), so a piped reason is flushed instead of lost.
 */
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';

const KNOWN = new Set(['release', 'asset']);

// Strict on purpose: `--asset` with no value, or `--asset=path`, must fail instead of quietly
// turning into a static-only pass. A check that was asked for and not run is not a pass.
function parseArgs(argv) {
  const args = new Map();
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      console.error(`verify-release: unexpected argument ${token}`);
      return null;
    }
    const name = token.slice(2);
    if (name.includes('=')) {
      console.error(`verify-release: write --${name.split('=')[0]} <value> as two arguments, not ${token}`);
      return null;
    }
    if (!KNOWN.has(name)) {
      console.error(`verify-release: unknown option ${token}`);
      return null;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      console.error(`verify-release: ${token} needs a value`);
      return null;
    }
    args.set(name, value);
    i += 1;
  }
  return args;
}

async function hashFile(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function main(args) {
  const releasePath = args.get('release');
  const assetPath = args.get('asset');
  if (!releasePath) {
    console.error('verify-release: --release <path to agent-release.json> is required');
    return 2;
  }

  let release;
  try {
    release = JSON.parse(readFileSync(releasePath, 'utf8'));
  } catch (error) {
    console.error(`verify-release: cannot read the release file at ${releasePath}: ${error.message}`);
    return 2;
  }

  let refused = false;
  if (typeof release.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(release.version)) {
    console.error(`verify-release: version is not a version: ${JSON.stringify(release.version)}`);
    refused = true;
  }
  if (typeof release.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(release.sha256)) {
    console.error(`verify-release: sha256 is not a 64-character lowercase hex digest: ${JSON.stringify(release.sha256)}`);
    refused = true;
  }
  if (refused) return 1;

  const expectedName = `RegencyAgent-${release.version}-setup.exe`;
  console.log(`verify-release: publishing ${expectedName} from tag agent-v${release.version}`);

  if (!assetPath) {
    console.log('verify-release: static checks passed; no --asset given, so no file was hashed');
    return 0;
  }

  const fileName = assetPath.split(/[\\/]/).pop() ?? '';
  if (fileName !== expectedName) {
    console.error(`verify-release: the asset is named ${fileName}, but the page links ${expectedName}`);
    return 1;
  }

  let digest;
  try {
    digest = await hashFile(assetPath);
  } catch (error) {
    console.error(`verify-release: cannot read the asset at ${assetPath}: ${error.message}`);
    return 2;
  }

  if (digest !== release.sha256) {
    console.error('verify-release: the published checksum does not match the artifact');
    console.error(`verify-release:   page says ${release.sha256}`);
    console.error(`verify-release:   file is   ${digest}`);
    console.error('verify-release: delete the artifact and rebuild the release; do not publish it');
    return 1;
  }

  console.log(`verify-release: ${fileName} matches ${release.sha256}`);
  return 0;
}

const parsed = parseArgs(process.argv);
process.exitCode = parsed === null ? 2 : await main(parsed);
