#!/usr/bin/env node
/**
 * test-forms-journey: the contact form and the meeting RSVP, end to end, in
 * headless Chrome against the real Worker (`wrangler dev --local`) serving
 * _site/ as it deploys, with real clicks.
 *
 *   node scripts/test-forms-journey.js contact   # contact.html
 *   node scripts/test-forms-journey.js rsvp      # meetings.html's RSVP dialog
 *
 * Each journey runs against two local Workers (wrangler dev --local, a fresh
 * D1 with the migrations applied, nothing remote):
 *  - "accepting": the handler's localhost Turnstile stub passes
 *    (ENVIRONMENT dev + TURNSTILE_TEST pass, worker/src/forms/guard.js), and
 *    the email goes to wrangler's local send_email simulator, which writes
 *    each message to an .eml file instead of sending it (the fake notifier).
 *    The visitor's send must show the success message, post a Turnstile token
 *    and no FormSubmit-only field, and produce an email with the visitor in
 *    Reply-To. A second send must carry a FRESH token (the widget is reset).
 *  - "refusing": Turnstile's script is blocked (it failed to load) and the
 *    stub fails, as the live handler refuses a missing token (owner decision
 *    3, fail closed). The page must still send, and then show the "not sent"
 *    message naming the club address (CLUB_EMAIL in js/config/form-relay.js).
 *    For the contact form, a post with JavaScript off must land on
 *    contact.html#not-sent (owner decision 6).
 *
 * The RSVP journeys serve a copy of _site/ with one synthetic meeting two
 * weeks out (the handler refuses past meetings), so they do not depend on
 * today's schedule.
 *
 * Every button is checked to be the element under the pointer
 * (elementFromPoint) before it is clicked with the mouse.
 *
 * Turnstile's own script is not fetched: a stand-in served at its URL renders
 * a widget that issues numbered tokens, so the lane runs offline and can tell
 * a fresh token from a reused one. FORMS_LANE_REAL_TURNSTILE=1 lets the real
 * script load instead (needs the network; on localhost the page uses
 * Cloudflare's always-pass test key).
 *
 * Exit: 0 pass; 1 fail; 2 only when the harness itself could not start
 * (puppeteer, Chrome, wrangler or its local D1), which bin/ci reports as
 * NOT VERIFIED rather than FAILED.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { chromeArgs } = require('./lib/serve');

const REPO = path.resolve(__dirname, '..');
const SITE = path.join(REPO, '_site');
const TURNSTILE_HOST = 'https://challenges.cloudflare.com/';
const REAL_TURNSTILE = process.env.FORMS_LANE_REAL_TURNSTILE === '1';
const START_TIMEOUT_MS = 90000;
const VISITOR = { name: 'Forms Lane Visitor', email: 'visitor@example.org' };

let failures = 0;
function check(cond, message) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${message}`);
  if (!cond) {failures++;}
}
const firstLine = (err) => String((err && err.message) || err).split('\n')[0];

// The address the pages tell visitors to write to when a send fails.
const CLUB_EMAIL = (fs.readFileSync(path.join(REPO, 'js/config/form-relay.js'), 'utf8')
  .match(/export const CLUB_EMAIL = '([^']+)'/) || [])[1];

class HarnessError extends Error {}

// ── the local Worker ────────────────────────────────────────────────────────

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// The package's exports hide bin/, so find it on disk (the devDependency).
const WRANGLER = (() => {
  const bin = path.join(REPO, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  return fs.existsSync(bin) ? bin : null;
})();
const WRANGLER_ENV = { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1', FORCE_COLOR: '0' };

/**
 * Start `wrangler dev --local` on a free port with a fresh local D1.
 * @param {'pass'|'fail'} turnstile - the handler's localhost Turnstile stub
 * @param {string} [assets] - serve this directory instead of _site/
 * @returns {Promise<{base: string, emails: string[], stop: () => Promise<void>}>}
 */
