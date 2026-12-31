#!/usr/bin/env node
/**
 * Dependency audit gate (R29).
 *
 * Policy:
 * - A high or critical advisory that reaches a production dependency blocks the build.
 * - Dev-only advisories are printed and counted, never silently dropped: they run on a
 *   developer machine and in CI, they do not ship to a user.
 * - An exception silences one advisory until its expiry, and only when it carries an id, a
 *   module, a written reason and a YYYY-MM-DD expiry. An exception that cannot say why, or that
 *   has run out of time, fails the gate instead of passing it.
 * - A check that could not run is a failure, never a pass.
 *
 * The process exits through process.exitCode rather than process.exit(), so a piped reason is
 * flushed instead of lost.
 */
import { readFileSync } from 'node:fs';

function parseArgs(argv) {
  const args = new Map();
  for (let i = 2; i < argv.length; i += 2) args.set(argv[i].replace(/^--/, ''), argv[i + 1]);
  return args;
}

function main(args) {
  const auditPath = args.get('audit');
  const allowlistPath = args.get('allowlist');
  const rawExitCode = args.get('exit-code') ?? '0';
  const today = args.get('today') ?? new Date().toISOString().slice(0, 10);

  if (!auditPath) {
    console.error('dependency-audit: --audit <path> is required');
    return 2;
  }
  if (!allowlistPath) {
    console.error('dependency-audit: --allowlist <path> is required');
    return 2;
  }

  const exitCode = Number(rawExitCode);
  if (!Number.isInteger(exitCode)) {
    console.error(`dependency-audit: --exit-code is not a number: ${rawExitCode}`);
    return 2;
  }
  // pnpm audit exits 1 when it found something; anything else means it did not finish.
  if (exitCode !== 0 && exitCode !== 1) {
    console.error(`dependency-audit: the audit itself failed (exit ${exitCode}), so the gate cannot judge what it never read`);
    return 2;
  }

  let audit;
  try {
    audit = JSON.parse(readFileSync(auditPath, 'utf8'));
  } catch (error) {
    console.error(`dependency-audit: cannot read the audit result at ${auditPath}: ${error.message}`);
    return 2;
  }

  let allowlist;
  try {
    allowlist = JSON.parse(readFileSync(allowlistPath, 'utf8'));
  } catch (error) {
    console.error(`dependency-audit: cannot read the allowlist at ${allowlistPath}: ${error.message}`);
    return 2;
  }

  const exceptions = Array.isArray(allowlist?.exceptions) ? allowlist.exceptions : null;
  if (!exceptions) {
    console.error('dependency-audit: the allowlist has no exceptions array');
    return 2;
  }

  const problems = [];
  for (const entry of exceptions) {
    const label = entry?.id ?? JSON.stringify(entry);
    if (!entry || entry.id === undefined || !entry.module || !entry.reason || !entry.expires) {
      problems.push(`exception ${label} must carry id, module, reason and expires`);
      continue;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(entry.expires))) {
      problems.push(`exception ${label} has an expiry that is not a YYYY-MM-DD date: ${entry.expires}`);
    } else if (String(entry.expires) < today) {
      problems.push(`exception ${label} expired on ${entry.expires} and must be re-decided`);
    }
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(`dependency-audit: ${problem}`);
    return 1;
  }

  const advisories = Object.values(audit.advisories ?? {});
  const blocking = [];
  const devOnly = [];
  const used = new Set();

  for (const advisory of advisories) {
    if (advisory.severity !== 'high' && advisory.severity !== 'critical') continue;
    const findings = Array.isArray(advisory.findings) ? advisory.findings : [];
    const inProduction = findings.some((finding) => !finding.dev);
    const line = `${advisory.severity} ${advisory.module_name} ${advisory.vulnerable_versions} (${advisory.id}): ${advisory.title}`;
    const exception = exceptions.find(
      (entry) => String(entry.id) === String(advisory.id) && entry.module === advisory.module_name,
    );
    if (exception) {
      used.add(String(exception.id));
      console.log(`allowed until ${exception.expires}: ${line}`);
      continue;
    }
    if (inProduction) blocking.push(line);
    else devOnly.push(line);
  }

  for (const entry of exceptions) {
    if (!used.has(String(entry.id))) {
      console.warn(`dependency-audit: exception ${entry.id} (${entry.module}) matches no current advisory; remove it`);
    }
  }

  const counts = audit.metadata?.vulnerabilities ?? {};
  const summary = ['critical', 'high', 'moderate', 'low', 'info']
    .filter((severity) => counts[severity] > 0)
    .map((severity) => `${severity} ${counts[severity]}`)
    .join(', ');

  for (const line of devOnly) console.log(`dev-only, not shipped: ${line}`);

  if (blocking.length > 0) {
    for (const line of blocking) console.error(`dependency-audit: blocking: ${line}`);
    console.error(`dependency-audit: ${blocking.length} high or critical advisory(ies) reach production dependencies`);
    return 1;
  }

  console.log(`dependency-audit: no high or critical advisory in production dependencies${summary ? ` (tree: ${summary})` : ''}`);
  return 0;
}

process.exitCode = main(parseArgs(process.argv));
