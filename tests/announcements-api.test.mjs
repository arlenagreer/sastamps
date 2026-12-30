/**
 * The announcements admin API: validation, slugs, the store and
 * /api/admin/announcements. D1 is real SQLite (tests/lib/fake-d1.mjs).
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './lib/fake-d1.mjs';
import { ACCESS_ENV, claims, makeKey, sign } from './lib/access-token.mjs';
import { handleAdmin, validate, makeSlug, MAX_JSON } from '../worker/src/announcements/api.js';
import { insert } from '../worker/src/announcements/store.js';
import { clearCurrentCache, handleCurrent } from '../worker/src/announcements/current.js';
import { clearJwksCache } from '../worker/src/auth.js';
import worker from '../worker/src/index.js';

const SITE = 'https://www.sastamps.org';
const API = `${SITE}/api/admin/announcements`;
const NOW = Date.parse('2027-01-10T18:00:00Z');
const JIM = { email: 'editor@example.com' };
const OWNER = { email: 'owner@example.com' };

beforeEach(() => {
  clearCurrentCache();
  clearJwksCache();
});

const input = (over = {}) => ({
  headline: 'Spring bourse', body: 'Come along', show_from: '2027-01-05', show_until: '2027-01-20', status: 'published', ...over
});

// ── validate ────────────────────────────────────────────────────────────────

const errorsOf = (over) => Object.keys(validate(input(over), NOW).errors);

test('validate accepts a good announcement and returns it cleaned', () => {
  const { ok, errors, value } = validate(input({ headline: '  Spring \n bourse ', button_label: ' Go ', button_url: ' https://x.org ', extra: 'no', id: 9, slug: 'mine' }), NOW);
  assert.equal(ok, true);
  assert.deepEqual(errors, {});
  assert.deepEqual(value, {
    headline: 'Spring bourse', body: 'Come along', button_label: 'Go', button_url: 'https://x.org/', details: null,
    show_from: '2027-01-05', show_until: '2027-01-20', status: 'published'
  });
});

test('validate names the field that breaks each rule', () => {
  const cases = [
    [{ headline: '' }, 'headline'], [{ headline: '  ' }, 'headline'], [{ headline: 'x'.repeat(101) }, 'headline'],
    [{ headline: undefined }, 'headline'], [{ headline: { a: 1 } }, 'headline'],
    [{ body: '' }, 'body'], [{ body: 'x'.repeat(501) }, 'body'], [{ body: 'x'.repeat(2000) }, 'body'],
    [{ details: 'x'.repeat(5001) }, 'details'],
    [{ button_label: 'x'.repeat(31), button_url: 'https://x.org' }, 'button_label'],
    [{ button_label: 'Go' }, 'button_url'],
    [{ button_url: 'https://x.org' }, 'button_label'],
    [{ button_label: 'Go', button_url: 'http://x.org' }, 'button_url'],
    [{ button_label: 'Go', button_url: 'javascript:alert(1)' }, 'button_url'],
    [{ button_label: 'Go', button_url: 'x.org', details: 'text' }, 'button_url'],
    [{ show_from: '1/5/2027' }, 'show_from'], [{ show_until: '2027-02-31' }, 'show_until'], [{ show_until: '' }, 'show_until'],
    [{ show_from: '2027-01-21' }, 'show_until'],
    [{ show_from: '2027-01-01', show_until: '2027-01-09' }, 'show_until'],
    [{ status: 'taken_down' }, 'status'], [{ status: 'x' }, 'status']
  ];
  for (const [over, field] of cases) {
    assert.deepEqual(errorsOf(over), [field], JSON.stringify(over).slice(0, 80));
  }
  assert.equal(typeof validate(input({ body: '' }), NOW).errors.body, 'string');
  for (const bad of [null, 'text', [], 5]) {assert.equal(validate(bad, NOW).ok, false);}
});

test('validate counts characters, not bytes, and allows the limits', () => {
  assert.deepEqual(errorsOf({ headline: '🎉'.repeat(100), body: 'é'.repeat(500), details: 'x'.repeat(5000) }), []);
});

test('validate: "today" is the Chicago day', () => {
  const lateOnThe10th = Date.parse('2027-01-11T05:30:00Z');
  assert.equal(validate(input({ show_until: '2027-01-10' }), lateOnThe10th).ok, true);
  assert.equal(validate(input({ show_until: '2027-01-10' }), lateOnThe10th + 3_600_000).ok, false);
});

test('validate: a button may lead to the details page', () => {
  assert.deepEqual(errorsOf({ button_label: 'More', details: 'Long text' }), []);
});

// ── makeSlug ────────────────────────────────────────────────────────────────

test('makeSlug: ASCII words, at most 60 characters, numbered on collision', () => {
  assert.equal(makeSlug('Jim’s Café & Bourse: 2027!', new Set()), 'jims-cafe-bourse-2027');
  assert.equal(makeSlug('A b', new Set(['a-b'])), 'a-b-2');
  assert.equal(makeSlug('A b', new Set(['a-b', 'a-b-2'])), 'a-b-3');
  for (const none of ['🎉🎉', '', '2027', '切手']) {assert.equal(makeSlug(none, new Set()), 'announcement');}
  const long = 'word '.repeat(20);
  const first = makeSlug(long, new Set());
  const second = makeSlug(long, new Set([first]));
  assert.ok(first.length <= 60 && second.length <= 60);
  assert.notEqual(first, second);
  assert.match(second, /^[a-z0-9]+(-[a-z0-9]+)*$/);
});

// ── handleAdmin ─────────────────────────────────────────────────────────────

function setup(over = {}) {
  return { ENVIRONMENT: 'production', SITE_ORIGIN: SITE, ANNOUNCEMENTS_ENABLED: 'true', DB: fakeD1(), ...over };
}

// An edit says which version it started from; here the latest, unless told otherwise.
function call(env, method, path = '', body, { user = JIM, now = NOW, deps = {} } = {}) {
  if (method === 'PUT' && !('updated_at' in body)) {
    body = { ...body, updated_at: env.DB.rows('announcements').find((row) => `/${row.id}` === path)?.updated_at };
  }
  const request = new Request(API + path, {
    method,
    headers: { Origin: SITE, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  });
  return handleAdmin(request, env, user, { now: () => now, ...deps });
}

const created = async (env, over, opts) => {
  const res = await call(env, 'POST', '', input(over), opts);
  assert.equal(res.status, 201);
  return (await res.json()).item;
};

test('create, list, edit and take down', async () => {
  const env = setup();
  const item = await created(env);
  assert.equal(item.slug, 'spring-bourse');
  assert.equal(item.created_by, JIM.email);
  assert.equal(item.created_at, new Date(NOW).toISOString());

  const edited = await call(env, 'PUT', `/${item.id}`, input({ headline: 'Autumn bourse' }), { user: OWNER, now: NOW + 1000 });
  assert.equal(edited.status, 200);
  const after = (await edited.json()).item;
  assert.equal(after.headline, 'Autumn bourse');
  assert.equal(after.slug, 'spring-bourse', 'emailed links keep working');
  assert.equal(after.created_by, JIM.email);
  assert.equal(after.updated_by, OWNER.email);
  assert.equal(after.updated_at, new Date(NOW + 1000).toISOString());

  const down = await (await call(env, 'POST', `/${item.id}/takedown`, {}, { user: JIM })).json();
  assert.equal(down.item.status, 'taken_down');
  assert.equal(down.item.updated_by, JIM.email);

  const list = await call(env, 'GET');
  assert.equal(list.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await list.json()).items.map((a) => [a.id, a.status]), [[item.id, 'taken_down']]);
});

test('invalid input is 400 with the field errors, and nothing is written', async () => {
  const env = setup();
  const res = await call(env, 'POST', '', input({ body: 'x'.repeat(2000) }));
  assert.equal(res.status, 400);
  assert.deepEqual(Object.keys((await res.json()).errors), ['body']);
  assert.equal((await call(env, 'POST', '', '{oops')).status, 400);
  assert.equal((await call(env, 'POST', '', JSON.stringify('x'.repeat(MAX_JSON)))).status, 413);
  assert.equal(env.DB.rows('announcements').length, 0);
});

test('hostile text is stored as typed', async () => {
  const env = setup();
  const item = await created(env, { headline: "'); DROP TABLE announcements;-- <script>", body: '“Hi” 🎉 <b>' });
  assert.equal(item.headline, "'); DROP TABLE announcements;-- <script>");
  assert.equal(env.DB.rows('announcements')[0].body, '“Hi” 🎉 <b>');
});

test('the same headline twice gets two slugs, also when both save at once', async () => {
  const env = setup();
  assert.equal((await created(env)).slug, 'spring-bourse');
  assert.equal((await created(env)).slug, 'spring-bourse-2');

  // The other save lands between this one's look at the slugs and its insert.
  const racing = setup();
  const { prepare } = racing.DB;
  let raced = false;
  racing.DB.prepare = (sql) => {
    if (/^INSERT/.test(sql) && !raced) {
      raced = true;
      racing.DB.db.prepare("INSERT INTO announcements (slug, headline, body, show_from, show_until, status, created_by, created_at, updated_by, updated_at) VALUES ('spring-bourse', 'x', 'x', 'x', 'x', 'draft', 'x', 'x', 'x', 'x')").run();
    }
    return prepare(sql);
  };
  assert.equal((await created(racing)).slug, 'spring-bourse-2');
});

test('insert retries only a slug collision, and only once', async () => {
  let inserts = 0;
  const failing = (message) => ({
    prepare: (sql) => ({
      bind() { return this; },
      all: async () => ({ results: [] }),
      first: async () => { if (/^INSERT/.test(sql)) {inserts++;} throw new Error(message); }
    })
  });
  const { value } = validate(input(), NOW);
  await assert.rejects(insert(failing('UNIQUE constraint failed: announcements.slug'), value, JIM.email, NOW));
  assert.equal(inserts, 2);
  await assert.rejects(insert(failing('D1 down'), value, JIM.email, NOW));
  assert.equal(inserts, 3);
});

test('status: a draft can be published, but nothing public goes back to being a draft', async () => {
  const env = setup();
  const draft = await created(env, { status: undefined });
  assert.equal(draft.status, 'draft');
  const published = await (await call(env, 'PUT', `/${draft.id}`, input())).json();
  assert.equal(published.item.status, 'published');
  const back = await call(env, 'PUT', `/${draft.id}`, input({ status: 'draft' }));
  assert.equal(back.status, 400);
  assert.deepEqual(Object.keys((await back.json()).errors), ['status']);
  // No status keeps the one it has, also once taken down; "published" undoes that.
  assert.equal((await (await call(env, 'PUT', `/${draft.id}`, input({ status: undefined }))).json()).item.status, 'published');
  await call(env, 'POST', `/${draft.id}/takedown`, {});
  assert.equal((await (await call(env, 'PUT', `/${draft.id}`, input({ status: undefined }))).json()).item.status, 'taken_down');
  assert.equal((await (await call(env, 'PUT', `/${draft.id}`, input())).json()).item.status, 'published');
});

test('was_public: set on take-down only if visitors could have seen it, then kept', async () => {
  const env = setup();
  const takedown = async (id) => (await (await call(env, 'POST', `/${id}/takedown`, {})).json()).item.was_public;
  assert.equal(await takedown((await created(env, { status: 'draft' })).id), 0);
  assert.equal(await takedown((await created(env, { show_from: '2027-01-11' })).id), 0);
  const { id } = await created(env);
  assert.equal(await takedown(id), 1);
  await call(env, 'PUT', `/${id}`, input({ show_from: '2027-01-15' }));
  assert.equal(await takedown(id), 1, 'it was public once');
  // Shown, then moved to a later date, then taken down: still public once.
  const moved = await created(env);
  await call(env, 'PUT', `/${moved.id}`, input({ show_from: '2027-01-15' }));
  assert.equal(await takedown(moved.id), 1);
});

test('taking down twice changes nothing the second time', async () => {
  const env = setup();
  const { id } = await created(env);
  await call(env, 'POST', `/${id}/takedown`, {});
  const again = await call(env, 'POST', `/${id}/takedown`, {}, { user: OWNER, now: NOW + 5000 });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).item.updated_by, JIM.email);
});

test('an edit of a version that has changed since is 409 and changes nothing', async () => {
  const env = setup();
  const item = await created(env);
  await call(env, 'POST', `/${item.id}/takedown`, {}, { user: OWNER, now: NOW + 1000 });
  for (const updated_at of [item.updated_at, undefined, null, {}]) {
    const res = await call(env, 'PUT', `/${item.id}`, { ...input(), updated_at });
    assert.equal(res.status, 409);
    const answer = await res.json();
    assert.deepEqual([answer.item.status, answer.item.updated_by], ['taken_down', OWNER.email]);
  }
  assert.equal(env.DB.rows('announcements')[0].status, 'taken_down');
});

test('a take-down that lands while an edit is being saved wins', async () => {
  const env = setup();
  const item = await created(env);
  const { prepare } = env.DB;
  env.DB.prepare = (sql) => {
    if (/^UPDATE/.test(sql)) {env.DB.db.exec("UPDATE announcements SET status = 'taken_down', updated_at = 'later'");}
    return prepare(sql);
  };
  const res = await call(env, 'PUT', `/${item.id}`, input());
  assert.equal(res.status, 409);
  assert.equal((await res.json()).item.status, 'taken_down');
  assert.equal(env.DB.rows('announcements')[0].status, 'taken_down');
});

test('unknown ids, paths and methods', async () => {
  const env = setup();
  assert.equal((await call(env, 'PUT', '/99', input())).status, 404);
  assert.equal((await call(env, 'POST', '/99/takedown', {})).status, 404);
  assert.equal((await call(env, 'PUT', '/abc', input())).status, 404);
  assert.equal((await call(env, 'POST', '/1/other', {})).status, 404);
  assert.equal((await call(env, 'DELETE', '/1')).status, 405);
  assert.equal((await call(env, 'DELETE')).status, 405);
});

test('a write shows on the homepage at once in the same isolate', async () => {
  const env = setup();
  const ids = async () => (await (await handleCurrent(new Request(`${SITE}/api/announcements/current`), env, NOW)).json()).ids;
  assert.deepEqual(await ids(), []);
  const { id } = await created(env);
  assert.deepEqual(await ids(), [id]);
  await call(env, 'POST', `/${id}/takedown`, {});
  assert.deepEqual(await ids(), []);
});

test('a database fault is a 500 JSON answer that gives nothing away', async (t) => {
  t.mock.method(console, 'error', () => {});
  const res = await call(setup({ DB: undefined }), 'GET');
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: 'server_error' });
});

test('handleAdmin without a user is 403', async () => {
  const env = setup();
  assert.equal((await call(env, 'POST', '', input(), { user: null })).status, 403);
  assert.equal(env.DB.rows('announcements').length, 0);
});

// ── notices to the owner ────────────────────────────────────────────────────

class FakeEmailMessage {
  constructor(from, to, raw) {
    Object.assign(this, { from, to, raw });
  }
}

function notifying({ fail = () => false, ...over } = {}) {
  const sent = [];
  const env = setup({
    NOTIFY_TO: 'owner@example.com',
    NOTIFY: { async send(message) { if (fail()) {throw new Error('destination not verified');} sent.push(message); } },
    ...over
  });
  return { env, sent, opts: { deps: { EmailMessage: FakeEmailMessage } } };
}
const subjects = (sent) => sent.map((m) => m.raw.match(/^Subject: (.*)$/m)[1].trim());

test('the owner is told of a publish, an edit and a take-down, by whom, but not of drafts', async () => {
  const { env, sent, opts } = notifying();
  const { id } = await created(env, { status: 'draft' }, opts);
  await call(env, 'PUT', `/${id}`, input({ status: 'draft', body: 'Still writing' }), opts);
  assert.equal(sent.length, 0);
  await call(env, 'PUT', `/${id}`, input({ details: 'Long text' }), opts);
  await call(env, 'PUT', `/${id}`, input({ body: 'Better' }), { ...opts, user: OWNER });
  await call(env, 'POST', `/${id}/takedown`, {}, opts);
  await call(env, 'POST', `/${id}/takedown`, {}, opts); // changes nothing, says nothing
  assert.deepEqual(subjects(sent), [
    'SAPA site: editor@example.com published "Spring bourse"',
    'SAPA site: owner@example.com edited "Spring bourse"',
    'SAPA site: editor@example.com took down "Spring bourse"'
  ]);
  assert.match(sent[0].raw, /Details: https:\/\/www\.sastamps\.org\/announcements\/spring-bourse/);
  assert.doesNotMatch(sent[1].raw, /Details:/);
  assert.equal(sent[0].to, 'owner@example.com');

  // Throwing away a draft is not news either.
  const draft = await created(env, { status: 'draft' }, opts);
  await call(env, 'POST', `/${draft.id}/takedown`, {}, opts);
  assert.equal(sent.length, 3);
});

test('a notice that fails does not stop the publish; the row says so until one succeeds', async () => {
  let down = true;
  const { env, opts } = notifying({ fail: () => down });
  const item = await created(env, {}, opts);
  assert.equal(item.last_notice_error, 'destination not verified');
  assert.equal(env.DB.rows('announcements')[0].last_notice_error, 'destination not verified');
  down = false;
  const res = await call(env, 'PUT', `/${item.id}`, input(), opts);
  assert.equal((await res.json()).item.last_notice_error, null);
  assert.equal(env.DB.rows('announcements')[0].last_notice_error, null);
});

test('a line break in the headline cannot add a mail header', async () => {
  const { env, sent, opts } = notifying();
  await created(env, { headline: 'Hi\r\nBcc: x@example.net' }, opts);
  assert.deepEqual(subjects(sent), ['SAPA site: editor@example.com published "Hi Bcc: x@example.net"']);
  assert.doesNotMatch(sent[0].raw, /^Bcc:/m);
});

test('a notice from staging is marked as a test', async () => {
  const { env, sent, opts } = notifying({ ENVIRONMENT: 'staging' });
  await created(env, {}, opts);
  assert.match(subjects(sent)[0], /^\[SAPA UAT test\] SAPA site: /);
});

// ── through index.js: switch, CSRF, sign-in ─────────────────────────────────

const key = await makeKey('k1');

async function through(env, t, { method = 'POST', path = '', headers = {}, token, body = JSON.stringify(input({ show_from: '2020-01-01', show_until: '2099-01-01' })) } = {}) {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ keys: [key.jwk] }));
  const all = { Origin: SITE, 'Content-Type': 'application/json', ...(token && { 'Cf-Access-Jwt-Assertion': token }), ...headers };
  for (const name of Object.keys(all)) {if (all[name] === null) {delete all[name];}}
  return worker.fetch(new Request(API + path, { method, headers: all, body: method === 'GET' ? undefined : body }), env);
}

test('index.js: a listed person\'s token gets in', async (t) => {
  t.mock.method(console, 'error', () => {});
  const env = setup(ACCESS_ENV);
  const token = await sign(key, claims());
  assert.equal((await through(env, t, { token })).status, 201);
  assert.equal(env.DB.rows('announcements')[0].created_by, JIM.email);
  // A GET needs the token, not an Origin.
  const list = await through(env, t, { method: 'GET', token, headers: { Origin: null, 'Content-Type': null } });
  assert.equal((await list.json()).items.length, 1);
});

test('index.js: no token, or a stranger\'s, is 403 JSON and changes nothing', async (t) => {
  const env = setup(ACCESS_ENV);
  for (const token of [undefined, 'junk', await sign(key, claims({ email: 'stranger@example.com' })), await sign(key, claims({ exp: 1 }))]) {
    for (const method of ['GET', 'POST']) {
      const res = await through(env, t, { method, token });
      assert.equal(res.status, 403);
      assert.deepEqual(await res.json(), { error: 'forbidden' });
    }
  }
  assert.equal(env.DB.calls.length, 0);
});

test('index.js: a valid session posting from elsewhere, or not as JSON, is 403', async (t) => {
  const env = setup(ACCESS_ENV);
  const token = await sign(key, claims());
  const bad = [
    { Origin: 'https://evil.example' }, { Origin: null }, { Origin: 'null' }, { Origin: `${SITE}.evil.example` },
    { 'Content-Type': 'text/plain' }, { 'Content-Type': 'application/x-www-form-urlencoded' }, { 'Content-Type': 'text/plain; application/json' }
  ];
  for (const headers of bad) {
    assert.equal((await through(env, t, { token, headers })).status, 403, JSON.stringify(headers));
    assert.equal((await through(env, t, { token, headers, method: 'PUT', path: '/1' })).status, 403);
  }
  assert.equal((await through({ ...env, SITE_ORIGIN: undefined }, t, { token, headers: { Origin: null } })).status, 403);
  assert.equal(env.DB.calls.length, 0);
});

test('index.js: with the switch off every admin route answers exactly as the site does today', async (t) => {
  const seen = [];
  const env = setup({
    ...ACCESS_ENV,
    ANNOUNCEMENTS_ENABLED: 'false',
    ASSETS: {
      async fetch(request) {
        seen.push(`${request.method} ${new URL(request.url).pathname}`);
        return new Response('NOT FOUND', { status: new URL(request.url).pathname === '/404.html' ? 200 : 404 });
      }
    }
  });
  const token = await sign(key, claims());
  for (const [method, path] of [['GET', ''], ['POST', ''], ['PUT', '/1'], ['POST', '/1/takedown']]) {
    const res = await through(env, t, { method, path, token });
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.equal(await res.text(), 'NOT FOUND');
  }
  assert.ok(seen.includes('POST /api/admin/announcements'), 'handed to the static site');
  assert.equal(env.DB.calls.length, 0);
});
