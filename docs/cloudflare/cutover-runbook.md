# Cloudflare DNS cutover runbook

Moves `sastamps.org` and `www.sastamps.org` from GitHub Pages to the Cloudflare Worker
`sastamps-site` (free plan only). Owner-run: Arlen holds the Gandi account (registrar and
current DNS host). Phases 1 to 3 ran on 2026-12-06 and step 9 (Task 4b) on 2026-12-29 (see
the Log).

Related: [limits.md](limits.md) for the free-plan limits and the bare `/` finding;
`npm run compare:hosts -- <a> <b>` for the host comparison.

## Current DNS (read-only lookups, 2026-12-06 00:35 UTC)

Looked up with `dig +short` against public resolvers. The design notes said the zone has
no MX, TXT or CAA records. Confirmed: all three are empty, and so are apex AAAA and DS.

| Name | Type | Today (Gandi) | On Cloudflare |
| --- | --- | --- | --- |
| `sastamps.org` | NS | `ns-81-b.gandi.net.`, `ns-181-c.gandi.net.`, `ns-78-a.gandi.net.` | the two Cloudflare names assigned when the zone is added |
| `sastamps.org` | A | `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153` (GitHub Pages) | phase 1: the same four Pages IPs, **grey cloud (DNS only)**. Phase 3: one proxied (orange cloud) placeholder `192.0.2.1`, so the redirect rule can run; visitors never reach that address |
| `sastamps.org` | AAAA | none | none (the `www` CNAME alone carries the Pages IPv6 addresses) |
| `www.sastamps.org` | CNAME | `arlenagreer.github.io.` (resolves to the four Pages IPv4 and four Pages IPv6 addresses) | phase 1: CNAME to `arlenagreer.github.io`, **grey cloud (DNS only)**. Phase 3: deleted and replaced by a Worker custom domain for `sastamps-site` (Cloudflare creates the record) |
| `sastamps.org` | MX | none | none (the domain receives no mail) |
| `sastamps.org` | TXT | none | none |
| `sastamps.org` | CAA | none | none |
| `sastamps.org` | DS | none | none (do not enable DNSSEC yet, see step 1) |

Recheck before you start (step 0); if anything differs, add it to the Cloudflare zone
before the nameserver switch or it will stop resolving.

**Why three phases.** Cloudflare issues Universal SSL certificates and accepts Worker
custom domains only once the zone is **active**, which happens after the nameserver
switch. So the zone is first made a faithful, DNS-only copy of Gandi (GitHub Pages keeps
serving with its own certificate and nothing changes for visitors), then switched, then
moved to the Worker.

## Phase 1: before the switch (zone pending, site unchanged)

0. **Recheck the records.** Run `dig +short A`, `AAAA`, `MX`, `TXT`, `CAA`, `NS` and `DS`
   for `sastamps.org`, and `CNAME` for `www.sastamps.org`. Compare with the table above.
   Export the zone file from Gandi and keep it for rollback. **If a DS record now exists
   at the registry, STOP and ask Arlen**: switching nameservers with a DS record that
   Cloudflare does not know breaks resolution.
1. **Add the zone.** In Cloudflare, add `sastamps.org` on the free plan. It stays
   "pending" until step 5. **Do not enable Cloudflare DNSSEC until Task 5 is done**,
   because it would make rollback to Gandi unsafe.
2. **Recreate the records exactly, all DNS-only (grey cloud).** Cloudflare may offer to
   import by scanning; check the result against the table.
   - Apex `A` records: `185.199.108.153`, `185.199.109.153`, `185.199.110.153`,
     `185.199.111.153`.
   - `www` `CNAME`: `arlenagreer.github.io`.

   **Check before step 4:** Cloudflare's import or scan can bring A and CNAME records in
   as **proxied** (orange cloud) by default. Open every imported record and confirm each
   shows a **grey cloud (DNS only)**; switch any orange one to grey. Do not switch
   nameservers while any record is orange.

   Grey cloud matters: GitHub Pages must keep answering directly with its own
   certificate. If either record were proxied now, Cloudflare would present a certificate
   that does not exist yet.
