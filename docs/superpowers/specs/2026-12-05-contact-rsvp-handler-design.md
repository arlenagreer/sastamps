# Contact form and meeting RSVPs handled by the site itself

Status: draft for owner approval · 2026-12-05 · owner: Arlen Greer

Builds on: `docs/superpowers/specs/2026-10-22-cloudflare-announcements-design.md` (the
Cloudflare Worker that serves the site). Nothing here starts before that design's release 1
(the hosting move) is live.

## Why

The contact form (`contact.html`) and the meeting RSVP dialog (`meetings.html`) cannot send
mail themselves, because the site is static. Since PR #171 and #186 they post to
**FormSubmit**, a free third-party relay, from `js/config/form-relay.js`. That was always
meant to be temporary (owner, 2026-10-02):

- **Arlen's personal Gmail address is public** in the page source (the relay URL names it).
- **A third party sees every message**, and the club depends on its free tier staying free.
- **Changing the recipient** (for example to the club inbox) means editing two files and
  re-activating on FormSubmit.
- **Spam protection** is a honeypot field only.
- **A lost message leaves no trace.** If the relay drops one, nobody knows it existed.

Once the Worker serves the site, the same Worker can receive these posts and send the email
itself, at no cost.

## Goals

1. **Same visitor experience.** The forms, their fields, their messages ("sent", "failed",
   "may not have been sent") and the no-JavaScript fallback all behave as today.
2. **The site sends the mail.** Contact messages and RSVPs arrive by email, as now, with
   Reply-To set to the visitor, from an `@sastamps.org` sender.
3. **No personal address in the page.** The recipient lives in Worker configuration, not in
   any deployed file.
4. **Nothing is lost silently.** Every accepted submission is recorded before the email is
   attempted. If the email fails, Arlen can still see it and is told.
5. **Spam stays out** without a puzzle for real visitors in the normal case.
6. **Zero recurring cost**, as in the parent design.

## Non-goals

- Club email addresses that *receive* mail (e.g. `secretary@sastamps.org` forwarding to a
  person). Possible later with Email Routing, but not part of this round. See "Decisions".
- Replying to visitors from the site, a members' area, or storing RSVPs as a head count
  shown anywhere on the site.
- Any change to the form fields or page design.

## Anti-goals: failure even if it technically works

- **A real visitor's message is dropped** while the page says "sent".
- **The handler becomes an open mail relay**: anyone can make it email an address of their
  choosing, or put their text in a header.
- **A spam wave costs money** or uses up a free-tier limit so the rest of the site stops.
- **Visitors' personal details pile up** in a database nobody reviews.

## Design

### Endpoints (same Worker as the parent design)

- `POST /api/contact` and `POST /api/rsvp`, same-origin. They are under `/api/*`, which is
  in the Worker's `run_worker_first` list.
- **Ships dark** behind `FORMS_ENABLED`: the endpoints return 404 until the cutover PR
  turns them on.
- Each submission is one Worker request, plus its Turnstile and D1 subrequests (well
  under the 50 allowed). Spam that gets past Turnstile is limited by the rate limit and the
  daily cap long before the 100,000-request daily cap.
- They accept the **form-encoded** body the pages already send, so `sendToRelay()` keeps
  its no-preflight request. JSON is not accepted.
- Response contract matches FormSubmit's AJAX reply, so the page code barely changes:
  `{"success":"true"}` or `{"success":"false","message":"…"}`. With `Accept: text/html`
  (the no-JavaScript post) the contact endpoint answers `303` to `/contact.html#sent`, or to
  `/contact.html#not-sent` on failure.
- Only `POST` is routed. Anything else is 405. No CORS headers: other sites cannot post
  through a visitor's browser and read the answer.

### Validation (server-side, whatever the page did)

