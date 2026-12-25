import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import test from 'node:test';

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');

test('E01 frozen installs review the two unused database adapters without relaxing build checks', () => {
  const workspace = readFileSync('pnpm-workspace.yaml', 'utf8');
  assert.match(workspace, /^ {2}'@prisma\/client': false$/m);
  assert.match(workspace, /^ {2}better-sqlite3: false$/m);
  assert.match(workspace, /^ {2}esbuild: true$/m);
  assert.doesNotMatch(workspace, /^strictDepBuilds: false/m);
  assert.match(workflow, /run: pnpm install --frozen-lockfile$/m);
});

test('E04 a skipped job or step fails the release gate even when the other jobs pass', () => {
  const jobs = ['node', 'dotnet', 'infra'];
  const needs = {};
  for (const job of jobs) {
    const body = workflow.split(`\n  ${job}:\n`)[1].split(/\n {2}\w+:/)[0];
    const ids = [...body.matchAll(/^ {8}id: (\w+)$/gm)].map(match => match[1]);
    assert.equal(ids.length, body.match(/^ {6}- /gm).length, job);
    assert.ok(body.includes('toJSON(steps.*.outcome)'));
    needs[job] = { result: 'success', outputs: { outcomes: JSON.stringify(ids.map(() => 'success')) } };
  }
  assert.match(workflow, /needs: \[node, dotnet, infra\]\s+if: always\(\)/);
  assert.ok(workflow.includes('toJSON(needs)'));
  const check = () => spawnSync('node', ['infra/scripts/check-ci.mjs'], {
    env: { ...process.env, CI_NEEDS: JSON.stringify(needs) }, encoding: 'utf8',
  });
  const green = check();
  assert.equal(green.status, 0, green.stderr);
  for (const job of jobs) {
    const original = needs[job];
    for (const result of ['skipped', 'failure', 'cancelled']) {
      needs[job] = { ...original, result };
      assert.equal(check().status, 1);
    }
    needs[job] = { result: 'success', outputs: { outcomes: '["success","skipped"]' } };
    assert.equal(check().status, 1);
    delete needs[job];
    assert.equal(check().status, 1);
    needs[job] = original;
  }
});
