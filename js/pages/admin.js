/**
 * The announcements admin page (admin/index.html, served at /admin/).
 *
 * Whatever is typed is kept in this browser on every keystroke and dropped only
 * once it is saved, so an expired sign-in, a closed tab or a lost connection
 * costs nothing.
 */
import '../utils/footer-year.js';
import { safeLocalStorageGet, safeLocalStorageSet, safeLocalStorageRemove } from '../utils/safe-dom.js';
import { EMPTY, fieldsFromItem, formErrors, groupItems, makeBold, toPayload, webAddress } from '../modules/announcement-form.js';
import { chicagoDate } from '../../worker/src/announcements/window.js';
import { escapeHtml, formatText } from '../../worker/src/announcements/format.js';
import { renderBanner } from '../../worker/src/announcements/render.js';
import { LIMITS } from '../../worker/src/announcements/validate.js';

const API = '/api/admin/announcements';
const KEPT = 'sapa-announcement-draft';
const TEXT_FIELDS = Object.keys(EMPTY).filter((name) => name !== 'kind');
const PUBLISH_LABEL = { draft: 'Publish', published: 'Save changes', taken_down: 'Publish again' };
const SIGN_IN = '<a href="/admin/">Sign in again</a>';
const WHY = {
  signin: `Your sign-in expired. Your text is kept. ${SIGN_IN}, and carry on where you stopped.`,
  offline: 'The website could not be reached. Your text is kept. Check your internet connection and try again.',
  gone: 'That announcement could not be found. Your text is kept. Reload the page and look in the list below.',
  server: 'Something went wrong on the website. Your text is kept. Please try again in a few minutes.'
};

const $ = (id) => document.getElementById(id);
const form = $('announcement-form');

let items = [];
let editing = null; // {id, status, updated_at} of the announcement in the form, or null for a new one
let typed = false; // the form holds something not saved yet
let checked = false; // errors are showing, so keep them up to date

const longDate = (day) => new Date(`${day}T00:00:00Z`)
  .toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

// ── talking to the server ───────────────────────────────────────────────────

class Refused extends Error {
  constructor(why, { errors, item } = {}) {
    super(why);
    this.why = why;
    this.errors = errors;
    this.item = item;
  }
}

async function call(path = '', method = 'GET', body) {
  let res;
  try {
    // An expired sign-in answers with a redirect to Cloudflare's sign-in page.
    res = await fetch(API + path, {
      method,
      redirect: 'manual',
      cache: 'no-store',
      ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    });
  } catch {
    throw new Refused('offline');
  }
  if (res.type === 'opaqueredirect' || res.status === 401 || res.status === 403) {throw new Refused('signin');}
  const answer = await res.json().catch(() => null);
  if (res.status === 400 && answer && answer.errors) {throw new Refused('invalid', answer);}
  if (res.status === 409 && answer && answer.item) {throw new Refused('changed', answer);}
  if (res.status === 404) {throw new Refused('gone');}
  if (!res.ok || !answer) {throw new Refused('server');}
  return answer;
}

/**
 * Browsers keep the public answers for a minute. Replace this browser's copies,
 * so whoever made a change and goes to look at it does not see the old one.
 */
const freshen = (item) => Promise.all(['/api/announcements/current', `/announcements/${item.slug}`]
  .map((url) => fetch(url, { cache: 'reload' }).catch(() => null)));

// ── messages ────────────────────────────────────────────────────────────────

/** @param {string} html - our own words; anything typed in it must be escaped */
function say(id, html) {
  const box = $(id);
  box.hidden = !html;
  box.innerHTML = html;
  if (html) {
    box.focus({ preventScroll: true });
    box.scrollIntoView({ block: 'center' });
  }
}

function clearMessages() {
  say('message', '');
  say('problem', '');
}

// ── the form ────────────────────────────────────────────────────────────────

function readForm() {
  const fields = { kind: form.elements.kind.value };
  for (const name of TEXT_FIELDS) {fields[name] = $(name).value;}
  return fields;
}

