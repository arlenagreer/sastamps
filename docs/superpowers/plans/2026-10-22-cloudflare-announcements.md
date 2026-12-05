# Cloudflare Hosting and Homepage Announcements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve sastamps.org from one Cloudflare Worker (release 1), then let Jim publish
homepage announcements that expire on their own (release 2).

**Architecture:**

- One Worker serves the unchanged `_site/` build as static assets.
- Release 2 adds announcement routes in the same Worker. D1 holds the announcements, and
  Cloudflare Access protects `/admin/`.
- The homepage banner is spliced into `index.html` at a marker comment by plain string
  replacement. If the announcement query fails, the static page is served unchanged.
- All logic lives in small pure ES modules under `worker/src/`, tested with `node:test` in
  the existing `tests/` glob. The Worker entry file is thin glue.

**Tech Stack:**

- Cloudflare Workers with static assets, D1, Access (One-time PIN) and the `send_email`
  binding.
- `wrangler` as a devDependency.
- Node 22 `node:test`, with WebCrypto for JWT checks.

**Spec:** `docs/superpowers/specs/2026-10-22-cloudflare-announcements-design.md`. Read it
first; it records every owner decision this plan relies on. Release 3 has its own spec:
`docs/superpowers/specs/2026-12-05-contact-rsvp-handler-design.md`.

> **Revised 2026-12-05**, after an independent review (Fable 5.1) and a re-check of
> Cloudflare's published limits (both recorded in the revision PR). The main changes:
> - Worker config now pins `html_handling: "none"` and a narrow `run_worker_first` list.
>   Without them every `.html` URL would 307 and the Worker would never run for the
>   homepage.
> - The apex→www and http→https redirects move to zone rules.
> - Release 2 sits behind an `ANNOUNCEMENTS_ENABLED` switch, so its tasks can merge before
>   go-live.
> - Hardening: the homepage fail-open path, JWT checks, CSRF, and the deploy job.
> - Operability tasks added.
> - Release 3 (contact form and RSVP handler) added.
> - The Blue-Chip Auction steps are removed; that banner comes down 2026-12-12.

## Global Constraints

- Zero recurring cost: free tier only, and nothing may enable a paid plan. Task 1 re-checks
  every limit used here against Cloudflare's current published limits.
- The build contract is unchanged: `npm run build` → `_site/`, verified by
  `scripts/check-site-build.js`. The build writes no tracked file.
- `bin/ci` is the merge gate. New tests go in `tests/*.test.mjs`, so `npm run test:unit`
  picks them up with no `bin/ci` edit. `eslint` must cover `worker/**/*.js` (Task 2 adds it).
- Canonical host: `https://www.sastamps.org/`. The apex redirects to it with a 301.
- Time zone `America/Chicago`. An announcement shows from 00:00 on `show_from` through
  23:59:59 on `show_until`, local time.
- Show at most **2** announcements, soonest-ending first.
- Sign-in allowlist: Jim and Arlen only. The emails live in the Worker secret
  `ADMIN_EMAILS` and in the Access policy, never in a tracked file.
- Everything Jim types is escaped at render time. Raw HTML is never accepted.
- Pages keep their `<meta>` CSP. Admin scripts load from `'self'`: no inline script and no
  CDN.
- **Worker invocation is narrow.** Static assets are free and unlimited, but every request
  that runs the Worker counts against the Free plan's 100,000/day cap. Past the cap the
  Worker answers 429 and does not fall back to the static file. So `run_worker_first`
  lists only the routes that need code (`/`, `/index.html`, `/api/*`,
  `/announcements/*`), never `true`, and a test enforces it.
- **URLs stay exactly as on GitHub Pages:** `html_handling: "none"`. The default
  (`auto-trailing-slash`) 307-redirects `/meetings.html` to `/meetings`, which breaks every
  canonical link.
- **Release 2 and 3 code ships dark.** It stays dark until the owner flips its switch
  (`ANNOUNCEMENTS_ENABLED`, `FORMS_ENABLED`, both `"false"` in `wrangler.jsonc` vars).
  Every route those releases add returns the site's 404 while its switch is off, and a test
  proves it.
- `wrangler` is pinned exact, and the lockfile is regenerated with real npm. It is excluded
  from the Dependabot `dependencies` group, so it updates on its own PR.

## Review Focus

1. **Hostile or messy text from the form** (`<script>`, `javascript:` links, curly quotes,
   emoji, 2,000 pasted characters): rendered inert and exactly as typed, or rejected with a
   clear message. Tests are in Tasks 6 and 9.
2. **The last day of a window and DST changes:** an announcement ending 2026-11-01 (the
   CDT→CST day) still shows at 23:30 Chicago time and is gone at 00:00. Test in Task 5.
3. **A slow or broken D1:** the homepage returns byte-identical to the static file within
   the timeout. Test in Task 7.
4. **Duplicate details-page addresses:** two announcements with the same headline get
   different slugs, and editing a headline never changes a published slug, because emailed
   links must keep working. Test in Task 9.
5. **A stale admin session:** a request with an expired, wrong-audience or non-allowlisted
   Access token is refused with 403 and changes nothing. Test in Task 8.

---

## Release 1: hosting move (nothing visible changes)

### Task 1: Verify Cloudflare facts and add the Worker that serves `_site/`

**Files:**

