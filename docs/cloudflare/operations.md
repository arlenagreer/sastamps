# Cloudflare operations guide

For the volunteer webmaster of `www.sastamps.org`. The site runs on one Cloudflare
Worker, `sastamps-site`, on the **free plan only**. Related: [limits.md](limits.md) for the
free-plan limits, [cutover-runbook.md](cutover-runbook.md) for the DNS move.

Nothing here has been set up yet. Every "Fill in" line is for the owner to complete
once the item exists. Never write passwords, tokens or recovery codes in this file.

## Who can sign in to Cloudflare

One person holding the only login is a single point of failure. Pick one (owner's
choice) and record it:

- **Add a second account member** (Manage Account, Members) who can sign in if the
  owner cannot, or
- **Record where the recovery codes live** (for example, which password manager entry or
  which safe). Write the location only, never the codes.

Fill in:

- Choice (second member / recovery codes location):
- Second member's role and who they are (name only):
- Recovery codes stored at (location only):
- Date checked:

## The API token and its expiry

CI deploys with a Cloudflare API token held in the GitHub secret
`CLOUDFLARE_API_TOKEN` (next to `CLOUDFLARE_ACCOUNT_ID`). Give the token an expiry date
when you create it. When it expires, the `deploy-cloudflare` job in
`.github/workflows/ci.yml` fails and the site stops updating (the live site keeps
serving the last deploy).

Fill in:

- Token created on:
- Token expires on:
- Google Task for renewal, due two weeks before expiry (task name and date):

The CI token carries only the deploy scopes listed under "API-token scopes (CI deploy
token only)" in [limits.md](limits.md). Everything else is done signed in to the
dashboard; no other token is stored.

To renew: create a new token with the same scopes, update the GitHub secret, then re-run
all jobs of the latest `main` run, or push a commit. Re-running only the
`deploy-cloudflare` job fails once the build artifact is gone (7-day retention).

If either secret is missing, `deploy-cloudflare` fails and names it: it was deleted or
renamed.

## Cost guard

**No paid plan is ever enabled.** Every limit this design relies on blocks or errors
at the cap; none of them bills (see [limits.md](limits.md)).

The only payment method on file is the one Zero Trust requires for its free plan, which
is not charged on Free. Do not add another card, and do not accept any upgrade prompt
(Workers Paid, D1 paid, email sending paid).

Check **Billing** in the dashboard once a quarter and confirm: plan is Free, no
subscriptions, balance is zero.

Fill in:

- Google Task, repeating every 3 months (task name and first date):
- Last Billing check (date and result):

## If the daily Worker cap is hit

Free Workers allow **100,000 requests per day**, counted from 00:00 UTC (6 pm
Central in winter, 7 pm in summer). Over the daily cap, requests that run the Worker fail with an
error until 00:00 UTC (Cloudflare documents Error 1027, or 429 on `run_worker_first`
routes; exact behaviour is untested). Nothing is billed.

Existing files are served as static assets and **keep working**, because they do not
run the Worker. For example `/` (through a zone rewrite rule, see below), `/meetings.html`,
`/newsletter.html`, images, PDFs, CSS and JavaScript.

These paths run the Worker, so these are the ones that would fail:

- Extensionless page paths such as `/meetings`, which the Worker maps to
  `/meetings.html`.
- `/admin/` (the page), `/api/admin/*` (the API), `/api/*` and `/announcements/*`
  (once releases 2 and 3 are live). All of these run the Worker.
- Any path with no matching file, including 404s such as `/meetings/`.

`/` stays off this list only while the zone's URL Rewrite rule "Bare / to /index.html (Task 4b
test)" is on (Rules, Overview; tested 2026-12-29, see [limits.md](limits.md)). With it off,
`/` runs the Worker too.

What to do:

1. Do nothing urgent. The site is up; visitors to `/`, `/meetings.html` and other files
   see no change. The forms may fail until 00:00 UTC.
2. Look at Workers, `sastamps-site`, Metrics to see whether it is a traffic spike, a
   bot, or a loop. Block abusive traffic with a free WAF rule if it is a bot.
3. If it keeps happening, say so to the board; the fix is lowering what runs the
   Worker, not paying. Do not upgrade the plan.
4. Releases 2 and 3 (announcements, contact form and RSVPs) are the biggest users.
   Switching one off (see below) takes its load off immediately.

## How to roll back each release