3. **Prepare, do not rely on, the rules.** Create or draft these now; they only act on
   **proxied** traffic, so they do nothing while the records are grey:
   - **Always Use HTTPS** on (SSL/TLS, Edge Certificates).
   - **Single Redirect rule**, matching both schemes (no scheme condition) with host
     equal to `sastamps.org`: dynamic redirect to `https://www.sastamps.org${path}`
     (use the concat expression with the query string), status 301, preserve the query
     string. Because it matches `http://` and `https://` alike, the `http://sastamps.org/`
     case lands on `https://www.sastamps.org/` in a single 301; Always Use HTTPS covers
     `http://www.sastamps.org/`.
   - The URL Rewrite rule from step 9 (phase 3), in draft only.

   **Turn off every zone feature that rewrites HTML**, because the Worker serves bytes
   that must match Pages. In the dashboard: Security, Settings, **Email Address
   Obfuscation** off (Scrape Shield); Speed, Optimization, **Rocket Loader** off;
   Web Analytics (Manage Site for this hostname) set to **Disable**, so automatic setup
   injects no beacon. Then confirm nothing else under Speed or Scrape Shield modifies
   HTML. Feature names checked on developers.cloudflare.com, 2026-12-05.
4. **Switch the nameservers.** At Gandi, set the nameservers to the two Cloudflare names
   shown for the zone. Lowering record TTLs at Gandi does **not** speed this up: the
   registry's delegation TTL governs, so allow up to 24 h.
5. **Wait for activation.** Run `dig +short NS sastamps.org` until it shows only the
   Cloudflare names, and the dashboard shows the zone **Active** (Cloudflare also sends
   an email). The site keeps working throughout, served by Pages.

**Rollback in phase 1:** restore the three Gandi nameservers. The records are identical,
so nothing breaks while resolvers catch up (hours, not minutes).

## Phase 2: after activation

6. **Check certificates.** In SSL/TLS, Edge Certificates, confirm the Universal SSL
   certificates are **Active** and cover both `sastamps.org` and `www.sastamps.org`. Do
   not continue until they are.

## Phase 3: move to the Worker (at a quiet time)

Pick an hour with little traffic, for example early morning Central.

7. **Preconditions, then swap `www` to the Worker.** Before deleting anything, confirm
   and log all four:
   - the latest `main` run's `deploy-cloudflare` job actually deployed (not skipped
     with the missing-credentials notice);
   - `curl -sI https://sastamps-site.<subdomain>.workers.dev/` returns 200;
   - `npm run compare:hosts -- https://www.sastamps.org https://sastamps-site.<subdomain>.workers.dev`
     shows 0 differences that same day;
   - the `workers.dev` browser UAT passed.

   Then delete the `www` CNAME to `arlenagreer.github.io`, then
   at once add the Worker custom domain `www.sastamps.org` for `sastamps-site`
   (Workers, `sastamps-site`, Settings, Domains and Routes). Between the two actions there
   is a short window with no `www` record, so do them back to back. Confirm with
   `dig +short www.sastamps.org` (Cloudflare proxy addresses, not the Pages IPs) and
   `curl -sI https://www.sastamps.org/` (a 200 or the rewrite outcome, with a Cloudflare
   `server` header). **If attaching the custom domain errors, recreate the `www` CNAME
   to `arlenagreer.github.io` (grey cloud) immediately.** After the swap, trigger one CI
   deploy (re-run all jobs of the latest `main` run, or add a commit) and confirm the
   custom domain is still attached; log it.
8. **Switch the apex to the redirect.** Change the four apex `A` records into one
   **proxied (orange cloud)** placeholder `A` record `192.0.2.1`. **It must be proxied:
   a grey-cloud placeholder sends visitors to an unroutable address and the redirect rule
   never runs.** Confirm the Single Redirect rule from step 3 is enabled, then check
   `curl -sIL http://sastamps.org/x?y=1` and `curl -sIL https://sastamps.org/x?y=1`.
   Following redirects must end at `https://www.sastamps.org/x?y=1` with the query kept,
   in at most two hops (Always Use HTTPS may fire first and give 301 to
   `https://sastamps.org/x?y=1`, then 301 to the `www` URL).
