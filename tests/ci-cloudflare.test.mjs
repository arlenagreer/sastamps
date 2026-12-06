import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';

const ci = yaml.load(readFileSync('.github/workflows/ci.yml', 'utf8'));
const dependabot = yaml.load(readFileSync('.github/dependabot.yml', 'utf8'));
const job = ci.jobs['deploy-cloudflare'];

test('deploy-cloudflare runs after test, on the same condition as Pages', () => {
  assert.equal(job.needs, 'test');
  assert.equal(job.if, ci.jobs.deploy.if);
});

test('deploy-cloudflare skips cleanly when the token is missing', () => {
  const [check, ...rest] = job.steps;
  assert.match(check.run, /::notice::/);
  assert.match(check.run, /\$CLOUDFLARE_API_TOKEN/);
  for (const step of rest) {
    assert.match(step.if, /steps\.creds\.outputs\.configured == 'true'/, step.name);
  }
});

test('deploy-cloudflare deploys the pinned wrangler with secrets from the repo', () => {
  assert.equal(job.env.CLOUDFLARE_API_TOKEN, '${{ secrets.CLOUDFLARE_API_TOKEN }}');
  assert.equal(job.env.CLOUDFLARE_ACCOUNT_ID, '${{ secrets.CLOUDFLARE_ACCOUNT_ID }}');
  const install = job.steps.find((s) => s.run === 'npm ci');
  assert.equal(install.env.PUPPETEER_SKIP_DOWNLOAD, 'true');
  assert.ok(job.steps.some((s) => s.run === 'npx wrangler deploy'));
});

test('the test job uploads _site as the plain "site" artifact', () => {
  const up = ci.jobs.test.steps.find((s) => s.with?.name === 'site');
  assert.match(up.uses, /^actions\/upload-artifact@/);
  assert.equal(up.with.path, '_site');
});

test('Pages deploy is unchanged', () => {
  assert.equal(ci.jobs.deploy.needs, 'test');
  assert.ok(ci.jobs.deploy.steps.some((s) => s.uses?.startsWith('actions/deploy-pages@')));
});

test('dependabot keeps wrangler out of the grouped PR', () => {
  const npm = dependabot.updates.find((u) => u['package-ecosystem'] === 'npm');
  assert.deepEqual(npm.groups.dependencies['exclude-patterns'], ['wrangler']);
});
