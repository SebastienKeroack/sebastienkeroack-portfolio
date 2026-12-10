// # Native gap: Optional services share one expiring choice across pages and tabs.

import { clearDrafts, read, remove, write } from '../storage.mjs';

const form = document.getElementById('cookie-choices');
const status = document.getElementById('cookie-status');
const settings = document.getElementById('cookie-settings');
const analytics = location.hostname === 'dev.sebastienkeroack.com';
const key = 'privacy-choices-v1';
const lifetime = 180 * 24 * 60 * 60 * 1000;

for (const element of form.querySelectorAll('[data-metrics]'))
  element.hidden = !analytics;
const options = [...form.querySelectorAll('label:not([hidden]) input')];
const details = form.querySelector('details');
details.hidden = !settings && options.length < 2;
if (settings) {
  form.append(status);
  settings.append(form);
  details.open = true;
}

let record;
let temporary = false;
let timer;
let opener;

function apply() {
  clearTimeout(timer);
  if (record) {
    const remaining = record.until - Date.now();
    if (remaining <= 0) {
      record = null;
      clearDrafts();
      remove(key);
    } else {
      timer = setTimeout(refresh, Math.min(remaining, 2147483647));
    }
  }
  const allowed = [];
  for (const input of options) {
    input.checked = record?.allowed.includes(input.value) ?? false;
    if (input.checked) allowed.push(input.value);
  }
  document.documentElement.dataset.cookieChoices = allowed.join(' ');
  form.hidden = !options.length || (!!record && !settings);

  // Detaching a script cannot stop its callbacks. Block unload beacons before
  // replacing a document that already ran a service the visitor just revoked.
  if (
    [...document.querySelectorAll('script[data-service]')].some(
      (script) => !allowed.includes(script.dataset.service),
    )
  ) {
    const policy = document.createElement('meta');
    policy.httpEquiv = 'Content-Security-Policy';
    policy.content = "default-src 'none'; form-action 'none'";
    document.head.append(policy);
    location.reload();
    return;
  }
  document.dispatchEvent(new Event('cookiechoices'));
  if (
    analytics &&
    allowed.includes('metrics') &&
    !document.querySelector('script[data-service="metrics"]')
  ) {
    const script = document.createElement('script');
    script.dataset.service = 'metrics';
    script.type = 'module';
    script.src =
      'https://static.cloudflareinsights.com/beacon.min.js?token=ee291904195847cbb863fe92d6c2fbdb';
    document.head.append(script);
  }
}

function refresh() {
  if (!temporary) {
    try {
      const saved = JSON.parse(read(key));
      record =
        Array.isArray(saved?.allowed) && Number.isFinite(saved.until) ?
          saved
        : null;
    } catch {
      record = null;
    }
  }
  apply();
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const action = event.submitter?.value;
  if (!action) return;
  const allowed = options
    .filter(
      (input) => action === 'allow' || (action === 'save' && input.checked),
    )
    .map((input) => input.value);
  record = { allowed, until: Date.now() + lifetime };
  temporary = !write(key, JSON.stringify(record));
  if (temporary) remove(key);
  if (!allowed.includes('drafts')) clearDrafts();
  apply();
  status.textContent =
    temporary ? form.dataset.temporary
    : settings ? form.dataset.saved
    : '';
  if (form.hidden) {
    const target =
      opener?.closest('[hidden]') ?
        document.querySelector('.g-recaptcha')
      : opener;
    const next = target ?? document.querySelector('main');
    if (next !== opener) next.tabIndex = -1;
    next.focus({ preventScroll: !opener });
    opener = null;
  }
});

document
  .querySelector('[data-cookie-settings]')
  ?.addEventListener('click', (event) => {
    event.preventDefault();
    opener = event.currentTarget;
    form.hidden = false;
    details.open = true;
    form.querySelector('input').focus();
  });
window.addEventListener('storage', (event) => {
  if (event.key === key || event.key === null) {
    temporary = false;
    refresh();
    if (!record?.allowed.includes('drafts')) clearDrafts();
  }
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) refresh();
});
refresh();
