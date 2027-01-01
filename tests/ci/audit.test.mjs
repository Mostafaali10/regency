import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import test from 'node:test';

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');

test('D26 removes the old boundary and CI verifies the generated agent catalogue', () => {
  const forbidden = ['post-' + 'beta', 'post' + 'Beta', 'phase ' + 'PB'].join('|');
  const found = spawnSync('git', ['grep', '-nE', forbidden], { encoding: 'utf8' });
  assert.equal(found.status, 1, found.stdout + found.stderr);
  assert.match(workflow, /pnpm --filter @regency\/mcp-tools emit-agent-catalogue\s+git diff --exit-code apps\/agent\/src\/Regency\.Agent\.Core\/Tools\/ToolCatalogue\.g\.cs/);
});

test('R26a limits each service log and exercises Docker rotation', () => {
  const compose = readFileSync('docker-compose.yml', 'utf8').replaceAll('\r\n', '\n');
  for (const service of ['caddy', 'web', 'server', 'postgres']) {
    const section = compose.split('\n  ' + service + ':\n')[1].split(/\n {2}\S/)[0];
    assert.match(section, /^ {4}logging: \*log-limits$/m, service);
  }
  assert.match(compose, /driver: json-file\s+options:\s+max-size: "10m"\s+max-file: "3"/);
  assert.ok(workflow.includes('bash infra/scripts/test-log-rotation.sh'));
});

test('CI cancels only superseded pull requests and isolates every main run', () => {
  const policy = workflow.split('concurrency:')[1].split('jobs:')[0];
  assert.ok(policy.includes("cancel-in-progress: ${{ github.event_name == 'pull_request' }}"));
  assert.ok(policy.includes("group: ${{ github.workflow }}-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}"));
});

test('E01 frozen installs review the two unused database adapters without relaxing build checks', () => {
  const workspace = readFileSync('pnpm-workspace.yaml', 'utf8');
  assert.match(workspace, /^ {2}'@prisma\/client': false$/m);
  assert.match(workspace, /^ {2}better-sqlite3: false$/m);
  assert.match(workspace, /^ {2}esbuild: true$/m);
  assert.doesNotMatch(workspace, /^strictDepBuilds: false/m);
  assert.match(workflow, /run: pnpm install --frozen-lockfile$/m);
});

test('E04 a skipped job or step fails the release gate even when the other jobs pass', () => {
  const jobs = ['node', 'dotnet', 'infra', 'e2e'];
  const needs = {};
  for (const job of jobs) {
    const body = workflow.split(`\n  ${job}:\n`)[1].split(/\n {2}\w+:/)[0];
    const ids = [...body.matchAll(/^ {8}id: (\w+)$/gm)].map(match => match[1]);
    assert.equal(ids.length, body.match(/^ {6}- /gm).length, job);
    assert.ok(body.includes('toJSON(steps.*.outcome)'));
    needs[job] = { result: 'success', outputs: { outcomes: JSON.stringify(ids.map(() => 'success')) } };
  }
  assert.match(workflow, /needs: \[node, dotnet, infra, e2e\]\s+if: always\(\)/);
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

test('R00 only a main push passing required can publish images for the tested SHA', () => {
  const images = readFileSync('.github/workflows/images.yml', 'utf8');
  const triggers = images.split('\non:\n')[1].split(/\n\S/)[0].trim();
  assert.equal(triggers, 'workflow_call:', 'Images must not run independently');

  // E04 checks the aggregate itself. Pin its connection to the only publication job.
  const publish = workflow.split('\n  publish-images:\n')[1]?.split(/\n {2}\S/)[0];
  assert.ok(publish, 'CI must call Images');
  assert.match(publish, /^ {4}needs: required$/m);
  assert.ok(publish.split('\n').includes(
    "    if: success() && github.event_name == 'push' && github.ref == 'refs/heads/main'",
  ));
  assert.match(publish, /^ {4}uses: \.\/\.github\/workflows\/images\.yml$/m);
  assert.equal(workflow.match(/images\.yml/g)?.length, 1);
  assert.match(workflow, /^permissions:\n {2}contents: read$/m);
  assert.match(publish, /^ {6}packages: write$/m);
  assert.equal(workflow.match(/packages: write/g)?.length, 1);

  assert.match(images, /actions\/checkout@v4\s+with:\s+ref: \$\{\{ github\.sha \}\}$/m);
  assert.deepEqual([...images.matchAll(/- service: (\w+)/g)].map(m => m[1]), ['web', 'server']);
  assert.match(images, /^ +push: true$/m);

  // A build leg may push its staging tag and nothing else. The commit and latest tags are created
  // once, by the publish job, after every staging image for the commit exists: a leg that publishes
  // :sha by itself leaves a commit with one image and no other, which is what happened to 1faac56e.
  const build = images.split('\n  build:\n')[1].split(/\n {2}\S/)[0];
  const buildTags = [...build.matchAll(/^ +tags: (.+)$/gm)].map(m => m[1]);
  assert.deepEqual(buildTags, ['${{ steps.name.outputs.image }}:staging-${{ github.sha }}']);
  assert.doesNotMatch(build, /\}:latest|\}:sha\b/);

  // The promotion is one job over both services, so neither image can be published alone.
  const promoteJob = images.split('\n  publish:\n')[1]?.split(/\n {2}\S/)[0];
  assert.ok(promoteJob, 'Images must promote from a single job after the build');
  assert.match(promoteJob, /^ {4}needs: build$/m);
  assert.match(promoteJob, /bash infra\/scripts\/promote-images\.sh$/m);

  const promote = readFileSync('infra/scripts/promote-images.sh', 'utf8');
  assert.ok(promote.includes('-t "${IMAGE_PREFIX}${service}:${RELEASE_SHA}"'),
    'The promoted tag must be the tested SHA');
  assert.ok(promote.includes('-t "${IMAGE_PREFIX}${service}:latest"'));
  assert.match(promote, /^\s*exit 1$/m, 'A missing image must fail closed');
  assert.ok(promote.includes('imagetools inspect'),
    'Every staging image must be inspected before anything is promoted');
});

