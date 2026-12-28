import { expect, mock, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { bundle as bundleSite } from '../src/internal/bundle.mjs';

const root = resolve(import.meta.dir, '../../..');
const scratch = join(root, '.cache', 'contact-form-tests');
const stylesDir = resolve(import.meta.dir, '../../public_html/assets/styles');
const controller = resolve(
  import.meta.dir,
  '../../public_html/assets/scripts/forms/contact.mjs',
);
const {
  outputs: [bundle],
} = await Bun.build({ entrypoints: [controller], format: 'iife' });

function eventTarget() {
  const listeners = new Map();
  return {
    addEventListener: (type, callback) => {
      const list = listeners.get(type) ?? [];
      list.push(callback);
      listeners.set(type, list);
    },
    dispatchEvent: (event) => {
      for (const callback of listeners.get(event.type) ?? []) callback(event);
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function makeControl(name, { labelText = name, errorId, describedBy } = {}) {
  const attrs = new Map();
  if (describedBy) attrs.set('aria-describedby', describedBy);
  let userInvalid = false;
  return {
    ...eventTarget(),
    dataset: errorId ? { error: errorId } : {},
    labels: [{ textContent: labelText }],
    name,
    value: '',
    setUserInvalid(next) {
      userInvalid = next;
    },
    matches(selector) {
      if (selector === 'input, textarea') return true;
      if (selector === ':user-invalid') return userInvalid;
      return false;
    },
    getAttribute: (key) => attrs.get(key) ?? null,
    setAttribute: (key, val) => attrs.set(key, String(val)),
    removeAttribute: (key) => attrs.delete(key),
    hasAttribute: (key) => attrs.has(key),
  };
}

function createContactHarness({
  controls,
  errorNodes = new Map(),
  fetch,
  lang = 'en',
  storage,
  timers,
} = {}) {
  const page = { dataset: { theme: 'light' }, lang, dir: 'ltr' };
  const fields = new Map(
    (
      controls ?? [
        { ...eventTarget(), name: 'subject', value: '' },
        { ...eventTarget(), name: 'message', value: '' },
      ]
    ).map((control) => [control.name, control]),
  );
  const button = {
    dataset: {},
    disabled: true,
    style: {},
    textContent: 'Submit',
  };
  const captcha = {};
  const announcer = { textContent: '' };
  const status = {
    focus: mock(),
    setAttribute: mock(),
  };
  const script = Object.assign(new EventTarget(), { dataset: {} });
  const frame = Object.assign(eventTarget(), {
    before: mock(),
    focus: mock(),
    hidden: true,
  });
  const formAttrs = new Map();
  const elements = new Map([
    ['iframe', frame],
    ['.verification-choice', {}],
    ['button[type="submit"]', button],
    ['.g-recaptcha', captcha],
    ['[data-field-announcer]', announcer],
  ]);
  const form = Object.assign(eventTarget(), {
    dataset: {
      submittedLabel: lang === 'fr' ? 'Soumis\u00a0!' : 'Submitted!',
      errorLabel: lang === 'fr' ? 'Réessayez.' : 'Try again.',
    },
    elements: { namedItem: (name) => fields.get(name) },
    getAttribute: (key) => formAttrs.get(key) ?? null,
    querySelector: (selector) => elements.get(selector) ?? null,
    querySelectorAll: (selector) =>
      selector === 'input, textarea' ? [...fields.values()] : [],
    removeAttribute: (key) => formAttrs.delete(key),
    setAttribute: (key, val) => formAttrs.set(key, String(val)),
  });
  const document = {
    ...eventTarget(),
    documentElement: page,
    getElementById: (id) =>
      id === 'contact-form' ? form : (errorNodes.get(id) ?? null),
    createElement: (tag) => (tag === 'p' ? status : script),
    head: { append: mock() },
  };
  const grecaptcha = {
    enterprise: { render: mock(() => 0), reset: mock() },
  };
  let repaint;
  const observe = mock();
  const browser = {
    clearTimeout: mock(),
    document,
    fetch,
    getComputedStyle: () => ({ width: '80px' }),
    grecaptcha,
    MutationObserver: class {
      constructor(callback) {
        repaint = callback;
      }
      observe = observe;
    },
    setTimeout: (fn, delay) => {
      if (timers) {
        timers.push({ fn, delay });
        return timers.length;
      }
      return 0;
    },
    URLSearchParams,
  };
  if (storage) {
    Object.defineProperty(browser, 'localStorage', { get: storage });
  }
  return {
    announcer,
    browser,
    button,
    document,
    fields,
    form,
    frame,
    grecaptcha,
    observe,
    page,
    repaint: () => repaint(),
    script,
    status,
  };
}

test.each(['available', 'access', 'getItem', 'setItem', 'removeItem'])(
  'the Contact form retries and themes the result with storage mode %s',
  async (fault) => {
    const drafts = new Map([
      ['undefined-store-subject', 'Saved subject'],
      ['undefined-store-message', 'Saved message'],
    ]);
    function storageMethod(method, action) {
      if (method === fault)
        throw new DOMException(
          'Storage unavailable',
          method === 'setItem' ? 'QuotaExceededError' : 'SecurityError',
        );
      return action();
    }
    const fetchConfig = mock(async () => ({
      ok: true,
      json: async () => ({ recaptchaSiteKey: '  fake-public-key  ' }),
    }));
    const {
      browser,
      button,
      document,
      fields,
      form,
      frame,
      grecaptcha,
      observe,
      page,
      repaint,
      script,
      status,
    } = createContactHarness({
      fetch: fetchConfig,
      lang: 'fr',
      storage: () =>
        storageMethod('access', () => ({
          getItem: (key) => storageMethod('getItem', () => drafts.get(key)),
          setItem: (key, value) =>
            storageMethod('setItem', () => drafts.set(key, value)),
          removeItem: (key) =>
            storageMethod('removeItem', () => drafts.delete(key)),
        })),
    });
    const source = await bundle.text();
    expect(() => runInNewContext(source, browser)).not.toThrow();
    expect(fetchConfig).not.toHaveBeenCalled();
    expect(document.head.append).not.toHaveBeenCalled();
    expect(fields.get('subject').value).toBe('');
    fields.get('subject').value = 'Private text';
    fields.get('subject').dispatchEvent(new Event('change'));
    expect(drafts.get('undefined-store-subject')).toBe('Saved subject');
    fields.get('subject').value = '';
    page.dataset.cookieChoices = 'drafts';
    document.dispatchEvent(new Event('cookiechoices'));
    expect(fetchConfig).not.toHaveBeenCalled();
    expect(document.head.append).not.toHaveBeenCalled();
    page.dataset.cookieChoices = 'drafts verification';
    document.dispatchEvent(new Event('cookiechoices'));
    await flush();
    expect(fetchConfig).toHaveBeenCalledTimes(1);
    expect(fetchConfig).toHaveBeenCalledWith('/contact-config.json', {
      cache: 'no-cache',
      credentials: 'omit',
    });
    expect(document.head.append).toHaveBeenCalledWith(script);
    expect(observe).toHaveBeenCalledWith(page, {
      attributeFilter: ['data-theme'],
    });
    browser.recaptchaOnLoad();

    const [, challenge] = grecaptcha.enterprise.render.mock.calls[0];
    const submit = () => {
      const event = new Event('submit', { cancelable: true });
      form.dispatchEvent(event);
      return !event.defaultPrevented;
    };
    const loadResult = (value) => {
      const root = { dataset: {} };
      frame.contentDocument = {
        documentElement: root,
        querySelector: () =>
          value === undefined ? null : (
            {
              dataset: { value },
              parentElement: { getBoundingClientRect: () => ({ height: 24 }) },
              textContent: value === 'true' ? 'Merci !' : 'Erreur.',
            }
          ),
      };
      frame.dispatchEvent(new Event('load'));
      return root;
    };

    const scriptUrl = new URL(script.src);
    expect(scriptUrl.origin + scriptUrl.pathname).toBe(
      'https://www.google.com/recaptcha/enterprise.js',
    );
    expect(scriptUrl.searchParams.get('hl')).toBe('fr');
    expect(scriptUrl.searchParams.get('onload')).toBe('recaptchaOnLoad');
    expect(scriptUrl.searchParams.get('render')).toBe('explicit');
    expect(challenge).toMatchObject({
      sitekey: 'fake-public-key',
      theme: 'light',
    });
    expect(challenge).not.toHaveProperty('action');
    const readable = !['access', 'getItem'].includes(fault);
    expect(fields.get('subject').value).toBe(readable ? 'Saved subject' : '');
    expect(fields.get('message').value).toBe(readable ? 'Saved message' : '');
    fields.get('subject').value = 'Draft edit';
    expect(() =>
      fields.get('subject').dispatchEvent(new Event('change')),
    ).not.toThrow();
    expect(submit()).toBe(false);
    challenge.callback();
    challenge['expired-callback']();
    expect(submit()).toBe(false);
    challenge.callback();
    challenge['error-callback']();
    expect(status.hidden).toBe(false);
    expect(submit()).toBe(false);
    challenge.callback();
    expect(submit()).toBe(true);
    expect(submit()).toBe(false);

    const failed = loadResult('false');
    expect(frame.hidden).toBe(false);
    expect(grecaptcha.enterprise.reset).toHaveBeenCalledWith(0);
    expect(submit()).toBe(false);
    expect(drafts.get('undefined-store-subject')).toBe(
      ['access', 'setItem'].includes(fault) ? 'Saved subject' : 'Draft edit',
    );
    expect(drafts.get('undefined-store-message')).toBe('Saved message');
    expect(failed.lang).toBe('fr');
    page.dataset.theme = 'dark';
    repaint();
    expect(failed.dataset.theme).toBe('dark');

    challenge.callback();
    expect(submit()).toBe(true);
    expect(frame.hidden).toBe(true);
    const timeout = loadResult();
    expect(frame.hidden).toBe(true);
    expect(status.hidden).toBe(false);
    expect(status.textContent).toBe('Réessayez.');
    expect(grecaptcha.enterprise.reset).toHaveBeenCalledTimes(2);
    page.dataset.theme = 'light';
    repaint();
    expect(timeout.dataset.theme).toBe('light');
    expect(failed.dataset.theme).toBe('dark');

    challenge.callback();
    expect(submit()).toBe(true);
    expect(() => loadResult('true')).not.toThrow();
    expect(frame.hidden).toBe(false);
    expect(button.textContent).toBe('Soumis\u00a0!');
    expect(status.hidden).toBe(true);
    expect(drafts.size).toBe(['access', 'removeItem'].includes(fault) ? 2 : 0);
    expect(submit()).toBe(false);
  },
);

test.each([
  [
    'network error',
    () =>
      mock(async () => {
        throw new TypeError('Failed to fetch');
      }),
  ],
  [
    'non-OK HTTP status',
    () => {
      const json = mock();
      return Object.assign(
        mock(async () => ({ ok: false, status: 503, json })),
        { json },
      );
    },
  ],
  [
    'invalid JSON',
    () =>
      mock(async () => ({
        ok: true,
        json: async () => {
          throw new SyntaxError('Unexpected token');
        },
      })),
  ],
  ['null JSON', () => mock(async () => ({ ok: true, json: async () => null }))],
  [
    'missing site key',
    () => mock(async () => ({ ok: true, json: async () => ({}) })),
  ],
  [
    'non-string site key',
    () =>
      mock(async () => ({
        ok: true,
        json: async () => ({ recaptchaSiteKey: 123 }),
      })),
  ],
  [
    'empty site key',
    () =>
      mock(async () => ({
        ok: true,
        json: async () => ({ recaptchaSiteKey: '' }),
      })),
  ],
  [
    'blank site key',
    () =>
      mock(async () => ({
        ok: true,
        json: async () => ({ recaptchaSiteKey: '   ' }),
      })),
  ],
])(
  'surfaces the form error without loading reCAPTCHA on %s',
  async (_, makeFetch) => {
    const fetchConfig = makeFetch();
    const { browser, document, grecaptcha, page, status } =
      createContactHarness({ fetch: fetchConfig });

    const source = await bundle.text();
    expect(() => runInNewContext(source, browser)).not.toThrow();
    expect(status.hidden).toBe(true);

    page.dataset.cookieChoices = 'verification';
    document.dispatchEvent(new Event('cookiechoices'));
    await flush();

    expect(fetchConfig).toHaveBeenCalledTimes(1);
    expect(fetchConfig).toHaveBeenCalledWith('/contact-config.json', {
      cache: 'no-cache',
      credentials: 'omit',
    });
    expect(status.hidden).toBe(false);
    expect(document.head.append).not.toHaveBeenCalled();
    expect(browser.recaptchaOnLoad).toBeUndefined();
    expect(grecaptcha.enterprise.render).not.toHaveBeenCalled();
    if (fetchConfig.json) expect(fetchConfig.json).not.toHaveBeenCalled();
  },
);

test('ignores an in-flight config fetch when verification is revoked', async () => {
  const pending = Promise.withResolvers();
  const fetchConfig = mock(() => pending.promise);
  const { browser, document, grecaptcha, page, status } = createContactHarness({
    fetch: fetchConfig,
  });

  const source = await bundle.text();
  runInNewContext(source, browser);
  page.dataset.cookieChoices = 'verification';
  document.dispatchEvent(new Event('cookiechoices'));
  expect(fetchConfig).toHaveBeenCalledTimes(1);

  page.dataset.cookieChoices = '';
  document.dispatchEvent(new Event('cookiechoices'));
  pending.resolve({
    ok: true,
    json: async () => ({ recaptchaSiteKey: 'fake-public-key' }),
  });
  await flush();

  expect(document.head.append).not.toHaveBeenCalled();
  expect(browser.recaptchaOnLoad).toBeUndefined();
  expect(grecaptcha.enterprise.render).not.toHaveBeenCalled();
  expect(status.hidden).toBe(true);
});

test('ignores a superseded config fetch when verification is toggled while in flight', async () => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const fetchConfig = mock()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const { browser, document, grecaptcha, page } = createContactHarness({
    fetch: fetchConfig,
  });

  const source = await bundle.text();
  runInNewContext(source, browser);
  page.dataset.cookieChoices = 'verification';
  document.dispatchEvent(new Event('cookiechoices'));
  page.dataset.cookieChoices = '';
  document.dispatchEvent(new Event('cookiechoices'));
  page.dataset.cookieChoices = 'verification';
  document.dispatchEvent(new Event('cookiechoices'));

  first.resolve({
    ok: true,
    json: async () => ({ recaptchaSiteKey: 'stale-key' }),
  });
  await flush();
  expect(document.head.append).not.toHaveBeenCalled();

  second.resolve({
    ok: true,
    json: async () => ({ recaptchaSiteKey: 'fresh-key' }),
  });
  await flush();
  expect(document.head.append).toHaveBeenCalledTimes(1);
  browser.recaptchaOnLoad();
  expect(grecaptcha.enterprise.render.mock.calls[0][1].sitekey).toBe(
    'fresh-key',
  );
});

test('does not call grecaptcha.enterprise.reset when no widget was rendered', async () => {
  const { browser, document, form, frame, grecaptcha, page, status } =
    createContactHarness({
      fetch: mock(async () => ({
        ok: true,
        json: async () => ({ recaptchaSiteKey: 'fake-public-key' }),
      })),
    });
  grecaptcha.enterprise.render = mock(() => undefined);

  const source = await bundle.text();
  runInNewContext(source, browser);
  page.dataset.cookieChoices = 'verification';
  document.dispatchEvent(new Event('cookiechoices'));
  await flush();
  browser.recaptchaOnLoad();

  const [, challenge] = grecaptcha.enterprise.render.mock.calls[0];
  challenge.callback();
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  frame.contentDocument = null;
  frame.dispatchEvent(new Event('load'));

  expect(status.hidden).toBe(false);
  expect(grecaptcha.enterprise.reset).not.toHaveBeenCalled();
});

test('syncs ARIA validity, strips indented error icons, announces iframe feedback, and retains focus on submit', async () => {
  const email = makeControl('email', {
    labelText: 'E-mail *',
    errorId: 'contact-email-error',
    describedBy: 'email-hint',
  });
  const subject = makeControl('subject', {
    labelText: 'Subject *',
    errorId: 'contact-subject-error',
  });
  const message = makeControl('message', {
    labelText: 'Message *',
    errorId: 'contact-message-error',
  });
  const makeErrorNode = (text) => ({
    textContent: `\n              !\n              ${text}\n            `,
    querySelector: (selector) =>
      selector === '.field-error-text' ? { textContent: text } : null,
  });
  const errorNodes = new Map([
    [
      'contact-email-error',
      makeErrorNode('Enter an email address in the format you@example.com.'),
    ],
    ['contact-subject-error', makeErrorNode('Please enter a subject.')],
    ['contact-message-error', makeErrorNode('Please enter your message.')],
  ]);
  const timers = [];
  const { announcer, browser, button, document, form, frame, page, status } =
    createContactHarness({
      controls: [email, subject, message],
      errorNodes,
      fetch: mock(async () => ({
        ok: true,
        json: async () => ({ recaptchaSiteKey: 'fake-key' }),
      })),
      timers,
    });

  const source = await bundle.text();
  runInNewContext(source, browser);

  expect(email.getAttribute('aria-invalid')).toBe('false');
  expect(email.getAttribute('aria-describedby')).toBe('email-hint');
  expect(subject.getAttribute('aria-describedby')).toBeNull();

  // Indented DOM with decorative `!` announces exact clean message once.
  email.setUserInvalid(true);
  form.dispatchEvent({ type: 'blur', target: email });
  expect(email.getAttribute('aria-invalid')).toBe('true');
  expect(email.getAttribute('aria-describedby')).toBe(
    'email-hint contact-email-error',
  );
  expect(timers).toHaveLength(1);
  timers[0].fn();
  expect(announcer.textContent).toBe(
    'E-mail: Enter an email address in the format you@example.com.',
  );

  // Deduplicates repeated blur announcements for the same invalid field.
  form.dispatchEvent({ type: 'blur', target: email });
  expect(timers).toHaveLength(1);

  // Fixing on input clears error ID while preserving pre-existing describedby.
  email.setUserInvalid(false);
  form.dispatchEvent({ type: 'input', target: email });
  expect(email.getAttribute('aria-invalid')).toBe('false');
  expect(email.getAttribute('aria-describedby')).toBe('email-hint');
  expect(announcer.textContent).toBe('');

  // `change` event also syncs and announces cleanly (including text fallback).
  subject.setUserInvalid(true);
  form.dispatchEvent({ type: 'change', target: subject });
  expect(subject.getAttribute('aria-invalid')).toBe('true');
  expect(timers).toHaveLength(2);
  timers[1].fn();
  expect(announcer.textContent).toBe('Subject: Please enter a subject.');

  // `invalid` event syncs ARIA without queuing a duplicate announcement.
  message.setUserInvalid(true);
  form.dispatchEvent({ type: 'invalid', target: message });
  expect(message.getAttribute('aria-invalid')).toBe('true');
  expect(message.getAttribute('aria-describedby')).toBe(
    'contact-message-error',
  );
  expect(timers).toHaveLength(2);

  // Submit lifecycle: aria-busy, iframe error + success announcements, focus retention.
  page.dataset.cookieChoices = 'verification';
  document.dispatchEvent(new Event('cookiechoices'));
  await flush();
  browser.recaptchaOnLoad();
  const [, challenge] = browser.grecaptcha.enterprise.render.mock.calls[0];

  challenge.callback();
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  expect(form.getAttribute('aria-busy')).toBe('true');

  // Server validation list inside iframe announces text and moves focus to iframe.
  frame.contentDocument = {
    documentElement: { dataset: {} },
    querySelector: () => ({
      dataset: { value: 'false' },
      parentElement: { getBoundingClientRect: () => ({ height: 96 }) },
      querySelectorAll: () => [
        { textContent: 'Please enter a valid email.' },
        { textContent: 'Please enter a valid message.' },
      ],
      textContent: 'Please enter a valid email.Please enter a valid message.',
    }),
  };
  frame.dispatchEvent(new Event('load'));
  expect(form.getAttribute('aria-busy')).toBeNull();
  expect(frame.tabIndex).toBe(-1);
  expect(frame.focus).toHaveBeenCalledTimes(1);
  timers.at(-1).fn();
  expect(announcer.textContent).toBe(
    'Please enter a valid email. Please enter a valid message.',
  );

  // Missing iframe feedback focuses status alert and defers live announcement.
  challenge.callback();
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  frame.contentDocument = null;
  frame.dispatchEvent(new Event('load'));
  expect(status.hidden).toBe(false);
  expect(status.textContent).toBe('Try again.');
  expect(status.tabIndex).toBe(-1);
  expect(status.focus).toHaveBeenCalledTimes(1);
  expect(announcer.textContent).toBe('');
  timers.at(-1).fn();
  expect(announcer.textContent).toBe('Try again.');

  // Successful submit announces confirmation, retains focus, and marks submitted.
  challenge.callback();
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  frame.contentDocument = {
    documentElement: { dataset: {} },
    querySelector: () => ({
      dataset: { value: 'true' },
      parentElement: { getBoundingClientRect: () => ({ height: 52 }) },
      querySelectorAll: () => [],
      textContent: 'Thank you!',
    }),
  };
  frame.dispatchEvent(new Event('load'));
  expect(button.dataset.submitted).toBe('true');
  expect(frame.focus).toHaveBeenCalledTimes(2);
  timers.at(-1).fn();
  expect(announcer.textContent).toBe('Thank you!');

  // Non-focused verification config failure also announces via the live region.
  const verifyTimers = [];
  const failedConfig = createContactHarness({
    fetch: mock(async () => ({ ok: false, status: 503 })),
    timers: verifyTimers,
  });
  runInNewContext(source, failedConfig.browser);
  failedConfig.page.dataset.cookieChoices = 'verification';
  failedConfig.document.dispatchEvent(new Event('cookiechoices'));
  await flush();
  expect(failedConfig.status.hidden).toBe(false);
  expect(verifyTimers.length).toBeGreaterThan(0);
  verifyTimers.at(-1).fn();
  expect(failedConfig.announcer.textContent).toBe('Try again.');
});

test('built EN and FR contact pages share card architecture, deduplicated SVG symbols, valid patterns, and scoped CSS', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'contact-pages-'));
  try {
    const fullDir = join(work, 'full');
    const staticDir = join(work, 'static');
    await Promise.all([
      bundleSite(join(root, 'core/public_html'), fullDir, { profile: 'full' }),
      bundleSite(join(root, 'core/public_html'), staticDir, {
        profile: 'static',
      }),
    ]);

    const [fullManifest, staticManifest] = await Promise.all([
      Bun.file(join(fullDir, 'bun/public_html.manifest.json')).json(),
      Bun.file(join(staticDir, 'bun/public_html.manifest.json')).json(),
    ]);
    const builtContactCss = await Bun.file(
      join(
        fullDir,
        'public_html',
        fullManifest.assets['/assets/styles/components/contact.css'],
      ),
    ).text();
    const forcedColorsStart = builtContactCss.lastIndexOf(
      '@media (forced-colors:active)',
    );
    expect(forcedColorsStart).toBeGreaterThan(-1);
    const forcedColorsEnd = builtContactCss.indexOf(
      '@media print',
      forcedColorsStart,
    );
    const forcedColorsTail = builtContactCss.slice(
      forcedColorsStart,
      forcedColorsEnd === -1 ? undefined : forcedColorsEnd,
    );
    expect(forcedColorsTail).toContain(
      '#contact-form>.contact-actions .verification-choice:not([hidden])',
    );
    expect(forcedColorsTail).toContain(
      '#contact-form>.contact-actions .verification-choice:not([hidden])>a',
    );
    expect(forcedColorsTail).toContain(
      '#contact-form>.contact-actions .verification-choice:not([hidden])>a:focus-visible',
    );

    const mainCss = await Bun.file(
      join(
        staticDir,
        'public_html',
        staticManifest.assets['/assets/styles/main.css'],
      ),
    ).text();
    expect(mainCss).not.toContain('.contact-card');
    expect(mainCss).not.toContain('.contact-channels');
    expect(mainCss).not.toContain('#contact-form p a');
    expect(
      staticManifest.assets['/assets/styles/components/contact.css'],
    ).toBeUndefined();
    expect(
      staticManifest.assets['/assets/styles/components/contact-static.css'],
    ).toBeDefined();

    for (const lang of ['en', 'fr']) {
      const fullHtml = await Bun.file(
        join(fullDir, 'public_html', lang, 'contact/contact.html'),
      ).text();
      expect(fullHtml.match(/rel="stylesheet"/g), `full ${lang}`).toHaveLength(
        2,
      );

      let fullMainClass = null;
      let formClass = null;
      let formLabelledBy = null;
      let hasFieldset = false;
      let hasAnnouncer = false;
      let hasFormSubtitle = false;
      let requiredMarks = 0;
      let hasPhoneOptional = false;
      let hasVerificationInActions = false;
      let hasRecaptchaInActions = false;
      let hasSubmitInActions = false;
      let telErrorText = '';
      let inTelError = false;
      const labels = new Map();
      const controls = new Map();
      const errors = new Set();

      new globalThis.HTMLRewriter()
        .on('main', {
          element(el) {
            fullMainClass = el.getAttribute('class');
          },
        })
        .on('form#contact-form', {
          element(el) {
            formClass = el.getAttribute('class');
            formLabelledBy = el.getAttribute('aria-labelledby');
          },
        })
        .on('form#contact-form .contact-subtitle', {
          element() {
            hasFormSubtitle = true;
          },
        })
        .on('form#contact-form label .required-mark', {
          element() {
            requiredMarks++;
          },
        })
        .on('form#contact-form label[for="contact-tel"] .field-optional', {
          element() {
            hasPhoneOptional = true;
          },
        })
        .on(
          'form#contact-form .contact-actions .contact-verification .verification-choice',
          {
            element() {
              hasVerificationInActions = true;
            },
          },
        )
        .on(
          'form#contact-form .contact-actions .contact-verification .g-recaptcha',
          {
            element() {
              hasRecaptchaInActions = true;
            },
          },
        )
        .on('form#contact-form .contact-actions button[type="submit"]', {
          element() {
            hasSubmitInActions = true;
          },
        })
        .on('form#contact-form fieldset', {
          element() {
            hasFieldset = true;
          },
        })
        .on('form#contact-form [data-field-announcer]', {
          element(el) {
            if (el.getAttribute('aria-live') === 'polite') hasAnnouncer = true;
          },
        })
        .on('form#contact-form label[for]', {
          element(el) {
            labels.set(el.getAttribute('for'), true);
          },
        })
        .on('form#contact-form input[id], form#contact-form textarea[id]', {
          element(el) {
            controls.set(el.getAttribute('name'), {
              id: el.getAttribute('id'),
              error: el.getAttribute('data-error'),
              autocomplete: el.getAttribute('autocomplete'),
              inputmode: el.getAttribute('inputmode'),
              enterkeyhint: el.getAttribute('enterkeyhint'),
              pattern: el.getAttribute('pattern'),
            });
          },
        })
        .on('form#contact-form .field-error[id]', {
          element(el) {
            errors.add(el.getAttribute('id'));
            if (el.getAttribute('id') === 'contact-tel-error') {
              inTelError = true;
              el.onEndTag(() => {
                inTelError = false;
              });
            }
          },
          text(chunk) {
            if (inTelError) telErrorText += chunk.text;
          },
        })
        .transform(fullHtml);

      expect(fullMainClass, `full ${lang}`).toBe('titled contact-page');
      expect(formClass, `full ${lang}`).toBe('contact-card');
      expect(formLabelledBy, `full ${lang}`).toBe('contact-form-title');
      expect(hasFormSubtitle, `full ${lang} omits required subtitle`).toBe(
        false,
      );
      expect(fullHtml, `full ${lang}`).not.toContain('Fields marked');
      expect(fullHtml, `full ${lang}`).not.toContain('Les champs marqués');
      expect(requiredMarks, `full ${lang} required field marks`).toBe(4);
      expect(hasPhoneOptional, `full ${lang} phone optional cue`).toBe(true);
      expect(
        hasVerificationInActions,
        `full ${lang} verification-choice co-located in contact-actions`,
      ).toBe(true);
      expect(
        hasRecaptchaInActions,
        `full ${lang} g-recaptcha co-located in contact-actions`,
      ).toBe(true);
      expect(
        hasSubmitInActions,
        `full ${lang} submit button inside contact-actions`,
      ).toBe(true);
      expect(hasFieldset, `full ${lang}`).toBe(false);
      expect(hasAnnouncer, `full ${lang}`).toBe(true);
      for (const name of ['name', 'email', 'tel', 'subject', 'message']) {
        const ctrl = controls.get(name);
        expect(ctrl, `full ${lang} ${name}`).toBeDefined();
        expect(labels.has(ctrl.id), `full ${lang} label for ${name}`).toBe(
          true,
        );
        expect(errors.has(ctrl.error), `full ${lang} error for ${name}`).toBe(
          true,
        );
      }
      expect(controls.get('email').inputmode, `full ${lang}`).toBe('email');
      expect(controls.get('email').autocomplete, `full ${lang}`).toBe('email');
      expect(controls.get('tel').inputmode, `full ${lang}`).toBe('tel');
      expect(controls.get('name').enterkeyhint, `full ${lang}`).toBe('next');

      const telRe = new RegExp(`^(?:${controls.get('tel').pattern})$`, 'v');
      expect(telRe.test(''), `full ${lang} empty tel`).toBe(true);
      expect(telRe.test('+1 (514) 555.0199'), `full ${lang} valid tel`).toBe(
        true,
      );
      expect(telRe.test('555-CALL'), `full ${lang} alpha tel`).toBe(false);
      expect(telRe.test('123\n456'), `full ${lang} newline tel`).toBe(false);
      expect(telErrorText, `full ${lang} tel hint mentions dot`).toContain('.');

      const staticHtml = await Bun.file(
        join(staticDir, 'public_html', lang, 'contact/contact.html'),
      ).text();
      expect(
        staticHtml.match(/rel="stylesheet"/g),
        `static ${lang}`,
      ).toHaveLength(2);

      let staticMainClass = null;
      let detailsTag = null;
      let detailsClass = null;
      let detailsLabelledBy = null;
      const channelLinks = [];
      const useRefs = [];
      const symbolIds = new Set();
      let inlineChannelPaths = 0;
      let hasFooterAnchor = false;

      new globalThis.HTMLRewriter()
        .on('main', {
          element(el) {
            staticMainClass = el.getAttribute('class');
          },
        })
        .on('#contact-details', {
          element(el) {
            detailsTag = el.tagName.toLowerCase();
            detailsClass = el.getAttribute('class');
            detailsLabelledBy = el.getAttribute('aria-labelledby');
          },
        })
        .on('#contact-details .contact-channels a', {
          element(el) {
            channelLinks.push(el.getAttribute('href'));
          },
        })
        .on('#contact-details .contact-channels use[href]', {
          element(el) {
            useRefs.push(el.getAttribute('href').replace(/^#/, ''));
          },
        })
        .on('#contact-details .contact-channels path', {
          element() {
            inlineChannelPaths++;
          },
        })
        .on('footer symbol[id]', {
          element(el) {
            symbolIds.add(el.getAttribute('id'));
          },
        })
        .on('#contact-details a[href="#social-links"]', {
          element() {
            hasFooterAnchor = true;
          },
        })
        .transform(staticHtml);

      expect(staticMainClass, `static ${lang}`).toBe('titled contact-page');
      expect(detailsTag, `static ${lang}`).toBe('section');
      expect(detailsClass, `static ${lang}`).toBe('contact-card');
      expect(detailsLabelledBy, `static ${lang}`).toBe('contact-details-title');
      expect(channelLinks, `static ${lang}`).toHaveLength(4);
      expect(inlineChannelPaths, `static ${lang} deduplicated SVGs`).toBe(0);
      expect(useRefs, `static ${lang} SVG use refs`).toHaveLength(4);
      for (const ref of useRefs)
        expect(symbolIds.has(ref), `static ${lang} symbol #${ref}`).toBe(true);
      expect(hasFooterAnchor, `static ${lang}`).toBe(true);
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('contact and cookie stylesheets preserve behavioral CSS invariants without regressions', async () => {
  const cardFile = Bun.file(join(stylesDir, 'components/_contact-card.css'));
  const staticFile = Bun.file(join(stylesDir, 'components/contact-static.css'));
  expect(await cardFile.exists()).toBe(true);
  expect(await staticFile.exists()).toBe(true);

  const [cardCss, contactCss, staticCss, submitCss, cookieCss] =
    await Promise.all([
      cardFile.text(),
      Bun.file(join(stylesDir, 'components/contact.css')).text(),
      staticFile.text(),
      Bun.file(join(stylesDir, 'components/contact-form-submit.css')).text(),
      Bun.file(join(stylesDir, 'components/cookie-choices.css')).text(),
    ]);

  // Shared banner offset lives with #cookie-choices and scales monotonically (no inverse vw clamp).
  expect(cookieCss).toContain('#cookie-choices:not([hidden]) ~ main.titled');
  expect(cookieCss).not.toContain('36vw');

  // Form CSS prevents coarse-pointer textarea collapse, keeps .g-recaptcha focusable,
  // preserves focus ring priority over :user-valid (while keeping :user-invalid on focus),
  // and protects forced-colors + print behavior.
  expect(contactCss).not.toContain('outline: none');
  expect(contactCss).not.toMatch(/\.g-recaptcha:empty\s*\{\s*display:\s*none/);
  expect(contactCss).not.toMatch(/>\s*\.verification-choice/);
  const coarseBlock = contactCss.match(
    /@media\s*\(pointer:\s*coarse\)\s*\{([\s\S]*?\n\})/,
  );
  expect(coarseBlock).not.toBeNull();
  expect(coarseBlock[1]).not.toContain('textarea');
  expect(coarseBlock[1]).toMatch(/\.field\s*>\s*input/);
  const validIdx = contactCss.indexOf('&:user-valid');
  const focusIdx = contactCss.indexOf('&:focus-visible');
  const invalidIdx = contactCss.indexOf('&:user-invalid');
  expect(validIdx).toBeGreaterThan(-1);
  expect(focusIdx).toBeGreaterThan(validIdx);
  expect(invalidIdx).toBeGreaterThan(focusIdx);
  expect(contactCss).toMatch(
    /:has\(:user-invalid\)[\s\S]*?\.required-mark\s*\{\s*color:\s*currentcolor;/,
  );
  expect(contactCss).toMatch(
    /@media\s*\(forced-colors:\s*active\)[\s\S]*?\.h-separator[\s\S]*?border-top:\s*1px solid CanvasText;/,
  );
  expect(contactCss).toMatch(
    /@media print[\s\S]*?\.contact-alt[\s\S]*?display:\s*none;/,
  );

  // Zero-specificity dark selectors prevent dark mode from outranking forced-colors, print, or submitted state.
  for (const [name, css] of [
    ['_contact-card.css', cardCss],
    ['contact.css', contactCss],
  ]) {
    expect(css, `${name} avoids inflating dark-mode specificity`).not.toMatch(
      /(?<!:where\()html\[data-theme='dark'\]\s*&/,
    );
    expect(css, `${name} wraps dark-mode nesting in :where()`).toContain(
      ":where(html[data-theme='dark']) &",
    );
  }

  // Shared card + static channel cards equalize row heights and expose print URLs.
  expect(cardCss).toContain('min(95%, 750px)');
  expect(cardCss).toContain('forced-colors: active');
  expect(staticCss).toMatch(/>\s*li\s*\{\s*display:\s*flex;/);
  expect(staticCss).toContain('height: 100%;');
  expect(staticCss).toMatch(/@media print[\s\S]*?attr\(href\)/);

  // Submit feedback provides non-color indicators for both success and error.
  expect(submitCss).not.toContain('position: absolute');
  expect(submitCss).toMatch(/div\[data-value='true'\][\s\S]*?::before/);
  expect(submitCss).toMatch(/div\[data-value='false'\][\s\S]*?::before/);
  expect(submitCss).toContain('forced-colors: active');
});
