/**
 * R31 release integrity.
 *
 * The page tells a person to compare a SHA-256 with the installer they downloaded. These cases
 * hold the check to that promise: the real file matches, a different file is refused by name,
 * a tampered file is refused by digest, and an artifact that cannot be read is never a pass.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', '..', 'infra', 'scripts', 'verify-release.mjs');
const VERSION = '1.2.3';
const NAME = `RegencyAgent-${VERSION}-setup.exe`;
const BODY = 'a stand-in installer';

function workdir({ version = VERSION, sha256, fileName = NAME, contents = BODY, writeAsset = true, writeRelease = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'regency-release-'));
  const digest = sha256 ?? createHash('sha256').update(contents).digest('hex');
  const releasePath = join(dir, 'agent-release.json');
  if (writeRelease) writeFileSync(releasePath, JSON.stringify({ version, sha256: digest }));
  const assetPath = join(dir, fileName);
  if (writeAsset) writeFileSync(assetPath, contents);
  return { dir, releasePath, assetPath };
}

function verify(args) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

test('a matching artifact passes and prints the published digest', () => {
  const { releasePath, assetPath } = workdir();
  const result = verify(['--release', releasePath, '--asset', assetPath]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /matches [a-f0-9]{64}/);
});

test('static checks alone pass without an artifact, and say so', () => {
  const { releasePath } = workdir();
  const result = verify(['--release', releasePath]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no --asset given, so no file was hashed/);
});

test('a tampered artifact is refused, with both digests shown', () => {
  const { releasePath, assetPath } = workdir();
  writeFileSync(assetPath, 'tampered installer');
  const result = verify(['--release', releasePath, '--asset', assetPath]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /the published checksum does not match the artifact/);
  assert.match(result.stderr, /page says [a-f0-9]{64}/);
  assert.match(result.stderr, /file is {3}[a-f0-9]{64}/);
});

test('an artifact published under another name is refused', () => {
  const { releasePath, assetPath } = workdir({ fileName: 'RegencyAgent-1.2.3-setup (1).exe' });
  const result = verify(['--release', releasePath, '--asset', assetPath]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /but the page links RegencyAgent-1\.2\.3-setup\.exe/);
});

test('a checksum that is not a digest is refused before any hashing', () => {
  const { releasePath, assetPath } = workdir({ sha256: 'TODO' });
  const result = verify(['--release', releasePath, '--asset', assetPath]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /sha256 is not a 64-character lowercase hex digest/);
});

test('a version that is not a version is refused', () => {
  const { releasePath } = workdir({ version: 'latest' });
  const result = verify(['--release', releasePath]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /version is not a version/);
});

test('an --asset given without a value fails instead of becoming a static pass', () => {
  const { releasePath } = workdir();
  const result = verify(['--release', releasePath, '--asset']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--asset needs a value/);
});

test('an --asset=path form fails instead of becoming a static pass', () => {
  const { releasePath, assetPath } = workdir();
  writeFileSync(assetPath, 'tampered installer');
  const result = verify(['--release', releasePath, `--asset=${assetPath}`]);
  assert.equal(result.status, 2, 'a wrong digest must never pass because the flag was spelled differently');
  assert.match(result.stderr, /as two arguments/);
});

test('an unknown option fails instead of being ignored', () => {
  const { releasePath } = workdir();
  const result = verify(['--release', releasePath, '--verify', 'yes']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown option --verify/);
});

test('an artifact that cannot be read fails as unverified, not as passing', () => {
  const { releasePath, assetPath } = workdir({ writeAsset: false });
  const result = verify(['--release', releasePath, '--asset', assetPath]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /cannot read the asset/);
});

test('a release file that cannot be read fails as unverified', () => {
  const { releasePath } = workdir({ writeRelease: false });
  const result = verify(['--release', releasePath]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /cannot read the release file/);
});
