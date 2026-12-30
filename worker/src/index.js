import { serveSite } from './routes.js';
import { handleForm, runDaily } from './forms/handler.js';
import { handleCurrent } from './announcements/current.js';
import { handleAdmin, json } from './announcements/api.js';
import { handleDetails } from './announcements/details.js';
import { devUser, verifyAccess } from './auth.js';

const FORM_ROUTES = { '/api/contact': 'contact', '/api/rsvp': 'rsvp' };

// cloudflare:email exists only in the Workers runtime. It is imported lazily,
// so node:test can import this module (the forms code takes the constructor
// as a parameter), and a request with the forms switched off never loads it.
let EmailMessage;
async function emailDeps() {
  if (!EmailMessage) {
    ({ EmailMessage } = await import('cloudflare:email'));
  }
  return { EmailMessage };
}

// Access signs people in by cookie, so another site could make a signed-in
// browser post here. It cannot send JSON from its own origin without a CORS
// permission this Worker never gives.
function isOwnJsonWrite(request, env) {
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  return type === 'application/json' && Boolean(env.SITE_ORIGIN) && request.headers.get('Origin') === env.SITE_ORIGIN;
}

async function adminApi(request, env) {
  if (request.method !== 'GET' && !isOwnJsonWrite(request, env)) {return json(403, { error: 'forbidden' });}
  const user = devUser(request, env) ?? await verifyAccess(request, env);
  if (!user) {return json(403, { error: 'forbidden' });}
  // Without the email module a change is still saved; its notice is recorded as failed.
  const deps = request.method === 'GET' ? {} : await emailDeps().catch(() => ({}));
  return handleAdmin(request, env, user, deps);
}

// The page is bundled into the Worker, not deployed as a file: files are served
// without the Worker, which would leave it reachable with the switch off. It
// holds nothing private; the API above is what checks who is asking.
async function adminPage() {
  const { default: page } = await import('../../admin/index.html');
  return new Response(page, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
      'x-frame-options': 'DENY',
      'content-security-policy': "frame-ancestors 'none'"
    }
  });
}

// Release 2. Returns null for a path it does not own. Called only while
// ANNOUNCEMENTS_ENABLED is "true"; until then these paths fall through to the
// site like any other unknown path.
async function announcementsRoute(request, env) {
  const { pathname } = new URL(request.url);
  if (pathname === '/api/announcements/current') {return handleCurrent(request, env);}
  if (pathname.startsWith('/api/admin/')) {return adminApi(request, env);}
  if (request.method !== 'GET' && request.method !== 'HEAD') {return null;}
  if (pathname === '/admin/') {return adminPage();}
  if (pathname === '/admin') {return Response.redirect(new URL('/admin/', request.url), 302);}
  const [, slug] = pathname.match(/^\/announcements\/([a-z0-9-]+)$/) || [];
  return slug ? handleDetails(request, env, slug) : null;
}

export default {
  async fetch(request, env) {
    const kind = FORM_ROUTES[new URL(request.url).pathname];
    if (kind) {
      if (env.FORMS_ENABLED !== 'true') {return new Response('Not found', { status: 404 });}
      return handleForm(kind, request, env, await emailDeps());
    }
    if (env.ANNOUNCEMENTS_ENABLED === 'true') {
      const response = await announcementsRoute(request, env);
      if (response) {return response;}
    }
    return serveSite(request, env);
  },

  // The daily Cron Trigger (wrangler.jsonc): retry unsent submissions, email
  // the owner a digest, delete expired rows. It runs even while the forms are
  // switched off, so retention still applies after a rollback.
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(emailDeps().then((deps) => runDaily(env, deps)).catch((error) => {
      console.error('forms cron failed', error);
    }));
  }
};