test('R01 web and server use the same required release tag and CI checks the revision', () => {
  const compose = readFileSync('docker-compose.yml', 'utf8').replaceAll('\r\n', '\n');
  const images = readFileSync('.github/workflows/images.yml', 'utf8');
  for (const service of ['web', 'server']) {
    const section = compose.split(`\n  ${service}:\n`)[1].split(/\n {2}\S/)[0];
    const image = section.match(/^ {4}image: (.+)$/m)[1];
    assert.ok(image.startsWith(`ghcr.io/mostafaali10/regency-${service}:` +
      '${REGENCY_RELEASE_SHA:?'), image);
  }
  assert.ok(images.includes('org.opencontainers.image.revision=${{ github.sha }}'));
  assert.match(workflow, /bash infra\/scripts\/test-deploy-pin-sha\.sh$/m);
  assert.match(workflow, /bash infra\/scripts\/test-deploy-pin-sha\.sh --docker$/m);
});

test('R02 runs deployment and runtime migration checks, including the production image', () => {
  assert.ok(workflow.includes('bash infra/scripts/test-deploy-migrations.sh'));
  assert.ok(workflow.includes('bash infra/scripts/test-migration-image.sh'));
  const deploy = readFileSync('infra/deploy.sh', 'utf8');
  assert.ok(deploy.includes('docker compose run --rm --no-deps --pull never -T server node dist/migrate.js'));
  assert.doesNotMatch(deploy, /drizzle-kit|pnpm|db:migrate/);
  const dockerfile = readFileSync('apps/server/Dockerfile', 'utf8');
  assert.ok(dockerfile.includes('COPY apps/server/src/db/migrations ./dist/db/migrations'));
});

test('R03 CI exercises health failures and real recovery through Caddy', () => {
  assert.ok(workflow.includes('bash infra/scripts/test-deploy-health.sh'));
  assert.ok(workflow.includes('bash infra/scripts/test-deploy-recovery.sh'));
});

test('R04 both builds receive the tested commit and check their HTTP revision', () => {
  const images = readFileSync('.github/workflows/images.yml', 'utf8');
  assert.ok(images.includes('build-args: REGENCY_BUILD_SHA=${{ github.sha }}'));
  for (const service of ['server', 'web']) {
    const build = workflow.split('\n').find(line => line.includes(`-t regency-${service}:ci`));
    assert.ok(build?.includes('--build-arg "REGENCY_BUILD_SHA=$GITHUB_SHA"'));
    assert.ok(workflow.includes(`bash infra/scripts/test-build-info.sh ${service}`));
  }
});

test('R04 the landing page exposes only a valid commit or unknown', () => {
  const valid = 'a'.repeat(40);
  for (const input of [valid, '', 'short', 'private-config-value', 'z'.repeat(40), 'b'.repeat(40) + '\n']) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e',
      "import config from './apps/web/next.config.mjs'; console.log(JSON.stringify(await config.headers()))",
    ], { env: { ...process.env, REGENCY_BUILD_SHA: input }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const page = JSON.parse(result.stdout).find(rule => rule.source === '/');
    assert.deepEqual(page.headers, [{ key: 'X-Regency-Revision', value: input === valid ? valid : 'unknown' }]);
  }
});
