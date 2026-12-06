# Cloudflare DNS cutover runbook

Moves `sastamps.org` and `www.sastamps.org` from GitHub Pages to the Cloudflare Worker
`sastamps-site` (free plan only). Owner-run: Arlen holds the Gandi account (registrar and
current DNS host). Nothing in this document has been executed yet.

Related: [limits.md](limits.md) for the free-plan limits and the bare `/` finding;
`npm run compare:hosts -- <a> <b>` for the host comparison.

## Current DNS (read-only lookups, 2026-12-06 00:35 UTC)

Looked up with `dig +short` against public resolvers. The design notes said the zone has
no MX, TXT or CAA records. Confirmed: all three are empty, and so are apex AAAA and DS.

| Name | Type | Today (Gandi) | On Cloudflare |
| --- | --- | --- | --- |
| `sastamps.org` | NS | `ns-81-b.gandi.net.`, `ns-181-c.gandi.net.`, `ns-78-a.gandi.net.` | the two Cloudflare names assigned when the zone is added |
| `sastamps.org` | A | `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153` (GitHub Pages) | one proxied placeholder record (for example `192.0.2.1`), so the redirect rule can run; visitors never reach that address |
| `sastamps.org` | AAAA | none | none |
| `www.sastamps.org` | CNAME | `arlenagreer.github.io.` (resolves to the four Pages IPv4 and four Pages IPv6 addresses) | Worker custom domain for `sastamps-site` (Cloudflare creates the record) |
| `sastamps.org` | MX | none | none (the domain receives no mail) |
| `sastamps.org` | TXT | none | none |
| `sastamps.org` | CAA | none | none |
| `sastamps.org` | DS | none | none (do not enable DNSSEC yet, see step 1) |

Recheck before you start (step 0); if anything differs, add it to the Cloudflare zone
before the nameserver switch or it will stop resolving.

## Steps

0. **Recheck the records.** Run `dig +short A`, `AAAA`, `MX`, `TXT`, `CAA`, `NS` and `DS`
   for `sastamps.org`, and `CNAME` for `www.sastamps.org`. Compare with the table above.
   Also export the zone file from Gandi and keep it for rollback.
1. **Add the zone.** In Cloudflare, add `sastamps.org` on the free plan. Cloudflare may
   offer to scan and import records; compare them to the table. Confirm there is still no
   DS record at the registry (`dig +short DS sastamps.org` is empty). **Do not enable
   Cloudflare DNSSEC until Task 5 is done**, because it would make rollback to Gandi
   unsafe.
2. **Create the records.**
   - `www`: add as a Worker custom domain for `sastamps-site`.
   - Apex: a proxied record (orange cloud), as in the table.
3. **HTTPS and redirects.**
   - Turn on **Always Use HTTPS**.
   - Add a **Single Redirect rule**: host equals `sastamps.org`, redirect to
     `https://www.sastamps.org${path}` (dynamic expression), status 301, preserve the
     query string.
   - Add the zone **URL Rewrite rule** `/` to `/index.html` (path only, query string kept),
     matching `http.host eq "www.sastamps.org" and http.request.uri.path eq "/"`.
     **Test in Task 4b; keep only if Task 4b proves `/` is then served without the
     Worker.** If it is not, delete the rule. See "The bare `/` gate" in
     [limits.md](limits.md); if no Worker-free route exists, stop before Task 5 and put
     Decision B to the owner. This step needs the zone live, so test it after step 6.
4. **Certificates.** Before switching, confirm that Cloudflare's edge certificates show
   **Active** for both `sastamps.org` and `www.sastamps.org`.
5. **Switch nameservers.** At Gandi, set the nameservers to the two Cloudflare names.
   Lowering record TTLs at Gandi does **not** speed this up: the registry's delegation TTL
   governs, so allow up to 24 h.
6. **Wait.** Run `dig +short NS sastamps.org` until it shows only the Cloudflare names.
   Cloudflare also emails when the zone becomes active.
7. **Compare hosts.** Run `npm run compare:hosts -- https://www.sastamps.org <workers.dev URL>`
   (the `workers.dev` URL is in the Cloudflare Workers dashboard). Expect 0 differences.
8. **Browser UAT on the live domain.** Repeat the earlier UAT on `https://www.sastamps.org`.
   Include:
   - the `webcal://` subscribe link to `calendar/sapa-meetings.ics` from the homepage;
   - `https://sastamps.org/` and `https://sastamps.org/meetings` redirect (301) to the
     `www` host with the path kept;
   - `http://sastamps.org/` and `http://www.sastamps.org/` end at `https://www.sastamps.org/`;
   - bare `/` loads, and a bogus path shows the 404 page with status 404.
9. **Lock down `workers.dev`.** In `wrangler.jsonc` set `workers_dev: false` and
   `preview_urls: false`, so the site and, later, its admin are reachable only through the
   zone (and behind Access). Do this only after step 8 passes; step 7 needs `workers.dev`.
10. **Rollback.** Restore the Gandi nameservers (and the zone file from step 0 if records
    were changed). This takes hours, not minutes. What keeps the site up meanwhile is GitHub
    Pages still deploying, with the Gandi records untouched, until Task 5.

## Log

Fill in during execution.

- Date and time (with time zone):
- Executed by:
- Step 0 recheck matched the table (yes / differences):
- Step 6 `dig +short NS sastamps.org`:

  ```text

  ```

- Step 4 certificates Active (apex / www):
- Step 3 rewrite rule: kept / deleted, and Task 4b evidence:
- Step 7 `compare:hosts` totals (files compared / differences):

  ```text

  ```

- Step 8 UAT result (pass / fail, and what failed):
- Step 9 `wrangler.jsonc` change deployed (commit or PR):
- Notes and surprises:
