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

test('the skip check requires both secrets and names the missing one', () => {
  const check = job.steps[0];
  for (const name of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']) {
    assert.equal(check.env[name], `\${{ secrets.${name} }}`);
    assert.match(check.run, new RegExp(`-n "\\$${name}"`));
  }
  assert.match(check.run, /::notice::\$missing/);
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
  assert.deepEqual(holders.map((s) => s.id ?? s.run), ['creds', 'npx wrangler deploy']);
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

test('Pages deploy is unchanged', () => {
  assert.equal(ci.jobs.deploy.needs, 'test');
  assert.ok(ci.jobs.deploy.steps.some((s) => s.uses?.startsWith('actions/deploy-pages@')));
});

test('dependabot keeps wrangler out of the grouped PR', () => {
  const npm = dependabot.updates.find((u) => u['package-ecosystem'] === 'npm');
  assert.deepEqual(npm.groups.dependencies['exclude-patterns'], ['wrangler']);
});