async function startWorker(turnstile, assets) {
  if (!WRANGLER) {throw new HarnessError('wrangler is not installed (npm ci)');}
  const persist = fs.mkdtempSync(path.join(os.tmpdir(), 'sastamps-forms-lane-'));
  const migrate = spawnSync(process.execPath, [WRANGLER, 'd1', 'migrations', 'apply', 'sastamps-announcements', '--local', '--persist-to', persist],
    { cwd: REPO, env: WRANGLER_ENV, encoding: 'utf8', timeout: 60000 });
  if (migrate.status !== 0) {
    throw new HarnessError(`local D1 migrations failed: ${firstLine(migrate.stderr || migrate.stdout || migrate.error)}`);
  }
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const vars = {
    FORMS_ENABLED: 'true',
    ENVIRONMENT: 'dev',
    TURNSTILE_TEST: turnstile,
    SITE_ORIGIN: base,
    // Local stand-ins for the production secrets. The address is a reserved
    // example domain; wrangler's simulator writes the email to a file.
    NOTIFY_TO: 'owner@example.org',
    IP_SALT: 'forms-lane',
    TURNSTILE_SECRET: 'unused-under-the-stub'
  };
  const args = [WRANGLER, 'dev', '--local', '--persist-to', persist, '--ip', '127.0.0.1', '--port', String(port),
    '--inspector-port', String(await freePort()), '--show-interactive-dev-session=false', '--log-level', 'info'];
  for (const [k, v] of Object.entries(vars)) {args.push('--var', `${k}:${v}`);}
  if (assets) {args.push('--assets', assets);}
  const child = spawn(process.execPath, args, { cwd: REPO, env: WRANGLER_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  const emails = [];
  const onData = (chunk) => {
    log += chunk;
    for (const m of String(chunk).matchAll(/Email: (\S+\.eml)/g)) {emails.push(m[1]);}
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  let exited = false;
  child.on('exit', () => { exited = true; });

  const stop = async () => {
    if (!exited) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const t = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000);
        child.once('exit', () => { clearTimeout(t); resolve(); });
      });
    }
    fs.rmSync(persist, { recursive: true, force: true });
  };

  const t0 = Date.now();
  for (;;) {
    if (exited) {
      await stop();
      throw new HarnessError(`wrangler dev exited before it was ready:\n${log.slice(-1500)}`);
    }
    if (Date.now() - t0 > START_TIMEOUT_MS) {
      await stop();
      throw new HarnessError(`wrangler dev was not ready within ${START_TIMEOUT_MS / 1000} s:\n${log.slice(-1500)}`);
    }
    try {
      const res = await fetch(`${base}/contact.html`);
      if (res.status === 200) {break;}
    } catch { /* not listening yet */ }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return { base, emails, stop };
}

// ── the browser ─────────────────────────────────────────────────────────────

// A stand-in for Turnstile's api.js: render() and reset() each issue the next
// numbered token through the widget's callback, as the real one does.
const FAKE_TURNSTILE = `(function () {
  var issued = 0, widgets = {}, pending = {};
  var state = window.__fakeTurnstile = { renders: 0, resets: 0, sitekeys: [] };
  function issue(id) {
    var token = 'lane-token-' + (++issued);
    pending[id] = setTimeout(function () { widgets[id].callback(token); }, 30);
  }
  window.turnstile = {
    render: function (el, opts) {
      var id = 'w' + (++state.renders);
      widgets[id] = opts;
      state.sitekeys.push(opts.sitekey);
      issue(id);
      return id;
    },
    // With state.askOnReset, the fresh token needs the visitor, as Cloudflare
    // sometimes decides after a send: the check waits until it is done.
    reset: function (id) {
      state.resets++;
      if (state.askOnReset) {widgets[id]['before-interactive-callback']();} else {issue(id);}
    },
    finishAsk: function () {
      Object.keys(widgets).forEach(function (id) {
        widgets[id]['after-interactive-callback']();
        issue(id);
      });
    },
    // The lane's interactive check: the token expires, Cloudflare asks the
    // visitor to interact, and only after delayMs is a new token issued.
    expireThenAsk: function (delayMs) {
      Object.keys(widgets).forEach(function (id) {
        var w = widgets[id];
        clearTimeout(pending[id]); // on a busy machine the last token may still be on its way
        w['expired-callback']();
        w['before-interactive-callback']();
        setTimeout(function () {
          w['after-interactive-callback']();
          w.callback('lane-token-' + (++issued));
        }, delayMs);
      });
    },
    remove: function () {},
    getResponse: function () { return ''; }
  };
})();`;

/**
 * @param {Object} browser
 * @param {string} base
 * @param {{turnstile: 'fake'|'blocked', javascript?: boolean}} options
 */
async function openPage(browser, base, { turnstile, javascript = true }) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.setJavaScriptEnabled(javascript);
  const posts = [];
  const cspErrors = [];
  page.on('console', (msg) => {
    if (/Content Security Policy/i.test(msg.text())) {cspErrors.push(msg.text());}
  });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = req.url();
    if (url.startsWith(`${base}/api/`) && req.method() === 'POST') {
      posts.push({ path: new URL(url).pathname, body: new URLSearchParams(req.postData() || '') });
    }
    if (url.startsWith(base) || url.startsWith('data:')) {
      req.continue();
    } else if (url.startsWith(TURNSTILE_HOST) && REAL_TURNSTILE && turnstile === 'fake') {
      req.continue();
    } else if (url.startsWith(`${TURNSTILE_HOST}turnstile/v0/api.js`) && turnstile === 'fake') {
      req.respond({ status: 200, contentType: 'text/javascript', body: FAKE_TURNSTILE });
    } else {
      // Fonts and icons are not under test; a blocked Turnstile is the point.
      req.abort('blockedbyclient');
    }
  });
  return { page, posts, cspErrors };
}

