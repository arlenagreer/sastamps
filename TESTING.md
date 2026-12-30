# Static Site Testing Guide

This guide describes the comprehensive testing setup for the San Antonio Philatelic Association website, designed specifically for static HTML/CSS/JavaScript sites.

## Overview

Our testing suite includes:
- **HTML Validation** - Catch syntax errors and accessibility issues
- **Link Checking** - Find broken internal and external links
- **JavaScript Linting** - Detect errors and enforce code quality
- **CSS Validation** - Ensure styles follow best practices
- **Accessibility Testing** - WCAG compliance checking
- **Performance Auditing** - Lighthouse reports for optimization

## Quick Start

### Running All Tests
```bash
# Build, then start the local server (in a separate terminal)
npm start

# Run all tests
npm test
```

### Quick Testing (No Server Required)
```bash
# Run HTML, JS, and CSS tests only
npm run test:quick
```

## Individual Test Commands

### HTML Validation
```bash
npm run test:html
```
Tests all HTML files for:
- Proper syntax and structure
- Valid attributes and elements
- Accessibility best practices
- SEO requirements

### Link Checking
```bash
npm run test:site-build          # builds _site/, then checks it (in bin/ci)
npm run report:links:external    # after a build: every link, external ones too
```
Links on this site are checked by `test:site-build` (`scripts/check-site-build.js`)
against the built `_site/`. It fails on:
- A relative `href`, `src`, `srcset` or CSS `url()` that names no file
- An absolute link to this site (`https://www.sastamps.org/...` or the bare
  host), such as an `og:image` or JSON-LD URL, that names no file
- A page whose `rel=canonical` is not its sitemap URL on the CNAME host

`report:links:external` runs linkinator (a devDependency) over `_site/` with
`linkinator.config.json`, external links included. Third-party sites fail on
their own schedule, so it only reports, weekly.

### JavaScript Linting
```bash
npm run test:js
```
Enforces:
- ES6+ best practices
- Consistent code style
- Error prevention
- Performance patterns

### CSS Validation
```bash
npm run test:css
```
Validates:
- CSS syntax
- Property values
- Selector patterns
- Modern CSS features

### Unit Tests
```bash
npm run test:unit
```
Runs `tests/*.test.*` and `tests/xss-security-test.js` with Node's built-in
test runner (`node:test`, no dependencies). They cover what decides what
deploys (`scripts/lib/site.js`, the sitemap), the XSS contract of
`escapeHTML` and `safeUrl` (including every URL in the data files), the
`safeLocalStorage*` helpers and `validateEmail`/`validatePhone`. Modules that
need a browser DOM are covered by the browser checks instead
(`test:search-page`, `test:a11y`). Nothing is skipped: every test runs.

### Contact form and RSVP journeys
```bash
npm run build
node scripts/test-forms-journey.js contact   # or: rsvp
```
Real clicks in headless Chrome against the real Worker (`wrangler dev
--local`, a fresh local D1, the localhost Turnstile stub, and wrangler's
`send_email` simulator writing each email to a file). Each send must show its
outcome, post a fresh Turnstile token, and email the club with the visitor in
Reply-To; an interactive Turnstile check must hold the send until it is done;
with Turnstile blocked the page must still send and show the club address; a
rate-limited send shows the handler's reason. `bin/ci` runs both as
`test:contact-journey` and `test:rsvp-journey`.

### Markdown Documentation
```bash
npm run test:md
```
Checks all markdown files for formatting consistency.

### Accessibility Testing
```bash
npm run build       # test:a11y checks the built site in _site/
npm run test:a11y   # every deployed page
node scripts/a11y-check.js index.html about.html   # just these pages
```
`scripts/a11y-check.js` serves `_site/` on a free local port (no server to
start) and runs pa11y 10 with the axe runner against every deployed root page,
using the `defaults` in `.pa11yrc.json` (WCAG2AA). It exits 1 on any error,
including axe results that need review, and blocks in `bin/ci` and in CI. axe
cannot measure the hero text over a photo, so the script measures it, for the
worst possible photo. `meetings.html` is checked on fixed days, because its
calendar marks today. It needs puppeteer's Chrome, which
`npm ci` installs unless `PUPPETEER_SKIP_DOWNLOAD` is set.

Rule in the `ignore` list, and why:
- `frame-tested` -- reported for the embedded Google Maps iframes (contact,
  meetings): axe cannot test inside a cross-origin frame. Those iframes still
  get the `frame-title` check.

## Advanced Testing

### Performance Audit
```bash
# Run Lighthouse audit (requires server)
npm run audit:lighthouse
```
Generates a detailed report in `reports/lighthouse.html` covering:
- Performance metrics
- Accessibility score
- SEO optimization
- Best practices

### Security Audit
```bash
npm run audit:security
```
Checks npm dependencies for known vulnerabilities.

## Live Site Smoke Check

```bash
npm run smoke:live                                  # https://www.sastamps.org
npm run smoke:live -- --base _site                  # a local build (after npm run build)
npm run smoke:live -- --json reports/live-smoke.json
```
Every other check here tests the build. This one tests what a visitor gets
from the deployed site, because the contact form delivered nothing for about
15 months and the phone menu was hidden for about 9 without anyone noticing.
`scripts/live-smoke.js` runs the key UAT journeys (`docs/uat/inventory.md`,
J1-J8) in headless Chrome at 375x812 (touch) and 1440x900, with a
cache-buster on every request, and checks outcomes:
- Every sitemap page answers 200 with no page errors and no failing request to
  the site, and has no horizontal scroll. On a phone the menu button is shown,
  opens the menu, and a link in it navigates; on desktop every nav link shows.
