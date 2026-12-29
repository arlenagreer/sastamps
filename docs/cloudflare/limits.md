# Cloudflare free-plan limits this design relies on

Read from Cloudflare's docs on **2026-12-05**. Nothing here makes the design cost
money; every limit below blocks or errors at the cap instead of billing.

| Limit | Value | Source |
| --- | --- | --- |
| Workers Free requests | 100,000/day, resets 00:00 UTC. Over the daily cap, requests that run the Worker fail with an error (Cloudflare documents Error 1027, or 429 on `run_worker_first` routes) until 00:00 UTC; exact behaviour is untested | <https://developers.cloudflare.com/workers/platform/limits/> |
| Workers Free CPU | 10 ms per HTTP request | same |
| Subrequests | 50 per invocation | same |
| Static assets | 20,000 files per Worker version, 25 MiB per file | same |
| Static asset requests | "free and unlimited"; only requests that invoke the Worker are billed | <https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/> |
| `run_worker_first` routes over the cap | 429 instead of falling back to assets (see the row above) | same |
| D1 Free | 500 MB per database, 5 GB per account, 10 databases, 5 M rows read/day, 100 k rows written/day, 50 queries per invocation. Over a limit it errors; it does not bill | <https://developers.cloudflare.com/d1/platform/limits/> and <https://developers.cloudflare.com/d1/platform/pricing/> |
| Zero Trust Free | Teams under 50 users, $0. Onboarding asks for a payment method that is not charged on Free (official docs; one third-party article says no card, unverified) | <https://developers.cloudflare.com/cloudflare-one/setup> and <https://www.cloudflare.com/plans/zero-trust-services/> |
| Email Sending | On Workers Free, only to verified destination addresses in the account; any other recipient needs Workers Paid (3,000/month included, then $0.35 per 1,000). The pricing page does not say "beta". **Works on this account: tested 2026-12-06, see "Task 4b" below.** | <https://developers.cloudflare.com/email-service/platform/pricing/> |
| Turnstile Free | $0, unlimited verifications, 20 widgets per account, 10 hostnames each | <https://developers.cloudflare.com/turnstile/plans/> |
| Rate Limiting binding | `period` must be 10 or 60 seconds; needs wrangler 4.36.0+. The page states neither GA status nor Free-plan availability. **Not tested and not used**: the form handler counts in D1 instead (see "Task 4b" below). | <https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/> |

Changes from the brief's starting values: none to the numbers. D1 rows/day came from the
pricing page rather than the limits page. Email Sending on Free was settled on the account
on 2026-12-06 (works). The Rate Limiting binding on Free stays untested, because nothing
uses it.

## API-token scopes (CI deploy token only)

Cloudflare's docs name a dashboard template, **Edit Cloudflare Workers** (Account API
tokens, Custom, Permission policies), and do not list its individual permissions
(<https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/>). Prefer a
custom token with the smallest set `wrangler deploy` needs, since
`CLOUDFLARE_ACCOUNT_ID` is also set:

- Account: **Workers Scripts: Edit** (Edit/Write, whichever the dashboard offers).
- Account: **Account Settings: Read**. Add further read-only scopes only if a deploy
  fails and names one (verify on the first real deploy; the exact minimal set is not
  documented).
- Limited to this one account (no other accounts, no zones), with an **expiry date**.
- Add **D1: Edit** only when a later task runs migrations from CI.

Everything else (DNS, Single Redirect and Transform rules, Access, Turnstile, Email
Routing and Sending) is done signed in to the dashboard, with **no stored token**.

## Worker invocation checks (wrangler 4.171.0, `wrangler dev --local`, 2026-12-05)

Method: a temporary Worker logged `WORKER-INVOKED <path>` on every call and added an
`x-worker: 1` header; the instrumentation was removed before commit. `_site/` from
`npm run build`; `html_handling: "none"`, `not_found_handling: "404-page"`.

| Path | Local result | Worker invoked? |
| --- | --- | --- |
| `/index.html`, `/meetings.html` | 200 `text/html; charset=utf-8` | no |
| `/` | 200, body byte-identical to `index.html` | **yes** |
| `/meetings` | 200, identical to `meetings.html` | yes |
| `/meetings/` | 404 with `404.html` body | yes |
| `/nonexistent-xyz` | 404, body identical to `404.html` | yes |
| `/api/ping`, `/admin/` (no asset) | reached the temporary Worker route | yes |

### Browser navigations: `assets_navigation_has_no_effect` (found 2026-12-05)