// Scroll the control into view, confirm it is what the pointer would hit
// (no overlay takes the press), and click it with the mouse.
async function realClick(page, selector, label, { pressMs = 0, pressAt = 0.5 } = {}) {
  const el = await page.waitForSelector(selector, { visible: true, timeout: 10000 }).catch(() => null);
  check(Boolean(el), `${label}: is on the page and visible`);
  if (!el) {return false;}
  // The pages scroll smoothly to their messages: measure only once the
  // control has stopped moving, so the press lands where it was checked.
  await el.evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
  let box = await el.boundingBox();
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const next = await el.boundingBox();
    const still = next && box && next.x === box.x && next.y === box.y;
    box = next;
    if (still) {break;}
  }
  const hit = await page.evaluate((sel, x, y) => {
    const top = document.elementFromPoint(x, y);
    return Boolean(top && top.closest(sel));
  }, selector, box.x + box.width / 2, box.y + box.height * pressAt);
  check(hit, `${label}: receives the click (elementFromPoint)`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * pressAt, { delay: pressMs });
  return true;
}

// Click a send button and wait for the POST it makes to get its answer.
async function clickSend(page, base, endpoint, selector, label, { timeout = 20000, whileWaiting, pressMs, pressAt } = {}) {
  const response = page.waitForResponse((r) => r.url() === `${base}${endpoint}` && r.request().method() === 'POST', { timeout })
    .catch(() => null);
  await realClick(page, selector, label, { pressMs, pressAt });
  if (whileWaiting) {await whileWaiting();}
  const res = await response;
  check(Boolean(res), `${label}: the page posted and got an answer (${res ? `HTTP ${res.status()}` : `none within ${timeout / 1000} s`})`);
  return res;
}

// Then wait for the message the page shows for THAT send. Each page marks
// what was showing before the click (data-lane-seen), so an earlier send's
// message cannot be mistaken for this one's.
const outcomeOf = (page, fn, arg, timeout = 20000) => page.waitForFunction(fn, { timeout }, arg)
  .then((h) => h.jsonValue(), () => ({ ok: null, text: `no message within ${timeout / 1000} s` }));

// contact.js replaces its .form-message element on every outcome.
async function sendContact(page, base, label, options = {}) {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('.form-message')) {el.dataset.laneSeen = '1';}
  });
  await clickSend(page, base, '/api/contact', '#submit-btn', label, options);
  return outcomeOf(page, () => {
    const el = document.querySelector('.form-message.success:not([data-lane-seen]), .form-message.error:not([data-lane-seen])');
    return el ? { ok: el.classList.contains('success'), text: el.textContent.trim() } : false;
  }, undefined, options.timeout);
}

// The RSVP dialog has one result line, which it hides when a send starts;
// the mark is dropped on that hide, so only this send's text counts.
async function sendRsvp(page, base, label) {
  await page.evaluate(() => {
    const el = document.querySelector('#rsvp-dialog .rsvp-result');
    if (!el) {return;}
    el.dataset.laneSeen = '1';
    new MutationObserver((_m, obs) => {
      if (el.hidden) {
        delete el.dataset.laneSeen;
        obs.disconnect();
      }
    }).observe(el, { attributes: true, attributeFilter: ['hidden'] });
  });
  await clickSend(page, base, '/api/rsvp', '#rsvp-dialog .rsvp-submit', label);
  return outcomeOf(page, () => {
    const el = document.querySelector('#rsvp-dialog .rsvp-result');
    return el && !el.hidden && !el.dataset.laneSeen && el.textContent.trim()
      ? { ok: el.classList.contains('rsvp-result-success'), text: el.textContent.trim() } : false;
  });
}

const waitForEmail = async (emails, count, ms = 10000) => {
  const t0 = Date.now();
  while (emails.length < count && Date.now() - t0 < ms) {await new Promise((r) => setTimeout(r, 100));}
  return emails.length >= count ? fs.readFileSync(emails[count - 1], 'utf8') : '';
};
// A header's value, unfolded, with RFC 2047 UTF-8 "B" words decoded.
function header(eml, name) {
  const head = eml.split(/\r?\n\r?\n/)[0];
  const m = head.match(new RegExp(`^${name}: (.*(?:\\r?\\n[ \\t].*)*)`, 'mi'));
  if (!m) {return '';}
  return m[1].replace(/\r?\n[ \t]+/g, ' ')
    .replace(/=\?UTF-8\?B\?([^?]*)\?=\s*(?==\?UTF-8\?B\?)/gi, '=?UTF-8?B?$1?=')
    .replace(/=\?UTF-8\?B\?([^?]*)\?=/gi, (_w, b64) => Buffer.from(b64, 'base64').toString('utf8'))
    .trim();
}

const FORMSUBMIT_FIELDS = ['_subject', '_template', '_next', '_captcha', '_replyto', '_cc'];
function checkPost(post, { path: want, token, label }) {
  check(Boolean(post) && post.path === want, `${label}: the browser posted to ${want} (${post ? post.path : 'no post'})`);
  if (!post) {return;}
  check(post.body.has('_honey') && post.body.get('_honey') === '', `${label}: the empty _honey spam trap went with it`);
  const relayOnly = FORMSUBMIT_FIELDS.filter((f) => post.body.has(f));
  check(relayOnly.length === 0, `${label}: no FormSubmit-only field was sent (${relayOnly.join(', ') || 'none'})`);
  check(post.body.get('cf-turnstile-response') === token,
    `${label}: the Turnstile token sent was ${JSON.stringify(token)} (got ${JSON.stringify(post.body.get('cf-turnstile-response'))})`);
}

// ── the contact form ────────────────────────────────────────────────────────