function showPreview(fields) {
  const { headline, body, ...rest } = toPayload(fields, 'draft');
  const banner = renderBanner({
    ...rest,
    id: 'preview',
    slug: 'preview',
    headline: headline.trim() || 'Your headline',
    body: body.trim() || 'Your text',
    button_url: rest.button_url || (fields.kind === 'link' ? 'https://example.com/' : '')
  });
  const details = fields.kind === 'details' && fields.details.trim()
    ? `<div class="admin-preview-details"><h3>The details page</h3>${formatText(fields.details)}</div>` : '';
  $('preview').innerHTML = banner + details;
}

function showCounts(fields) {
  for (const name of ['headline', 'body', 'button_label', 'details']) {
    $(`${name}-hint`).textContent = `${[...fields[name].trim()].length} of ${LIMITS[name]} characters used`;
  }
}

function showErrors(errors) {
  for (const name of TEXT_FIELDS) {
    const box = $(`${name}-error`);
    box.textContent = errors[name] || '';
    box.hidden = !errors[name];
    $(name).setAttribute('aria-invalid', String(Boolean(errors[name])));
  }
}

function refresh() {
  const fields = readForm();
  for (const part of form.querySelectorAll('[data-for]')) {
    part.hidden = !part.dataset.for.split(' ').includes(fields.kind);
  }
  showPreview(fields);
  showCounts(fields);
  if (checked) {
    const errors = formErrors(fields);
    showErrors(errors);
    if (!Object.keys(errors).length) {
      checked = false;
      say('problem', '');
    }
  }
  return fields;
}

function fillForm(fields, item) {
  editing = item && { id: item.id, status: item.status, updated_at: item.updated_at };
  form.elements.kind.value = fields.kind;
  for (const name of TEXT_FIELDS) {$(name).value = fields[name];}
  checked = false;
  showErrors({});
  const status = editing ? editing.status : 'draft';
  $('form-title').textContent = editing ? 'Change this announcement' : 'Write a new announcement';
  $('publish').textContent = PUBLISH_LABEL[status];
  $('save-draft').hidden = status !== 'draft';
  $('start-over').textContent = editing ? 'Cancel' : 'Clear the form';
  refresh();
}

function newForm() {
  typed = false;
  safeLocalStorageRemove(KEPT);
  fillForm({ ...EMPTY, show_from: chicagoDate() }, null);
}

function onTyping() {
  typed = true;
  safeLocalStorageSet(KEPT, { fields: refresh(), editing });
}

const mayDiscard = () => !typed || window.confirm('The form has text you have not saved. Throw it away?');

function goToForm() {
  $('form-title').scrollIntoView({ block: 'start' });
  $('headline').focus({ preventScroll: true });
}

function showInvalid(errors) {
  checked = true;
  showErrors(errors);
  const wrong = TEXT_FIELDS.filter((name) => errors[name]);
  const count = wrong.length === 1 ? 'One thing needs' : `${wrong.length} things need`;
  say('problem', wrong.length ? `Not saved yet. ${count} fixing. Look for the red words above.` : escapeHtml(errors.status || WHY.server));
  if (wrong.length) {
    $(wrong[0]).focus({ preventScroll: true });
    $(wrong[0]).scrollIntoView({ block: 'center' });
  }
}

function savedMessage(item, before) {
  const name = `<strong>${escapeHtml(item.headline)}</strong>`;
  if (item.status === 'draft') {return `Draft saved: ${name}. Nobody else can see it. It is in the list below when you want to publish it.`;}
  const today = chicagoDate();
  const when = item.show_from > today ? `from ${longDate(item.show_from)}` : 'now, or within a couple of minutes,';
  const done = before === 'published' ? 'Changes saved' : 'Published';
  return `${done}: ${name}. It shows on the homepage ${when} until the end of ${longDate(item.show_until)}. <a href="/">See the homepage</a>`;
}

