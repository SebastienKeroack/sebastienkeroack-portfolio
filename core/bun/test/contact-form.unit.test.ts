import { expect, mock, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { bundle as bundleSite } from '../src/internal/bundle.ts';

type EventCallback = (event: unknown) => void;

interface MockEventTarget {
  addEventListener: (
    type: string,
    callback: EventCallback,
    capture?: boolean,
  ) => void;
  dispatchEvent: (event: { type: string; target?: unknown }) => void;
}

interface MockField extends MockEventTarget {
  name: string;
  value: string;
  dataset?: { error?: string };
  labels?: Array<{ textContent: string }>;
  setUserInvalid?: (next: boolean) => void;
  matches?: (selector: string) => boolean;
  getAttribute?: (key: string) => string | null;
  setAttribute?: (key: string, val: string) => void;
  removeAttribute?: (key: string) => void;
  hasAttribute?: (key: string) => boolean;
}

interface MockControl extends MockField {
  dataset: { error?: string };
  labels: Array<{ textContent: string }>;
  setUserInvalid: (next: boolean) => void;
  matches: (selector: string) => boolean;
  getAttribute: (key: string) => string | null;
  setAttribute: (key: string, val: string) => void;
  removeAttribute: (key: string) => void;
  hasAttribute: (key: string) => boolean;
  getDescribedByWrites: () => number;
  getMatchesCalls: () => number;
}

interface MockErrorNode {
  textContent: string;
  querySelector: (selector: string) => { textContent: string } | null;
}

interface MockTimer {
  fn: () => void;
  delay: number;
}

interface MockFetchResponse {
  ok: boolean;
  status?: number;
  json?: () => Promise<unknown>;
}

type MockFetchFn = ReturnType<
  typeof mock<(...args: unknown[]) => Promise<MockFetchResponse>>
> & {
  json?: ReturnType<typeof mock>;
};

interface RenderChallenge {
  sitekey: string;
  theme?: string;
  callback: () => void;
  'expired-callback': () => void;
  'error-callback': () => void;
}

interface FrameDocument {
  documentElement: {
    dataset: { theme?: string };
    lang?: string;
    dir?: string;
  };
  querySelector: (selector: string) => {
    dataset: { value: string };
    parentElement: { getBoundingClientRect: () => { height: number } } | null;
    querySelectorAll?: (selector: string) => Array<{ textContent: string }>;
    textContent: string;
  } | null;
}

interface MockFrame extends MockEventTarget {
  before: ReturnType<typeof mock>;
  focus: ReturnType<typeof mock>;
  hidden: boolean;
  height?: string;
  tabIndex?: number;
  contentDocument?: FrameDocument | null;
}

interface MockStatus {
  focus: ReturnType<typeof mock>;
  setAttribute: ReturnType<typeof mock>;
  hidden?: boolean;
  textContent?: string;
  tabIndex?: number;
}

interface MockScript extends EventTarget {
  dataset: Record<string, string | undefined>;
  src?: string;
}

interface MockBrowser {
  clearTimeout: ReturnType<typeof mock>;
  document: unknown;
  fetch: MockFetchFn | undefined;
  getComputedStyle: () => { width: string };
  grecaptcha: {
    enterprise: {
      render: ReturnType<
        typeof mock<
          (container: unknown, params: RenderChallenge) => number | undefined
        >
      >;
      reset: ReturnType<typeof mock<(widget: number) => void>>;
    };
  };
  MutationObserver: new (callback: () => void) => {
    observe: ReturnType<typeof mock>;
  };
  recaptchaOnLoad?: () => void;
  setTimeout: (fn: () => void, delay?: number) => number;
  URLSearchParams: typeof URLSearchParams;
}

interface ContactManifest {
  assets: Record<string, string>;
  css: {
    classes: Record<string, string>;
  };
}

interface HarnessOptions {
  controls?: MockField[];
  errorNodes?: Map<string, MockErrorNode>;
  fetch?: MockFetchFn;
  lang?: string;
  storage?: () => {
    getItem: (key: string) => string | undefined;
    setItem: (key: string, value: string) => unknown;
    removeItem: (key: string) => unknown;
  };
  timers?: MockTimer[];
}

const root = resolve(import.meta.dir, '../../..');
const scratch = join(root, '.cache', 'contact-form-tests');
const stylesDir = resolve(import.meta.dir, '../../public_html/assets/styles');
const controller = resolve(
  import.meta.dir,
  '../../public_html/assets/scripts/forms/contact.ts',
);
const {
  outputs: [bundle],
} = await Bun.build({ entrypoints: [controller], format: 'iife' });
if (!bundle) throw new Error('Expected contact bundle output');

function eventTarget(): MockEventTarget {
  const listeners = new Map<string, EventCallback[]>();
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

const flush = (): Promise<void> =>
  new Promise((resolveFlush) => setTimeout(resolveFlush, 0));

function assertDefined<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function makeControl(
  name: string,
  {
    labelText = name,
    errorId,
    describedBy,
  }: {
    labelText?: string;
    errorId?: string;
    describedBy?: string;
  } = {},
): MockControl {
  const attrs = new Map<string, string>();
  if (describedBy) attrs.set('aria-describedby', describedBy);
  let userInvalid = false;
  let describedByWrites = 0;
  let matchesCalls = 0;
  return {
    ...eventTarget(),
    dataset: errorId ? { error: errorId } : {},
    labels: [{ textContent: labelText }],
    name,
    value: '',
    setUserInvalid(next: boolean) {
      userInvalid = next;
    },
    matches(selector: string) {
      matchesCalls++;
      if (selector === 'input, textarea') return true;
      if (selector === ':user-invalid') return userInvalid;
      return false;
    },
    getAttribute: (key: string) => attrs.get(key) ?? null,
    setAttribute: (key: string, val: string) => {
      if (key === 'aria-describedby') describedByWrites++;
      attrs.set(key, String(val));
    },
    removeAttribute: (key: string) => {
      if (key === 'aria-describedby') describedByWrites++;
      attrs.delete(key);
    },
    hasAttribute: (key: string) => attrs.has(key),
    getDescribedByWrites: () => describedByWrites,
    getMatchesCalls: () => matchesCalls,
  };
}

function createContactHarness({
  controls,
  errorNodes = new Map<string, MockErrorNode>(),
  fetch,
  lang = 'en',
  storage,
  timers,
}: HarnessOptions = {}) {
  const page: {
    dataset: { theme: string; cookieChoices?: string };
    lang: string;
    dir: string;
  } = { dataset: { theme: 'light' }, lang, dir: 'ltr' };
  const fields = new Map<string, MockField>(
    (
      controls ?? [
        { ...eventTarget(), name: 'subject', value: '' },
        { ...eventTarget(), name: 'message', value: '' },
      ]
    ).map((control) => [control.name, control]),
  );
  const button: {
    dataset: { submitted?: string };
    disabled: boolean;
    style: { width?: string };
    textContent: string;
  } = {
    dataset: {},
    disabled: true,
    style: {},
    textContent: 'Submit',
  };
  const captcha = {};
  const verificationChoice: { hidden?: boolean } = {};
  const announcer = { textContent: '' };
  const status: MockStatus = {
    focus: mock(),
    setAttribute: mock(),
  };
  const script: MockScript = Object.assign(new EventTarget(), { dataset: {} });
  const frame: MockFrame = Object.assign(eventTarget(), {
    before: mock(),
    focus: mock(),
    hidden: true,
  });
  const formAttrs = new Map<string, string>();
  const querySelectorCalls = new Map<string, number>();
  const elements = new Map<string, unknown>([
    ['iframe', frame],
    ['.verification-choice', verificationChoice],
    ['button[type="submit"]', button],
    ['.g-recaptcha', captcha],
    ['[data-field-announcer]', announcer],
  ]);
  const form = Object.assign(eventTarget(), {
    dataset: {
      submittedLabel: lang === 'fr' ? 'Soumis\u00a0!' : 'Submitted!',
      errorLabel: lang === 'fr' ? 'Réessayez.' : 'Try again.',
    },
    elements: { namedItem: (name: string) => fields.get(name) ?? null },
    getAttribute: (key: string) => formAttrs.get(key) ?? null,
    querySelector: (selector: string) => {
      querySelectorCalls.set(
        selector,
        (querySelectorCalls.get(selector) ?? 0) + 1,
      );
      return elements.get(selector) ?? null;
    },
    querySelectorAll: (selector: string) =>
      selector === 'input, textarea' ? [...fields.values()] : [],
    removeAttribute: (key: string) => {
      formAttrs.delete(key);
    },
    setAttribute: (key: string, val: string) => {
      formAttrs.set(key, String(val));
    },
  });
  const document = {
    ...eventTarget(),
    documentElement: page,
    getElementById: (id: string) =>
      id === 'contact-form' ? form : (errorNodes.get(id) ?? null),
    createElement: (tag: string) => (tag === 'p' ? status : script),
    head: { append: mock() },
  };
  const grecaptcha = {
    enterprise: {
      render: mock(
        (_container: unknown, _params: RenderChallenge): number | undefined =>
          0,
      ),
      reset: mock((_widget: number) => {}),
    },
  };
  let repaint: (() => void) | undefined;
  const observe = mock();
  const browser: MockBrowser = {
    clearTimeout: mock(),
    document,
    fetch,
    getComputedStyle: () => ({ width: '80px' }),
    grecaptcha,
    MutationObserver: class {
      constructor(callback: () => void) {
        repaint = callback;
      }
      observe = observe;
    },
    setTimeout: (fn, delay = 0) => {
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
    querySelectorCalls,
    repaint: () => repaint?.(),
    script,
    status,
    verificationChoice,
  };
}

test.each(['available', 'access', 'getItem', 'setItem', 'removeItem'] as const)(
  'the Contact form retries and themes the result with storage mode %s',
  async (fault) => {
    const drafts = new Map<string, string>([
      ['undefined-store-subject', 'Saved subject'],
      ['undefined-store-message', 'Saved message'],
    ]);
    function storageMethod<T>(method: string, action: () => T): T {
      if (method === fault)
        throw new DOMException(
          'Storage unavailable',
          method === 'setItem' ? 'QuotaExceededError' : 'SecurityError',
        );
      return action();
    }
    const fetchConfig = mock(() =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({ recaptchaSiteKey: '  fake-public-key  ' }),
      }),
    );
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
      querySelectorCalls,
      repaint,
      script,
      status,
      verificationChoice,
    } = createContactHarness({
      fetch: fetchConfig,
      lang: 'fr',
      storage: () =>
        storageMethod('access', () => ({
          getItem: (key: string) =>
            storageMethod('getItem', () => drafts.get(key)),
          setItem: (key: string, value: string) =>
            storageMethod('setItem', () => drafts.set(key, value)),
          removeItem: (key: string) =>
            storageMethod('removeItem', () => drafts.delete(key)),
        })),
    });
    const subjectField = assertDefined(fields.get('subject'), 'subject field');
    const messageField = assertDefined(fields.get('message'), 'message field');
    const source = await bundle.text();
    expect(() => {
      runInNewContext(source, browser);
    }).not.toThrow();
    expect(fetchConfig).not.toHaveBeenCalled();
    expect(document.head.append).not.toHaveBeenCalled();
    expect(verificationChoice.hidden).toBe(false);
    expect(subjectField.value).toBe('');
    subjectField.value = 'Private text';
    subjectField.dispatchEvent(new Event('change'));
    expect(drafts.get('undefined-store-subject')).toBe('Saved subject');
    subjectField.value = '';
    page.dataset.cookieChoices = 'drafts';
    document.dispatchEvent(new Event('cookiechoices'));
    expect(verificationChoice.hidden).toBe(false);
    expect(fetchConfig).not.toHaveBeenCalled();
    expect(document.head.append).not.toHaveBeenCalled();
    page.dataset.cookieChoices = 'drafts verification';
    document.dispatchEvent(new Event('cookiechoices'));
    expect(verificationChoice.hidden).toBe(true);
    // Cached .verification-choice is queried once at init across repeated cookiechoices events.
    expect(querySelectorCalls.get('.verification-choice')).toBe(1);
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
    browser.recaptchaOnLoad?.();

    const firstRender = assertDefined(
      grecaptcha.enterprise.render.mock.calls[0],
      'render call',
    );
    const challenge = firstRender[1];
    const submit = (): boolean => {
      const event = new Event('submit', { cancelable: true });
      form.dispatchEvent(event);
      return !event.defaultPrevented;
    };
    const loadResult = (value?: string, height = 24.2) => {
      const docRoot: {
        dataset: { theme?: string };
        lang?: string;
        dir?: string;
      } = { dataset: {} };
      frame.contentDocument = {
        documentElement: docRoot,
        querySelector: () =>
          value === undefined ? null : (
            {
              dataset: { value },
              parentElement: { getBoundingClientRect: () => ({ height }) },
              textContent: value === 'true' ? 'Merci !' : 'Erreur.',
            }
          ),
      };
      frame.dispatchEvent(new Event('load'));
      return docRoot;
    };

    const scriptUrl = new URL(
      assertDefined(script.src, 'recaptcha script src'),
    );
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
    expect(subjectField.value).toBe(readable ? 'Saved subject' : '');
    expect(messageField.value).toBe(readable ? 'Saved message' : '');
    subjectField.value = 'Draft edit';
    expect(() => subjectField.dispatchEvent(new Event('change'))).not.toThrow();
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

    const failed = loadResult('false', 24.2);
    expect(frame.hidden).toBe(false);
    expect(typeof frame.height).toBe('string');
    expect(frame.height).toBe('25');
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
    expect(() => loadResult('true', 52)).not.toThrow();
    expect(frame.hidden).toBe(false);
    expect(frame.height).toBe('52');
    expect(button.textContent).toBe('Soumis\u00a0!');
    expect(status.hidden).toBe(true);
    expect(drafts.size).toBe(['access', 'removeItem'].includes(fault) ? 2 : 0);
    expect(submit()).toBe(false);
  },
);