- Fields are a fixed allowlist per form; unknown fields are dropped.
  - Contact: name (1–100), email (valid address, ≤ 200), phone (optional, ≤ 30), subject
    (one of the `<select>` options), message (1–5000).
  - RSVP: name, email, guests (0–the page's maximum), meeting (must match a meeting in the
    deployed `data/meetings/meetings.json`), note (≤ the page's `NOTE_MAX`).
- **Recipients and the sender are never taken from the request.** The `To` is fixed in
  configuration; the visitor's address goes only in `Reply-To`, after validation.
- Header values (subject, Reply-To, name) reject CR/LF, so no header injection.
- The honeypot field (`_honey`) stays. A filled honeypot gets a normal-looking success
  reply and nothing is sent or stored.
- Body size over 16 KB is refused before parsing.

### Spam and abuse

- **Cloudflare Turnstile** (free) on both forms, in its invisible/managed mode, verified
  server-side with `siteverify` before anything is stored or sent.
  - This adds `https://challenges.cloudflare.com` to `script-src` and `frame-src` in the
    two pages' CSP, deliberately.
  - If Turnstile's script fails to load, the page still submits; the server then treats the
    missing token as a failure and the visitor sees the existing "not sent, write to
    `loz33@hotmail.com`" message. (Decision for the owner below: fail closed or open.)
- **Rate limit**, e.g. 5 submissions per 10 minutes per client IP:
  - through the Workers Rate Limiting binding, which is generally available, if it is on
    the free plan (plan Task 1 tests it; Cloudflare's counts are per location and
    approximate);
  - otherwise a per-IP counter in D1 with the same budget.
- A daily cap on emails sent (e.g. 100). Above it, submissions are stored but not emailed,
  and Arlen gets one notice.

### Delivery

- Cloudflare **Email Sending** to a **verified destination address**, the same
  mechanism the parent design uses for its owner notices (its Task 10). One `notify.js`
  module serves both.
  - Checked 2026-12-05: on the Workers Free plan it "sends only to verified destination
    addresses in your account", which is exactly this use.
  - It needs Cloudflare DNS and adds `cf-bounce` records, not apex MX.
  - It is a **public beta**, and one Cloudflare page calls it paid-only. So plan Task 1
    tests it on this account first.
  - Sending to visitors (for example a receipt copy) is **not** free and is out of scope.
- Recipient: Arlen's Gmail at first, as today. Moving to the club inbox later is a
  configuration change plus verifying that address with Cloudflare (whoever reads it must
  click one confirmation link).
- The email keeps today's subjects (`SAPA website: <subject> (from <name>)`,
  `SAPA RSVP: <meeting>, <date> — <name> (+N guests)`) and a plain-text table of the
  fields, so Arlen's existing filters keep working.
- **If the account test shows Email Sending is unavailable on Free**, the fallback is a
  free transactional email provider behind the same `notify.js` interface. That would be an
  owner decision (below), because it adds a third party back.

### Record before send

- D1 table `submissions`: id, kind (contact|rsvp), received_at, fields (JSON), turnstile
  result, email_status (pending|sent|failed|skipped), email_error.
- Insert first, then send, then update the status. The visitor's reply follows the
  **email** result: `sent` only if the email was accepted; a stored-but-unsent submission
  answers failure, so the visitor uses the fallback address (nothing is silently lost, and
  nothing claims success it did not have).
- **Retention:** rows older than 90 days are deleted by a daily Cron Trigger (free).
  Nothing else reads this table except a future admin view.

### Page changes

- `js/config/form-relay.js`: `FORM_RELAY_URL` becomes the same-origin endpoint, and
  `relayAjaxUrl` goes away. `CLUB_EMAIL` and the timeout and outcome logic stay.
- `contact.html`: form `action="/api/contact"`; the FormSubmit-only hidden fields
  (`_template`, `_captcha`, `_next`) go; `_honey` stays; CSP drops `formsubmit.co` from
  `connect-src` and `form-action` and adds Turnstile.
- `meetings.html`: CSP the same way.
- `scripts/check-site-build.js`: the FormSubmit assertions (relay URL format, CSP
  `formsubmit.co`) are replaced by: no deployed file mentions `formsubmit.co` or the owner's
  Gmail address, and both pages post to the same-origin endpoints.
- `tests/form-relay.test.mjs` updated for the new URL.

### Cutover

1. Ship the endpoints dark, with the pages still on FormSubmit. Test them on a staging
   copy of the Worker with `curl` (`[SAPA UAT test]` in the subject).
2. Switch both pages in one PR. UAT: a real contact message and a real RSVP, each arriving
   with the right Reply-To, plus the no-JS post, a honeypot post and a rate-limited burst.
3. Leave the FormSubmit activation alone for 30 days so a cached old page still delivers,
   then retire it.

**Rollback:** revert the page PR; FormSubmit is still activated.

## Tests (in `bin/ci`, offline)

- Validation: each field rule, unknown fields dropped, CR/LF in name/subject rejected, an
  attempt to set `_replyto`/`_cc`/`to` in the body has no effect.
- Honeypot: success reply, no insert, no send.
- Turnstile: missing, invalid and valid tokens with a fake `siteverify`.
- Rate limit: the 6th post in the window is refused, with a fake limiter.
- Record-before-send: a rejecting `send` leaves the row `failed` and the reply
  `success:"false"`; a resolving one leaves it `sent`.
- The no-JS path: 303 to `#sent` / `#not-sent`.
- Retention: the cron handler deletes only rows older than 90 days.
- `check-site-build`: no `formsubmit.co` and no personal Gmail address in `_site/`.

## Decisions for the owner

1. **Order.** This round needs no sign-in, so it can ship **before** announcements (my
   recommendation: it removes a public personal address and a third-party dependency, and
   it is smaller), or after them as planned.
2. **Recipient.** Keep Arlen's Gmail, or move to the club inbox (`loz33@hotmail.com`, Al
   Lozano's) now.
3. **Turnstile when it cannot load:** fail closed (the visitor is told to email instead;
   my recommendation) or fail open (accept on honeypot and rate limit alone).
4. **Fallback if Cloudflare Email Sending fails the account test**: a free transactional
   email provider (a third party again, but one the club controls), or stay on FormSubmit
   until Email Sending leaves beta.
5. **Retention of 90 days** for stored submissions, or shorter.
