import { expect, mock, test } from 'bun:test';
import { runInNewContext } from 'node:vm';

const controller = new URL(
  '../../public_html/assets/scripts/forms/contact.mjs',
  import.meta.url,
);

test('the Contact form retries with a fresh challenge and themes the current result', async () => {
  const page = { dataset: { theme: 'light' }, lang: 'fr', dir: 'ltr' };
  const fields = new Map([
    ['subject', new EventTarget()],
    ['message', new EventTarget()],
  ]);
  const drafts = new Map([
    ['undefined-store-subject', 'Saved subject'],
    ['undefined-store-message', 'Saved message'],
  ]);
  const button = { disabled: true, style: {}, textContent: 'Soumettre' };
  const captcha = { dataset: { tabindex: '6' } };
  const status = { setAttribute: mock() };
  const script = new EventTarget();
  const frame = Object.assign(new EventTarget(), {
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
  const browser = {
    document,
    getComputedStyle: () => ({ width: '80px' }),
    grecaptcha,
    localStorage: {
      getItem: (key) => drafts.get(key),
      setItem: (key, value) => drafts.set(key, value),
      removeItem: (key) => drafts.delete(key),
    },
    MutationObserver: class {
      constructor(callback) {
        repaint = callback;
      }
      observe = observe;
    },
    URLSearchParams,
  };
  runInNewContext(await Bun.file(controller).text(), browser);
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
  expect(fields.get('subject').value).toBe('Saved subject');
  expect(fields.get('message').value).toBe('Saved message');
  fields.get('subject').value = 'Draft edit';
  fields.get('subject').dispatchEvent(new Event('change'));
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
  expect(drafts.get('undefined-store-subject')).toBe('Draft edit');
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
  loadResult('true');
  expect(frame.hidden).toBe(false);
  expect(button.textContent).toBe('Soumis !');
  expect(status.hidden).toBe(true);
  expect(drafts.size).toBe(0);
  expect(submit()).toBe(false);
});