- The contact form posts to the site's own `/api/contact`, and that handler is
  switched on (a GET answers 405; 404 means the forms are off). **No message
  is sent** unless `--send-contact` is given, which submits one message
  labelled "[SAPA live-smoke]" and expects the on-screen success message.
  `--send-contact` is manual only: run it from your own machine. The form
  needs a Cloudflare Turnstile token, which an automated browser is likely to
  be challenged for, so it opens a visible Chrome window for you to complete
  any check. It refuses to run under CI, and no workflow uses it.
- The next meeting (from the live `meetings.json`, by the club's Central-time
  day) is listed and marked next; its "Add to Calendar" `.ics` downloads as
  `text/calendar` with a matching DTSTART date; clicking that day on the
  calendar opens its details.
- Searches for "auction" and "2009" find results, and the first result
  resolves (200); for a link to a spot on a page, the element exists after load.
- The newest issue in `newsletters.json` downloads as `application/pdf` and
  `archive.html` links it.
- A glossary `#term-<id>` link lands with the term on screen and open; a
  resource guide opens and renders without raw Markdown.
- `/admin/` and `/api/admin/announcements` send a signed-out visitor to the
  Cloudflare Access sign-in (on `www.sastamps.org` only).
- `/sw.js` is the kill switch (it unregisters and has no fetch handler).

It prints PASS/FAIL/WARN lines and writes a JSON report. It exits 1 on any
FAIL, 2 when it could not run at all (Chrome would not start), and 0
otherwise. Warnings never fail: they say when the last posted meeting, or the
last show in the TSDA table, is 21 days away or less, so next quarter's
schedule needs posting.

`.github/workflows/live-smoke.yml` runs it about two minutes after every
deploy (when "CI Testing Pipeline" succeeds on a push to main), weekly on
Monday morning, and on demand. It retries twice (60 s, then 120 s later)
before calling a failure. A failure opens an issue labelled `live-smoke`,
assigned to the repo owner (or comments on the open one); the next passing
run closes it. No workflow run sends a contact message.

## Configuration Files

- `.htmlvalidate.json` - HTML validation rules
- `.eslintrc.json` - JavaScript linting rules
- `.stylelintrc.json` - CSS validation rules
- `.pa11yrc.json` - Accessibility test configuration
- `linkinator.config.json` - Link checker configuration
- `.markdownlintrc.json` - Markdown formatting rules

## Common Issues and Solutions

### HTML Validation Errors

**Issue**: "no-inline-style" errors
**Solution**: Already disabled in config as inline styles are used for critical CSS

**Issue**: "require-sri" warnings for external scripts
**Solution**: Disabled as not all CDNs provide SRI hashes

### JavaScript Linting

**Issue**: "no-unused-vars" for global libraries
**Solution**: Added globals for `Calendar` and `lunr` in config

**Issue**: Console warnings
**Solution**: Console.warn and console.error are allowed for debugging

### CSS Validation

**Issue**: Vendor prefix warnings
**Solution**: `property-no-vendor-prefix` and `value-no-vendor-prefix` are disabled; the at-rule, selector and media-feature prefix rules from `stylelint-config-standard` stay on. Nothing adds prefixes at build time (there is no PostCSS config and no autoprefixer), so write any prefix a property needs by hand in `css/styles.css`

### Link Checking

**Issue**: A link works on the live site but fails locally
**Solution**: The check runs against `_site/`, so rebuild (`npm run build`) after editing a page

## Continuous Testing Workflow

1. **Before Commits**
   ```bash
   npm run test:quick
   ```

2. **Before Deployment**
   ```bash
   npm test
   npm run audit
   ```

3. **Weekly Maintenance**
   - Run full test suite
   - Review Lighthouse scores
   - Check for security updates

## Testing Best Practices

1. **Fix Errors Immediately** - Don't let validation errors accumulate
2. **Test Locally First** - Always test before pushing changes
3. **Monitor Performance** - Keep Lighthouse scores above 90
4. **Accessibility First** - Ensure all content is accessible
5. **Regular Audits** - Run security audits weekly

## Adding New Pages

When adding new HTML pages:
1. Run `npm run build && npm run test:a11y` (every deployed page is tested; nothing to register)
2. Run `npm run test:html` to validate the new page
3. Check all internal links with `npm run test:site-build`
4. Verify performance with `npm run audit:lighthouse`

## Reports

Test reports are saved in the `reports/` directory:
- `lighthouse.html` - Performance audit results
- Additional reports can be configured as needed

The `reports/` directory is git-ignored to avoid committing test artifacts.

## Troubleshooting

### Server Not Running
Many tests require the local server. It serves the built site in `_site/`, so build first:
```bash
npm start   # npm run build, then npm run serve
```

### Port Conflicts
If port 3000 is in use, modify the port in `package.json`:
```json
"serve": "http-server _site -p 3001"
```

### Test Timeouts
For slow connections, increase timeouts in `.pa11yrc.json`.

## Future Enhancements

Consider adding:
- Visual regression testing
- Cross-browser testing automation
- Performance budget enforcement
- Automated deployment checks

---

For questions or issues with the testing setup, please check the configuration files or open an issue in the repository.