/** Someone else got there first. Nothing was saved; the next press is a decision, not an accident. */
function showChanged(item) {
  items = items.map((other) => (other.id === item.id ? item : other));
  showList();
  fillForm(readForm(), item);
  onTyping();
  const what = item.status === 'taken_down' ? 'taken down' : 'changed';
  say('problem', `Not saved. This announcement was ${what} by ${escapeHtml(item.updated_by)} after you opened it. Your text is still in the form. `
    + `To use it anyway, press ${PUBLISH_LABEL[item.status]}. To leave the announcement as it is now, press Cancel.`);
}

let busy = false;
/** One request at a time: a second press must not publish twice. */
async function whileBusy(work) {
  if (busy) {return;}
  busy = true;
  document.body.setAttribute('aria-busy', 'true');
  try {
    await work();
  } catch (error) {
    if (!(error instanceof Refused)) {throw error;}
    if (error.why === 'invalid') {
      showInvalid(error.errors);
    } else if (error.why === 'changed') {
      showChanged(error.item);
    } else {
      say('problem', WHY[error.why]);
    }
  } finally {
    busy = false;
    document.body.removeAttribute('aria-busy');
  }
}

const save = (status) => whileBusy(async () => {
  clearMessages();
  const fields = readForm();
  const errors = formErrors(fields);
  if (Object.keys(errors).length) {
    showInvalid(errors);
    return;
  }
  const before = editing && editing.status;
  const { item } = await call(editing ? `/${editing.id}` : '', editing ? 'PUT' : 'POST',
    { ...toPayload(fields, status), ...(editing && { updated_at: editing.updated_at }) });
  if (item.status !== 'draft') {await freshen(item);}
  items = [item, ...items.filter((other) => other.id !== item.id)];
  newForm();
  showList();
  say('message', savedMessage(item, before));
});

// ── the list ────────────────────────────────────────────────────────────────

const GROUPS = [
  ['now', 'On the homepage now'],
  ['waiting', 'Waiting for a place (the homepage shows two at a time)'],
  ['coming', 'Coming up'],
  ['drafts', 'Drafts, not published']
];

function describe(item) {
  const span = `${longDate(item.show_from)} to ${longDate(item.show_until)}`;
  if (item.status === 'taken_down') {return item.was_public ? 'Taken down' : 'Taken down before anyone saw it';}
  return item.status === 'draft' ? `Planned for ${span}` : span;
}

function itemHtml(item, group) {
  const name = `<span class="sr-only">: ${escapeHtml(item.headline)}</span>`;
  const takedown = group === 'past' ? '' : ` <button type="button" class="btn btn-secondary btn-sm" data-takedown="${item.id}">${group === 'drafts' ? 'Throw away' : 'Take down'}${name}</button>`;
  const hasPage = item.details && (group === 'now' || group === 'waiting' || (group === 'past' && (item.status === 'published' || item.was_public)));
  return `<div class="admin-item" data-id="${item.id}">
    <h4>${escapeHtml(item.headline)}</h4>
    <p>${escapeHtml(describe(item))}<br>Last changed by ${escapeHtml(item.updated_by)}</p>
    ${item.last_notice_error ? '<p class="admin-hint">The email that tells the webmaster about this change could not be sent. The announcement itself is fine.</p>' : ''}
    ${hasPage ? `<p><a href="/announcements/${escapeHtml(item.slug)}">Open its details page</a></p>` : ''}
    <button type="button" class="btn btn-outline btn-sm" data-edit="${item.id}">Edit${name}</button>${takedown}
  </div>`;
}

function showList() {
  const groups = groupItems(items, Date.now());
  const parts = GROUPS.filter(([key]) => groups[key].length)
    .map(([key, title]) => `<h3>${title}</h3>${groups[key].map((item) => itemHtml(item, key)).join('')}`);
  if (groups.past.length) {
    const past = groups.past.map((item) => itemHtml(item, 'past')).join('');
    parts.push(`<details id="past"><summary>Finished or taken down (${groups.past.length})</summary><h3>Finished or taken down</h3>${past}</details>`);
  }
  $('list').innerHTML = parts.join('') || '<p>Nothing yet. The first announcement you save will be listed here.</p>';
}