The table above was measured with plain `curl`, which sends no `Sec-Fetch-Mode` header.
Browsers send `Sec-Fetch-Mode: navigate` when they open a page. Since compatibility date
2025-04-01, with `not_found_handling` set, Cloudflare answers such a request for a path
with no exact file from `not_found_handling` and **never runs the Worker**
([routing docs](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/)).
So on the first `workers.dev` deploy, `/` and `/meetings` returned the 404 page in a
browser while `curl` got 200, and the live smoke check failed on the homepage.

`wrangler.jsonc` therefore sets `"compatibility_flags": ["assets_navigation_has_no_effect"]`.
Measured with `wrangler dev --local` and `curl -H 'Sec-Fetch-Mode: navigate'`: without the
flag `/` and `/meetings` return 404; with it they return 200, and `/meetings/` and
unknown paths still return 404. `tests/worker-config.test.mjs` requires the flag. Any
future invocation check must include a navigation request, or a browser run.

### The bare `/` gate: outcome 2, solved by a zone rule (2026-12-29)

Under `html_handling: "none"`, a request to `/` **invokes the Worker** locally (the
asset is `/index.html`, so `/` has no exact match), and such views count against the
100,000/day cap. The remedy is a free zone URL-rewrite rule, `/` to `/index.html`, ahead of
the Worker: "Bare / to /index.html (Task 4b test)" in the `sastamps.org` zone.

**Tested on the live zone on 2026-12-29: it works, and the rule stays on.** Method: the
dashboard's real-time log for `sastamps-site`, which lists each Worker invocation, while
`curl -H 'Sec-Fetch-Mode: navigate'` requested each path three times per run with a marker
in the query string. `/meetings` is the control that must always appear.

| Path | Rule off (1 run): in the Worker log | Rule on (2 runs): in the Worker log |
| --- | --- | --- |
| `/` | 3 of 3 | **0 of 6** |
| `/meetings` (control) | 3 of 3 | 6 of 6 |
| `/index.html`, `/meetings.html` | 0 of 3 each | 0 of 6 each |

With the rule on, `/` returned 200 with a body identical to `/index.html`, the apex and
`http://` redirects still ended at `https://www.sastamps.org/`, and the live smoke check
passed (19 passed, 0 failed, 3 content-freshness warnings). So Decision B is not needed.

The Worker keeps its own `/` mapping. It is the fallback if the rule is ever off, and
`workers.dev` (staging) has no zone rules. If a later release needs the Worker to handle `/`
(edge injection, `HOME_INJECTION`), turn the rule off first.

### Extensionless paths

Live GitHub Pages (`curl -sI`, 2026-12-05): `/meetings` 200 (25133 bytes, same as
`/meetings.html`), `/meetings/` **404** (12008 bytes, the 404 page), unknown path 404.
The Worker matches Pages exactly: `/x` serves `/x.html` when it exists, `/x/` and
unknown paths return the 404 page with status 404. (The brief suggested also mapping
`/x/`; Pages does not, so we do not.) Only these rarely used forms reach the Worker.

### wrangler config finding

wrangler 4.171.0 rejects `"run_worker_first": []` ("must provide at least 1 rule") and a
negative-only list (`["!/*"]`). So `wrangler.jsonc` omits the key (default: assets first,
Worker only for unmatched paths). `tests/worker-config.test.mjs` treats absent as empty.

## Task 4b: Email Sending on this account (2026-12-06)

Tested on the live zone after the nameserver switch, on the **Workers Free** plan.

- **Email Routing is enabled on `sastamps.org`.** DNS now holds MX `route1`, `route2` and
  `route3.mx.cloudflare.net`, SPF `include:_spf.mx.cloudflare.net`, and the DKIM key
  `cf2024-1`. The owner's address is a verified destination.
- **A throwaway Worker sent mail.** It had an unrestricted `send_email` binding and sent
  one raw MIME message (built by hand, as `worker/src/notify.js` does) with
  `From: noreply@sastamps.org` and `Reply-To` set to a visitor-style address, to the
  verified destination.
- **It arrived in the Gmail inbox**, not spam, with DKIM pass (`d=sastamps.org`,
  `s=cf2024-1`) and SPF pass. The `Reply-To` header arrived unchanged, so replying goes to
  the visitor.
- **The spike Worker was deleted** afterwards. The site Worker was never touched.
- **Rate Limiting binding: not tested.** The plan does not use it: its 10- or 60-second
  period cannot express "5 per 10 minutes", so the form handler counts in D1
  (`rate_hits`).

Result: release 3 may proceed. The spec's Decision 4 (a fallback provider if Email
Sending failed) is moot.
