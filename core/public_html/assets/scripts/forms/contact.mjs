// # Native gap: The browser submits forms, but reCAPTCHA and iframe feedback need coordination.

import { clearDrafts, draftKeys, read, write } from '../storage.mjs';

const form = document.getElementById('contact-form');
const page = document.documentElement;
const result = form.querySelector('iframe');
const button = form.querySelector('button[type="submit"]');
const captcha = form.querySelector('.g-recaptcha');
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
  updateButton();
});

result.addEventListener('load', () => {
  if (!pending) return;
  pending = false;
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
  } else {
    status.hidden = false;
  }

  submitted = feedback?.dataset.value === 'true';
  if (submitted) {
    button.style.width = getComputedStyle(button).width;
    button.textContent = form.dataset.submittedLabel;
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
    status.hidden = false;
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
        status.hidden = false;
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
    status.hidden = false;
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
