import { serveSite } from './routes.js';
import { handleForm, runDaily } from './forms/handler.js';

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

export default {
  async fetch(request, env) {
    const kind = FORM_ROUTES[new URL(request.url).pathname];
    if (kind) {
      if (env.FORMS_ENABLED !== 'true') {return new Response('Not found', { status: 404 });}
      return handleForm(kind, request, env, await emailDeps());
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
