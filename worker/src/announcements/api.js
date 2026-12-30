/**
 * /api/admin/announcements: list, create, edit, take down.
 * worker/src/index.js has already checked the switch, the request's origin and
 * the Access token.
 *
 *   GET  /api/admin/announcements               -> {items}
 *   POST /api/admin/announcements               -> 201 {item}
 *   PUT  /api/admin/announcements/:id           -> {item}   (every field, as in POST, plus
 *        the updated_at the editor was looking at; 409 {item} if it has changed since)
 *   POST /api/admin/announcements/:id/takedown  -> {item}
 *
 * Errors are {error}, plus {errors: {field: message}} for a 400 'invalid'.
 */
import { readBodyBounded } from '../forms/handler.js';
import { buildNotice, notifyOwner } from '../notify.js';
import { clearCurrentCache } from './current.js';
import { validate, makeSlug } from './validate.js';
import * as store from './store.js';

export { validate, makeSlug };

export const MAX_JSON = 64 * 1024;
const ROUTE = /^\/api\/admin\/announcements(?:\/(\d{1,15})(\/takedown)?)?$/;

export const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
});

const invalid = (errors) => json(400, { error: 'invalid', errors });

// {fields, seen} or {refusal: Response}; seen is the updated_at sent with an edit
async function readFields(request, now) {
  const bytes = await readBodyBounded(request, MAX_JSON);
  if (!bytes) {return { refusal: json(413, { error: 'too_large' }) };}
  let input;
  try {
    input = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return { refusal: json(400, { error: 'bad_json' }) };
  }
  const { ok, errors, value } = validate(input, now);
  return ok ? { fields: value, seen: input.updated_at } : { refusal: invalid(errors) };
}

/**
 * Email the owner about a change that is already saved. A failure is kept on
 * the row, for the admin page to show, and cleared by the next notice that goes.
 * @returns {Promise<Object>} the item, with last_notice_error up to date
 */
async function tellOwner(env, action, item, actor, deps) {
  const notice = buildNotice({
    action,
    actor,
    item: { ...item, details_url: item.details ? `/announcements/${item.slug}` : undefined },
    siteUrl: env.SITE_ORIGIN
  });
  if (env.ENVIRONMENT === 'staging') {notice.subject = `[SAPA UAT test] ${notice.subject}`;}
  const sent = await notifyOwner(env, notice, (message) => store.setNoticeError(env.DB, item.id, message), deps);
  if (sent.ok && item.last_notice_error) {
    await store.setNoticeError(env.DB, item.id, null).catch((error) => console.error('announcements: notice error not cleared', error));
  }
  return { ...item, last_notice_error: sent.ok ? null : sent.error };
}

/**
 * @param {Request} request
 * @param {Object} env
 * @param {{email: string}|null} user - from verifyAccess
 * @param {{EmailMessage?: Function, now?: () => number}} [deps]
 * @returns {Promise<Response>}
 */
export async function handleAdmin(request, env, user, deps = {}) {
  if (!user) {return json(403, { error: 'forbidden' });}
  const match = new URL(request.url).pathname.match(ROUTE);
  if (!match) {return json(404, { error: 'not_found' });}
  const [, id, takedown] = match;
  const action = `${request.method} ${takedown ? 'takedown' : id ? 'item' : 'list'}`;
  const now = deps.now ? deps.now() : Date.now();

  try {
    if (action === 'GET list') {return json(200, { items: await store.listAll(env.DB) });}

    if (action === 'POST list') {
      const { fields, refusal } = await readFields(request, now);
      if (refusal) {return refusal;}
      const item = await store.insert(env.DB, { ...fields, status: fields.status ?? 'draft' }, user.email, now);
      clearCurrentCache();
      return json(201, { item: item.status === 'draft' ? item : await tellOwner(env, 'publish', item, user.email, deps) });
    }

    if (action !== 'PUT item' && action !== 'POST takedown') {return json(405, { error: 'method_not_allowed' });}
    const existing = await store.getById(env.DB, Number(id));
    if (!existing) {return json(404, { error: 'not_found' });}

    if (takedown) {
      if (existing.status === 'taken_down') {return json(200, { item: existing });}
      const item = await store.setStatus(env.DB, existing.id, 'taken_down', user.email, now);
      clearCurrentCache();
      return json(200, { item: existing.status === 'draft' ? item : await tellOwner(env, 'takedown', item, user.email, deps) });
    }

    const { fields, seen, refusal } = await readFields(request, now);
    if (refusal) {return refusal;}
    // Otherwise a form left open would undo someone else's take-down or edit.
    if (seen !== existing.updated_at) {return json(409, { error: 'changed', item: existing });}
    const status = fields.status ?? existing.status;
    if (status === 'draft' && existing.status !== 'draft') {
      return invalid({ status: 'It has been published, so it cannot go back to being a draft. Take it down instead.' });
    }
    const item = await store.update(env.DB, existing.id, { ...fields, status }, user.email, now, seen);
    if (!item) {return json(409, { error: 'changed', item: await store.getById(env.DB, existing.id) });}
    clearCurrentCache();
    if (status === 'draft') {return json(200, { item });}
    const change = status === 'published' && existing.status !== 'published' ? 'publish' : 'edit';
    return json(200, { item: await tellOwner(env, change, item, user.email, deps) });
  } catch (error) {
    console.error('announcements: admin request failed', error);
    return json(500, { error: 'server_error' });
  }
}
