# Cloudflare free-plan limits this design relies on

Read from Cloudflare's docs on **2026-12-05**. Nothing here makes the design cost
money; every limit below blocks or errors at the cap instead of billing.

| Limit | Value | Source |
| --- | --- | --- |
| Workers Free requests | 100,000/day, resets 00:00 UTC; over it returns Error 1027 | https://developers.cloudflare.com/workers/platform/limits/ |
| Workers Free CPU | 10 ms per HTTP request | same |
| Subrequests | 50 per invocation | same |
| Static assets | 20,000 files per Worker version, 25 MiB per file | same |
| Static asset requests | "free and unlimited"; only requests that invoke the Worker are billed | https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/ |
| `run_worker_first` routes over the cap | Free tier gets 429 instead of falling back to assets | same |
| D1 Free | 500 MB per database, 5 GB per account, 10 databases, 5 M rows read/day, 100 k rows written/day, 50 queries per invocation. Over a limit it errors; it does not bill | https://developers.cloudflare.com/d1/platform/limits/ and https://developers.cloudflare.com/d1/platform/pricing/ |
| Zero Trust Free | Teams under 50 users, $0. Onboarding asks for a payment method that is not charged on Free (official docs; one third-party article says no card, unverified) | https://developers.cloudflare.com/cloudflare-one/setup and https://www.cloudflare.com/plans/zero-trust-services/ |
| Email Sending | On Workers Free, only to verified destination addresses in the account; any other recipient needs Workers Paid (3,000/month included, then $0.35 per 1,000). The pricing page does not say "beta". **Still to test on this account before relying on it.** | https://developers.cloudflare.com/email-service/platform/pricing/ |
| Turnstile Free | $0, unlimited verifications, 20 widgets per account, 10 hostnames each | https://developers.cloudflare.com/turnstile/plans/ |
| Rate Limiting binding | `period` must be 10 or 60 seconds; needs wrangler 4.36.0+. The page states neither GA status nor Free-plan availability. **Test it on this account.** | https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ |

Changes from the brief's starting values: none to the numbers. D1 rows/day came from the
pricing page rather than the limits page. Still open (cannot be settled from docs, need the
account): Email Sending on Free, Rate Limiting binding on Free.

## API-token scopes for Tasks 3 and 9

Names per https://developers.cloudflare.com/fundamentals/api/reference/permissions/ (the
dashboard shows either "Edit" or "Write" naming; pick the one it offers):

- Account: Workers Scripts (Edit/Write), D1 (Edit/Write), Turnstile (Edit/Write),
  Access: Apps and Policies (Edit/Write), Email Routing Addresses (Edit/Write).
- Zone: Workers Routes (Edit/Write), DNS (Edit/Write), Single Redirect / Dynamic URL
  Redirects (Edit/Write), Transform Rules (Edit/Write) for the `/` URL rewrite,
  Email Routing Rules (Edit/Write).
- The docs list no email-sending permission; confirm the scope when testing Email Sending.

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

### The bare `/` gate: outcome 2

Under `html_handling: "none"`, a request to `/` **invokes the Worker** locally (the
asset is `/index.html`, so `/` has no exact match). So until Task 4b proves otherwise,
the Worker maps `/` to `/index.html`. Such views count against the 100,000/day cap.
The planned remedy is a free zone URL-rewrite rule `/` to `/index.html` ahead of the
Worker. It does not apply on `workers.dev`, so it is tested in Task 4b on the live zone.
Local `wrangler dev` is the only evidence here; production behaviour is re-checked then.
If Task 4b finds no Worker-free route, stop before Task 5 and put Decision B to the owner.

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