async function fillContact(page, n) {
  await page.type('#name', VISITOR.name);
  await page.type('#email', VISITOR.email);
  await page.select('#subject', 'Website Feedback');
  await page.type('#message', `Forms lane message ${n}: checking that the contact form reaches the club.`);
}

async function contactAccepted(browser, worker) {
  console.log('▸ contact form, accepted: success message, email with Reply-To, fresh token per send');
  const { page, posts, cspErrors } = await openPage(browser, worker.base, { turnstile: 'fake' });
  try {
    await page.goto(`${worker.base}/contact.html`, { waitUntil: 'load' });
    const privacy = await page.$eval('.form-privacy', (e) => e.textContent.trim()).catch(() => '');
    check(/^We keep your message for up to 90 days/.test(privacy), `the privacy line shows under the form ("${privacy}")`);
    if (!REAL_TURNSTILE) {
      const rendered = await page.waitForFunction(() => window.__fakeTurnstile && window.__fakeTurnstile.renders === 1, { timeout: 10000 })
        .then(() => true, () => false);
      check(rendered, 'the Turnstile widget is rendered once on page load');
      const sitekey = await page.evaluate(() => window.__fakeTurnstile && window.__fakeTurnstile.sitekeys[0]);
      check(sitekey === '1x00000000000000000000AA', `on localhost the widget uses Cloudflare's test key (${sitekey})`);
    }

    for (const n of [1, 2]) {
      await fillContact(page, n);
      const outcome = await sendContact(page, worker.base, `send #${n}: the Send Message button`);
      check(outcome.ok === true, `send #${n}: the page says it was sent ("${outcome.text}")`);
      if (!REAL_TURNSTILE) {
        checkPost(posts[n - 1], { path: '/api/contact', token: `lane-token-${n}`, label: `send #${n}` });
      } else {
        const token = posts[n - 1] && posts[n - 1].body.get('cf-turnstile-response');
        check(Boolean(token) && (n === 1 || token !== posts[0].body.get('cf-turnstile-response')),
          `send #${n}: a real Turnstile token was sent${n > 1 ? ', not the first send\'s' : ''}`);
      }
      const eml = await waitForEmail(worker.emails, n);
      check(Boolean(eml), `send #${n}: the handler emailed it (wrangler's local send_email wrote ${worker.emails.length} message(s))`);
      if (eml) {
        check(header(eml, 'Reply-To') === VISITOR.email, `send #${n}: the email's Reply-To is the visitor (${header(eml, 'Reply-To')})`);
        check(header(eml, 'Subject') === `SAPA website: Website Feedback (from ${VISITOR.name})`, `send #${n}: the email's subject is "${header(eml, 'Subject')}"`);
        check(eml.includes(`Forms lane message ${n}`), `send #${n}: the email carries the message`);
      }
      // The form is cleared after a send; wait until it is before typing again.
      await page.waitForFunction(() => document.querySelector('#name').value === '', { timeout: 5000 }).catch(() => {});
    }
    if (!REAL_TURNSTILE) {
      const resets = await page.evaluate(() => window.__fakeTurnstile.resets);
      check(resets === 2, `the widget was reset after each send (${resets} resets)`);

      // Send #3 meets an interactive check that takes the visitor 12 s, longer
      // than the normal 10 s token wait: the send must wait for the visitor,
      // say so, and go through with the new token; nothing resets the check.
      console.log('▸ contact form, interactive check: the send waits for the visitor and says so');
      await fillContact(page, 3);
      await page.evaluate(() => window.turnstile.expireThenAsk(12000));
      const outcome = await sendContact(page, worker.base, 'send #3 (interactive check): the Send Message button', {
        timeout: 40000,
        whileWaiting: async () => {
          await new Promise((r) => setTimeout(r, 1500));
          const state = await page.evaluate(() => {
            const hint = document.querySelector('.turnstile-hint');
            return {
              hint: Boolean(hint && !hint.hidden) && hint.textContent.trim(),
              button: document.querySelector('#submit-btn').textContent.trim(),
              resets: window.__fakeTurnstile.resets
            };
          });
          check(state.hint === 'Please complete the check above to send.', `send #3: the hint under the widget shows ("${state.hint}")`);
          check(state.button === 'Complete the check above', `send #3: the button says what it waits for ("${state.button}")`);
          check(state.resets === 2, `send #3: the check in progress was not reset (${state.resets} resets)`);
        }
      });
      check(outcome.ok === true, `send #3: sent once the check was done ("${outcome.text}")`);
      checkPost(posts[2], { path: '/api/contact', token: 'lane-token-4', label: 'send #3' });
      const after = await page.evaluate(() => ({
        resets: window.__fakeTurnstile.resets,
        hint: document.querySelector('.turnstile-hint').hidden
      }));
      check(after.resets === 3 && after.hint, `send #3: reset after its token was used, hint hidden (${after.resets} resets)`);
    }
    check(cspErrors.length === 0, `no Content Security Policy violations (${cspErrors.length}${cspErrors.length ? `: ${cspErrors[0]}` : ''})`);
  } finally {
    await page.close();
  }
}