async function loadList() {
  try {
    ({ items } = await call());
    showList();
    // Text kept from an earlier visit: the announcement may have been taken
    // down since, and "Save changes" would quietly put it back up.
    const open = editing && items.find(({ id }) => id === editing.id);
    if (open && open.status !== editing.status) {
      // Its old updated_at stays, so saving still says who changed it.
      fillForm(readForm(), { ...open, updated_at: editing.updated_at });
      onTyping();
    }
  } catch (error) {
    if (!(error instanceof Refused)) {throw error;}
    $('list').innerHTML = `<p class="admin-message admin-message-problem">The list could not be loaded. ${WHY[error.why] || WHY.server}</p>`;
  }
}

function edit(item) {
  if (!mayDiscard()) {return;}
  clearMessages();
  newForm();
  fillForm(fieldsFromItem(item), item);
  goToForm();
}

function takeDown(item) {
  const draft = item.status === 'draft';
  const question = draft ? `Throw away the draft "${item.headline}"?` : `Take down "${item.headline}"? It comes off the homepage right away.`;
  if (!window.confirm(question)) {return;}
  whileBusy(async () => {
    clearMessages();
    const { item: after } = await call(`/${item.id}/takedown`, 'POST', {});
    if (!draft) {await freshen(after);}
    items = items.map((other) => (other.id === after.id ? after : other));
    // It may be open in the form: its buttons must follow its new status.
    if (editing && editing.id === after.id) {
      editing.status = after.status;
      if (typed) {
        fillForm(readForm(), after);
        onTyping();
      } else {
        newForm();
      }
    }
    showList();
    say('message', `${draft ? 'Thrown away' : 'Taken down'}: <strong>${escapeHtml(item.headline)}</strong>.${draft ? '' : ' It leaves the homepage within a couple of minutes.'}`);
  });
}

// ── start ───────────────────────────────────────────────────────────────────

function listen() {
  form.addEventListener('input', onTyping);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    save('published');
  });
  // Enter in a one-line field would press Publish.
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.matches('input')) {event.preventDefault();}
  });
  $('save-draft').addEventListener('click', () => save('draft'));
  $('start-over').addEventListener('click', () => {
    if (!mayDiscard()) {return;}
    clearMessages();
    newForm();
    goToForm();
  });
  $('button_url').addEventListener('change', () => {
    const address = webAddress($('button_url').value);
    if (address !== $('button_url').value) {
      $('button_url').value = address;
      onTyping();
    }
  });
  for (const button of form.querySelectorAll('[data-bold]')) {
    // Pressing the button must not lose the selection it works on.
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      const area = $(button.dataset.bold);
      const bold = makeBold(area.value, area.selectionStart, area.selectionEnd);
      area.focus();
      if (!bold) {
        $(`${area.id}-hint`).textContent = 'First select the words to make bold, then press the button.';
        return;
      }
      area.value = bold.text;
      area.setSelectionRange(bold.start, bold.end);
      onTyping();
    });
  }
  // Links in the preview are only to look at.
  $('preview').addEventListener('click', (event) => event.preventDefault());
  $('list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-edit], [data-takedown]');
    if (!button) {return;}
    const item = items.find(({ id }) => id === Number(button.dataset.edit || button.dataset.takedown));
    if (button.dataset.edit) {edit(item);} else {takeDown(item);}
  });
}

listen();
const kept = safeLocalStorageGet(KEPT);
if (kept && kept.fields) {
  fillForm({ ...EMPTY, ...kept.fields }, kept.editing);
  typed = true;
  say('message', 'Welcome back. The text you had not saved is still in the form below.');
} else {
  newForm();
}
loadList();