const fetchFailures: ReadonlyArray<readonly [string, () => MockFetchFn]> = [
  [
    'network error',
    () => mock(() => Promise.reject(new TypeError('Failed to fetch'))),
  ],
  [
    'non-OK HTTP status',
    () => {
      const json = mock();
      return Object.assign(
        mock(() => Promise.resolve({ ok: false, status: 503, json })),
        { json },
      );
    },
  ],
  [
    'invalid JSON',
    () =>
      mock(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.reject(new SyntaxError('Unexpected token')),
        }),
      ),
  ],
  [
    'null JSON',
    () =>
      mock(() =>
        Promise.resolve({ ok: true, json: () => Promise.resolve(null) }),
      ),
  ],
  [
    'missing site key',
    () =>
      mock(() =>
        Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
      ),
  ],
  [
    'non-string site key',
    () =>
      mock(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ recaptchaSiteKey: 123 }),
        }),
      ),
  ],
  [
    'empty site key',
    () =>
      mock(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ recaptchaSiteKey: '' }),
        }),
      ),
  ],
  [
    'blank site key',
    () =>
      mock(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ recaptchaSiteKey: '   ' }),
        }),
      ),
  ],
];

test.each(fetchFailures)(
  'surfaces the form error without loading reCAPTCHA on %s',
  async (_, makeFetch) => {
    const fetchConfig = makeFetch();
    const { browser, document, grecaptcha, page, status } =
      createContactHarness({ fetch: fetchConfig });

    const source = await bundle.text();
    expect(() => {
      runInNewContext(source, browser);
    }).not.toThrow();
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
  const pending = Promise.withResolvers<MockFetchResponse>();
  const fetchConfig = mock(() => pending.promise);
  const {
    browser,
    document,
    grecaptcha,
    page,
    querySelectorCalls,
    status,
    verificationChoice,
  } = createContactHarness({
    fetch: fetchConfig,
  });

  const source = await bundle.text();
  runInNewContext(source, browser);
  page.dataset.cookieChoices = 'verification';
  document.dispatchEvent(new Event('cookiechoices'));
  expect(fetchConfig).toHaveBeenCalledTimes(1);
  expect(verificationChoice.hidden).toBe(true);

  page.dataset.cookieChoices = '';
  document.dispatchEvent(new Event('cookiechoices'));
  expect(verificationChoice.hidden).toBe(false);
  expect(querySelectorCalls.get('.verification-choice')).toBe(1);
  pending.resolve({
    ok: true,
    json: () => Promise.resolve({ recaptchaSiteKey: 'fake-public-key' }),
  });
  await flush();

  expect(document.head.append).not.toHaveBeenCalled();
  expect(browser.recaptchaOnLoad).toBeUndefined();
  expect(grecaptcha.enterprise.render).not.toHaveBeenCalled();
  expect(status.hidden).toBe(true);
});