// Two ways the form used to get in a visitor's way: a "This field is required"
// that appeared after a successful send, and a press on Send that was lost
// because the button moved under the pointer while it was held down.
async function contactNoFalseErrors(browser, worker) {
  console.log('▸ contact form, no false errors: quiet after a send, and a press on Send is never lost');
  const { page, posts } = await openPage(browser, worker.base, { turnstile: 'fake' });
  const errors = () => page.$$eval('#contact-form .field-error', (els) => els.map((e) => e.textContent));
  // Change the value the way a browser's autofill can: no typing pause that
  // would let the form re-check the field before the press.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 700)); // past the 500 ms typing check
  const setQuietly = (sel, value) => page.$eval(sel, (el, v) => { el.focus(); el.value = v; }, value);
  try {
    await page.goto(`${worker.base}/contact.html`, { waitUntil: 'load' });

    // The visitor corrects the message, which shows an error, then presses
    // Send. The message is the field right above the button: its error line
    // going away moves the button by more than half its height.
    await fillContact(page, 1);
    await settle();
    await setQuietly('#message', 'Too short');
    await page.$eval('#message', (el) => el.blur());
    check((await errors()).length === 1, 'a message that is too short shows its error');
    await setQuietly('#message', 'Now a message that is long enough.');
    // A keystroke just before the form is emptied, however long the answer
    // took: its delayed check must not run on the emptied form.
    await page.$eval('#contact-form', (form) => {
      form.reset = () => {
        document.querySelector('#message').dispatchEvent(new Event('input', { bubbles: true }));
        HTMLFormElement.prototype.reset.call(form);
      };
    });
    const outcome = await sendContact(page, worker.base, 'Send right after correcting the message', { timeout: 8000, pressMs: 120, pressAt: 0.8 });
    check(outcome.ok === true && posts.length === 1, `the first press sent the message (${posts.length} post(s), "${outcome.text}")`);
    await settle();
    const late = await errors();
    check(late.length === 0, `no error shows on the emptied form after a send (${late.join(' | ') || 'none'})`);

    // Real mistakes are still caught, on the first press.
    await fillContact(page, 2);
    await settle();
    await setQuietly('#message', 'Too short');
    await realClick(page, '#submit-btn', 'Send with a message that is too short', { pressMs: 120, pressAt: 0.2 });
    const summary = await page.waitForSelector('.form-message.validation-summary', { timeout: 3000 }).then(() => true, () => false);
    check(summary && posts.length === 1, `a message that is too short is refused on the first press, and nothing is sent (${posts.length} post(s) in all)`);

    // Pressing Send and letting go elsewhere sends nothing, and the field is
    // still checked when the visitor leaves it.
    await setQuietly('#message', 'Now a message that is long enough.');
    const spot = await page.$eval('#submit-btn', (el) => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      const b = el.getBoundingClientRect();
      const x = b.x + b.width / 2;
      const y = b.y + b.height / 2;
      const top = document.elementFromPoint(x, y);
      return { x, y, hit: Boolean(top && top.closest('#submit-btn')) };
    });
    check(spot.hit, 'the Send button is under the pointer for the let-go press');
    await page.mouse.move(spot.x, spot.y);
    await page.mouse.down();
    await page.mouse.move(5, 5);
    await page.mouse.up();
    await page.focus('#name');
    check(posts.length === 1 && (await errors()).length === 0, 'a press let go elsewhere sends nothing, and the corrected message clears its error');
  } finally {
    await page.close();
  }
}

