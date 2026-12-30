/**
 * wrangler.jsonc: the settings the Cloudflare free-plan design depends on.
 * html_handling "none" + an empty run_worker_first: requests that match a file
 * exactly are served without the Worker; `/` and extensionless paths run it
 * (see docs/cloudflare/limits.md).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Strip // and /* */ comments outside strings, then parse.
function parseJsonc(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i];
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

const config = parseJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
const { assets, vars } = config;

test('assets serve _site/ exactly as Pages did (no html_handling, site 404 page)', () => {
  assert.equal(config.name, 'sastamps-site');
  assert.equal(config.main, 'worker/src/index.js');
  assert.equal(assets.directory, '_site');
  assert.equal(assets.binding, 'ASSETS');
  assert.equal(assets.html_handling, 'none');
  assert.equal(assets.not_found_handling, '404-page');
});

// Since compatibility date 2025-04-01, with not_found_handling set, a browser
// navigation (Sec-Fetch-Mode: navigate) to a path with no exact file gets the
// 404 page WITHOUT running the Worker, so `/` and `/meetings` 404 in a browser
// while curl gets 200. Found on the first workers.dev deploy (2026-12-05).
test('browser navigations still reach the Worker (assets_navigation_has_no_effect)', () => {
  assert.ok(
    (config.compatibility_flags ?? []).includes('assets_navigation_has_no_effect'),
    'compatibility_flags must include assets_navigation_has_no_effect'
  );
});

const runFirst = assets.run_worker_first;

test('run_worker_first is never true', () => {
  assert.notEqual(runFirst, true);
  // wrangler rejects an empty array, so "no routes" means the key is absent.
  assert.ok(runFirst === undefined || Array.isArray(runFirst));
});

test('run_worker_first lists no route unless announcements and home injection are both on', () => {
  const both = vars.ANNOUNCEMENTS_ENABLED === 'true' && vars.HOME_INJECTION === 'true';
  const routes = runFirst ?? [];
  if (!both) {
    assert.deepEqual(routes, []);
  } else {
    for (const route of routes) {
      assert.ok(['/', '/index.html'].includes(route), `unexpected run_worker_first route ${route}`);
    }
  }
});

test('feature flags are what has gone live', () => {
  // On since release 2's go-live (docs/cloudflare/announcements-go-live.md).
  assert.equal(vars.ANNOUNCEMENTS_ENABLED, 'true');
  // On since release 3's cutover (plan Task 17): the pages post to /api/*.
  assert.equal(vars.FORMS_ENABLED, 'true');
  assert.equal(vars.HOME_INJECTION, 'false');
  assert.equal(vars.SITE_ORIGIN, 'https://www.sastamps.org');
});

// The homepage asks for announcements only when its own flag says so (a request
// to the switched-off endpoint would log a 404 in every visitor's console).
// Go-live and rollback change both, in one PR.
test('the homepage flag and ANNOUNCEMENTS_ENABLED agree', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const [, flag] = html.match(/<div id="announcements" data-enabled="([^"]*)"/) ?? [];
  assert.equal(flag, vars.ANNOUNCEMENTS_ENABLED);
});

// Without these every admin request is refused.
test('announcements are switched on only with the Access settings in place', () => {
  if (vars.ANNOUNCEMENTS_ENABLED !== 'true') {return;}
  assert.match(vars.ACCESS_TEAM_DOMAIN ?? '', /^[a-z0-9-]+\.cloudflareaccess\.com$/);
  assert.match(vars.ACCESS_AUD ?? '', /^[0-9a-f]{64}$/);
});

// Cutover runbook step 12: after the move to www.sastamps.org, the Worker must
// not also answer on workers.dev or on preview URLs.
test('workers.dev and preview URLs are off (reachable only through the zone)', () => {
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
});

// Task 10: owner notices go through the send_email binding NOTIFY. It is
// unrestricted here because the recipient is the NOTIFY_TO secret: the repo is
// public, so no address may appear in this file.
test('the NOTIFY email binding is unrestricted and names no address', () => {
  const bindings = config.send_email ?? [];
  const notify = bindings.find((b) => b.name === 'NOTIFY');
  assert.ok(notify, 'send_email binding NOTIFY');
  assert.equal(notify.destination_address, undefined);
  assert.equal(notify.allowed_destination_addresses, undefined);
  const text = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  for (const m of text.matchAll(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g)) {
    assert.match(m[0], /@(sastamps\.org|example\.(com|org|net))$/, `address in wrangler.jsonc: ${m[0]}`);
  }
});

// ── Release 3: D1, cron, Turnstile, and the staging environment ─────────────

const PROD_DB = { binding: 'DB', database_name: 'sastamps-announcements', database_id: 'bba4021d-f3b9-48ed-92c6-56be7bcd5392', migrations_dir: 'worker/migrations' };
const STAGING_DB = { binding: 'DB', database_name: 'sastamps-staging', database_id: '674b6d62-65da-4868-b66b-68b6849343dd', migrations_dir: 'worker/migrations' };
const TURNSTILE_SITE_KEY = '0x4AAAAAAGjcbfaDc1PBfmi-';

test('production: D1 binding DB, the daily cron, ENVIRONMENT and the Turnstile site key', () => {
  assert.deepEqual(config.d1_databases, [PROD_DB]);
  assert.equal(config.triggers.crons.length, 1);
  assert.match(config.triggers.crons[0], /^\d{1,2} \d{1,2} \* \* \*$/, 'once a day');
  assert.equal(vars.ENVIRONMENT, 'production');
  assert.equal(vars.TURNSTILE_SITE_KEY, TURNSTILE_SITE_KEY);
});

test('no secret is a plain var (they are set with wrangler secret put)', () => {
  for (const scope of [vars, config.env.staging.vars]) {
    for (const name of ['NOTIFY_TO', 'TURNSTILE_SECRET', 'IP_SALT', 'ADMIN_EMAILS']) {
      assert.equal(scope[name], undefined, name);
    }
  }
});

// Environments inherit nothing that matters here, so staging lists it all.
test('the staging environment is complete', () => {
  const staging = config.env.staging;
  assert.equal(staging.name, 'sastamps-site-staging');
  assert.equal(staging.workers_dev, true);
  assert.equal(staging.preview_urls, false);
  assert.deepEqual(staging.d1_databases, [STAGING_DB]);
  assert.notEqual(staging.d1_databases[0].database_id, PROD_DB.database_id, 'its own database');
  assert.deepEqual(staging.send_email, [{ name: 'NOTIFY' }]);
  assert.deepEqual(staging.assets, assets);
  assert.deepEqual(staging.triggers, config.triggers);
  assert.equal(staging.vars.FORMS_ENABLED, 'true');
  assert.equal(staging.vars.ANNOUNCEMENTS_ENABLED, 'false');
  assert.equal(staging.vars.HOME_INJECTION, 'false');
  assert.equal(staging.vars.ENVIRONMENT, 'staging');
  assert.equal(staging.vars.SITE_ORIGIN, 'https://sastamps-site-staging.san-antonio-philatelic-association.workers.dev');
  assert.equal(staging.vars.TURNSTILE_SITE_KEY, TURNSTILE_SITE_KEY);
  // staging must never serve the production hostname
  assert.equal(staging.routes, undefined);
});