9. **URL Rewrite rule `/` to `/index.html`.** First confirm URL Rewrite Rules are still
   available on the Free plan (Rules, Overview shows the quota; the docs pages read on
   2026-12-06 did not state plan availability, so check the dashboard). Then add the rule
   (path only, query string kept), matching
   `http.host eq "www.sastamps.org" and http.request.uri.path eq "/"`.
   **Test in Task 4b; keep only if Task 4b proves `/` is then served without the
   Worker.** If it is not, delete the rule. See "The bare `/` gate" in
   [limits.md](limits.md); if no Worker-free route exists, stop before Task 5 and put
   Decision B to the owner.
10. **Compare hosts.** Run
    `npm run compare:hosts -- https://www.sastamps.org https://sastamps-site.<subdomain>.workers.dev`
    (the first argument is host A, the second host B; the `workers.dev` URL is in the
    Workers dashboard). Expect 0 differences. A DIFF on an HTML page means a zone feature is rewriting it
    (see the step 3 list): find it and disable it, then compare again.
11. **Browser UAT on the live domain.** Repeat the earlier UAT on
    `https://www.sastamps.org`. Include:
    - the `webcal://` subscribe link to `calendar/sapa-meetings.ics` from the homepage;
    - `https://sastamps.org/` and `https://sastamps.org/meetings` answer 301 to the `www`
      host with the path kept;
    - `http://sastamps.org/` and `http://www.sastamps.org/` end at
      `https://www.sastamps.org/`;
    - bare `/` loads, and a bogus path shows the 404 page with status 404.
12. **Lock down `workers.dev`.** In `wrangler.jsonc` set `workers_dev: false` and
    `preview_urls: false`, so the site and, later, its admin are reachable only through the
    zone (and behind Access). Only after step 11 passes: step 10 needs `workers.dev`.

**Rollback in phase 3:**

> Written for the parallel week. GitHub Pages has since been retired: use "How to roll
> back each release" in [operations.md](operations.md).

- First, and instant: delete the Worker custom domain `www.sastamps.org` and recreate
  the `www` CNAME to `arlenagreer.github.io` (DNS-only), and the four apex `A` records
  (DNS-only) in place of the placeholder. GitHub Pages is still deploying, so it serves
  again within the record TTL.
- Only if Cloudflare itself must go: restore the Gandi nameservers. This takes hours, not
  minutes, and Pages keeps the site up meanwhile because it still deploys and the Gandi
  records are untouched, until Task 5.

## Log

Fill in during execution.

- Date and time (with time zone): 2026-12-06, phase 1 from 14:55 to 15:30 UTC
  (08:55 to 09:30 CST). Nameservers changed at Gandi at 15:30 UTC.
