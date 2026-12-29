// # Native gap: The browser submits forms, but reCAPTCHA, ARIA validity sync, and iframe feedback need coordination.

import { clearDrafts, draftKeys, read, write } from '../storage.ts';

type ContactField = HTMLInputElement | HTMLTextAreaElement;

interface DraftBinding {
  readonly key: string;
  readonly field: ContactField;
}

interface ContactConfig {
  readonly recaptchaSiteKey?: unknown;
}

interface GrecaptchaRenderParams {
  readonly sitekey: string;
  readonly theme?: string | undefined;
  readonly callback: () => void;
  readonly 'expired-callback': () => void;
  readonly 'error-callback': () => void;
}

interface GrecaptchaEnterprise {
  render(
    container: HTMLElement,
    params: GrecaptchaRenderParams,
  ): number | undefined;
  reset(widgetId?: number): void;
}

interface ContactGlobal {
  recaptchaOnLoad?: () => void;
  grecaptcha?: {
    readonly enterprise: GrecaptchaEnterprise;
  };
}

const scope = globalThis as typeof globalThis & ContactGlobal;

function isContactField(target: EventTarget | null): target is ContactField {
  return !!(target as Element | null)?.matches?.('input, textarea');
}

function collapseText(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function readableError(node: HTMLElement | null): string {
  const message = node?.querySelector?.('.field-error-text');
  if (message) return collapseText(message.textContent);
  return collapseText(node?.textContent).replace(/^!\s*/, '');
}

function feedbackText(feedback: HTMLElement): string {
  let text = '';
  for (const item of feedback.querySelectorAll?.('li') ?? []) {
    const line = collapseText(item.textContent);
    if (line) text = text ? `${text} ${line}` : line;
  }
  return text || collapseText(feedback.textContent);
}

const doc = document;
const form = doc.getElementById('contact-form') as HTMLFormElement | null;
const page = doc.documentElement;
const result = form?.querySelector('iframe');
const button = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
const captcha = form?.querySelector<HTMLElement>('.g-recaptcha');

if (form && result && button && captcha) {
  const announcer = form.querySelector<HTMLElement>('[data-field-announcer]');
  const verificationNotice = form.querySelector<HTMLElement>(
    '.verification-choice',
  );
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  status.textContent = form.dataset.errorLabel ?? '';
  status.hidden = true;
  result.before(status);

  let saveDrafts = false;
  let allowVerification = false;
  const drafts: DraftBinding[] = [];
  for (const [name, key] of Object.entries(draftKeys)) {
    const field = form.elements.namedItem(name) as ContactField | null;
    if (!field) continue;
    field.addEventListener('change', () => {
      if (saveDrafts) write(key, field.value);
    });
    drafts.push({ key, field });
  }

  // Sync aria-invalid and aria-describedby with native :user-invalid so screen
  // readers announce errors only after interaction, matching the visual state.
  const flagged = new WeakSet<ContactField>();
  const announced = new WeakSet<ContactField>();
  let announceTimer: ReturnType<typeof setTimeout> | undefined;
  let announcedField: ContactField | null = null;

  const announce = (
    message: string | undefined,
    {
      delay = 0,
      field = null,
    }: { readonly delay?: number; readonly field?: ContactField | null } = {},
  ): void => {
    if (!announcer || !message) return;
    clearTimeout(announceTimer);
    announcer.textContent = '';
    announcedField = field;
    announceTimer = setTimeout(() => {
      announcer.textContent = message;
    }, delay);
  };

  const showStatus = ({ focus = false }: { readonly focus?: boolean } = {}) => {
    status.hidden = false;
    status.textContent = form.dataset.errorLabel ?? '';
    announce(form.dataset.errorLabel);
    if (focus) {
      status.tabIndex = -1;
      status.focus?.({ preventScroll: true });
    }
  };

  const linkError = (el: ContactField, shown: boolean): void => {
    const errorId = el.dataset?.error;
    if (!errorId) return;
    const current = el.getAttribute('aria-describedby');
    const ids = (current ?? '')
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    const next = ids.join(' ') || null;
    if (next === current) return;
    if (next) el.setAttribute('aria-describedby', next);
    else el.removeAttribute('aria-describedby');
  };

  const announceFieldError = (el: ContactField): void => {
    const errorId = el.dataset?.error;
    if (!errorId) return;
    const error = doc.getElementById(errorId);
    if (!error) return;
    const label = collapseText(el.labels?.[0]?.textContent?.replace(/\*/g, ''));
    const message = readableError(error);
    announce(label ? `${label}: ${message}` : message, {
      delay: 500,
      field: el,
    });
  };

  const syncAria = (
    target: EventTarget | null,
    shouldAnnounce = false,
  ): void => {
    if (!isContactField(target)) return;
    const invalid = target.matches(':user-invalid');
    if (invalid) {
      if (shouldAnnounce && !announced.has(target)) {
        announceFieldError(target);
        announced.add(target);
      }
      target.setAttribute('aria-invalid', 'true');
      linkError(target, true);
      flagged.add(target);
    } else if (
      flagged.has(target) ||
      target.getAttribute('aria-invalid') !== 'true'
    ) {
      target.setAttribute('aria-invalid', 'false');
      linkError(target, false);
      flagged.delete(target);
      announced.delete(target);
      if (announcedField === target) {
        clearTimeout(announceTimer);
        if (announcer) announcer.textContent = '';
      }
    }
  };

  for (const field of form.querySelectorAll?.('input, textarea') ?? []) {
    syncAria(field);
  }
  form.addEventListener('blur', (event) => syncAria(event.target, true), true);
  form.addEventListener(
    'change',
    (event) => syncAria(event.target, true),
    true,
  );
  form.addEventListener('input', (event) => {
    if ((event.target as Element | null)?.hasAttribute?.('aria-invalid')) {
      syncAria(event.target);
    }
  });
  form.addEventListener(
    'invalid',
    (event) => {
      if (isContactField(event.target)) {
        announced.add(event.target);
        syncAria(event.target);
      }
    },
    true,
  );

  let verified = false;
  let pending = false;
  let submitted = false;
  let widget: number | undefined;
  let verificationLoad = 0;

  const updateButton = (): void => {
    button.disabled = !verified || pending || submitted;
  };

  const verify = (value: boolean): void => {
    verified = value && allowVerification;
    updateButton();
  };

  const applyResultTheme = (): void => {
    const root = result.contentDocument?.documentElement;
    if (root) root.dataset.theme = page.dataset.theme;
  };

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
    const feedback = response?.querySelector<HTMLElement>(
      'main > [data-value]',
    );
    if (response && feedback) {
      response.documentElement.lang = page.lang;
      response.documentElement.dir = page.dir;
      applyResultTheme();
      result.hidden = false;
      const height = feedback.parentElement?.getBoundingClientRect().height;
      if (height !== undefined) result.height = String(Math.ceil(height));
      result.tabIndex = -1;
      result.focus?.({ preventScroll: true });
      announce(feedbackText(feedback));
    } else {
      showStatus({ focus: true });
    }

    submitted = feedback?.dataset.value === 'true';
    if (submitted) {
      button.style.width = getComputedStyle(button).width;
      button.textContent = form.dataset.submittedLabel ?? '';
      if (button.dataset) button.dataset.submitted = 'true';
      if (saveDrafts) clearDrafts();
      updateButton();
    } else {
      verify(false);
      if (allowVerification && widget !== undefined) {
        scope.grecaptcha?.enterprise.reset(widget);
      }
    }
  });

  const loadVerification = async (): Promise<void> => {
    const load = ++verificationLoad;
    let siteKey = '';
    try {
      const response = await fetch('/contact-config.json', {
        cache: 'no-cache',
        credentials: 'omit',
      });
      if (response.ok) {
        const config = (await response.json()) as ContactConfig | null;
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

    scope.recaptchaOnLoad = () => {
      delete scope.recaptchaOnLoad;
      if (!allowVerification) return;
      widget = scope.grecaptcha?.enterprise.render(captcha, {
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

    const script = doc.createElement('script');
    script.dataset.service = 'verification';
    const query = new URLSearchParams({
      hl: page.lang,
      onload: 'recaptchaOnLoad',
      render: 'explicit',
    });
    script.src = `https://www.google.com/recaptcha/enterprise.js?${query}`;
    script.addEventListener('error', () => {
      delete scope.recaptchaOnLoad;
      showStatus();
    });
    doc.head.append(script);
  };

  const applyChoices = (): void => {
    const rawChoices = page.dataset.cookieChoices;
    const choices = rawChoices ? rawChoices.split(' ') : null;
    const save = choices?.includes('drafts') ?? false;
    if (save && !saveDrafts) {
      for (const { key, field } of drafts) {
        if (!field.value) field.value = read(key) ?? '';
      }
    }
    saveDrafts = save;
    const allow = choices?.includes('verification') ?? false;
    const changed = allow !== allowVerification;
    allowVerification = allow;
    if (verificationNotice) verificationNotice.hidden = allow;
    if (changed && allow) void loadVerification();
    if (!allow) verify(false);
  };

  doc.addEventListener('cookiechoices', applyChoices);
  applyChoices();
}