- Create: `wrangler.jsonc`, `worker/src/index.js`
- Create: `docs/cloudflare/limits.md`, recording each limit this plan uses, read from
  Cloudflare's docs with URL and date. Start from the 2026-12-05 re-check in the revision PR:
  - Workers Free: 100,000 requests/day (UTC), 10 ms CPU, 50 subrequests.
  - Static assets: free and unlimited; 20,000 files and 25 MiB per file.
  - D1 Free: 500 MB per database, 5 M rows read and 100 k written per day. Over the limit
    it errors, it does not bill.
  - Zero Trust Free: under 50 users. It needs a payment method on file, which is not
    charged.
  - Email Sending (public beta): on Free, only to verified destination addresses. It needs
    Cloudflare DNS and adds `cf-bounce` records, not apex MX. One Cloudflare page says it
    is paid-only, so **test it on this account** before relying on it.
  - Turnstile: free and unlimited.
  - Rate Limiting binding: generally available; its availability on Free is not stated, so
    test it.
  - Also record the API-token scopes Tasks 3 and 9 need.
- Modify: `package.json` (devDependency `wrangler`, pinned exact; script
  `"deploy:cf": "wrangler deploy"`)
- Test: `tests/worker-config.test.mjs`

**Interfaces:**

- Produces: the Worker `fetch(request, env)`. In release 1 it only returns
  `env.ASSETS.fetch(request)`, and later releases add routes. The apex→www 301 and
  http→https are **zone rules** (Task 4), not Worker code: for any path that is a static
  asset the Worker never runs, so a Worker redirect would miss nearly every request.

- [ ] **Step 1:** Read the docs and write `docs/cloudflare/limits-2026-10.md`. **If any
  limit makes the design cost money, STOP and report to the owner.**
- [ ] **Step 2: Write the failing test.** `tests/worker-config.test.mjs` parses
  `wrangler.jsonc` (strip comments) and asserts:
  - `assets.html_handling === "none"` and `assets.not_found_handling === "404-page"`;
  - `assets.run_worker_first` is an array and is never `true`. Each entry is one of `/`,
    `/index.html`, `/api/*` or `/announcements/*`;
  - `vars.ANNOUNCEMENTS_ENABLED` and `vars.FORMS_ENABLED` exist and are `"false"` on
    `main` until their go-live tasks.
- [ ] **Step 3:** Run `npm run test:unit` and expect FAIL (module not found).
- [ ] **Step 4:** Implement `index.js`. In `wrangler.jsonc` set:
  - `"name": "sastamps-site"`
  - `"main": "worker/src/index.js"`
  - `"assets": { "directory": "_site", "binding": "ASSETS", "html_handling": "none", "not_found_handling": "404-page", "run_worker_first": ["/", "/index.html"] }`
  - `"vars": { "ANNOUNCEMENTS_ENABLED": "false", "FORMS_ENABLED": "false" }`
  - `"compatibility_date"` set to the date of this task
- [ ] **Step 5:** Run `npm run test:unit` and expect PASS. Then run
  `npm run build && npx wrangler dev --local` and check each of these against
  `https://www.sastamps.org` with `curl -sI`:
  - `/`, `/index.html` and `/meetings.html` return 200 with the same content type;
  - `/meetings` and `/meetings/` return what Pages returns;
  - a missing path returns 404 with the site's `404.html` body.

  Under `html_handling: "none"`, if `/` does not serve `index.html` or an extensionless
  path differs from Pages, map it in the Worker (only `/` is routed to the Worker) and
  record the decision.
- [ ] **Step 6: Commit.**

### Task 2: Lint coverage and the host-comparison tool

**Files:**

- Modify: `package.json` `test:js` → `eslint 'js/**/*.js' 'worker/**/*.js'`. Add
  `"compare:hosts": "node scripts/compare-hosts.js"`.
- Modify: `eslint.config.js`, adding a `worker/**/*.js` block with Workers globals
  (`Response`, `Request`, `HTMLRewriter`, `crypto`, …) and no DOM globals. Without it ESLint
  reports the worker files as ignored.
- Create: `scripts/compare-hosts.js`
- Test: `tests/compare-hosts.test.mjs`

**Interfaces:**

- Produces: `compareHosts(a: string, b: string, paths: string[], fetchImpl = fetch) -> Promise<{path, a: {status, type, location, sha256, cacheControl}, b: {...}, same: boolean}[]>`
  - Fetch with `redirect: "manual"`, so a 301/307 is seen and its `Location` compared.
    Following redirects would hide exactly the URL change this tool exists to catch.
  - Compare status, content type, `Location`, and the SHA-256 of the GET body. Do not
    compare `content-length`: compression differs between hosts.
  - Report `cache-control` for information. Pages sends `max-age=600`.
- Produces: `defaultPaths(siteDir = "_site") -> string[]`, covering:
  - every sitemap URL;
  - every `.ics` under `data/calendar/` and `calendar/sapa-meetings.ics`;
  - three newsletter PDFs;
  - the extensionless and trailing-slash forms of three pages (`/meetings`, `/meetings/`, …);
  - `/does-not-exist`.
- The CLI prints one line per path, exits 1 on any `same:false`, and prints the totals.

- [ ] **Step 1: Write the failing test.** With a fake `fetchImpl`, identical responses
  yield `same:true`. A status, content-type or body-length difference yields `same:false`
  for that path only. `defaultPaths()` on a built `_site` includes `/`,
  `/calendar/sapa-meetings.ics` and `/does-not-exist`.