async function contactRefused(browser, worker) {
  console.log('▸ contact form, refused: Turnstile blocked, the page still sends and shows the club address');
  const { page, posts } = await openPage(browser, worker.base, { turnstile: 'blocked' });
  try {
    await page.goto(`${worker.base}/contact.html`, { waitUntil: 'load' });
    await fillContact(page, 3);
    const t0 = Date.now();
    const outcome = await sendContact(page, worker.base, 'the Send Message button (Turnstile blocked)');
    check(outcome.ok === false && outcome.text.includes(CLUB_EMAIL), `the page says it was not sent and names ${CLUB_EMAIL} ("${outcome.text}")`);
    check(Date.now() - t0 < 8000, `the refusal shows promptly (${Date.now() - t0} ms): a blocked Turnstile does not stall the send`);
    checkPost(posts[0], { path: '/api/contact', token: '', label: 'the refused send' });
    check(worker.emails.length === 0, `nothing was emailed (${worker.emails.length})`);
  } finally {
    await page.close();
  }

  console.log('▸ contact form without JavaScript: the <noscript> line, and a post lands on #not-sent');
  const nojs = await openPage(browser, worker.base, { turnstile: 'blocked', javascript: false });
  try {
    const p = nojs.page;
    await p.goto(`${worker.base}/contact.html`, { waitUntil: 'load' });
    const noscript = await p.$eval('.noscript-notice', (e) => ({ text: e.textContent.trim(), shown: getComputedStyle(e).display !== 'none' })).catch(() => null);
    check(Boolean(noscript && noscript.shown && /email the club/i.test(noscript.text)), `the <noscript> line shows ("${noscript ? noscript.text : 'missing'}")`);
    await fillContact(p, 4);
    const nav = p.waitForNavigation({ waitUntil: 'load', timeout: 20000 }).catch(() => null);
    await realClick(p, '#submit-btn', 'the Send Message button (no JavaScript)');
    await nav;
    const landed = new URL(p.url());
    check(landed.pathname === '/contact.html' && landed.hash === '#not-sent', `the handler sent the visitor to /contact.html#not-sent (${landed.pathname}${landed.hash})`);
    const notice = await p.$eval('#not-sent', (e) => ({ text: e.textContent.trim(), shown: getComputedStyle(e).display !== 'none' })).catch(() => null);
    check(Boolean(notice && notice.shown && /not sent/i.test(notice.text)), `the "not sent" notice shows ("${notice ? notice.text : 'missing'}")`);
    check(worker.emails.length === 0, `nothing was emailed (${worker.emails.length})`);
  } finally {
    await nojs.page.close();
  }

  // Two posts so far from this address. Three more reach the handler's limit
  // of 5 per 10 minutes; the 6th, sent by the page, gets 429 and the page
  // shows the handler's own reason with the club address.
  console.log('▸ contact form, rate limited: the handler\'s reason is shown with the club address');
  const limited = await openPage(browser, worker.base, { turnstile: 'blocked' });
  try {
    const p = limited.page;
    await p.goto(`${worker.base}/contact.html`, { waitUntil: 'load' });
    const statuses = await p.evaluate(async () => {
      const out = [];
      for (let i = 0; i < 3; i++) {
        const body = new URLSearchParams({ name: 'Lane', email: 'visitor@example.org', subject: 'Other', message: 'filler post', _honey: '' });
        out.push((await fetch('/api/contact', { method: 'POST', headers: { Accept: 'application/json' }, body })).status);
      }
      return out;
    });
    check(statuses.every((st) => st === 403), `three more posts were refused by Turnstile, not yet the limit (${statuses.join(', ')})`);
    await fillContact(p, 6);
    const outcome = await sendContact(p, worker.base, 'the Send Message button (6th post in 10 minutes)');
    check(outcome.ok === false && outcome.text.startsWith('Too many submissions.') && outcome.text.includes(CLUB_EMAIL),
      `the page shows the handler's reason and the club address ("${outcome.text}")`);
  } finally {
    await limited.page.close();
  }
}

// ── the RSVP dialog ─────────────────────────────────────────────────────────

// The handler takes RSVPs only for meetings on the schedule and not yet past
// (by its own clock), so the RSVP journeys cannot depend on today's schedule
// having one. They run against a copy of _site/ (hard links, or copies where
// links are impossible) whose meetings.json gains one synthetic meeting two
// weeks out, modelled on the last real one. Everything else is the build.
const LANE_MEETING_TITLE = 'Forms Lane Test Meeting';
let rsvpSite = null; // { dir, meeting }

function chicagoDay(offsetDays) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(Date.now() + offsetDays * 86400000)).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function prepareRsvpSite() {
  if (rsvpSite) {return rsvpSite;}
  const scratch = path.join(REPO, '.wrangler', 'tmp');
  fs.mkdirSync(scratch, { recursive: true });
  const dir = fs.mkdtempSync(path.join(scratch, 'forms-lane-site-'));
  const copyTree = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const src = path.join(from, e.name);
      const dst = path.join(to, e.name);
      if (e.isDirectory()) {
        copyTree(src, dst);
      } else {
        try {
          fs.linkSync(src, dst);
        } catch {
          fs.copyFileSync(src, dst, fs.constants.COPYFILE_FICLONE);
        }
      }
    }
  };
  copyTree(SITE, dir);
  const rel = path.join('data', 'meetings', 'meetings.json');
  const data = JSON.parse(fs.readFileSync(path.join(SITE, rel), 'utf8'));
  const model = [...(data.meetings || [])].reverse().find((m) => !m.cancelled && m.location && m.time);
  if (!model) {throw new HarnessError('meetings.json has no meeting to model the lane\'s RSVP meeting on');}
  const taken = new Set(data.meetings.map((m) => m.id));
  let offset = 14;
  while (taken.has(chicagoDay(offset))) {offset++;}
  const meeting = { ...model, id: chicagoDay(offset), date: chicagoDay(offset), title: LANE_MEETING_TITLE, cancelled: false };
  data.meetings = [...data.meetings, meeting];
  // Replace the link, never write through it into _site/.
  fs.unlinkSync(path.join(dir, rel));
  fs.writeFileSync(path.join(dir, rel), JSON.stringify(data, null, 2));
  rsvpSite = { dir, meeting };
  return rsvpSite;
}

function rsvpTarget() {
  return prepareRsvpSite().meeting;
}

// "Friday, December 18, 2026", as the pages and the handler write it.
const longDate = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
  timeZone: 'UTC', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
});

async function openRsvp(page, meeting, label) {
  const button = `.btn-rsvp[data-meeting-id="${meeting.id}"]`;
  await page.waitForSelector(button, { timeout: 15000 }).catch(() => null);
  await realClick(page, button, `${label}: the RSVP button for ${meeting.title}, ${meeting.date}`);
  const open = await page.waitForFunction(() => {
    const d = document.querySelector('#rsvp-dialog');
    return Boolean(d && d.open);
  }, { timeout: 5000 }).then(() => true, () => false);
  check(open, `${label}: the RSVP dialog opens`);
}

