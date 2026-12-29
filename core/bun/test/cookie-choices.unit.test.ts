import { expect, mock, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { bundle } from '../src/internal/bundle.ts';

interface MockOption {
  value: string;
  checked?: boolean;
  focus: ReturnType<typeof mock>;
}

interface MockHeadNode {
  dataset: Record<string, string | undefined>;
  fetchPriority?: string;
  type?: string;
  src?: string;
  httpEquiv?: string;
  content?: string;
}

interface MockFocusable {
  tabIndex?: number;
  focus: ReturnType<typeof mock>;
}

interface MockOpener extends EventTarget, MockFocusable {
  closest: (selector: string) => unknown;
}

interface VisitOptions {
  data?: Map<string, string>;
  optionValues?: readonly string[];
  hostname?: string;
  writable?: boolean;
  onPolicy?: boolean;
  hasMain?: boolean;
  hasOpener?: boolean;
  openerHidden?: boolean;
}

interface PolicyManifest {
  css: {
    classes: Record<string, string>;
  };
}

const root = resolve(import.meta.dir, '../../..');
const scratch = join(root, '.cache', 'cookie-choices-tests');
const {
  outputs: [bundleOutput],
} = await Bun.build({
  entrypoints: [
    resolve(
      import.meta.dir,
      '../../public_html/assets/scripts/footer/cookie-choices.ts',
    ),
  ],
  format: 'iife',
});
if (!bundleOutput) throw new Error('Expected cookie-choices bundle output');
const source = await bundleOutput.text();
const key = 'privacy-choices-v1';
const now = Date.UTC(2026, 11, 10);

function visit({
  data = new Map<string, string>(),
  optionValues = ['verification', 'drafts', 'metrics'],
  hostname = 'sebastienkeroack.com',
  writable = true,
  onPolicy = true,
  hasMain = false,
  hasOpener = false,
  openerHidden = false,
}: VisitOptions = {}) {
  const values: MockOption[] = optionValues.map((value) => ({
    value,
    focus: mock(),
  }));
  const output: { textContent?: string } = {};
  const details: { hidden?: boolean; open?: boolean } = {};
  const main: MockFocusable | null = hasMain ? { focus: mock() } : null;
  const recaptcha: MockFocusable = { focus: mock() };
  const opener: MockOpener | null =
    hasOpener ?
      Object.assign(new EventTarget(), {
        focus: mock(),
        closest: (selector: string) =>
          selector === '[hidden]' && openerHidden ? {} : null,
      })
    : null;
  const form = Object.assign(new EventTarget(), {
    dataset: { saved: 'Saved', temporary: 'This page only' },
    hidden: false,
    append() {},
    querySelector: (selector: string) => {
      if (selector === 'details') return details;
      if (selector === 'output') return output;
      if (selector === 'input') return values[0] ?? null;
      return null;
    },
    querySelectorAll: () => values,
  });
  const settings = onPolicy ? { append() {} } : null;
  const nodes: MockHeadNode[] = [];
  const rootEl: { dataset: { cookieChoices?: string } } = { dataset: {} };
  const document = Object.assign(new EventTarget(), {
    documentElement: rootEl,
    head: { append: (node: MockHeadNode) => nodes.push(node) },
    getElementById: (id: string) => {
      if (id === 'cookie-choices') return form;
      if (id === 'cookie-settings') return settings;
      if (id === 'cookie-status') return output;
      return null;
    },
    querySelectorAll: () => nodes.filter((node) => node.dataset['service']),
    querySelector: (selector: string) => {
      if (selector.includes('metrics')) {
        return (
          nodes.find((node) => node.dataset['service'] === 'metrics') ?? null
        );
      }
      if (selector === 'main') return main;
      if (selector === '.g-recaptcha') return recaptcha;
      if (selector === '[data-cookie-settings]') return opener;
      return null;
    },
    createElement: (): MockHeadNode => ({ dataset: {} }),
  });
  const location = {
    hostname,
    reload: mock(),
  };
  const win = new EventTarget();
  const localStorage = {
    getItem: (name: string) => data.get(name) ?? null,
    setItem(name: string, value: string) {
      if (!writable) throw new Error('Storage blocked');
      data.set(name, value);
    },
    removeItem: (name: string) => {
      data.delete(name);
    },
  };
  runInNewContext(source, {
    document,
    window: win,
    location,
    localStorage,
    Event,
    Date: { now: () => now },
    setTimeout() {},
    clearTimeout() {},
  });
  function choose(value: string): void {
    form.dispatchEvent(
      Object.assign(new Event('submit', { cancelable: true }), {
        submitter: { value },
      }),
    );
  }
  return {
    data,
    form,
    values,
    output,
    details,
    main,
    opener,
    recaptcha,
    root: rootEl,
    nodes,
    location,
    window: win,
    choose,
  };
}

test.each([
  ['sebastienkeroack.com', ['verification', 'drafts', 'metrics']],
  ['dev.sebastienkeroack.com', ['verification', 'drafts', 'metrics']],
  ['localhost', ['verification', 'drafts', 'metrics']],
] as const)(
  'choices allow verification, drafts, and metrics across all hosts (%s)',
  (hostname, expected) => {
    const site = visit({ hostname });
    expect(site.form.hidden).toBe(false);
    expect(site.root.dataset.cookieChoices).toBe('');
    expect(site.nodes).toHaveLength(0);
    expect(site.data.size).toBe(0);
    site.choose('allow');
    const saved = site.data.get(key);
    expect(saved).toBeDefined();
    expect(JSON.parse(saved ?? '')).toEqual({
      allowed: [...expected],
      until: now + 180 * 86400000,
    });
    expect(site.nodes.map((node) => node.dataset['service'])).toEqual([
      'metrics',
    ]);
    expect(site.nodes[0]?.type).toBe('module');
    expect(site.nodes[0]?.fetchPriority).toBe('low');
    expect(site.nodes[0]?.src).toBe(
      'https://static.cloudflareinsights.com/beacon.min.js?token=ee291904195847cbb863fe92d6c2fbdb',
    );
  },
);

test('granular choices survive navigation, and withdrawal clears drafts and stops an active service', () => {
  const site = visit();
  const draftsOption = site.values.find((input) => input.value === 'drafts');
  if (!draftsOption) throw new Error('Missing drafts option');
  draftsOption.checked = true;
  site.choose('save');
  expect(site.root.dataset.cookieChoices).toBe('drafts');
  expect(site.nodes).toHaveLength(0);
  const next = visit({ data: site.data });
  expect(next.root.dataset.cookieChoices).toBe('drafts');
  next.choose('allow');
  next.data.set('undefined-store-subject', 'local draft');
  next.data.set('undefined-store-message', 'local text');
  site.choose('deny');
  next.window.dispatchEvent(Object.assign(new Event('storage'), { key }));
  expect(next.root.dataset.cookieChoices).toBe('');
  expect(next.data.size).toBe(1);
  expect(JSON.parse(next.data.get(key) ?? '')).toEqual({
    allowed: [],
    until: now + 180 * 86400000,
  });
  expect(next.nodes.at(-1)?.httpEquiv).toBe('Content-Security-Policy');
  expect(next.location.reload).toHaveBeenCalledTimes(1);
  expect(visit({ data: next.data, onPolicy: false }).form.hidden).toBe(true);
});

test('an expired or malformed choice (including non-string allowed entries) cannot start providers', () => {
  const old = new Map<string, string>([
    [key, JSON.stringify({ allowed: ['metrics', 'drafts'], until: now - 1 })],
    ['undefined-store-message', 'expired'],
  ]);
  const expired = visit({ data: old, onPolicy: false });
  expect(expired.form.hidden).toBe(false);
  expect(expired.data.size).toBe(0);
  expect(expired.nodes).toHaveLength(0);
  for (const saved of [
    'bad json',
    '{}',
    JSON.stringify({ allowed: ['verification metrics'], until: now + 3000 }),
    JSON.stringify({ allowed: ['metrics', 42], until: now + 3000 }),
    JSON.stringify({ allowed: [null], until: now + 3000 }),
    JSON.stringify({ allowed: ['metrics', {}], until: now + 3000 }),
  ]) {
    const site = visit({ data: new Map([[key, saved]]), onPolicy: false });
    expect(site.root.dataset.cookieChoices, saved).toBe('');
    expect(site.nodes, saved).toHaveLength(0);
  }
});

test('guards focus management when main is absent, focuses main when present, and restores opener focus', () => {
  const withoutMain = visit({ onPolicy: false, hasMain: false });
  expect(() => withoutMain.choose('deny')).not.toThrow();
  expect(withoutMain.form.hidden).toBe(true);

  const withMain = visit({ onPolicy: false, hasMain: true });
  withMain.choose('deny');
  expect(withMain.form.hidden).toBe(true);
  expect(withMain.main?.tabIndex).toBe(-1);
  expect(withMain.main?.focus).toHaveBeenCalledWith({ preventScroll: true });

  const withOpener = visit({
    onPolicy: false,
    hasMain: true,
    hasOpener: true,
  });
  withOpener.choose('deny');
  withOpener.opener?.dispatchEvent(new Event('click', { cancelable: true }));
  expect(withOpener.form.hidden).toBe(false);
  expect(withOpener.details.open).toBe(true);
  expect(withOpener.values[0]?.focus).toHaveBeenCalledTimes(1);
  withOpener.choose('deny');
  expect(withOpener.opener?.focus).toHaveBeenCalledWith({
    preventScroll: false,
  });

  const hiddenOpener = visit({
    onPolicy: false,
    hasOpener: true,
    openerHidden: true,
  });
  hiddenOpener.opener?.dispatchEvent(new Event('click', { cancelable: true }));
  hiddenOpener.choose('allow');
  expect(hiddenOpener.recaptcha.tabIndex).toBe(-1);
  expect(hiddenOpener.recaptcha.focus).toHaveBeenCalledWith({
    preventScroll: false,
  });

  const noInputs = visit({
    optionValues: [],
    onPolicy: false,
    hasOpener: true,
  });
  expect(() =>
    noInputs.opener?.dispatchEvent(new Event('click', { cancelable: true })),
  ).not.toThrow();
});

test('refreshes choices on persisted pageshow and clears drafts on storage clear', () => {
  const site = visit({ onPolicy: false });
  site.data.set(
    key,
    JSON.stringify({ allowed: ['drafts'], until: now + 3000 }),
  );
  site.window.dispatchEvent(
    Object.assign(new Event('pageshow'), { persisted: false }),
  );
  expect(site.root.dataset.cookieChoices).toBe('');

  site.window.dispatchEvent(
    Object.assign(new Event('pageshow'), { persisted: true }),
  );
  expect(site.root.dataset.cookieChoices).toBe('drafts');

  site.data.set('undefined-store-subject', 'draft');
  site.data.delete(key);
  site.window.dispatchEvent(Object.assign(new Event('storage'), { key: null }));
  expect(site.root.dataset.cookieChoices).toBe('');
  expect(site.data.has('undefined-store-subject')).toBe(false);
});

test('a blocked write applies a choice only to the current page', () => {
  const site = visit({ writable: false });
  site.choose('allow');
  expect(site.output.textContent).toBe('This page only');
  expect(site.root.dataset.cookieChoices).toContain('metrics');
  expect(site.data.size).toBe(0);
  expect(visit({ data: site.data }).nodes).toHaveLength(0);
});

test('a single optional service needs only the two first-visit actions', () => {
  const site = visit({ optionValues: ['metrics'], onPolicy: false });
  expect(site.form.hidden).toBe(false);
  expect(site.details.hidden).toBe(true);
});

function extractNotice(html: string) {
  let inForm = false;
  let inDisclosure = false;
  let inSummary = false;
  let inLink = false;
  let hasDataMetrics = false;
  let hasHiddenChild = false;
  let disclosure = '';
  let summary = '';
  const links: Array<{ href: string | null; text: string }> = [];
  const options: Array<string | null> = [];

  new HTMLRewriter()
    .on('#cookie-choices', {
      element(element) {
        inForm = true;
        element.onEndTag(() => {
          inForm = false;
        });
      },
    })
    .on('#cookie-choices [data-metrics]', {
      element() {
        hasDataMetrics = true;
      },
    })
    .on('#cookie-choices [hidden]', {
      element() {
        hasHiddenChild = true;
      },
    })
    .on('#cookie-choices > p', {
      element(element) {
        inDisclosure = true;
        element.onEndTag(() => {
          inDisclosure = false;
        });
      },
      text(chunk) {
        if (inDisclosure) disclosure += chunk.text;
      },
    })
    .on('#cookie-choices > p a', {
      element(element) {
        const link = { href: element.getAttribute('href'), text: '' };
        links.push(link);
        inLink = true;
        element.onEndTag(() => {
          inLink = false;
        });
      },
      text(chunk) {
        const current = links.at(-1);
        if (inLink && current) current.text += chunk.text;
      },
    })
    .on('#cookie-choices summary', {
      element(element) {
        inSummary = true;
        element.onEndTag(() => {
          inSummary = false;
        });
      },
      text(chunk) {
        if (inSummary) summary += chunk.text;
      },
    })
    .on('#cookie-choices input[type="checkbox"]', {
      element(element) {
        if (inForm) options.push(element.getAttribute('value'));
      },
    })
    .transform(html);

  return {
    disclosure: disclosure.trim(),
    hasDataMetrics,
    hasHiddenChild,
    links: links.map(({ href, text }) => ({ href, text: text.trim() })),
    summary: summary.trim(),
    options,
  };
}

test('built EN and FR banners disclose active optional services cleanly without data-contact-only', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'notice-'));
  try {
    const outDir = join(work, 'site');
    await bundle(join(root, 'core/public_html'), outDir);

    const cases = [
      {
        lang: 'en',
        expectedDisclosure:
          'Choose whether to allow optional cookies and browser storage for contact spam checks and local drafts, plus Cloudflare analytics. Cookie choices',
        expectedLink: { href: '/en/cookies/', text: 'Cookie choices' },
        expectedSummary: 'Customize',
        expectedOptions: ['verification', 'drafts', 'metrics'],
      },
      {
        lang: 'fr',
        expectedDisclosure:
          'Choisissez d’autoriser ou non les témoins et le stockage local pour l’antipourriel et les brouillons du formulaire, ainsi que la mesure d’audience Cloudflare. Choix des témoins',
        expectedLink: { href: '/fr/cookies/', text: 'Choix des témoins' },
        expectedSummary: 'Personnaliser',
        expectedOptions: ['verification', 'drafts', 'metrics'],
      },
    ] as const;

    for (const item of cases) {
      const sourceHtml = await Bun.file(
        join(root, 'core/public_html', item.lang, '_cookie-notice.html'),
      ).text();
      expect(sourceHtml, item.lang).not.toContain('data-contact-only');

      const html = await Bun.file(
        join(outDir, 'public_html', item.lang, 'about.html'),
      ).text();
      expect(html, item.lang).not.toContain('data-contact-only');
      const notice = extractNotice(html);
      expect(notice.disclosure).toBe(item.expectedDisclosure);
      expect(notice.hasDataMetrics).toBe(false);
      expect(notice.hasHiddenChild).toBe(false);
      expect(notice.links).toEqual([item.expectedLink]);
      expect(notice.summary).toBe(item.expectedSummary);
      expect(notice.options).toEqual([...item.expectedOptions]);
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('cookie banner styles keep disclosure visible when collapsed and hide it on the policy page', async () => {
  const [css, globalCss] = await Promise.all([
    Bun.file(
      resolve(
        import.meta.dir,
        '../../public_html/assets/styles/components/cookie-choices.css',
      ),
    ).text(),
    Bun.file(
      resolve(
        import.meta.dir,
        '../../public_html/assets/styles/settings/global.css',
      ),
    ).text(),
  ]);
  expect(css).not.toMatch(/details:not\(\[hidden\],\s*\[open\]\)/);
  expect(css).not.toContain('.cookie-purposes');
  expect(css).toMatch(
    /#cookie-settings #cookie-choices\s*\{[\s\S]*?>\s*p\s*\{[\s\S]*?display:\s*none;/,
  );
  expect(css).toContain('min-height: 44px;');
  expect(css).toContain('prefers-reduced-motion: no-preference');
  expect(css).toContain('background: var(--glass-bg);');
  expect(css).toContain('backdrop-filter: var(--glass-filter);');
  expect(globalCss).toContain('prefers-reduced-transparency: reduce');
  expect(css).toContain('#header-nav-state:checked');
  expect(css).toMatch(
    /@media print\s*\{[\s\S]*?#cookie-choices[\s\S]*?display:\s*none;/,
  );
});

test('cookies policy pages match sibling titled layout and include all four privacy sections', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'policy-'));
  try {
    const outDir = join(work, 'site');
    await bundle(join(root, 'core/public_html'), outDir);
    const manifest = (await Bun.file(
      join(outDir, 'bun/public_html.manifest.json'),
    ).json()) as PolicyManifest;
    const cls = (name: string): string => manifest.css.classes[name] ?? '';

    for (const lang of ['en', 'fr']) {
      const sourceHtml = await Bun.file(
        join(root, 'core/public_html', lang, 'cookies/cookies.shtml'),
      ).text();
      expect(sourceHtml, lang).not.toContain('data-contact-only');

      const html = await Bun.file(
        join(outDir, 'public_html', lang, 'cookies/cookies.html'),
      ).text();
      const inspected: { mainClass: string | null } = { mainClass: null };
      let hasFavicon = false;
      let hasIntro = false;
      let hasNoscript = false;
      let hasPolicyCard = false;
      let sectionCount = 0;

      new HTMLRewriter()
        .on('main', {
          element(element) {
            inspected.mainClass = element.getAttribute('class');
          },
        })
        .on(`main.${cls('titled')} > div > .${cls('favicon')}`, {
          element() {
            hasFavicon = true;
          },
        })
        .on(`main .${cls('cookie-intro')}`, {
          element() {
            hasIntro = true;
          },
        })
        .on('main noscript', {
          element() {
            hasNoscript = true;
          },
        })
        .on(`main article.${cls('cookie-policy-card')}`, {
          element() {
            hasPolicyCard = true;
          },
        })
        .on(`article.${cls('cookie-policy-card')} > section`, {
          element() {
            sectionCount++;
          },
        })
        .transform(html);

      expect(inspected.mainClass, lang).toBe(
        `${cls('titled')} ${cls('cookie-policy')}`,
      );
      expect(hasFavicon, lang).toBe(true);
      expect(hasIntro, lang).toBe(true);
      expect(hasNoscript, lang).toBe(true);
      expect(hasPolicyCard, lang).toBe(true);
      expect(sectionCount, lang).toBe(4);
      expect(html, lang).not.toContain('data-contact-only');
      expect(html, lang).not.toContain('data-metrics');
      expect(html, lang).not.toContain('dev.sebastienkeroack.com');
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('policy page styles match sibling card width, hide redundant disclosure, and style accessible controls', async () => {
  const [choicesCss, policyCss] = await Promise.all([
    Bun.file(
      resolve(
        import.meta.dir,
        '../../public_html/assets/styles/components/cookie-choices.css',
      ),
    ).text(),
    Bun.file(
      resolve(
        import.meta.dir,
        '../../public_html/assets/styles/components/cookie-policy.css',
      ),
    ).text(),
  ]);

  expect(choicesCss).toMatch(
    /#cookie-settings #cookie-choices[\s\S]*?box-shadow:\s*0 0 15px 10px var\(--bg-color-02\)/,
  );
  expect(choicesCss).toMatch(
    /#cookie-settings #cookie-choices[\s\S]*?&:not\(\[hidden\]\)\s*\{[\s\S]*?display:\s*grid;/,
  );
  expect(choicesCss).toMatch(
    /#cookie-settings #cookie-choices[\s\S]*?summary\s*\{[\s\S]*?display:\s*none;/,
  );
  expect(choicesCss).toMatch(
    /#cookie-settings #cookie-choices[\s\S]*?appearance:\s*none;/,
  );
  expect(choicesCss).toMatch(
    /#cookie-settings #cookie-choices[\s\S]*?button\[value='save'\][\s\S]*?background-color:\s*var\(--primary-color\)/,
  );
  expect(choicesCss).toContain('forced-colors: active');
  expect(choicesCss).toMatch(
    /@media print\s*\{[\s\S]*?#cookie-settings #cookie-choices:not\(\[hidden\]\)[\s\S]*?display:\s*none;/,
  );

  expect(policyCss).toContain('min(95%, 750px)');
  expect(policyCss).toContain('0 0 15px 10px var(--bg-color-02)');
  expect(policyCss).toContain('.cookie-policy');
  expect(policyCss).not.toMatch(/^\s*main\s*>\s*article\b/m);
  expect(policyCss).toContain('code');
  expect(policyCss).toMatch(
    /@media print\s*\{[\s\S]*?\.cookie-policy-card\s*\{[\s\S]*?border:\s*0;[\s\S]*?box-shadow:\s*none;/,
  );
});
