// # Native gap: The browser submits forms, but reCAPTCHA, ARIA validity sync, and iframe feedback need coordination.

import { clearDrafts, draftKeys, read, write } from '../storage.mjs';

const form = document.getElementById('contact-form');
const page = document.documentElement;
const result = form.querySelector('iframe');
const button = form.querySelector('button[type="submit"]');
const captcha = form.querySelector('.g-recaptcha');
const announcer = form.querySelector('[data-field-announcer]');
const status = document.createElement('p');
status.setAttribute('role', 'status');
status.textContent = form.dataset.errorLabel;
status.hidden = true;
result.before(status);

let saveDrafts = false;
let allowVerification = false;
const drafts = Object.entries(draftKeys).map(([name, key]) => {
  const field = form.elements.namedItem(name);
  field.addEventListener('change', () => {
    if (saveDrafts) write(key, field.value);
  });
  return { key, field };
});

// Sync aria-invalid and aria-describedby with native :user-invalid so screen
// readers announce errors only after interaction, matching the visual state.
const flagged = new WeakSet();
const announced = new WeakSet();
let announceTimer;
let announcedField;

function collapseText(value) {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function readableError(node) {
  const message = node?.querySelector?.('.field-error-text');
  if (message) return collapseText(message.textContent);
  return collapseText(node?.textContent).replace(/^!\s*/, '');
}

function announce(message, { delay = 0, field = null } = {}) {
  if (!announcer || !message) return;
  clearTimeout(announceTimer);
  announcer.textContent = '';
  announcedField = field;
  announceTimer = setTimeout(() => {
    announcer.textContent = message;
  }, delay);
}

function showStatus({ focus = false } = {}) {
  status.hidden = false;
  status.textContent = form.dataset.errorLabel;
  announce(form.dataset.errorLabel);
  if (focus) {
    status.tabIndex = -1;
    status.focus?.({ preventScroll: true });
  }
}

function linkError(el, shown) {
  const errorId = el.dataset?.error;
  if (!errorId) return;
  const ids = (el.getAttribute('aria-describedby') || '')
    .split(/\s+/)
    .filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
  else el.removeAttribute('aria-describedby');
}

function announceFieldError(el) {
  if (!el.dataset?.error) return;
  const error = document.getElementById(el.dataset.error);
  if (!error) return;
  const label = collapseText(el.labels?.[0]?.textContent?.replace(/\*/g, ''));
  const message = readableError(error);
  announce(label ? `${label}: ${message}` : message, {
    delay: 500,
    field: el,
  });
}

function syncAria(el, shouldAnnounce = false) {
  if (!el?.matches?.('input, textarea')) return;
  const invalid = el.matches(':user-invalid');
  if (invalid) {
    if (shouldAnnounce && !announced.has(el)) {
      announceFieldError(el);
      announced.add(el);
    }
    el.setAttribute('aria-invalid', 'true');
    linkError(el, true);
    flagged.add(el);
  } else if (flagged.has(el) || el.getAttribute('aria-invalid') !== 'true') {
    el.setAttribute('aria-invalid', 'false');
    linkError(el, false);
    flagged.delete(el);
    announced.delete(el);
    if (announcedField === el) {
      clearTimeout(announceTimer);
      if (announcer) announcer.textContent = '';
    }
  }
}

for (const field of form.querySelectorAll?.('input, textarea') ?? []) {
  syncAria(field);
}
form.addEventListener('blur', (event) => syncAria(event.target, true), true);
form.addEventListener('change', (event) => syncAria(event.target, true), true);
form.addEventListener('input', (event) => {
  if (event.target?.hasAttribute?.('aria-invalid')) syncAria(event.target);
});
form.addEventListener(
  'invalid',
  (event) => {
    if (event.target?.matches?.('input, textarea')) {
      announced.add(event.target);
      syncAria(event.target);
    }
  },
  true,
);

let verified = false;
let pending = false;
let submitted = false;
let widget;
let verificationLoad = 0;

function updateButton() {
  button.disabled = !verified || pending || submitted;
}

function verify(value) {
  verified = value && allowVerification;
  updateButton();
}

function applyResultTheme() {
  const root = result.contentDocument?.documentElement;
  if (root) root.dataset.theme = page.dataset.theme;
}

function feedbackText(feedback) {
  const items = [...(feedback.querySelectorAll?.('li') ?? [])]
    .map((item) => collapseText(item.textContent))
    .filter(Boolean);
  return items.length ? items.join(' ') : collapseText(feedback.textContent);
}

new MutationObserver(applyResultTheme).observe(page, {
  attributeFilter: ['data-theme'],
});

form.addEventListener('submit', (event) => {
  if (button.disabled) {
    event.preventDefault();
    return;
  }
  status.hidden = true;
  result.hidden = true;
  pending = true;
  form.setAttribute?.('aria-busy', 'true');
  updateButton();
});

result.addEventListener('load', () => {
  if (!pending) return;
  pending = false;
  form.removeAttribute?.('aria-busy');
  const response = result.contentDocument;
  const feedback = response?.querySelector('main > [data-value]');
  if (feedback) {
    response.documentElement.lang = page.lang;
    response.documentElement.dir = page.dir;
    applyResultTheme();
    result.hidden = false;
    result.height = Math.ceil(
      feedback.parentElement.getBoundingClientRect().height,
    );
    result.tabIndex = -1;
    result.focus?.({ preventScroll: true });
    announce(feedbackText(feedback));
  } else {
    showStatus({ focus: true });
  }

  submitted = feedback?.dataset.value === 'true';
  if (submitted) {
    button.style.width = getComputedStyle(button).width;
    button.textContent = form.dataset.submittedLabel;
    if (button.dataset) button.dataset.submitted = 'true';
    if (saveDrafts) clearDrafts();
    updateButton();
  } else {
    verify(false);
    if (allowVerification && widget !== undefined)
      globalThis.grecaptcha.enterprise.reset(widget);
  }
});

async function loadVerification() {
  const load = ++verificationLoad;
  let siteKey = '';
  try {
    const response = await fetch('/contact-config.json', {
      cache: 'no-cache',
      credentials: 'omit',
    });
    if (response.ok) {
      const config = await response.json();
      if (typeof config?.recaptchaSiteKey === 'string') {
        siteKey = config.recaptchaSiteKey.trim();
      }
    }
  } catch {
    // Network failures and malformed JSON surface the form error below.
  }
  if (load !== verificationLoad || !allowVerification) return;
  if (!siteKey) {
    showStatus();
    return;
  }

  globalThis.recaptchaOnLoad = () => {
    delete globalThis.recaptchaOnLoad;
    if (!allowVerification) return;
    widget = globalThis.grecaptcha.enterprise.render(captcha, {
      sitekey: siteKey,
      theme: page.dataset.theme,
      callback: () => verify(true),
      'expired-callback': () => verify(false),
      'error-callback': () => {
        verify(false);
        showStatus();
      },
    });
  };

  const script = document.createElement('script');
  script.dataset.service = 'verification';
  const query = new URLSearchParams({
    hl: page.lang,
    onload: 'recaptchaOnLoad',
    render: 'explicit',
  });
  script.src = `https://www.google.com/recaptcha/enterprise.js?${query}`;
  script.addEventListener('error', () => {
    delete globalThis.recaptchaOnLoad;
    showStatus();
  });
  document.head.append(script);
}

function applyChoices() {
  const choices = (page.dataset.cookieChoices ?? '').split(' ');
  const save = choices.includes('drafts');
  if (save && !saveDrafts) {
    for (const { key, field } of drafts) {
      if (!field.value) field.value = read(key) ?? '';
    }
  }
  saveDrafts = save;
  const allow = choices.includes('verification');
  const changed = allow !== allowVerification;
  allowVerification = allow;
  form.querySelector('.verification-choice').hidden = allow;
  if (changed && allow) void loadVerification();
  if (!allow) verify(false);
}

document.addEventListener('cookiechoices', applyChoices);
applyChoices();