async function fillRsvp(page, n) {
  await page.type('#rsvp-name', VISITOR.name);
  await page.type('#rsvp-email', VISITOR.email);
  await page.select('#rsvp-guests', '2');
  await page.type('#rsvp-note', `Forms lane RSVP ${n}`);
}

async function rsvpAccepted(browser, worker) {
  const meeting = rsvpTarget();
  console.log(`▸ RSVP, accepted (${meeting.id}): success message, email with Reply-To, fresh token per send`);
  const { page, posts, cspErrors } = await openPage(browser, worker.base, { turnstile: 'fake' });
  try {
    await page.goto(`${worker.base}/meetings.html`, { waitUntil: 'load' });
    for (const n of [1, 2]) {
      if (n === 1) {
        await openRsvp(page, meeting, `send #${n}`);
        const privacy = await page.$eval('#rsvp-dialog .rsvp-privacy', (e) => e.textContent.trim()).catch(() => '');
        check(/^We keep your reply for up to 90 days/.test(privacy), `the privacy line shows in the dialog ("${privacy}")`);
      }
      await fillRsvp(page, n);
      const outcome = await sendRsvp(page, worker.base, `send #${n}: the Send RSVP button`);
      check(outcome.ok === true, `send #${n}: the dialog says the RSVP was sent ("${outcome.text}")`);
      if (!REAL_TURNSTILE) {
        checkPost(posts[n - 1], { path: '/api/rsvp', token: `lane-token-${n}`, label: `send #${n}` });
      }
      check(Boolean(posts[n - 1]) && posts[n - 1].body.get('meeting') === meeting.id, `send #${n}: the meeting is sent by its id (${posts[n - 1] && posts[n - 1].body.get('meeting')})`);
      const eml = await waitForEmail(worker.emails, n);
      check(Boolean(eml), `send #${n}: the handler emailed it (${worker.emails.length} message(s))`);
      if (eml) {
        check(header(eml, 'Reply-To') === VISITOR.email, `send #${n}: the email's Reply-To is the visitor (${header(eml, 'Reply-To')})`);
        const subject = header(eml, 'Subject');
        const want = `SAPA RSVP: ${meeting.title}, ${longDate(meeting.date)} — ${VISITOR.name} (+2 guests)`;
        check(subject === want, `send #${n}: the email's subject is "${subject}"`);
        check(eml.includes(`Forms lane RSVP ${n}`) && /Guests:\s+2/.test(eml), `send #${n}: the email carries the note and 2 guests`);
      }
    }
    if (!REAL_TURNSTILE) {
      const state = await page.evaluate(() => window.__fakeTurnstile);
      check(state.renders === 1 && state.resets === 2, `one widget, reset after each send (${state.renders} render(s), ${state.resets} reset(s))`);
    }
    check(cspErrors.length === 0, `no Content Security Policy violations (${cspErrors.length}${cspErrors.length ? `: ${cspErrors[0]}` : ''})`);
  } finally {
    await page.close();
  }
}

// Pressing a button leaves the field being edited, and the error that shows
// then moves the button: the press must still count. And once an RSVP is sent,
// a new check from Cloudflare must not ask the visitor to complete anything.
async function rsvpNoLostPress(browser, worker) {
  const meeting = rsvpTarget();
  console.log('▸ RSVP, no lost press: Send and Cancel work while a field is being corrected; quiet after a send');
  const { page, posts } = await openPage(browser, worker.base, { turnstile: 'fake' });
  const setQuietly = (sel, value) => page.$eval(sel, (el, v) => { el.focus(); el.value = v; }, value);
  const hint = () => page.$eval('#rsvp-dialog .turnstile-hint', (el) => (el.hidden ? '' : el.textContent.trim()));
  try {
    await page.goto(`${worker.base}/meetings.html`, { waitUntil: 'load' });
    await openRsvp(page, meeting, 'cancel');
    await setQuietly('#rsvp-email', 'not-an-address');
    await realClick(page, '#rsvp-dialog .rsvp-cancel', 'Cancel with a mistyped email', { pressMs: 120, pressAt: 0.1 });
    const closed = await page.waitForFunction(() => !document.querySelector('#rsvp-dialog').open, { timeout: 2000 }).then(() => true, () => false);
    check(closed, 'Cancel closes the dialog on the first press');
    if (!closed) {await page.keyboard.press('Escape');}

    await openRsvp(page, meeting, 'send');
    await setQuietly('#rsvp-name', VISITOR.name);
    await setQuietly('#rsvp-email', 'not-an-address');
    await realClick(page, '#rsvp-dialog .rsvp-submit', 'Send with a mistyped email', { pressMs: 120, pressAt: 0.1 });
    const summary = await page.waitForFunction(() => {
      const el = document.querySelector('#rsvp-dialog .rsvp-result');
      return !el.hidden && el.dataset.kind === 'invalid';
    }, { timeout: 2000 }).then(() => true, () => false);
    check(summary && posts.length === 0, `a mistyped email is refused on the first press, and nothing is sent (${posts.length} post(s))`);

    await page.$eval('#rsvp-email', (el) => { el.value = ''; });
    await page.type('#rsvp-email', VISITOR.email);
    await page.evaluate(() => { window.__fakeTurnstile.askOnReset = true; });
    const sent = await sendRsvp(page, worker.base, 'Send with the email corrected');
    check(sent.ok === true && posts.length === 1, `the RSVP is sent ("${sent.text}")`);
    const resets = await page.waitForFunction(() => window.__fakeTurnstile.resets === 1, { timeout: 3000 }).then(() => true, () => false);
    check(resets, 'Cloudflare asks for a new check after the send');
    const after = await hint();
    check(after === '', `the thank-you is not followed by a request to complete a check ("${after}")`);

    // Sending another RSVP does need that check, so then it is asked for.
    await fillRsvp(page, 2);
    const second = page.waitForResponse((r) => r.url() === `${worker.base}/api/rsvp`, { timeout: 15000 }).catch(() => null);
    await realClick(page, '#rsvp-dialog .rsvp-submit', 'Send another RSVP');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const asked = await hint();
    check(asked === 'Please complete the check above to send.', `a second send asks for the check ("${asked}")`);
    await page.evaluate(() => { window.__fakeTurnstile.askOnReset = false; window.turnstile.finishAsk(); });
    check(Boolean(await second) && posts.length === 2, `and goes through once it is done (${posts.length} posts)`);
  } finally {
    await page.close();
  }
}

