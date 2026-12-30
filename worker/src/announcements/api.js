/**
 * /api/admin/announcements: list, create, edit, take down.
 * worker/src/index.js has already checked the switch, the request's origin and
 * the Access token.
 *
 *   GET  /api/admin/announcements               -> {items}
 *   POST /api/admin/announcements               -> 201 {item}
 *   PUT  /api/admin/announcements/:id           -> {item}   (every field, as in POST)
 *   POST /api/admin/announcements/:id/takedown  -> {item}
 *
 * Errors are {error}, plus {errors: {field: message}} for a 400 'invalid'.
 */
import { readBodyBounded } from '../forms/handler.js';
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

// {fields} or {refusal: Response}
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
  return ok ? { fields: value } : { refusal: invalid(errors) };
}

/**
 * @param {Request} request
 * @param {Object} env
 * @param {{email: string}|null} user - from verifyAccess
 * @param {{now?: () => number}} [deps]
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
      return json(201, { item });
    }

    if (action !== 'PUT item' && action !== 'POST takedown') {return json(405, { error: 'method_not_allowed' });}
    const existing = await store.getById(env.DB, Number(id));
    if (!existing) {return json(404, { error: 'not_found' });}

    if (takedown) {
      if (existing.status === 'taken_down') {return json(200, { item: existing });}
      const item = await store.setStatus(env.DB, existing.id, 'taken_down', user.email, now);
      clearCurrentCache();
      return json(200, { item });
    }

    const { fields, refusal } = await readFields(request, now);
    if (refusal) {return refusal;}
    const status = fields.status ?? existing.status;
    if (status === 'draft' && existing.status !== 'draft') {
      return invalid({ status: 'It has been published, so it cannot go back to being a draft. Take it down instead.' });
    }
    const item = await store.update(env.DB, existing.id, { ...fields, status }, user.email, now);
    clearCurrentCache();
    return json(200, { item });
  } catch (error) {
    console.error('announcements: admin request failed', error);
    return json(500, { error: 'server_error' });
  }
}
