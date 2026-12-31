/**
 * R29 dependency audit gate.
 *
 * The gate is only worth its name if it fails in the cases that matter: a production
 * advisory nobody approved, an exception that has run out of time, an exception that cannot
 * say why, and a check that never ran. Each case below feeds the gate a fixed input, so the
 * verdict is the gate's own, not the network's.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'infra', 'scripts', 'dependency-audit.mjs');

function advisory(overrides = {}) {
  return {
    id: 1001,
    module_name: 'left-pad',
    title: 'a made-up advisory for the test',
    severity: 'high',
    vulnerable_versions: '<2.0.0',
    findings: [{ version: '1.0.0', dev: false }],
    ...overrides,
  };
}

function auditOf(...advisories) {
  const map = {};
  for (const entry of advisories) map[String(entry.id)] = entry;
  return {
    advisories: map,
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: advisories.length, critical: 0 } },
  };
}

function gate({ audit, allowlist = { exceptions: [] }, exitCode = 0, today = '2026-12-31', writeAudit = true }) {
  const dir = mkdtempSync(join(tmpdir(), 'regency-audit-'));
  const auditPath = join(dir, 'audit.json');
  const allowlistPath = join(dir, 'allowlist.json');
  if (writeAudit) writeFileSync(auditPath, typeof audit === 'string' ? audit : JSON.stringify(audit));
  writeFileSync(allowlistPath, JSON.stringify(allowlist));
  const result = spawnSync(
    process.execPath,
    [script, '--audit', auditPath, '--allowlist', allowlistPath, '--exit-code', String(exitCode), '--today', today],
    { encoding: 'utf8' },
  );
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

test('a clean tree passes', () => {
  const result = gate({ audit: auditOf() });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no high or critical advisory in production dependencies/);
});

test('a production high advisory blocks the build', () => {
  const result = gate({ audit: auditOf(advisory()) });
  assert.equal(result.status, 1, 'the gate must fail, not pass, on a production advisory');
  assert.match(result.stderr, /blocking: high left-pad/);
});

test('a critical advisory in a dev-only dependency is reported, not blocking', () => {
  const result = gate({ audit: auditOf(advisory({ severity: 'critical', findings: [{ version: '1.0.0', dev: true }] })) });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /dev-only, not shipped: critical left-pad/);
});

test('an approved exception lets its advisory through until the expiry', () => {
  const result = gate({
    audit: auditOf(advisory()),
    allowlist: { exceptions: [{ id: 1001, module: 'left-pad', reason: 'no patched release yet', expires: '2027-01-31' }] },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /allowed until 2027-01-31: high left-pad/);
});

test('an expired exception fails instead of passing', () => {
  const result = gate({
    audit: auditOf(advisory()),
    allowlist: { exceptions: [{ id: 1001, module: 'left-pad', reason: 'no patched release yet', expires: '2026-12-30' }] },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /expired on 2026-12-30/);
});

test('an exception that cannot say why is refused', () => {
  const result = gate({
    audit: auditOf(advisory()),
    allowlist: { exceptions: [{ id: 1001, module: 'left-pad', expires: '2027-01-31' }] },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /must carry id, module, reason and expires/);
});

test('an exception with an expiry that is not a date is refused', () => {
  const result = gate({
    audit: auditOf(advisory()),
    allowlist: { exceptions: [{ id: 1001, module: 'left-pad', reason: 'known and accepted', expires: 'soon' }] },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not a real YYYY-MM-DD date/);
});

test('an audit that returned an error instead of a result fails the gate', () => {
  const result = gate({ audit: { error: { code: 'ERR_PNPM_AUDIT' }, advisories: {} }, exitCode: 1 });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /reported an error instead of a result/);
});

test('a result with no metadata fails the gate', () => {
  const result = gate({ audit: { advisories: {} } });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /no metadata\.vulnerabilities/);
});

test('a summary that claims more than the result lists fails the gate', () => {
  const result = gate({ audit: { advisories: {}, metadata: { vulnerabilities: { high: 3, critical: 2 } } } });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /contradicts itself/);
});

test('an advisory that cannot show where it lands is treated as production', () => {
  const result = gate({ audit: auditOf(advisory({ severity: 'critical', findings: [] })) });
  assert.equal(result.status, 1, 'no finding is not evidence of a dev-only advisory');
  assert.match(result.stderr, /blocking: critical left-pad/);
});

test('an expiry that is not a real date fails the gate', () => {
  const result = gate({
    audit: auditOf(advisory()),
    allowlist: { exceptions: [{ id: 1001, module: 'left-pad', reason: 'known and accepted', expires: '2027-13-40' }] },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not a real YYYY-MM-DD date/);
});

test('an exception longer than the cap fails the gate', () => {
  const result = gate({
    audit: auditOf(advisory()),
    allowlist: { exceptions: [{ id: 1001, module: 'left-pad', reason: 'known and accepted', expires: '9999-12-31' }] },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /past the 120-day cap/);
});

test('an exception whose reason is blank fails the gate', () => {
  const result = gate({
    audit: auditOf(advisory()),
    allowlist: { exceptions: [{ id: 1001, module: 'left-pad', reason: '   ', expires: '2027-01-31' }] },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /needs a written reason/);
});

test('a check that could not run fails the gate', () => {
  const result = gate({ audit: auditOf(), exitCode: 2 });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /the audit itself failed \(exit 2\)/);
});

test('a missing audit result fails the gate', () => {
  const result = gate({ audit: '', writeAudit: false });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /cannot read the audit result/);
});

test('an unreadable audit result fails the gate', () => {
  const result = gate({ audit: 'not json' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /cannot read the audit result/);
});