- [ ] **Step 2:** Run the test and expect FAIL.
- [ ] **Step 3:** Implement with `GET` and `redirect: "manual"`. Add a test: a fake host
  that answers 307 → `/meetings` differs from one that answers 200.
- [ ] **Step 4:** Run the test and expect PASS. Run `npm run test:js` with 0 errors.
- [ ] **Step 5: Commit.**

### Task 3: Deploy to Cloudflare from CI, in parallel with Pages

**Files:**

- Modify: `.github/workflows/ci.yml`.
  - In `test`, add a plain `actions/upload-artifact` of `_site` named `site`. The Pages
    artifact is a tar and is removed in Task 5.
  - Add a job `deploy-cloudflare` with `needs: test` and the same `if:` as the Pages job.
    Its steps:
    1. checkout (for `wrangler.jsonc` and `worker/`);
    2. setup-node 22;
    3. `npm ci`, so the pinned wrangler is used and `npx` never fetches the latest;
    4. download `site` into `_site/`;
    5. `npx wrangler deploy`, with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from
       repository secrets.
  - Pages stays as it is.

- [ ] **Step 1:** Arlen creates a Cloudflare API token, for this account only, with the
  scopes Task 1 recorded (at least Workers Scripts: Edit; custom domains and D1 may need
  more). He adds both secrets and **sets a reminder for the token's expiry date**.
  **Owner action: ask, never guess a token.**
- [ ] **Step 2:** Push the branch and merge through the gate. The `deploy-cloudflare` job
  succeeds.
- [ ] **Step 3:** Run `npm run compare:hosts -- https://www.sastamps.org https://sastamps-site.<acct>.workers.dev`
  and expect 0 differences. Record the output in the PR.
- [ ] **Step 4: In-browser UAT on `workers.dev`** (`/browse`):
  - Check the homepage, meetings modal, search, newsletter PDF, calendar download,
    contact form page and 404.
  - Expect 0 console errors.
- [ ] **Step 5: Commit** (workflow only).

### Task 4: DNS cutover runbook and execution (owner-run)

**Files:**

- Create: `docs/cloudflare/cutover-runbook.md`, with numbered steps and the exact record
  table below.

- [ ] **Step 1:** Write the runbook:
  1. Add the `sastamps.org` zone to Cloudflare (free plan). Confirm there is still no DS
     record at the registry (`dig +short DS sastamps.org` is empty; it was on 2026-12-05).
     **Do not enable Cloudflare DNSSEC until Task 5 is done**, because it would make
     rollback to Gandi unsafe.
  2. Create the records:
     - `www` as a Worker custom domain for `sastamps-site`;
     - the apex as a proxied record.
  3. Turn on **Always Use HTTPS**. Add a **Single Redirect rule**: host `sastamps.org`
     → `https://www.sastamps.org${path}`, 301, preserving the query string.
  4. Before switching, confirm that Cloudflare's edge certificates are **Active** for
     both `sastamps.org` and `www.sastamps.org`.
  5. At Gandi, set the nameservers to the two Cloudflare names. Lowering record TTLs at
     Gandi does **not** speed this up: the registry's delegation TTL governs, so allow up to
     24 h.
  6. Watch `dig +short NS sastamps.org` until it shows the Cloudflare names.
  7. Run `compare:hosts` between the live domain and `workers.dev` (expect 0 differences).
  8. Run the browser UAT again on the live domain. Include the `webcal://` subscribe link
     to `calendar/sapa-meetings.ics` from the homepage, and the apex and `http://`
     redirects.
  9. Set `workers_dev: false` and `preview_urls: false` in `wrangler.jsonc`, so the site
     and, later, its admin are reachable only through the zone (and behind Access).
  10. **Rollback:** restore the Gandi nameservers. This takes hours, not minutes. What
      keeps the site up meanwhile is GitHub Pages still deploying, with the Gandi records
      untouched, until Task 5.
- [ ] **Step 2:** Arlen executes it. Record the `dig` output, the `compare:hosts` totals
  and the UAT result in the runbook's log section.
- [ ] **Step 3: Commit** the runbook with its log.

### Task 5 (release 1, part b, one week after Task 4): Retire GitHub Pages

**Files:**

- **Keep `CNAME`.** It is not a deployed file (`SITE_FILES` in `scripts/lib/site.js`
  does not list it), but `scripts/build-sitemap.js` and `scripts/check-site-build.js`
  read it as the canonical host. Deleting it breaks the build. Leave it, and note in a
  comment that it no longer drives hosting.
- Modify: `.github/workflows/ci.yml` to remove the Pages artifact upload
  (`upload-pages-artifact`), the `deploy`/`github-pages` job and the Pages concurrency
  group. Keep the plain `site` artifact that `deploy-cloudflare` uses.
- Modify: `CLAUDE.md` and `README.md` deployment sections to say Cloudflare.

- [ ] **Step 1:** `grep -rn "github-pages\|deploy-pages\|upload-pages-artifact" --include=*.js --include=*.yml --include=*.md .`
  then update each hit.
- [ ] **Step 2:** `bin/ci` is green. Push, merge, and confirm `deploy-cloudflare` succeeds.
- [ ] **Step 3:** In the GitHub repo settings, turn Pages off (owner).
- [ ] **Step 4: Commit.**

### Task 5b: Operability for a volunteer maintainer

**Files:**

- Create: `docs/cloudflare/operations.md`

