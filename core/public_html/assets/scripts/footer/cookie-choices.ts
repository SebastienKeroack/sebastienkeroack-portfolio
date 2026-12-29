// # Native gap: Optional services share one expiring choice across pages and tabs.

import { clearDrafts, read, remove, write } from '../storage.ts';

interface ConsentRecord {
  readonly allowed: readonly string[];
  readonly until: number;
}

function parseConsentRecord(raw: string | null): ConsentRecord | null {
  try {
    const saved = (
      raw ?
        JSON.parse(raw)
      : null) as Partial<ConsentRecord> | null;
    return (
        Array.isArray(saved?.allowed) &&
          saved.allowed.every(
            (value): value is string => typeof value === 'string',
          ) &&
          Number.isFinite(saved.until)
      ) ?
        (saved as ConsentRecord)
      : null;
  } catch {
    return null;
  }
}

const doc = document;
const byId = (id: string) => doc.getElementById(id);
const form = byId('cookie-choices') as HTMLFormElement | null;
const status = byId('cookie-status');
const settings = byId('cookie-settings');
const details = form?.querySelector('details');
const key = 'privacy-choices-v1';

if (form && status && details) {
  const options = form.querySelectorAll<HTMLInputElement>('label input');
  details.hidden = !settings && options.length < 2;
  if (settings) {
    form.append(status);
    settings.append(form);
    details.open = true;
  }

  let record: ConsentRecord | null | undefined;
  let temporary: boolean | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let opener: HTMLElement | null | undefined;

  const apply = (prune?: boolean): void => {
    clearTimeout(timer);
    if (record) {
      const remaining = record.until - Date.now();
      if (remaining <= 0) {
        record = null;
        prune = true;
        remove(key);
      } else {
        timer = setTimeout(refresh, Math.min(remaining, 2e9));
      }
    }
    const allowed: string[] = [];
    for (const input of options) {
      input.checked = !!record?.allowed.includes(input.value);
      if (input.checked) allowed.push(input.value);
    }
    if (prune && !allowed.includes('drafts')) clearDrafts();
    doc.documentElement.dataset.cookieChoices = allowed.join(' ');
    form.hidden = !options.length || (!!record && !settings);

    // Detaching a script cannot stop its callbacks. Block unload beacons before
    // replacing a document that already ran a service the visitor just revoked.
    let loadMetrics = allowed.includes('metrics');
    for (const script of doc.querySelectorAll<HTMLScriptElement>(
      'script[data-service]',
    )) {
      const service = script.dataset.service ?? '';
      if (!allowed.includes(service)) {
        const policy = doc.createElement('meta');
        policy.httpEquiv = 'Content-Security-Policy';
        policy.content = "default-src 'none'; form-action 'none'";
        doc.head.append(policy);
        location.reload();
        return;
      }
      loadMetrics &&= service !== 'metrics';
    }
    doc.dispatchEvent(new Event('cookiechoices'));
    if (loadMetrics) {
      const script = doc.createElement('script');
      script.dataset.service = 'metrics';
      script.type = 'module';
      script.fetchPriority = 'low';
      script.src =
        'https://static.cloudflareinsights.com/beacon.min.js?token=ee291904195847cbb863fe92d6c2fbdb';
      doc.head.append(script);
    }
  };

  const refresh = (prune?: boolean): void => {
    if (!temporary) record = parseConsentRecord(read(key));
    apply(prune);
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const action = (event.submitter as HTMLButtonElement | null)?.value;
    if (!action) return;
    const allowed: string[] = [];
    for (const input of options) {
      if (action === 'allow' || (action === 'save' && input.checked)) {
        allowed.push(input.value);
      }
    }
    record = { allowed, until: Date.now() + 180 * 864e5 };
    temporary = !write(key, JSON.stringify(record));
    if (temporary) remove(key);
    apply(true);
    status.textContent =
      (temporary ? form.dataset.temporary : settings && form.dataset.saved) ||
      '';
    if (form.hidden) {
      const next =
        (opener?.closest('[hidden]') ?
          doc.querySelector<HTMLElement>('.g-recaptcha')
        : opener) ?? doc.querySelector<HTMLElement>('main');
      if (next) {
        if (next !== opener) next.tabIndex = -1;
        next.focus({ preventScroll: !opener });
      }
      opener = null;
    }
  });

  doc
    .querySelector('[data-cookie-settings]')
    ?.addEventListener('click', (event) => {
      event.preventDefault();
      opener = event.currentTarget as HTMLElement | null;
      form.hidden = false;
      details.open = true;
      form.querySelector<HTMLInputElement>('input')?.focus();
    });
  window.addEventListener('storage', (event) => {
    if (event.key && event.key !== key) return;
    temporary = false;
    refresh(true);
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) refresh();
  });
  refresh();
}