async function rsvpRefused(browser, worker) {
  const meeting = rsvpTarget();
  console.log('▸ RSVP, refused: Turnstile blocked, the dialog still sends and shows the club address');
  const { page, posts } = await openPage(browser, worker.base, { turnstile: 'blocked' });
  try {
    await page.goto(`${worker.base}/meetings.html`, { waitUntil: 'load' });
    await openRsvp(page, meeting, 'refused');
    await fillRsvp(page, 3);
    const t0 = Date.now();
    const outcome = await sendRsvp(page, worker.base, 'the Send RSVP button (Turnstile blocked)');
    check(outcome.ok === false && outcome.text.includes(CLUB_EMAIL), `the dialog says it was not sent and names ${CLUB_EMAIL} ("${outcome.text}")`);
    check(Date.now() - t0 < 8000, `the refusal shows promptly (${Date.now() - t0} ms)`);
    checkPost(posts[0], { path: '/api/rsvp', token: '', label: 'the refused send' });
    check(worker.emails.length === 0, `nothing was emailed (${worker.emails.length})`);
  } finally {
    await page.close();
  }
}

// ── main ────────────────────────────────────────────────────────────────────

// Each step gets a fresh Worker (so the rate limit starts at zero) whose
// Turnstile secret passes or fails every check.
const JOURNEYS = {
  contact: [['pass', contactAccepted], ['pass', contactNoFalseErrors], ['fail', contactRefused]],
  rsvp: [['pass', rsvpAccepted], ['pass', rsvpNoLostPress], ['fail', rsvpRefused]]
};

async function main() {
  const which = process.argv.slice(2);
  const names = which.length ? which : Object.keys(JOURNEYS);
  const unknown = names.filter((n) => !JOURNEYS[n]);
  if (unknown.length) {
    console.error(`test-forms-journey: unknown journey ${unknown.join(', ')} (want contact and/or rsvp)`);
    return 2;
  }
  if (!fs.existsSync(path.join(SITE, 'contact.html'))) {
    console.error('test-forms-journey: FAIL _site/ is missing (run npm run build).');
    return 1;
  }
  if (!CLUB_EMAIL) {
    console.error('test-forms-journey: FAIL CLUB_EMAIL not found in js/config/form-relay.js.');
    return 1;
  }

  let browser;
  try {
    const puppeteer = require('puppeteer');
    browser = await puppeteer.launch({ headless: true, args: chromeArgs() });
  } catch (err) {
    console.error(`test-forms-journey: could not start Chrome (${firstLine(err)}).`);
    return 2;
  }
  try {
    for (const name of names) {
      for (const [mode, run] of JOURNEYS[name]) {
        let worker;
        try {
          worker = await startWorker(mode, name === 'rsvp' ? prepareRsvpSite().dir : undefined);
        } catch (err) {
          if (err instanceof HarnessError) {
            console.error(`test-forms-journey: could not start the local Worker (${err.message}).`);
            return 2;
          }
          throw err;
        }
        try {
          await run(browser, worker);
        } catch (err) {
          check(false, `the ${name} journey stopped: ${firstLine(err)}`);
        } finally {
          await worker.stop();
        }
      }
    }
  } finally {
    await browser.close().catch(() => {});
    if (rsvpSite) {fs.rmSync(rsvpSite.dir, { recursive: true, force: true });}
  }
  console.log(`test-forms-journey: ${failures} failure(s)`);
  return failures ? 1 : 0;
}

main().then((code) => process.exit(code), (err) => {
  console.error(err);
  process.exit(1);
});
