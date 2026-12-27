import { expect, mock, test } from 'bun:test';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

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
    addEventListener: (type, callback) => listeners.set(type, callback),
    dispatchEvent: (event) => listeners.get(event.type)?.(event),
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function createContactHarness({ fetch, lang = 'en', storage } = {}) {
  const page = { dataset: { theme: 'light' }, lang, dir: 'ltr' };
  const fields = new Map([
    ['subject', { ...eventTarget(), value: '' }],
    ['message', { ...eventTarget(), value: '' }],
  ]);
  const button = { disabled: true, style: {}, textContent: 'Submit' };
  const captcha = {};
  const status = { setAttribute: mock() };
  const script = Object.assign(new EventTarget(), { dataset: {} });
  const frame = Object.assign(eventTarget(), {
    hidden: true,
    before: mock(),
  });
  const elements = new Map([
    ['iframe', frame],
    ['.verification-choice', {}],
    ['button[type="submit"]', button],
    ['.g-recaptcha', captcha],
  ]);
  const form = Object.assign(new EventTarget(), {
    dataset: {
      submittedLabel: lang === 'fr' ? 'Soumis\u00a0!' : 'Submitted!',
      errorLabel: lang === 'fr' ? 'Réessayez.' : 'Try again.',
    },
    elements: { namedItem: (name) => fields.get(name) },
    querySelector: (selector) => elements.get(selector),
  });
  const document = {
    ...eventTarget(),
    documentElement: page,
    getElementById: () => form,
    createElement: (tag) => (tag === 'p' ? status : script),
    head: { append: mock() },
  };
  const grecaptcha = {
    enterprise: { render: mock(() => 0), reset: mock() },
  };
  let repaint;
  const observe = mock();
  const browser = {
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
    URLSearchParams,
  };
  if (storage) {
    Object.defineProperty(browser, 'localStorage', { get: storage });
  }
  return {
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
    const submit = () =>
      form.dispatchEvent(new Event('submit', { cancelable: true }));
    const loadResult = (value) => {
      const root = { dataset: {} };
      frame.contentDocument = {
        documentElement: root,
        querySelector: () =>
          value === undefined ? null : (
            {
              dataset: { value },
              parentElement: { getBoundingClientRect: () => ({ height: 24 }) },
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
