# Turning on homepage announcements

The announcements feature is deployed switched off. These are the steps to turn it on.
The owner does the ones marked **Owner**; they need the Cloudflare account. No email
address belongs in this file or anywhere else in the repo, which is public.

## 1. The owner's checklist

- [ ] Tell the Board that Jim will be able to post homepage announcements (owner's call on
  whether that is a courtesy or an approval).
- [ ] Confirm that Jim wants to use the admin page. Send him a short how-to email with
  screenshots of the form and the preview.
- [ ] Do a dry run on the live domain: Arlen posts a test announcement, then takes it down.

The dry run is step 5 below.

## 2. Sign-in (Owner, Cloudflare dashboard)

1. Create a Zero Trust team on the **Free** plan. Cloudflare asks for a payment method; the
   Free plan does not charge it.
2. Under the login methods, turn on **One-time PIN**.
3. Add a **self-hosted** Access application covering both paths:
   - `www.sastamps.org/admin/*`
   - `www.sastamps.org/api/admin/*`
4. Give it one **Allow** policy that lists exactly two email addresses, Jim's and Arlen's.
5. In the application's cookie settings, set **SameSite** to `Lax` and turn on **HttpOnly**.
   (`Strict` could ask for a new sign-in when `/admin/` is opened from an email link. The
   Worker itself refuses changes sent from other sites.)
6. Note the application's **AUD tag** and the team domain (`<team>.cloudflareaccess.com`).

Sign-in codes come from `noreply@notify.cloudflare.com`. Ask Jim to add it to his contacts,
or the codes may land in spam.

## 3. Secret and database (Owner, before the switch)

```bash
npx wrangler secret put ADMIN_EMAILS   # the same two addresses, separated by a comma
npx wrangler d1 migrations apply sastamps-announcements --remote   # 0003_announcements.sql
```

Check both before merging the go-live PR. Without them the site is unharmed, but the admin
page refuses everyone:

```bash
npx wrangler secret list                                           # ADMIN_EMAILS is listed
npx wrangler d1 migrations list sastamps-announcements --remote    # nothing left to apply
```

`NOTIFY_TO` is already set for the forms; announcements email the same address.

## 4. The go-live pull request

All in one PR:

- `wrangler.jsonc`, production `vars`: set `ANNOUNCEMENTS_ENABLED` to `"true"`, and add
  `ACCESS_AUD` and `ACCESS_TEAM_DOMAIN` from step 2. They are not secrets. Do not set them
  in the dashboard instead: the next deploy from CI wipes values that are only there.
- `index.html`: set `data-enabled="true"` on `<div id="announcements">`.
- `tests/worker-config.test.mjs`: it asserts that the switch is `"false"`; update that.
- `scripts/test-announcement-journey.js`: it swaps `data-enabled` as the page is served;
  remove the swap, so the journey runs the page as deployed.

Leave `HOME_INJECTION` `"false"` and `run_worker_first` absent. Staging has its own switch.
If staging stays off, its homepage asks for announcements and gets a 404, which shows in the
browser console and nowhere else.

## 5. Check it on the live site

Use a cache-busted address (`https://www.sastamps.org/?x=1`) for the homepage.

- [ ] `/admin/` in a private window goes to the Cloudflare sign-in page.
- [ ] Neither reading the list nor posting works without a sign-in. Each answers with a
  redirect to the Access sign-in page (302) or a 403, and nothing is saved:

  ```bash
  curl -i https://www.sastamps.org/api/admin/announcements
  curl -i -X POST -H 'Origin: https://www.sastamps.org' -H 'Content-Type: application/json' -d '{}' https://www.sastamps.org/api/admin/announcements
  ```

  A 302 to `<team>.cloudflareaccess.com` proves Access is in front. A 403 means only the
  Worker refused: check the Access application's paths before going on.
- [ ] `/admin/` opened from a link in an email works for someone already signed in.
- [ ] The same on the apex, `https://sastamps.org/`, does not reach the admin either, and
  the `sastamps-site` `workers.dev` address does not resolve to the site.
- [ ] Arlen signs in, publishes a test announcement, sees it on the homepage, edits it,
  opens its details page, and takes it down. The notice email arrives for each change.
- [ ] The live-site smoke checks still pass.

The local tests cannot cover the real Access sign-in, the real notice email, or a write to
the production database, so this is the first time those run together.

## Good to know

- A change can take about two minutes to reach everyone: the Worker and each browser keep
  the answer for a minute. The person who made the change sees it at once.
- The homepage shows two announcements at a time.
- A finished announcement can be edited only by giving it a new last day, which puts it
  back up.
- The admin page is built into the Worker (`admin/index.html`, imported by
  `worker/src/index.js`), so it is not in `_site/` and disappears with the switch.
- To turn everything off again, see "Release 2: announcements" in
  [operations.md](operations.md). Links already emailed to details pages then show the 404
  page.
- `DEV_FAKE_ACCESS_EMAIL` stands in for the sign-in under `wrangler dev`. It works only when
  `ENVIRONMENT` is `dev` and the address is `localhost` or `127.0.0.1`. Never add it to
  `wrangler.jsonc`.
