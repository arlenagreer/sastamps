import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';

const ci = yaml.load(readFileSync('.github/workflows/ci.yml', 'utf8'));
const dependabot = yaml.load(readFileSync('.github/dependabot.yml', 'utf8'));
const job = ci.jobs['deploy-cloudflare'];

test('deploy-cloudflare runs after test, on a push to main only', () => {
  assert.equal(job.needs, 'test');
  assert.equal(job.if, "github.ref == 'refs/heads/main' && github.event_name == 'push'");
});

// Cloudflare is the only host, so a skipped deploy would leave main green while
// the live site silently stopped updating.
test('a missing secret fails the deploy, whichever one it is; both present passes', () => {
  const run = (env) => spawnSync('bash', ['-e', '-c', job.steps[0].run], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  const token = { CLOUDFLARE_API_TOKEN: 'x' };
  const account = { CLOUDFLARE_ACCOUNT_ID: 'y' };
  assert.equal(run({ ...token, ...account }).status, 0);
  for (const [env, named] of [[account, 'CLOUDFLARE_API_TOKEN'], [token, 'CLOUDFLARE_ACCOUNT_ID'], [{}, 'CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID']]) {
    const result = run(env);
    assert.equal(result.status, 1);
    assert.ok(result.stdout.includes(`::error::${named} not set`), result.stdout);
  }
  assert.ok(job.steps.every((s) => !s.if && !s['continue-on-error']), 'no deploy step may be skipped or ignored');
});

test('the skip check requires both secrets and names the missing one', () => {
  const check = job.steps[0];
  for (const name of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']) {
    assert.equal(check.env[name], `\${{ secrets.${name} }}`);
    assert.match(check.run, new RegExp(`-n "\\$${name}"`));
  }
});

test('no secret reaches the job-level env or the install step', () => {
  assert.equal(job.env, undefined);
  assert.doesNotMatch(JSON.stringify(job.env ?? {}), /secrets\./);
  const install = job.steps.find((s) => s.run === 'npm ci');
  assert.doesNotMatch(JSON.stringify(install.env), /secrets\./);
  assert.equal(install.env.PUPPETEER_SKIP_DOWNLOAD, 'true');
});

test('only the wrangler deploy step receives the secrets', () => {
  const deploy = job.steps.find((s) => s.run === 'npx wrangler deploy');
  assert.equal(deploy.env.CLOUDFLARE_API_TOKEN, '${{ secrets.CLOUDFLARE_API_TOKEN }}');
  assert.equal(deploy.env.CLOUDFLARE_ACCOUNT_ID, '${{ secrets.CLOUDFLARE_ACCOUNT_ID }}');
  const holders = job.steps.filter((s) => JSON.stringify(s.env ?? {}).includes('secrets.'));
  assert.deepEqual(holders.map((s) => s.name), ['Check for Cloudflare credentials', 'Deploy to Cloudflare']);
});

test('wrangler is pinned to an exact version', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.match(pkg.devDependencies.wrangler, /^\d+\.\d+\.\d+$/);
});

test('the test job uploads _site as the plain "site" artifact', () => {
  const up = ci.jobs.test.steps.find((s) => s.with?.name === 'site');
  assert.match(up.uses, /^actions\/upload-artifact@/);
  assert.equal(up.with.path, '_site');
});

test('nothing publishes to GitHub Pages any more', () => {
  assert.deepEqual(Object.keys(ci.jobs), ['test', 'deploy-cloudflare']);
  assert.doesNotMatch(readFileSync('.github/workflows/ci.yml', 'utf8'), /pages-artifact|deploy-pages|configure-pages|pages: write/);
});

test('dependabot keeps wrangler out of the grouped PR', () => {
  const npm = dependabot.updates.find((u) => u['package-ecosystem'] === 'npm');
  assert.deepEqual(npm.groups.dependencies['exclude-patterns'], ['wrangler']);
});
