import { expect, mock, test } from 'bun:test';
import { runInNewContext } from 'node:vm';

const controller = new URL(
  '../../public_html/assets/scripts/forms/contact.mjs',
  import.meta.url,
);

function eventTarget() {
  const listeners = new Map();
  return {
    addEventListener: (type, callback) => listeners.set(type, callback),
    dispatchEvent: (event) => listeners.get(event.type)?.(event),
  };
}

test.each(['available', 'access', 'getItem', 'setItem', 'removeItem'])(
  'the Contact form retries and themes the result with storage mode %s',
  async (fault) => {
    const page = { dataset: { theme: 'light' }, lang: 'fr', dir: 'ltr' };
    const fields = new Map([
      ['subject', { ...eventTarget(), value: '' }],
      ['message', { ...eventTarget(), value: '' }],
    ]);
    const drafts = new Map([
      ['undefined-store-subject', 'Saved subject'],
      ['undefined-store-message', 'Saved message'],
    ]);
    const button = { disabled: true, style: {}, textContent: 'Soumettre' };
    const captcha = { dataset: { tabindex: '6' } };
    const status = { setAttribute: mock() };
    const script = new EventTarget();
    const frame = Object.assign(eventTarget(), {
      hidden: true,
      before: mock(),
    });
    const elements = new Map([
      ['iframe', frame],
      ['button[type="submit"]', button],
      ['.g-recaptcha', captcha],
    ]);
    const form = Object.assign(new EventTarget(), {
      dataset: {
        recaptchaSiteKey: 'fake-public-key',
        submittedLabel: 'Soumis !',
        errorLabel: 'Réessayez.',
      },
      elements: { namedItem: (name) => fields.get(name) },
      querySelector: (selector) => elements.get(selector),
    });
    const document = {
      documentElement: page,
      getElementById: () => form,
      createElement: (tag) => (tag === 'p' ? status : script),
      head: { append: mock() },
    };
    const grecaptcha = { render: mock(() => 42), reset: mock() };
    let repaint;
    const observe = mock();
    function storageMethod(method, action) {
      if (method === fault)
        throw new DOMException(
          'Storage unavailable',
          method === 'setItem' ? 'QuotaExceededError' : 'SecurityError',
        );
      return action();
    }
    const browser = {
      document,
      getComputedStyle: () => ({ width: '80px' }),
      grecaptcha,
      get localStorage() {
        return storageMethod('access', () => ({
          getItem: (key) => storageMethod('getItem', () => drafts.get(key)),
          setItem: (key, value) =>
            storageMethod('setItem', () => drafts.set(key, value)),
          removeItem: (key) =>
            storageMethod('removeItem', () => drafts.delete(key)),
        }));
      },
      MutationObserver: class {
        constructor(callback) {
          repaint = callback;
        }
        observe = observe;
      },
      URLSearchParams,
    };
    const source = await Bun.file(controller).text();
    expect(() => runInNewContext(source, browser)).not.toThrow();
    expect(document.head.append).toHaveBeenCalledWith(script);
    expect(observe).toHaveBeenCalledWith(page, {
      attributeFilter: ['data-theme'],
    });
    browser.recaptchaOnLoad();

    const [, challenge] = grecaptcha.render.mock.calls[0];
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

    expect(new URL(script.src).searchParams.get('hl')).toBe('fr');
    expect(challenge).toMatchObject({
      sitekey: 'fake-public-key',
      tabindex: 6,
      theme: 'light',
    });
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
    expect(submit()).toBe(true);
    expect(submit()).toBe(false);

    const failed = loadResult('false');
    expect(frame.hidden).toBe(false);
    expect(grecaptcha.reset).toHaveBeenCalledWith(42);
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
    expect(grecaptcha.reset).toHaveBeenCalledTimes(2);
    page.dataset.theme = 'light';
    repaint();
    expect(timeout.dataset.theme).toBe('light');
    expect(failed.dataset.theme).toBe('dark');

    challenge.callback();
    expect(submit()).toBe(true);
    expect(() => loadResult('true')).not.toThrow();
    expect(frame.hidden).toBe(false);
    expect(button.textContent).toBe('Soumis !');
    expect(status.hidden).toBe(true);
    expect(drafts.size).toBe(['access', 'removeItem'].includes(fault) ? 2 : 0);
    expect(submit()).toBe(false);
  },
);