test('ignores a superseded config fetch when verification is toggled while in flight', async () => {
  const first = Promise.withResolvers<MockFetchResponse>();
  const second = Promise.withResolvers<MockFetchResponse>();
  const fetchConfig = mock(() => second.promise)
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
    json: () => Promise.resolve({ recaptchaSiteKey: 'stale-key' }),
  });
  await flush();
  expect(document.head.append).not.toHaveBeenCalled();

  second.resolve({
    ok: true,
    json: () => Promise.resolve({ recaptchaSiteKey: 'fresh-key' }),
  });
  await flush();
  expect(document.head.append).toHaveBeenCalledTimes(1);
  browser.recaptchaOnLoad?.();
  expect(grecaptcha.enterprise.render.mock.calls[0]?.[1].sitekey).toBe(
    'fresh-key',
  );
});

test('does not call grecaptcha.enterprise.reset when no widget was rendered', async () => {
  const { browser, document, form, frame, grecaptcha, page, status } =
    createContactHarness({
      fetch: mock(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ recaptchaSiteKey: 'fake-public-key' }),
        }),
      ),
    });
  grecaptcha.enterprise.render = mock(
    (_container: unknown, _params: RenderChallenge): number | undefined =>
      undefined,
  );

  const source = await bundle.text();
  runInNewContext(source, browser);
  page.dataset.cookieChoices = 'verification';
  document.dispatchEvent(new Event('cookiechoices'));
  await flush();
  browser.recaptchaOnLoad?.();

  const firstRender = assertDefined(
    grecaptcha.enterprise.render.mock.calls[0],
    'render call',
  );
  firstRender[1].callback();
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  frame.contentDocument = null;
  frame.dispatchEvent(new Event('load'));

  expect(status.hidden).toBe(false);
  expect(grecaptcha.enterprise.reset).not.toHaveBeenCalled();
});

