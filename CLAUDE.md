# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

The **San Antonio Philatelic Association (SAPA)** website, `https://www.sastamps.org`: a static site for a stamp collecting club, served by one Cloudflare Worker that also handles the contact form and meeting RSVPs. The repository is **public**: never commit secrets, or email addresses that are not already on the site.

## Core Development Commands

```bash
npm ci                        # First, in every fresh checkout or worktree

# Build and serve
npm run build                 # Full build: dist/ + css/*.min.css, site assembled in _site/
npm start                     # Build, then serve _site/ (port 3000)
npm run serve                 # Serve the last build (_site/) without rebuilding
npm run analyze:bundle        # Rebuild the JavaScript and print bundle sizes

# Check
bin/ci                        # The local gate: every check below and the browser journeys
npm run test:quick            # HTML, inline scripts, JS and CSS linting
npm run test:unit             # node --test over tests/
npm run validate:data         # Data files against data/schemas/
npm run test:site-build       # Build and check _site/, links included
npm run test:a11y             # Accessibility of every page in _site/ (build first)
npm run test:md               # Markdown
```

`_site/` is a copy, so an edit shows only after a full build (`npm run build` or `npm start`). `npm run serve` serves files only: `/api/*` and `/admin/` need the Worker, which the journey scripts start with `wrangler dev --local`.

The contact form, RSVP and announcement journeys run in headless Chrome against a local Worker and database: `node scripts/test-forms-journey.js contact` (or `rsvp`) and `node scripts/test-announcement-journey.js`. Build first. See `TESTING.md` for the other checks.

## Architecture Overview

### Technology Stack
- **Pages**: hand-written HTML, CSS and vanilla JavaScript (ES modules). Most pages load their own bundle; `membership.html` and `404.html` still load the older shared `js/script.js`, and `js/pages/membership.js` is built but not used
- **Build**: `scripts/build.js`, using esbuild for JavaScript and CSS, and Sharp for WebP images
- **Search**: Lunr.js over an index built from `data/` and the pages themselves
- **Calendar**: Vanilla Calendar Pro on the meetings page
- **Server**: a Cloudflare Worker (`worker/`) with a D1 database, on the **free plan only**

### Project Structure
```
sastamps/
├── *.html               # The pages, at the root
├── js/
│   ├── script.js        # Older shared bundle: membership.html and 404.html
│   ├── pages/           # Entry points of the page bundles (home.js, meetings.js, ...)
│   ├── modules/         # Shared features (search-engine.js, rsvp-dialog.js, ...)
│   └── utils/           # Helpers (safe-dom.js, fetch-json.js, ...)
├── css/                 # styles.css, critical.css, font-loading.css (*.min.css are generated)
├── data/                # Meetings, newsletters, glossary, resources, .ics files, schemas
├── public/              # Newsletter PDFs and calendar feeds
├── admin/               # The announcements admin page, bundled into the Worker
├── worker/
│   ├── src/             # Routing, forms, announcements, sign-in check, owner notices
│   └── migrations/      # D1 migrations, applied by hand and never from CI
├── scripts/             # Build, checks and browser journeys
├── tests/               # Unit tests
├── docs/cloudflare/     # How hosting works and how to operate it
├── wrangler.jsonc       # Worker configuration and feature flags
├── _headers             # Response headers Cloudflare adds
├── dist/                # Generated (git-ignored)
└── _site/               # The built site that deploys (git-ignored)
```

`scripts/lib/site.js` is the list of what deploys. A file it does not name is not copied to `_site/`. `admin/index.html` is served too, from inside the Worker.

### The Worker
- `/api/contact` and `/api/rsvp` (`worker/src/forms/`): validation, Cloudflare Turnstile, a per-visitor rate limit and D1 storage, then an email to the owner. A daily cron retries unsent messages and deletes expired rows.
- `/admin/`, `/api/admin/*`, `/api/announcements/current` and `/announcements/*` (`worker/src/announcements/`): homepage announcements. They exist only while `ANNOUNCEMENTS_ENABLED` in `wrangler.jsonc` is `"true"`; check its value before assuming they are live. Cloudflare Access handles the sign-in, and `worker/src/auth.js` checks it again.
- Extensionless paths such as `/meetings` are mapped to their page.
- Production secrets are set with `wrangler secret put`. `wrangler.jsonc` lists their names.

### Data Files
- `data/meetings/meetings.json` - Meeting schedules and details
- `data/newsletters/newsletters.json` - Newsletter metadata and links
- `data/newsletters/archived-newsletters.json` - The archive
- `data/members/resources.json` - Educational resources and guides
- `data/glossary/glossary.json` - Philatelic terminology
- `data/calendar/*.ics` - One calendar file per meeting

The schemas are in `data/schemas/`. To add a newsletter, use the `/philatex-update` skill.

## Development Patterns

### Safe DOM operations
Escape anything from a data file or a visitor before it goes into HTML: `escapeHTML` and `safeUrl` in `js/utils/safe-dom.js`. The same file has null-safe lookups and storage helpers:

```javascript
const element = safeQuerySelector('.selector');
if (!element) return;

const success = safeLocalStorageSet('key', 'value');
```

### Imports
```javascript
// Import only what is used, so esbuild can drop the rest
import { debounce } from '../utils/performance.js';
import { safeQuerySelector } from '../utils/safe-dom.js';
```

Page bundles are single files (`splitting: false`), so a dynamic `import()` does not make a bundle smaller.

### Security
- Pages set their Content Security Policy in a `<meta>` tag, which `test:site-build` checks. A new outside script, font or frame needs an entry there.
- `_headers` adds the headers a `<meta>` tag cannot set, such as those that stop other sites framing ours.
- Validate every visitor input in the Worker. Browser checks are only a convenience.

### No service worker
The site registers none. `sw.js` is a kill switch that removes an old one from visitors' browsers. Keep it deployed, and do not add caching to it.

## Deployment

- A push to `main` runs `.github/workflows/ci.yml`, which tests the build and deploys that same `_site/` and the Worker to Cloudflare. **Merging is deploying.**
- `live-smoke.yml` then checks the live site.
- D1 migrations are applied by hand, before the deploy that needs them.
- GitHub Pages is off since 2026-12-30. `docs/cloudflare/operations.md` covers rollback, DNSSEC, secrets and the database.

## Important Notes

### Keep `CNAME`
It no longer controls hosting, but the build and its checks read the site's address from it.

### Never edit directly
- `dist/`, `_site/` and `css/*.min.css` are build output.
- Change `data/schemas/` only when the data format itself changes.

### Old files that are not deployed
`contact-handler.php`, `csrf-token.php`, `security-headers.php`, `netlify/`, `SERVER_VALIDATION_SETUP.md`, `q4_update.html` and `test-xss-fix.html` are left over from earlier designs. Do not build on them.