- Executed by: Claude, in the owner's signed-in browser, with the owner's go-ahead.
- Step 0 recheck matched the table (yes / differences): public lookups matched. The
  Gandi zone itself held six more records that the table did not list, all copied to
  Cloudflare as DNS only: `blog` CNAME `blogs.vip.gandi.net`, `imap` and `pop` CNAME
  `access.mail.gandi.net`, `smtp` CNAME `relay.mail.gandi.net`, `webmail` CNAME
  `webmail.gandi.net` (Gandi's default template), and an old Sectigo certificate
  validation CNAME `_3d343b4d5a4a3397516880363f6dba71`, which Cloudflare's scan missed and
  was added by hand. Cloudflare imported every record as **proxied**; all were switched
  to DNS only before the switch, and `dale`/`rafe.ns.cloudflare.com` were queried
  directly and answered the same as Gandi. No DS record. For rollback, the Gandi
  LiveDNS zone (these 11 records, TTL 10800) stays in the Gandi account untouched.
- Step 3: Always Use HTTPS on; Email Address Obfuscation turned off (it was on by
  default); Rocket Loader, Cloudflare Fonts and Speed Brain were already off; no Web
  Analytics site exists. Single Redirect "Apex to www (301, keep path and query)"
  deployed (inert until the apex is proxied). URL Rewrite "Bare / to /index.html
  (Task 4b test)" saved **disabled**. URL Rewrite Rules are offered on this Free zone.
- Cloudflare nameservers assigned: `dale.ns.cloudflare.com`, `rafe.ns.cloudflare.com`.
- Step 5 `dig +short NS sastamps.org`:

  ```text
  dale.ns.cloudflare.com.
  rafe.ns.cloudflare.com.
  ```

  (1.1.1.1 and 8.8.8.8, 15:45 UTC; the .org servers had the new delegation by then.
  The zone was Active in the dashboard.)

- Step 6 certificates Active (apex / www): yes. Universal certificate for
  `sastamps.org, *.sastamps.org`, Active by 15:50 UTC (it showed "Pending Validation"
  for a few minutes first).
- Step 9 rewrite rule (and Free-plan availability): available on Free. **Enabled
  2026-12-29 and kept**: with it on, `/` is served without the Worker (method and counts
  in [limits.md](limits.md), "The bare `/` gate"). To undo it: Rules, Overview, the
  rule's menu, Disable; the Worker then serves `/` as before.
- Step 7 `www` swap window (seconds, dig and curl confirmation): about 5 s between
  deleting the CNAME and adding the custom domain (15:54 UTC). The dashboard refuses
  the custom domain while the CNAME exists ("already has externally managed DNS
  records"), as expected. Afterwards `dig @dale.ns.cloudflare.com www.sastamps.org`
  gave Cloudflare addresses and `curl -sI` gave 200 with `server: cloudflare`.
- Step 8 apex redirect checked (http and https): three Pages `A` records deleted first,
  then the fourth changed to `192.0.2.1` proxied, so the apex never lacked a record.
  `http://` and `https://sastamps.org/x?y=1` both end at
  `https://www.sastamps.org/x?y=1` in one 301 (query kept); `/meetings` likewise.
- Step 7 preconditions (deploy ran, workers.dev 200, compare 0 differences, UAT) and post-swap CI deploy with domain still attached:
  `deploy-cloudflare` deployed on c90dfa5; workers.dev 200; compare (Pages vs
  workers.dev) 0 status or body differences, 22 header-only (content-type charset,
  cache-control); workers.dev smoke 23 passed, 0 failed. Post-swap: CI run
  47667746273 re-run: `Deploy to Cloudflare` succeeded and `www.sastamps.org` is still
  listed under the Worker's Custom Domains.
- Step 10 `compare:hosts` totals (files compared / differences):

  ```text
  116 paths, 116 same, 0 different
  ```

  Run with Node's DNS pinned to a Cloudflare edge address, because this Mac's resolver
  still held the Gandi answer (TTL 10800).

- Step 11 UAT result (pass / fail, and what failed): pass. `scripts/live-smoke.js
  --base https://www.sastamps.org` with Chrome pinned to Cloudflare: 23 passed, 0
  failed, 1 warning (next quarter's meetings not posted). The calendar feed answers 200
  `text/calendar` and the homepage's `webcal://` link is unchanged; bare `/` 200;
  `/nope` 404; `http://www.sastamps.org/` ends at `https://www.sastamps.org/`.
- Step 12 `wrangler.jsonc` change deployed (commit or PR): `workers_dev` and
  `preview_urls` set to false, with a config test (this PR).
- Notes and surprises:
  - 2026-12-29: a Web Analytics site for `sastamps.org` did exist, created about the day
    of the cutover and set to "Enable, excluding visitor data in the EU". Cloudflare was
    adding its script to pages and the site's CSP was blocking it (a console error on each
    load). Set to **Disable**; checked again after a reload and on the live pages.
  - 2026-12-30: GitHub Pages turned off, then DNSSEC turned on (Cloudflare signs, key added
    at Gandi). See "DNSSEC" in [operations.md](operations.md).