test('syncs ARIA validity, short-circuits linkError, guards input aria-invalid, announces iframe feedback, and formats string height', async () => {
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
  const makeErrorNode = (text: string): MockErrorNode => ({
    textContent: `\n              !\n              ${text}\n            `,
    querySelector: (selector) =>
      selector === '.field-error-text' ? { textContent: text } : null,
  });
  const errorNodes = new Map<string, MockErrorNode>([
    [
      'contact-email-error',
      makeErrorNode('Enter an email address in the format you@example.com.'),
    ],
    ['contact-subject-error', makeErrorNode('Please enter a subject.')],
    ['contact-message-error', makeErrorNode('Please enter your message.')],
  ]);
  const timers: MockTimer[] = [];
  const { announcer, browser, button, document, form, frame, page, status } =
    createContactHarness({
      controls: [email, subject, message],
      errorNodes,
      fetch: mock(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ recaptchaSiteKey: 'fake-key' }),
        }),
      ),
      timers,
    });

  const source = await bundle.text();
  runInNewContext(source, browser);

  // linkError short-circuits when aria-describedby is already unchanged at init.
  expect(email.getAttribute('aria-invalid')).toBe('false');
  expect(email.getAttribute('aria-describedby')).toBe('email-hint');
  expect(email.getDescribedByWrites()).toBe(0);
  expect(subject.getAttribute('aria-describedby')).toBeNull();
  expect(subject.getDescribedByWrites()).toBe(0);

  // Input events on targets without aria-invalid skip syncAria without calling matches().
  const uninitialized = makeControl('note', { errorId: 'contact-note-error' });
  uninitialized.setUserInvalid(true);
  form.dispatchEvent({ type: 'input', target: uninitialized });
  expect(uninitialized.getMatchesCalls()).toBe(0);
  expect(uninitialized.getAttribute('aria-invalid')).toBeNull();

  // Indented DOM with decorative `!` announces exact clean message once.
  email.setUserInvalid(true);
  form.dispatchEvent({ type: 'blur', target: email });
  expect(email.getAttribute('aria-invalid')).toBe('true');
  expect(email.getAttribute('aria-describedby')).toBe(
    'email-hint contact-email-error',
  );
  expect(email.getDescribedByWrites()).toBe(1);
  expect(timers).toHaveLength(1);
  timers[0]?.fn();
  expect(announcer.textContent).toBe(
    'E-mail: Enter an email address in the format you@example.com.',
  );

  // Deduplicates repeated blur announcements and skips redundant aria-describedby writes.
  form.dispatchEvent({ type: 'blur', target: email });
  expect(timers).toHaveLength(1);
  expect(email.getDescribedByWrites()).toBe(1);

  // Fixing on input (when aria-invalid is present) clears error ID while preserving describedby.
  email.setUserInvalid(false);
  form.dispatchEvent({ type: 'input', target: email });
  expect(email.getAttribute('aria-invalid')).toBe('false');
  expect(email.getAttribute('aria-describedby')).toBe('email-hint');
  expect(email.getDescribedByWrites()).toBe(2);
  expect(announcer.textContent).toBe('');

  // Subsequent valid input short-circuits linkError with no extra writes.
  form.dispatchEvent({ type: 'input', target: email });
  expect(email.getDescribedByWrites()).toBe(2);

  // `change` event also syncs and announces cleanly (including text fallback).
  subject.setUserInvalid(true);
  form.dispatchEvent({ type: 'change', target: subject });
  expect(subject.getAttribute('aria-invalid')).toBe('true');
  expect(timers).toHaveLength(2);
  timers[1]?.fn();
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
  browser.recaptchaOnLoad?.();
  const challenge = assertDefined(
    browser.grecaptcha.enterprise.render.mock.calls[0]?.[1],
    'render challenge',
  );

  challenge.callback();
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  expect(form.getAttribute('aria-busy')).toBe('true');

  // Server validation list inside iframe announces text, formats height as string, and focuses iframe.
  frame.contentDocument = {
    documentElement: { dataset: {} },
    querySelector: () => ({
      dataset: { value: 'false' },
      parentElement: { getBoundingClientRect: () => ({ height: 95.3 }) },
      querySelectorAll: () => [
        { textContent: 'Please enter a valid email.' },
        { textContent: 'Please enter a valid message.' },
      ],
      textContent: 'Please enter a valid email.Please enter a valid message.',
    }),
  };
  frame.dispatchEvent(new Event('load'));
  expect(form.getAttribute('aria-busy')).toBeNull();
  expect(frame.height).toBe('96');
  expect(frame.tabIndex).toBe(-1);
  expect(frame.focus).toHaveBeenCalledTimes(1);
  timers.at(-1)?.fn();
  expect(announcer.textContent).toBe(
    'Please enter a valid email. Please enter a valid message.',
  );

  // Missing parentElement in iframe feedback does not throw when sizing result.height.
  challenge.callback();
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  frame.contentDocument = {
    documentElement: { dataset: {} },
    querySelector: () => ({
      dataset: { value: 'false' },
      parentElement: null,
      querySelectorAll: () => [],
      textContent: 'Retry.',
    }),
  };
  expect(() => frame.dispatchEvent(new Event('load'))).not.toThrow();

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
  timers.at(-1)?.fn();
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
  expect(frame.height).toBe('52');
  expect(button.dataset.submitted).toBe('true');
  expect(frame.focus).toHaveBeenCalledTimes(3);
  timers.at(-1)?.fn();
  expect(announcer.textContent).toBe('Thank you!');

  // Non-focused verification config failure also announces via the live region.
  const verifyTimers: MockTimer[] = [];
  const failedConfig = createContactHarness({
    fetch: mock(() => Promise.resolve({ ok: false, status: 503 })),
    timers: verifyTimers,
  });
  runInNewContext(source, failedConfig.browser);
  failedConfig.page.dataset.cookieChoices = 'verification';
  failedConfig.document.dispatchEvent(new Event('cookiechoices'));
  await flush();
  expect(failedConfig.status.hidden).toBe(false);
  expect(verifyTimers.length).toBeGreaterThan(0);
  verifyTimers.at(-1)?.fn();
  expect(failedConfig.announcer.textContent).toBe('Try again.');
});