Each rollback is cheap. Prefer the first option listed.

### Release 1: hosting move (Cloudflare serves the site)

GitHub Pages is retired, so going back to it is a rebuild, not a switch. For a bad
change to the site, use "If a deploy itself is bad" below instead. To leave Cloudflare:

1. Turn Pages on again in the GitHub repo settings (source: GitHub Actions, domain
   `www.sastamps.org`), revert the PR that retired it, and let `main` deploy.
2. Delete the Worker custom domain `www.sastamps.org` and recreate the `www` CNAME to
   `arlenagreer.github.io` (DNS only, grey cloud), plus the four apex `A` records (DNS
   only) in place of the placeholder. The addresses are in the table in the
   [cutover runbook](cutover-runbook.md).
3. Expect browser warnings until GitHub issues a new certificate.

The contact form and RSVPs run only on Cloudflare and stop working on Pages.
So do the security headers in `_headers`: Pages ignores that file.
**Before changing nameservers, turn DNSSEC off.** See
[DNSSEC](#dnssec-on-since-2026-12-30).

### Release 2: announcements

On, behind two flags that must agree (a test checks): `ANNOUNCEMENTS_ENABLED` in
`wrangler.jsonc`, and `data-enabled` on `<div id="announcements">` in `index.html`, without
which the homepage never asks for announcements. Sign-in is the Cloudflare Access application
"Homepage announcements" (Zero Trust, Access controls); to add or remove an editor, change
both its policy "Homepage announcement editors" and the `ADMIN_EMAILS` secret. To roll
back, revert the go-live PR (#251) and merge that. Setting the two flags to `"false"` by hand is
not enough: the tests and the browser journey that PR changed would fail. The Worker then serves exactly what release 1 does and
`/api/admin/*` and `/announcements/*` return 404, including links already emailed.
Existing announcements stay in D1 and reappear when the switch is turned on again.

### Release 3: contact form and RSVPs

Shipped dark behind `FORMS_ENABLED`; the page PR (plan Task 17) turned it on and moved
both pages to `/api/*` together. To roll back, revert that PR: the endpoints go dark and
the pages go back to the FormSubmit relay, which stays activated until the owner retires
it. Do not set `FORMS_ENABLED` to `"false"` on its own: the pages would then post to
endpoints that answer 404, and every message would fail. After FormSubmit is retired (a Google Task marks
the date), a rollback also needs FormSubmit reactivated.

### If a deploy itself is bad

In Workers, `sastamps-site`, Deployments, you can roll back to the previous version, or
revert the bad commit on `main` and let CI redeploy.

## Contact form and RSVPs (release 3)

`POST /api/contact` and `POST /api/rsvp` are handled by the Worker
(`worker/src/forms/`). Each accepted submission is stored in D1 (`submissions`) **before**
its email is sent, so a failed email is never lost. Spec:
`docs/superpowers/specs/2026-12-05-contact-rsvp-handler-design.md`.

### Secrets (per environment, never in a tracked file)

Set each one once per environment. `wrangler` prompts for the value, so it never lands in
shell history. Add `--env staging` for the staging copy.

```sh
npx wrangler secret put NOTIFY_TO         # the owner's address, verified in Email Routing
npx wrangler secret put TURNSTILE_SECRET  # Turnstile widget's secret key
npx wrangler secret put IP_SALT           # any long random string, e.g. openssl rand -hex 32
```

- **NOTIFY_TO** must be a *verified destination address* (Email, Email Routing,
  Destination addresses). Changing the recipient, for example to the club inbox, is a new
  secret value plus that address clicking Cloudflare's confirmation link. No code change.
- **IP_SALT**: changing it only resets the rate-limit counters.
- Without `TURNSTILE_SECRET` every post is refused (fail closed). Without `IP_SALT` every
  post fails. Without `NOTIFY_TO` posts are stored but not emailed, and the visitor is told
  to email the club instead.

### Database

Production uses `sastamps-announcements`, staging `sastamps-staging` (ids in
`wrangler.jsonc`). Apply new migrations by hand before merging code that needs them.

**The daily cron runs even while the forms are switched off** (`FORMS_ENABLED: "false"`),
so every migration in `worker/migrations/` must be applied to production before the code
that uses it is deployed. Otherwise the cron fails every night. (0001 was applied to both
databases on 2026-12-06; 0002 adds `digested_at`. 0003 adds `announcements`: the cron does
not use it, so it is needed only before `ANNOUNCEMENTS_ENABLED` is turned on.)

```sh
npx wrangler d1 migrations apply sastamps-announcements --remote
npx wrangler d1 migrations apply sastamps-staging --env staging --remote
```

### What was not emailed

The daily cron (09:17 UTC) retries each unsent submission **once** (up to 10 a night,
oldest first), then emails the owner one digest of anything still unsent, with the full
text. Each submission is listed in a digest **once** (`digested_at`). The digest also says how
many more are waiting for a later night, so a backlog is never silent. If the digest
itself fails, it is attempted again the next night. To list unsent submissions yourself:

```sh
npx wrangler d1 execute sastamps-announcements --remote --command "SELECT id, kind, received_at, email_status, email_error, fields FROM submissions WHERE email_status <> 'sent' ORDER BY id DESC LIMIT 50"
```

Statuses: `pending` (being sent, or cut off mid-send; the cron picks these up after an
hour), `sent`, `failed` (the email was refused; `email_error` says why), `skipped` (over
the 100-emails-per-Chicago-day cap; it goes out with the next cron run).

### Retention

The same cron deletes **every** submission after **90 days**, as the privacy line under
each form promises. One that was never sent and never reported is first listed in that
night's digest, marked "EXPIRING, being deleted now". If that digest fails, it is deleted
anyway and the Worker log records how many. Rate-limit counters go after a day,
and daily-cap counters after two days. Nothing else stores visitors' details.

## DNSSEC (on since 2026-12-30)

Cloudflare signs the domain's DNS records, and Gandi (the registrar) publishes the matching
key, so forged DNS answers are rejected. Key tag 2371, algorithm 13, flag 257 (KSK). DS:

```text
2371 13 2 78582255553E61C400D1D25EAA792F2681AD50386A1B1CEC61BA41805CF03C5C
```

- **Check:** `dig +short DS sastamps.org` prints that record, and
  `dig +dnssec A www.sastamps.org @1.1.1.1` shows the `ad` flag.
- **To turn it off** (needed before any move to other nameservers), in this order:
  1. At Gandi: `sastamps.org`, Nameservers, DNSSEC, delete the key.
  2. Wait until `dig +short DS sastamps.org` prints nothing, then a further 24 hours.
  3. In Cloudflare: DNS, Settings, turn DNSSEC off.
- Doing it the other way round, or changing nameservers with the key still at Gandi, takes
  the domain offline for the many visitors whose DNS checks signatures, and can stop mail
  to the club's addresses.

## Uptime check (set up 2026-12-06)

The goal is a free check that fetches `https://www.sastamps.org/` and
`https://www.sastamps.org/meetings` and emails the owner when either fails. Note
that `/meetings` (no `.html`) runs the Worker and `/` does not (a zone rule serves it), so
together they tell the two paths apart. Until 2026-12-29 the second check was on
`/meetings.html`, which does not run the Worker, so it would have missed a broken one. This
document does not create any account; the owner decides.

Option A, **external free monitor** (recommended). A hosted service with a free tier
(for example UptimeRobot or similar) checks both URLs every few minutes and emails the
owner. It costs no Actions minutes and still works if GitHub or Cloudflare is down.
It needs a new account at that service, created by the owner. Keep each check to once
every 5 minutes or slower: a check on a path that runs the Worker counts against the
100,000/day cap (every 5 minutes is about 288 requests a day, a trivial share).

Option B, **repo scheduled workflow.** A cron job in GitHub Actions that fetches
both URLs and fails, which emails the owner through GitHub notifications. It needs no
new account, but it uses Actions minutes (a zero-spend, limited budget), runs at most
every 5 minutes with delays, and stops working if Actions is unavailable. GitHub also
disables scheduled workflows after 60 days without repository activity.

Fill in:

- Chosen (A / B), and the service name: A, UptimeRobot (free plan), owner's account.
- Monitors: two HTTP(S) monitors, every 5 minutes, default locations:
  `https://www.sastamps.org/` and `https://www.sastamps.org/meetings` (the second was
  `/meetings.html` until 2026-12-29).
- Alert goes to (the owner's mailbox, recorded in the service, not here): e-mail alert,
  no delay, no repeat.
- Date created and first test alert received: 2026-12-06; both monitors reported Up
  within two minutes. No test alert sent yet.
