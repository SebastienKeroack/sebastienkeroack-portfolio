// # Native gap: The browser submits forms, but reCAPTCHA and iframe feedback need coordination.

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

function draftStorage(method, ...args) {
  try {
    return localStorage[method](...args);
  } catch {
    // Drafts are optional when storage is blocked or full.
  }
}

const drafts = ['subject', 'message'].map((name) => {
  // Preserve the keys used by releases that already saved drafts.
  const key = `undefined-store-${name}`;
  const field = form.elements.namedItem(name);
  field.value = draftStorage('getItem', key) ?? field.value;
  field.addEventListener('change', () =>
    draftStorage('setItem', key, field.value),
  );
  return key;
});

let verified = false;
let pending = false;
let submitted = false;
let widget;

function updateButton() {
  button.disabled = !verified || pending || submitted;
}

function verify(value) {
  verified = value;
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
    for (const key of drafts) draftStorage('removeItem', key);
    updateButton();
  } else {
    verify(false);
    globalThis.grecaptcha.reset(widget);
  }
});

globalThis.recaptchaOnLoad = () => {
  delete globalThis.recaptchaOnLoad;
  widget = globalThis.grecaptcha.render(captcha, {
    sitekey: form.dataset.recaptchaSiteKey,
    tabindex: Number(captcha.dataset.tabindex),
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
const query = new URLSearchParams({
  hl: page.lang,
  onload: 'recaptchaOnLoad',
  render: 'explicit',
});
script.src = `https://www.google.com/recaptcha/api.js?${query}`;
script.addEventListener('error', () => {
  delete globalThis.recaptchaOnLoad;
  status.hidden = false;
});
document.head.append(script);