test('built EN and FR contact pages use card architecture, valid patterns, and scoped CSS', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'contact-pages-'));
  try {
    for (const removed of [
      'core/public_html/_contact-styles-static.html',
      'core/public_html/_contact-styles-full.html',
      'core/public_html/assets/styles/components/contact-static.css',
      'core/public_html/en/contact/_contact-static.html',
      'core/public_html/en/contact/_contact-full.html',
      'core/public_html/fr/contact/_contact-static.html',
      'core/public_html/fr/contact/_contact-full.html',
    ])
      expect(await Bun.file(join(root, removed)).exists(), removed).toBe(false);
    for (const expected of [
      'core/public_html/_contact-styles.html',
      'core/public_html/en/contact/_contact.html',
      'core/public_html/fr/contact/_contact.html',
    ])
      expect(await Bun.file(join(root, expected)).exists(), expected).toBe(
        true,
      );

    const outDir = join(work, 'site');
    await bundleSite(join(root, 'core/public_html'), outDir);

    const manifest = (await Bun.file(
      join(outDir, 'bun/public_html.manifest.json'),
    ).json()) as ContactManifest;
    const cls = (name: string): string => manifest.css.classes[name] ?? '';
    const contactCssPath = assertDefined(
      manifest.assets['/assets/styles/components/contact.css'],
      'contact.css asset',
    );
    const builtContactCss = await Bun.file(
      join(outDir, 'public_html', contactCssPath),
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
      `#contact-form>.${cls('contact-actions')} .${cls('verification-choice')}:not([hidden])`,
    );
    expect(forcedColorsTail).toContain(
      `#contact-form>.${cls('contact-actions')} .${cls('verification-choice')}:not([hidden])>a`,
    );
    expect(forcedColorsTail).toContain(
      `#contact-form>.${cls('contact-actions')} .${cls('verification-choice')}:not([hidden])>a:focus-visible`,
    );

    const mainCssPath = assertDefined(
      manifest.assets['/assets/styles/main.css'],
      'main.css asset',
    );
    const mainCss = await Bun.file(
      join(outDir, 'public_html', mainCssPath),
    ).text();
    expect(mainCss).not.toContain('.contact-card');
    expect(mainCss).not.toContain(`.${cls('contact-card')}{`);
    expect(mainCss).not.toContain('.contact-channels');
    expect(mainCss).not.toContain('#contact-form p a');
    expect(
      manifest.assets['/assets/styles/components/contact.css'],
    ).toBeDefined();
    expect(
      manifest.assets['/assets/styles/components/contact-static.css'],
    ).toBeUndefined();

    for (const lang of ['en', 'fr']) {
      const contactSource = await Bun.file(
        join(root, 'core/public_html', lang, 'contact/contact.shtml'),
      ).text();
      expect(contactSource, lang).not.toContain('{profile}');

      const html = await Bun.file(
        join(outDir, 'public_html', lang, 'contact/contact.html'),
      ).text();
      expect(html.match(/rel="stylesheet"/g), lang).toHaveLength(2);

      const inspected: {
        mainClass: string | null;
        formClass: string | null;
        formLabelledBy: string | null;
      } = {
        mainClass: null,
        formClass: null,
        formLabelledBy: null,
      };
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
      const labels = new Map<string, boolean>();
      const controls = new Map<
        string,
        {
          id: string | null;
          error: string | null;
          autocomplete: string | null;
          inputmode: string | null;
          enterkeyhint: string | null;
          pattern: string | null;
        }
      >();
      const errors = new Set<string>();

      new HTMLRewriter()
        .on('main', {
          element(el) {
            inspected.mainClass = el.getAttribute('class');
          },
        })
        .on('form#contact-form', {
          element(el) {
            inspected.formClass = el.getAttribute('class');
            inspected.formLabelledBy = el.getAttribute('aria-labelledby');
          },
        })
        .on(`form#contact-form .${cls('contact-subtitle')}`, {
          element() {
            hasFormSubtitle = true;
          },
        })
        .on(`form#contact-form label .${cls('required-mark')}`, {
          element() {
            requiredMarks++;
          },
        })
        .on(
          `form#contact-form label[for="contact-tel"] .${cls('field-optional')}`,
          {
            element() {
              hasPhoneOptional = true;
            },
          },
        )
        .on(
          `form#contact-form .${cls('contact-actions')} .${cls('contact-verification')} .${cls('verification-choice')}`,
          {
            element() {
              hasVerificationInActions = true;
            },
          },
        )
        .on(
          `form#contact-form .${cls('contact-actions')} .${cls('contact-verification')} .g-recaptcha`,
          {
            element() {
              hasRecaptchaInActions = true;
            },
          },
        )
        .on(
          `form#contact-form .${cls('contact-actions')} button[type="submit"]`,
          {
            element() {
              hasSubmitInActions = true;
            },
          },
        )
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
            const forAttr = el.getAttribute('for');
            if (forAttr) labels.set(forAttr, true);
          },
        })
        .on('form#contact-form input[id], form#contact-form textarea[id]', {
          element(el) {
            const name = el.getAttribute('name');
            if (!name) return;
            controls.set(name, {
              id: el.getAttribute('id'),
              error: el.getAttribute('data-error'),
              autocomplete: el.getAttribute('autocomplete'),
              inputmode: el.getAttribute('inputmode'),
              enterkeyhint: el.getAttribute('enterkeyhint'),
              pattern: el.getAttribute('pattern'),
            });
          },
        })
        .on(`form#contact-form .${cls('field-error')}[id]`, {
          element(el) {
            const id = el.getAttribute('id');
            if (id) errors.add(id);
            if (id === 'contact-tel-error') {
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
        .transform(html);

      expect(inspected.mainClass, lang).toBe(
        `${cls('titled')} ${cls('contact-page')}`,
      );
      expect(inspected.formClass, lang).toBe(cls('contact-card'));
      expect(inspected.formLabelledBy, lang).toBe('contact-form-title');
      expect(hasFormSubtitle, `${lang} omits required subtitle`).toBe(false);
      expect(html, lang).not.toContain('Fields marked');
      expect(html, lang).not.toContain('Les champs marqués');
      expect(requiredMarks, `${lang} required field marks`).toBe(4);
      expect(hasPhoneOptional, `${lang} phone optional cue`).toBe(true);
      expect(
        hasVerificationInActions,
        `${lang} verification-choice co-located in contact-actions`,
      ).toBe(true);
      expect(
        hasRecaptchaInActions,
        `${lang} g-recaptcha co-located in contact-actions`,
      ).toBe(true);
      expect(
        hasSubmitInActions,
        `${lang} submit button inside contact-actions`,
      ).toBe(true);
      expect(hasFieldset, lang).toBe(false);
      expect(hasAnnouncer, lang).toBe(true);
      for (const name of ['name', 'email', 'tel', 'subject', 'message']) {
        const ctrl = assertDefined(controls.get(name), `${lang} ${name}`);
        expect(labels.has(ctrl.id ?? ''), `${lang} label for ${name}`).toBe(
          true,
        );
        expect(errors.has(ctrl.error ?? ''), `${lang} error for ${name}`).toBe(
          true,
        );
      }
      expect(controls.get('email')?.inputmode, lang).toBe('email');
      expect(controls.get('email')?.autocomplete, lang).toBe('email');
      expect(controls.get('tel')?.inputmode, lang).toBe('tel');
      expect(controls.get('name')?.enterkeyhint, lang).toBe('next');

      const telPattern = assertDefined(
        controls.get('tel')?.pattern,
        `${lang} tel pattern`,
      );
      const telRe = new RegExp(`^(?:${telPattern})$`, 'v');
      expect(telRe.test(''), `${lang} empty tel`).toBe(true);
      expect(telRe.test('+1 (514) 555.0199'), `${lang} valid tel`).toBe(true);
      expect(telRe.test('555-CALL'), `${lang} alpha tel`).toBe(false);
      expect(telRe.test('123\n456'), `${lang} newline tel`).toBe(false);
      expect(telErrorText, `${lang} tel hint mentions dot`).toContain('.');
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('contact and cookie stylesheets preserve behavioral CSS invariants without regressions', async () => {
  const cardFile = Bun.file(join(stylesDir, 'components/_contact-card.css'));
  expect(await cardFile.exists()).toBe(true);
  expect(
    await Bun.file(join(stylesDir, 'components/contact-static.css')).exists(),
  ).toBe(false);

  const [cardCss, contactCss, submitCss, cookieCss] = await Promise.all([
    cardFile.text(),
    Bun.file(join(stylesDir, 'components/contact.css')).text(),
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
  const coarseBody = coarseBlock?.[1] ?? '';
  expect(coarseBody).not.toContain('textarea');
  expect(coarseBody).toMatch(/\.field\s*>\s*input/);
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
  ] as const) {
    expect(css, `${name} avoids inflating dark-mode specificity`).not.toMatch(
      /(?<!:where\()html\[data-theme='dark'\]\s*&/,
    );
    expect(css, `${name} wraps dark-mode nesting in :where()`).toContain(
      ":where(html[data-theme='dark']) &",
    );
  }

  // Shared card preserves responsive width and high-contrast styling.
  expect(cardCss).toContain('min(95%, 750px)');
  expect(cardCss).toContain('forced-colors: active');

  // Submit feedback provides non-color indicators for both success and error.
  expect(submitCss).not.toContain('position: absolute');
  expect(submitCss).toMatch(/div\[data-value='true'\][\s\S]*?::before/);
  expect(submitCss).toMatch(/div\[data-value='false'\][\s\S]*?::before/);
  expect(submitCss).toContain('forced-colors: active');
});