- [ ] **Step 1:** Write the doc:
  - **Who can sign in to Cloudflare.** Add a second account member (owner's choice), or
    record where the recovery codes live.
  - **The API token's expiry date**, with the matching Google Task.
  - **Cost guard.** No paid plan is ever enabled. The only payment method on file is the
    one Zero Trust requires for its free plan. Check Billing once a quarter (Google Task).
  - **What to do if the daily Worker cap is hit.** Static pages keep serving. Only `/`
    (the announcement path) and `/api/*` answer 429, until 00:00 UTC.
  - **How to roll back each release.**
- [ ] **Step 2:** Add a free uptime check on `https://www.sastamps.org/` and
  `/meetings.html` that emails Arlen. The repo's scheduled workflow is one option, but it
  uses Actions minutes; an external free monitor does not.
- [ ] **Step 3: Commit.**

---

## Release 2: announcements (ships only after the owner's go-live checklist)

**Ships dark.** `main` deploys on every merge. So every release-2 route
(`/api/admin/*`, `/admin/*`, `/announcements/*`, and the homepage injection) checks
`env.ANNOUNCEMENTS_ENABLED === "true"` first. Otherwise it serves exactly what release 1
serves: the static homepage, or the site's 404. Task 7 adds a test for the off state. Only
Task 13 flips the switch.

**Before Task 7 merges:**
- Arlen creates the D1 database (`npx wrangler d1 create sastamps-announcements`) and
  applies the migrations (`npx wrangler d1 migrations apply sastamps-announcements --remote`),
  so `wrangler deploy` never sees a binding to a database that does not exist.
- Migrations are applied by Arlen from his machine, never by CI.
- The real `database_id` is committed in `wrangler.jsonc`. It is not a secret.

### Task 6: Announcement window and text formatting (pure modules)

**Files:**

- Create: `worker/src/announcements/window.js`, `worker/src/announcements/format.js`
- Test: `tests/announcements-window.test.mjs`, `tests/announcements-format.test.mjs`

**Interfaces:**

- Produces: `chicagoDate(instant: Date) -> "YYYY-MM-DD"`, using `Intl.DateTimeFormat`
  with `timeZone: "America/Chicago"`.
- Produces: `isShowing(a: {status, show_from, show_until}, now: Date) -> boolean`:
  `status === "published"` and `show_from <= chicagoDate(now) <= show_until`.
- Produces: `isPast(a, now) -> boolean`: `chicagoDate(now) > show_until` or
  `status === "taken_down"`.
- Produces: `pickCurrent(list, now, max = 2) -> list`, filtered by `isShowing` and sorted
  by `show_until` ascending, then `id`.
- Produces: `formatText(text: string) -> string` (HTML) with these rules:
  - Escape `& < > " '` first.
  - A blank line splits paragraphs into `<p>`.
  - Single newlines become `<br>`.
  - `**x**` becomes `<strong>x</strong>`. This is the one markup, and only the toolbar
    produces it.
  - `https?://…` and bare email addresses become links:
    `<a href="…" rel="noopener">` for URLs and `mailto:` for emails. An `http:` link is
    kept as typed.
  - Nothing else becomes markup.

- [ ] **Step 1: Write the failing tests**:
  - `isShowing` for `show_until: "2026-11-01"`, at `2026-11-02T05:30:00Z` (23:30 CST
    Nov 1) → true, and at `2026-11-02T06:00:00Z` → false.
  - `show_from` boundary at `2026-03-08` (CST→CDT).
  - `pickCurrent` returns 2 of 3, soonest-ending first.
  - `formatText("<script>x</script>")` contains no `<script`.
  - `formatText("javascript:alert(1)")` produces no `<a`.
  - `formatText("Hi **Jim** see https://x.org/a?b=1&c=2")` equals
    `<p>Hi <strong>Jim</strong> see <a href="https://x.org/a?b=1&amp;c=2" rel="noopener">https://x.org/a?b=1&amp;c=2</a></p>`.
  - Curly quotes and emoji pass through unchanged.
  - A double blank line produces 2 `<p>`.
- [ ] **Step 2:** Run the tests and expect FAIL.
- [ ] **Step 3:** Implement both modules. Escape before linkifying, and match links on the
  escaped text with `&amp;` handled.
- [ ] **Step 4:** Run the tests and expect PASS.
- [ ] **Step 5: Commit.**

### Task 7: Banner rendering and homepage injection (fail-open)

**Files:**

- Create: `worker/src/announcements/render.js`, `worker/src/announcements/inject.js`
- Modify: `index.html`. Insert the line `<!-- announcements -->` directly before the
  `<!-- About Us Section -->` comment. The 2026 Blue-Chip banner that used to sit there comes
  down on 2026-12-12.
- Modify: `worker/src/index.js` so `/` and `/index.html` go through `serveHome`.
- Test: `tests/announcements-render.test.mjs`, `tests/announcements-inject.test.mjs`

**Interfaces:**

- Consumes: `formatText`, `pickCurrent` (Task 6).
- Produces: `renderBanner(a) -> string`. It produces the same markup and inline styles as
  the retired `#blue-chip-banner` block (`git show c44ad8d:index.html`, lines 156–170: a
  `--primary` box with a 2px `--accent` border, an `<h2>`, a `<p>` and `.btn` links). Copy
  that markup, with these changes:
  - `id="announcement-<id>"`
  - `<h2>` = escaped headline
  - `<p>` = `formatText(body)`
  - the button, only when `button_label` is set: its href is `button_url` (https only) or
    `/announcements/<slug>`.
- Produces: `injectBanners(html: string, banners: string[]) -> string`. It replaces
  `<!-- announcements -->` with the wrapped banners, or returns `html` unchanged when
  `banners` is empty or the marker is absent.
- Produces: `serveHome(request, env, now = new Date())`:
  1. If `ANNOUNCEMENTS_ENABLED !== "true"`, return `env.ASSETS.fetch(request)` and stop.
  2. Fetch the asset with the conditional headers (`If-None-Match`, `If-Modified-Since`)
     **stripped**. Otherwise a returning visitor's 304 would hide a new banner forever.
  3. Read the current announcements from a module-scope cache (60 s). On a miss,
     `Promise.race` the D1 query against a **300 ms** timeout.
  4. On any error or timeout, return the asset response untouched.
  5. Otherwise return the injected HTML with the original headers, except
     `content-length`, `ETag` and `Last-Modified`, plus `cache-control: no-store`.
  6. The whole function body is wrapped in `try { … } catch { return env.ASSETS.fetch(request) }`.
     That covers a missing `env.DB`, a throwing renderer, or any bug, not only D1.

- [ ] **Step 1: Write the failing tests:**
  - `renderBanner` escapes a `<b>` headline.
  - A `button_url` of `javascript:x` produces no button.
  - `injectBanners(html, [])` equals the input exactly.
  - `serveHome` returns a body **byte-identical** to the fake asset in each of these cases:
    - a fake `env.DB` that rejects;
    - one that never resolves (fake timer);
    - `env.DB === undefined`;
    - a renderer that throws;
    - `ANNOUNCEMENTS_ENABLED` unset or `"false"`.
  - An injected response carries no `ETag`, and the asset fetch it made carried no
    `If-None-Match`.
  - With one published current row, the body contains `id="announcement-1"` at the marker
    position, before `Celebrating Our Philatelic Heritage`.
- [ ] **Step 2:** Run the tests and expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests and expect PASS. Run `npm run test:site-build` (the marker
  comment must not break any check).
- [ ] **Step 5: Commit.**

### Task 8: Access token verification and the allowlist

**Files:**

- Create: `worker/src/auth.js`
- Test: `tests/worker-auth.test.mjs`

**Interfaces:**

- Produces: `verifyAccess(request, env, fetchJwks = defaultFetchJwks) -> Promise<{email} | null>`.
  - Read `Cf-Access-Jwt-Assertion`.
  - Verify RS256 against the JWKS from `https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`,
    with `crypto.subtle` and the key chosen by `kid`.
  - Pin `alg` to `RS256`: reject `none`, `HS256` and anything else before verifying.
  - Require all of these:
    - `iss === "https://" + env.ACCESS_TEAM_DOMAIN`;
    - `aud` includes `env.ACCESS_AUD`;
    - `exp > now` and `nbf <= now`, with 60 s skew;
    - the lowercased `email` exactly equals one trimmed, non-empty entry of the
      comma-separated `env.ADMIN_EMAILS`.
  - If `ACCESS_AUD`, `ACCESS_TEAM_DOMAIN` or `ADMIN_EMAILS` is missing or empty, return
    `null`.
  - Cache JWKS for 10 minutes in module scope. On an unknown `kid`, refetch once before
    failing, so Cloudflare's key rotation does not lock Jim out.

- [ ] **Step 1: Write the failing tests** with a test RSA key pair generated in the test
  and a fake JWKS:
  - A valid token for an allowlisted email resolves `{email}`.
  - Each of these resolves `null`:
    - a missing header, a bad signature, or an expired token;
    - `nbf` in the future, a wrong `iss` or a wrong `aud`;
    - `alg: none`, or an `HS256` token signed with the public key;
    - an email not on the list, or an email that is a substring of a listed one;
    - an empty or missing `ADMIN_EMAILS`, `ACCESS_AUD` or `ACCESS_TEAM_DOMAIN`.
  - An unknown `kid` triggers exactly one JWKS refetch. It succeeds if the refetched set
    has the key.
- [ ] **Step 2:** Run the tests and expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests and expect PASS.
- [ ] **Step 5: Commit.**

### Task 9: D1 schema, store and admin API

**Files:**

- Create: `worker/migrations/0001_announcements.sql`, `worker/src/announcements/store.js`,
  `worker/src/announcements/api.js`
- Modify: `wrangler.jsonc` to add the `d1_databases` binding `DB` (database
  `sastamps-announcements`) and `"migrations_dir": "worker/migrations"`.
- Modify: `worker/src/index.js` to route `/api/admin/*`. In order:
  1. Check the release switch: off returns 404.
  2. CSRF: every non-GET needs `Content-Type: application/json` and an `Origin` equal to
     `https://www.sastamps.org`, or it gets 403. Access authenticates by cookie, so this
     check is what stops another site from posting with Jim's session.
  3. `verifyAccess`: when it returns null, answer 403 JSON `{error:"forbidden"}`.
- Modify: `wrangler.jsonc` `run_worker_first` to add `/api/*` and `/announcements/*`.
- Test: `tests/announcements-api.test.mjs` (in-memory fake `DB` with the same `prepare().bind().all()/run()/first()` surface)

**Interfaces:**

- Schema `announcements`:
  - `id INTEGER PK`
  - `slug TEXT UNIQUE NOT NULL`
  - `headline TEXT NOT NULL`
  - `body TEXT NOT NULL`
  - `button_label TEXT`, `button_url TEXT`, `details TEXT`
  - `show_from TEXT NOT NULL`, `show_until TEXT NOT NULL`
  - `status TEXT NOT NULL CHECK(status IN ('draft','published','taken_down'))`
  - `created_by`, `created_at`, `updated_by`, `updated_at`
  - `last_notice_error TEXT`
- Produces in `store.js`: `listAll(db)`, `listCurrent(db)` (status published), `getById(db, id)`,
  `getBySlug(db, slug)`, `insert(db, a, actor)`, `update(db, id, patch, actor)`,
  `setStatus(db, id, status, actor)`, `setNoticeError(db, id, msg)`.
- Produces in `api.js`, `handleAdmin(request, env, user) -> Response`:
  - `GET /api/admin/announcements` → `{items}`
  - `POST /api/admin/announcements` → `201 {item}`
  - `PUT /api/admin/announcements/:id` → `{item}`
  - `POST /api/admin/announcements/:id/takedown` → `{item}`
- Produces `validate(input) -> {ok, errors: {field: message}}`:
  - headline is 1–100 characters
  - body is 1–500
  - details is ≤ 5000
  - `button_label` is ≤ 30, and a label requires a `button_url` or details
  - `button_url` must parse as `https:`
  - dates are `YYYY-MM-DD`, with `show_from <= show_until`
  - `show_until` must be today or later in Chicago time
- Produces `makeSlug(headline, existing: Set) -> string`: lowercase ASCII words joined by
  `-`, at most 60 characters, with `-2`, `-3` and so on appended on collision.
  - A headline with no ASCII letters (all emoji, say) falls back to `announcement`.
  - The slug is set at insert and **never changed by update**.
  - The insert retries once on a UNIQUE-constraint error, for two saves at the same moment.

- [ ] **Step 1: Write the failing tests:**
  - `validate` rejects each rule above with a field-named message.
  - A 2,000-character body gets `errors.body`.
  - Two inserts with the same headline get `slug` and `slug-2`.
  - An update that changes the headline keeps the slug.
  - A takedown sets status and `updated_by`.
  - `handleAdmin` with `user = null` (via the index route) → 403, and the row count is
    unchanged.
  - A POST with a valid user but a foreign `Origin`, or a `text/plain` body, gets 403, and
    nothing is written.
  - With `ANNOUNCEMENTS_ENABLED` off, every `/api/admin/*` route returns 404.
  - An all-emoji headline gets a non-empty slug.
- [ ] **Step 2:** Run the tests and expect FAIL.
- [ ] **Step 3:** Implement. (The remote database already exists: see the release preface.)
- [ ] **Step 4:** Run the tests and expect PASS.
- [ ] **Step 5: Commit.**

### Task 10: Notice email to Arlen

**Files:**

- Create: `worker/src/notify.js`
- Modify: `wrangler.jsonc` to add `send_email` binding `NOTIFY`, restricted to the
  verified destination. Modify `api.js` to call `notifyOwner` after each successful
  write.
- Test: `tests/worker-notify.test.mjs`

**Interfaces:**

- Produces: `buildNotice({action, actor, item, siteUrl}) -> {subject, text}`. The subject
  is `SAPA site: <actor> <published|edited|took down> "<headline>"`. The text gives the
  headline, the dates, and the details link if there is one.
  - CR and LF are stripped from every header value.
  - A non-ASCII subject is RFC 2047-encoded.
- Delivery uses Cloudflare **Email Sending**, which is in public beta on 2026-12-05. On the
  Free plan it sends only to verified destination addresses, which is all this needs. It
  requires Cloudflare DNS and adds `cf-bounce` records, not apex MX.
- `notify.js` takes the message constructor and sender as parameters, so `node:test` never
  imports `cloudflare:email`. Release 3's form handler reuses this module.
- Produces: `notifyOwner(env, notice) -> Promise<{ok, error?}>`. It never throws. On
  failure it calls `setNoticeError`, and the publish still returns success.

- [ ] **Step 1: Write the failing tests:**
  - The subject names the actor's email and the action.
  - With a fake `NOTIFY.send` that rejects, the API still returns 201, and
    `last_notice_error` is set on that row.
  - A headline containing `\r\nBcc: x@y` produces a subject with no line break.
- [ ] **Step 2:** Run the tests and expect FAIL.
- [ ] **Step 3:** Implement. If Task 1's limits file says `send_email` cannot work here,
  use the free fallback recorded there behind the same `notifyOwner` signature.
- [ ] **Step 4:** Run the tests and expect PASS.
- [ ] **Step 5: Commit.**

### Task 11: Details pages

**Files:**

- Create: `worker/src/announcements/details.js`
- Modify: `worker/src/index.js` to route `GET /announcements/:slug`.
- Test: `tests/announcements-details.test.mjs`

**Interfaces:**

- Consumes: `getBySlug`, `isPast`, `formatText`.
- Produces: `renderDetailsPage(shellHtml, a, now) -> string`. The shell is `404.html`
  from `env.ASSETS`.
  - Replace the content of its `<main id="main-content">` with an `<h1>` (headline), the
    formatted details (or the body if there are no details), and the show dates.
  - When `isPast`, add a banner reading **"This event has passed."**
  - Set `<title>` to `<headline> - San Antonio Philatelic Association`.
  - Remove the shell's `<meta name="robots" content="noindex">` and its 404-only styles.
    A published details page is meant to be found; a past one keeps `noindex`.
- Route rules:
  - a published or past announcement returns 200;
  - a draft, or a published one whose `show_from` is in the future, returns 404 (the
    site's 404 page);
  - an unknown slug returns 404.

- [ ] **Step 1: Write the failing tests** covering:
  - the route rules;
  - the past-event banner;
  - the title;
  - an escaped headline;
  - the shell's header and footer kept.
- [ ] **Step 2:** Run the tests and expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests and expect PASS.
- [ ] **Step 5: Commit.**

### Task 12: Admin page

**Files:**

- Create: `admin/index.html` (deployed at `/admin/`; site header and footer; form;
  list; preview pane), `js/pages/admin.js` (bundled by esbuild like other pages; imports
  `formatText` and `renderBanner` from `worker/src/announcements/`).
- Modify: `esbuild.config.js` to add the `admin` entry.
- Modify: `scripts/lib/site.js`, `scripts/build.js` and `scripts/build-sitemap.js`.
  - Today the build copies only root pages (`scripts/build.js`), so add `admin/` to the
    deployed directories.
  - Exclude it from the sitemap.
  - Add `robots.txt` `Disallow: /admin/`.
- Modify: `package.json` `test:html` and `scripts/check-inline-scripts.js`, so `admin/*.html`
  is validated like the root pages.
- Modify: `wrangler.jsonc` `run_worker_first`, adding `/admin/*` only if the admin page
  needs the switch check. Otherwise Access alone guards the static page, and the API is what
  matters.
- Test: `tests/admin-page.test.mjs` (static checks), plus the UAT below.

**Interfaces:**

- Consumes: the Task 9 API and the Task 6/7 renderers.
- The preview calls the **same** `renderBanner` the Worker uses. No second renderer.

- [ ] **Step 1: Write the failing test.**
  - `admin/index.html` has no inline `<script>` and no `on*=` attributes.
  - It loads `/dist/js/admin.min.js` (an absolute path, since the page lives at
    `/admin/`).
  - The sitemap excludes `/admin/`.
  - `robots.txt` disallows it.
- [ ] **Step 2:** Run the test and expect FAIL.
- [ ] **Step 3:** Implement.
  - **Form:** headline, text (with a **Bold** button that wraps the selection in `**`),
    optional button (none / web link / details page with a details textarea), and two
    date pickers.
  - **Preview:** updates live.
  - **Buttons:** Save draft, Publish, Edit, Take down (with a confirm).
  - **Errors:** shown next to their fields from `validate` errors.
  - **List:** current, upcoming and past announcements, with any `last_notice_error`.
  - **Expired sign-in:** Access answers an expired session with a redirect that `fetch`
    cannot follow under `connect-src 'self'`. So the form keeps the draft in localStorage
    on every change, and when a save fails it says "Your sign-in expired. Your text is
    kept. Sign in again" with a link that reloads `/admin/`.
- [ ] **Step 4:** Run `bin/ci` and expect green.
- [ ] **Step 5: Committed browser spec plus in-browser UAT.**
  - Run `wrangler dev --local` with a test `ADMIN_EMAILS` and a stubbed `verifyAccess`.
    The stub is the env flag `DEV_FAKE_ACCESS_EMAIL`, honoured only when
    `env.ENVIRONMENT === "dev"` **and** the request host is `localhost` or `127.0.0.1`.
    A test proves production ignores it.
  - Add `scripts/test-announcement-journey.js`, a puppeteer script like
    `scripts/test-lot-list-journey.js`, as a `bin/ci` lane. It covers the main path: steps
    1, 2 and 5 below.
  - Walk Jim's whole flow in the browser:
  1. Create and preview.
  2. Publish; the homepage shows it.
  3. Edit; the homepage changes.
  4. Open the details page.
  5. Take it down; it's gone from the homepage, and the details page says "This event has
     passed".
  6. Set `show_until` to yesterday; it's hidden.

  Expect 0 console errors.
- [ ] **Step 6: Commit.**

### Task 13: Access setup and go-live (owner-gated)

**Files:**

- Create: `docs/cloudflare/announcements-go-live.md`

- [ ] **Step 1:** Write the doc:
  - **Access:** a Zero Trust free team; a self-hosted application on
    `www.sastamps.org/admin/*` and `/api/admin/*`; the One-time PIN login method; a policy
    allowing only Jim's and Arlen's emails. Set the application's cookie to SameSite=Strict
    and HttpOnly.
  - **Payment method.** Activating the Zero Trust free plan asks for one. It is not
    charged. Tell the owner before he starts.
  - **Variables.** Commit the AUD tag (`ACCESS_AUD`) and the team domain
    (`ACCESS_TEAM_DOMAIN`) under `vars` in `wrangler.jsonc`; they are not secrets. A value
    set only in the dashboard is wiped by the next CI deploy.
  - **Sign-in emails.** One-time PINs come from `noreply@notify.cloudflare.com`. Jim
    should add it to his contacts.
  - **Secret:** set `ADMIN_EMAILS` via `wrangler secret put`.
  - **The owner's go-live checklist, verbatim from the spec:** tell the Board, confirm
    with Jim and send the how-to, and do a test post on the live site.
- [ ] **Step 2:** Flip `ANNOUNCEMENTS_ENABLED` to `"true"` in a one-line PR. Arlen
  completes the checklist and the live test post. Verify:
  - `/admin/` without a session redirects to the Access login;
  - `curl -X POST /api/admin/announcements` without a token returns 403, on `www`, on the
    apex, and on the `workers.dev` host (which should no longer resolve to the Worker);
  - the test post appears on and disappears from `https://www.sastamps.org/`, checked
    with a cache-busted URL.
- [ ] **Step 3:** Draft the how-to email to Jim, with screenshots of the form and the
  preview. Send it **only with the owner's OK**, using the SAPA CC/BCC pattern.
- [ ] **Step 4: Done** when Jim publishes his first real announcement himself.

---

## Release 3: the site handles the contact form and RSVPs

Spec: `docs/superpowers/specs/2026-12-05-contact-rsvp-handler-design.md`. Release 3 depends
on release 1 and on Task 10's `notify.js`. It does **not** depend on Access or on the rest of
release 2, so the owner may order it before Tasks 6–13 (see the spec's decisions). If it
goes first, build Task 10's `notify.js` as its first step. It ships dark behind
`FORMS_ENABLED`.

### Task 14: Form validation (pure module)

**Files:** create `worker/src/forms/validate.js`; test `tests/forms-validate.test.mjs`.

- Produces `validateContact(fields)` and `validateRsvp(fields, meetings)`, each returning
  `{ok, clean, errors}`.
  - The rules are the spec's field allowlist and lengths, and unknown fields are dropped.
  - CR and LF are rejected in name, subject and email.
  - `meeting` must match a meeting in the deployed `data/meetings/meetings.json`.
- Tests:
  - every rule;
  - `to`, `_cc`, `_replyto` and `bcc` in the input never reach `clean`;
  - a filled `_honey` gives `{ok: true, spam: true}`.

### Task 15: Turnstile and rate limit

**Files:** create `worker/src/forms/guard.js`; test `tests/forms-guard.test.mjs`.

- Produces `verifyTurnstile(token, ip, secret, fetchImpl)`, which POSTs to
  `https://challenges.cloudflare.com/turnstile/v0/siteverify`, and
  `checkRate(env, ip)`.
  - `checkRate` uses the Rate Limiting binding if Task 1 found it works on Free.
    Otherwise it keeps a D1 counter: 5 per 10 minutes per IP.
- A daily email cap (100) is kept in D1.
- Tests:
  - a missing, an invalid and a valid token;
  - siteverify timing out, which fails closed if the owner chose that;
  - the 6th post in the window is refused;
  - past the cap, a submission is stored but not emailed, and one notice goes out.

### Task 16: Endpoints, record-before-send and retention

**Files:**

- Create: `worker/migrations/0002_submissions.sql` and `worker/src/forms/handler.js`.
- Modify: `worker/src/index.js`, adding `POST /api/contact` and `POST /api/rsvp`, a
  scheduled handler, and a daily Cron Trigger in `wrangler.jsonc`.
- Test: `tests/forms-handler.test.mjs`.

- Each POST goes through these steps in order:
  1. the switch check (404 when off);
  2. method (405 if not POST) and body size (16 KB);
  3. form-encoded parsing;
  4. validation;
  5. the honeypot;
  6. Turnstile;
  7. the rate limit;
  8. insert the row as `pending`;
  9. `notify` (Task 10's module);
  10. update the row to `sent` or `failed`;
  11. reply with the FormSubmit-shaped JSON, or 303 for `Accept: text/html`.
- Tests:
  - a rejecting send leaves the row `failed` and replies `success:"false"`;
  - a resolving send leaves the row `sent`;
  - a no-JS post gets 303 to `#sent` or `#not-sent`;
  - no CORS headers;
  - the cron deletes only rows older than 90 days.

### Task 17: Switch the pages over

**Files:** `js/config/form-relay.js`, `contact.html`, `meetings.html`, `js/pages/contact.js`,
`js/modules/rsvp-dialog.js`, `scripts/check-site-build.js`, `tests/form-relay.test.mjs`.

- Make the page changes listed in the spec ("Page changes"), including:
  - the CSP edits: drop `formsubmit.co`, add Turnstile;
  - the Turnstile widget;
  - replacing the FormSubmit build checks with "no deployed file mentions `formsubmit.co`
    or the owner's Gmail address".
- Extend the existing browser lane for the contact page and add one for the RSVP dialog.
  Both run against `wrangler dev --local` with a fake notifier.
- Land it in the same change that flips `FORMS_ENABLED` to `"true"`, after the live `curl`
  checks in Task 18 step 1.

### Task 18: Cutover (owner-gated)

- [ ] **Step 1:** Arlen deploys a staging copy with `npx wrangler deploy --env staging`.
  It is a separate Worker (`sastamps-site-staging`) on its own `workers.dev` address, with
  `FORMS_ENABLED="true"` and its own D1 database, and Task 16 adds that `env.staging` block.
  Against it, `curl` a `[SAPA UAT test]` contact message and an RSVP. Each arrives with the
  right Reply-To. Then delete the staging Worker.
- [ ] **Step 2:** Merge Task 17. Then check on the live domain:
  - a real contact message and a real RSVP;
  - the no-JS post;
  - a honeypot post, which sends nothing;
  - a burst, which gets rate-limited.
- [ ] **Step 3:** Leave FormSubmit activated for 30 days, then retire it. Add a Google Task
  for that date.
