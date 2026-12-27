import { expect, mock, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { bundle } from '../src/internal/bundle.mjs';

const root = resolve(import.meta.dir, '../../..');
const scratch = join(root, '.cache', 'cookie-choices-tests');
const {
  outputs: [bundleOutput],
} = await Bun.build({
  entrypoints: [
    resolve(
      import.meta.dir,
      '../../public_html/assets/scripts/footer/cookie-choices.mjs',
    ),
  ],
  format: 'iife',
});
const source = await bundleOutput.text();
const key = 'privacy-choices-v1';
const now = Date.UTC(2026, 11, 10);

function visit({
  data = new Map(),
  full = true,
  preview = true,
  writable = true,
  onPolicy = true,
} = {}) {
  const metrics = [{ hidden: true }, { hidden: true }];
  const values = [...(full ? ['verification', 'drafts'] : []), 'metrics'].map(
    (value) => ({ value }),
  );
  const output = {};
  const details = {};
  const form = Object.assign(new EventTarget(), {
    dataset: { saved: 'Saved', temporary: 'This page only' },
    append() {},
    querySelector: (selector) => ({ details, output })[selector],
    querySelectorAll: (selector) =>
      selector === '[data-metrics]' ? metrics : (
        values.filter(
          (input) => input.value !== 'metrics' || !metrics[0].hidden,
        )
      ),
  });
  const settings = onPolicy ? { append() {} } : null;
  const nodes = [];
  const rootEl = { dataset: {} };
  const document = Object.assign(new EventTarget(), {
    documentElement: rootEl,
    head: { append: (node) => nodes.push(node) },
    getElementById: (id) =>
      ({
        'cookie-choices': form,
        'cookie-settings': settings,
        'cookie-status': output,
      })[id],
    querySelectorAll: () => nodes.filter((node) => node.dataset.service),
    querySelector: (selector) =>
      selector.includes('metrics') ?
        nodes.find((node) => node.dataset.service === 'metrics')
      : null,
    createElement: () => ({ dataset: {} }),
  });
  const location = {
    hostname: preview ? 'dev.sebastienkeroack.com' : 'localhost',
    reload: mock(),
  };
  const window = new EventTarget();
  const localStorage = {
    getItem: (name) => data.get(name) ?? null,
    setItem(name, value) {
      if (!writable) throw new Error('Storage blocked');
      data.set(name, value);
    },
    removeItem: (name) => data.delete(name),
  };
  runInNewContext(source, {
    document,
    window,
    location,
    localStorage,
    Event,
    Date: { now: () => now },
    setTimeout() {},
    clearTimeout() {},
  });
  function choose(value) {
    form.dispatchEvent(
      Object.assign(new Event('submit', { cancelable: true }), {
        submitter: { value },
      }),
    );
  }
  return {
    data,
    form,
    metrics,
    values,
    output,
    details,
    root: rootEl,
    nodes,
    location,
    window,
    choose,
  };
}

test.each([
  [true, true, ['verification', 'drafts', 'metrics']],
  [true, false, ['verification', 'drafts']],
  [false, true, ['metrics']],
  [false, false, []],
])(
  'choices reflect the contact profile (%s) and preview hostname (%s)',
  (full, preview, expected) => {
    const site = visit({ full, preview });
    expect(site.form.hidden).toBe(!expected.length);
    expect(site.root.dataset.cookieChoices).toBe('');
    expect(site.nodes).toHaveLength(0);
    expect(site.data.size).toBe(0);
    if (!expected.length) return;
    site.choose('allow');
    expect(JSON.parse(site.data.get(key))).toEqual({
      allowed: expected,
      until: now + 180 * 86400000,
    });
    expect(site.nodes.map((node) => node.dataset.service)).toEqual(
      preview ? ['metrics'] : [],
    );
  },
);

test('granular choices survive navigation, and withdrawal clears drafts and stops an active service', () => {
  const site = visit();
  site.values.find((input) => input.value === 'drafts').checked = true;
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
  expect(JSON.parse(next.data.get(key))).toEqual({
    allowed: [],
    until: now + 180 * 86400000,
  });
  expect(next.nodes.at(-1).httpEquiv).toBe('Content-Security-Policy');
  expect(next.location.reload).toHaveBeenCalledTimes(1);
  expect(visit({ data: next.data, onPolicy: false }).form.hidden).toBe(true);
});

test('an expired or malformed choice cannot start providers', () => {
  const old = new Map([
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
  ]) {
    const site = visit({ data: new Map([[key, saved]]) });
    expect(site.root.dataset.cookieChoices).toBe('');
    expect(site.nodes).toHaveLength(0);
  }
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
  const site = visit({ full: false, onPolicy: false });
  expect(site.form.hidden).toBe(false);
  expect(site.details.hidden).toBe(true);
  expect(site.metrics.every((element) => !element.hidden)).toBe(true);
});

function extractNotice(html, { preview }) {
  let inForm = false;
  let inDisclosure = false;
  let inSummary = false;
  let inLink = false;
  let hiddenDepth = 0;
  let disclosure = '';
  let summary = '';
  const links = [];
  const options = [];

  new globalThis.HTMLRewriter()
    .on('#cookie-choices', {
      element(element) {
        inForm = true;
        element.onEndTag(() => {
          inForm = false;
        });
      },
    })
    .on('#cookie-choices [data-metrics]', {
      element(element) {
        if (!preview) {
          hiddenDepth++;
          element.onEndTag(() => {
            hiddenDepth--;
          });
        }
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
        if (inDisclosure && hiddenDepth === 0) disclosure += chunk.text;
      },
    })
    .on('#cookie-choices > p a', {
      element(element) {
        if (hiddenDepth > 0) return;
        const link = { href: element.getAttribute('href'), text: '' };
        links.push(link);
        inLink = true;
        element.onEndTag(() => {
          inLink = false;
        });
      },
      text(chunk) {
        if (inLink && hiddenDepth === 0) links.at(-1).text += chunk.text;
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
        if (inSummary && hiddenDepth === 0) summary += chunk.text;
      },
    })
    .on('#cookie-choices input[type="checkbox"]', {
      element(element) {
        if (inForm && hiddenDepth === 0)
          options.push(element.getAttribute('value'));
      },
    })
    .transform(html);

  return {
    disclosure: disclosure.trim(),
    links: links.map(({ href, text }) => ({ href, text: text.trim() })),
    summary: summary.trim(),
    options,
  };
}

test('built EN and FR banners disclose active optional services cleanly across full and static profiles', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'notice-'));
  try {
    const fullDir = join(work, 'full');
    const staticDir = join(work, 'static');
    await Promise.all([
      bundle(join(root, 'core/public_html'), fullDir, { profile: 'full' }),
      bundle(join(root, 'core/public_html'), staticDir, { profile: 'static' }),
    ]);

    const cases = [
      {
        dir: fullDir,
        lang: 'en',
        preview: false,
        expectedDisclosure:
          'Choose whether to allow optional cookies and browser storage for contact spam checks and local drafts. Cookie choices',
        expectedLink: { href: '/en/cookies/', text: 'Cookie choices' },
        expectedSummary: 'Customize',
        expectedOptions: ['verification', 'drafts'],
      },
      {
        dir: fullDir,
        lang: 'en',
        preview: true,
        expectedDisclosure:
          'Choose whether to allow optional cookies and browser storage for contact spam checks and local drafts, plus Cloudflare analytics. Cookie choices',
        expectedLink: { href: '/en/cookies/', text: 'Cookie choices' },
        expectedSummary: 'Customize',
        expectedOptions: ['verification', 'drafts', 'metrics'],
      },
      {
        dir: staticDir,
        lang: 'en',
        preview: true,
        expectedDisclosure:
          'Choose whether to allow optional Cloudflare analytics. Cookie choices',
        expectedLink: { href: '/en/cookies/', text: 'Cookie choices' },
        expectedSummary: 'Customize',
        expectedOptions: ['metrics'],
      },
      {
        dir: fullDir,
        lang: 'fr',
        preview: false,
        expectedDisclosure:
          'Choisissez d’autoriser ou non les témoins et le stockage local pour l’antipourriel et les brouillons du formulaire. Choix des témoins',
        expectedLink: { href: '/fr/cookies/', text: 'Choix des témoins' },
        expectedSummary: 'Personnaliser',
        expectedOptions: ['verification', 'drafts'],
      },
      {
        dir: fullDir,
        lang: 'fr',
        preview: true,
        expectedDisclosure:
          'Choisissez d’autoriser ou non les témoins et le stockage local pour l’antipourriel et les brouillons du formulaire, ainsi que la mesure d’audience Cloudflare. Choix des témoins',
        expectedLink: { href: '/fr/cookies/', text: 'Choix des témoins' },
        expectedSummary: 'Personnaliser',
        expectedOptions: ['verification', 'drafts', 'metrics'],
      },
      {
        dir: staticDir,
        lang: 'fr',
        preview: true,
        expectedDisclosure:
          'Choisissez d’autoriser ou non la mesure d’audience Cloudflare. Choix des témoins',
        expectedLink: { href: '/fr/cookies/', text: 'Choix des témoins' },
        expectedSummary: 'Personnaliser',
        expectedOptions: ['metrics'],
      },
    ];

    for (const item of cases) {
      const html = await Bun.file(
        join(item.dir, 'public_html', item.lang, 'about.html'),
      ).text();
      const notice = extractNotice(html, { preview: item.preview });
      expect(notice.disclosure).toBe(item.expectedDisclosure);
      expect(notice.links).toEqual([item.expectedLink]);
      expect(notice.summary).toBe(item.expectedSummary);
      expect(notice.options).toEqual(item.expectedOptions);
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('cookie banner styles keep disclosure visible when collapsed and hide it on the policy page', async () => {
  const css = await Bun.file(
    resolve(
      import.meta.dir,
      '../../public_html/assets/styles/components/cookie-choices.css',
    ),
  ).text();
  expect(css).not.toMatch(/details:not\(\[hidden\],\s*\[open\]\)/);
  expect(css).not.toContain('.cookie-purposes');
  expect(css).toMatch(
    /#cookie-settings #cookie-choices\s*\{[\s\S]*?>\s*p\s*\{[\s\S]*?display:\s*none;/,
  );
  expect(css).toContain('min-height: 44px;');
  expect(css).toContain('prefers-reduced-motion: no-preference');
  expect(css).toContain('prefers-reduced-transparency: reduce');
  expect(css).toContain('#header-nav-state:checked');
  expect(css).toMatch(
    /@media print\s*\{[\s\S]*?#cookie-choices[\s\S]*?display:\s*none;/,
  );
});

test('cookies policy pages match sibling titled layout and strip contact-only sections in static builds', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'policy-'));
  try {
    const fullDir = join(work, 'full');
    const staticDir = join(work, 'static');
    await Promise.all([
      bundle(join(root, 'core/public_html'), fullDir, { profile: 'full' }),
      bundle(join(root, 'core/public_html'), staticDir, { profile: 'static' }),
    ]);

    for (const [profile, dir, expectedSections] of [
      ['full', fullDir, 4],
      ['static', staticDir, 3],
    ]) {
      for (const lang of ['en', 'fr']) {
        const html = await Bun.file(
          join(dir, 'public_html', lang, 'cookies/cookies.html'),
        ).text();
        let mainClass = null;
        let hasFavicon = false;
        let hasIntro = false;
        let hasNoscript = false;
        let hasPolicyCard = false;
        let sectionCount = 0;

        new globalThis.HTMLRewriter()
          .on('main', {
            element(element) {
              mainClass = element.getAttribute('class');
            },
          })
          .on('main.titled > div > .favicon', {
            element() {
              hasFavicon = true;
            },
          })
          .on('main .cookie-intro', {
            element() {
              hasIntro = true;
            },
          })
          .on('main noscript', {
            element() {
              hasNoscript = true;
            },
          })
          .on('main article.cookie-policy-card', {
            element() {
              hasPolicyCard = true;
            },
          })
          .on('article.cookie-policy-card > section', {
            element() {
              sectionCount++;
            },
          })
          .transform(html);

        expect(mainClass, `${profile} ${lang}`).toBe('titled cookie-policy');
        expect(hasFavicon, `${profile} ${lang}`).toBe(true);
        expect(hasIntro, `${profile} ${lang}`).toBe(true);
        expect(hasNoscript, `${profile} ${lang}`).toBe(true);
        expect(hasPolicyCard, `${profile} ${lang}`).toBe(true);
        expect(sectionCount, `${profile} ${lang}`).toBe(expectedSections);
      }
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
