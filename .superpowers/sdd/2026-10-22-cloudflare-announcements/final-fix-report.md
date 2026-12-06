# Final whole-branch fix report

Items 1-4, 6-10 are doc/comment edits; verified by markdownlint (clean) and by the
config test.

1. docs/cloudflare/limits.md "API-token scopes (CI deploy token only)": Workers Scripts:
   Edit + Account Settings: Read, one account, expiry, D1 Edit only for CI migrations;
   everything else via dashboard, no token. Cloudflare docs name only the "Edit Cloudflare
   Workers" template and do not list its permissions, so the minimal read set is stated as
   unverified until the first real deploy. operations.md "The API token" points at that list.
2. wrangler.jsonc header comment, tests/worker-config.test.mjs header, ci.yml deploy-cloudflare comment (both secrets).
3. cutover-runbook.md step 7: four logged preconditions, recreate-CNAME-on-error, post-swap CI deploy check; log entry added.
4. cutover-runbook.md step 3: Email Address Obfuscation (Security > Settings), Rocket Loader (Speed > Optimization), Web Analytics "Disable" via Manage Site; step 10: DIFF on HTML means a zone feature rewrites it. Names verified on developers.cloudflare.com (Rocket Loader exact dashboard path not on the page; "Speed, Optimization" is from memory).
5. worker/src/routes.js assetRequest builds the URL from request.url with pathname set and search cleared.
   RED: `node --test tests/worker-routing.test.mjs` -> hosts ['evil.com','www.sastamps.org'], 1 fail.
   GREEN: 9 pass, 0 fail.
6. operations.md renewal: re-run all jobs of latest main run, or push a commit.
7. operations.md rollback: certificate caveat (expires 2027-02-11, HTTPS gap).
8. /newsletter.html.
9. One over-cap sentence in limits.md and operations.md.
10. FormSubmit "until the owner retires it"; /admin/ page and /api/admin/* API; Task 4b/5 replaced with runbook/plan pointers; Option B 60-day note.
11. scripts/compare-hosts.js: defaultPaths adds /robots.txt, /sitemap.xml, /sw.js, first css/*.css and first dist/js/*.js; Location has the host's own origin stripped.
   RED: `node --test tests/compare-hosts.test.mjs` -> 5 pass, 2 fail (paths, location).
   GREEN: 7 pass, 0 fail (also a test that a different external host still differs).

Verification: compare-hosts + worker-config 11 pass; `npm run test:unit` 316 pass 0 fail;
`npm run test:js` (eslint) clean; markdownlint on docs/cloudflare/*.md clean (also wrapped
pre-existing bare URLs in limits.md in angle brackets).
