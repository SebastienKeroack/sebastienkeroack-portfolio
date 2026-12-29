import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { brotliDecompressSync } from 'node:zlib';
import { bundle } from '../src/internal/bundle.ts';
import {
  createCssObfuscator,
  rewriteClassAttr,
  rewriteCss,
  rewriteJs,
  rewriteStyleAttr,
} from '../src/internal/obfuscate-css.ts';

interface ObfuscationManifest {
  pages: Record<string, { output: string; assets: string[] }>;
  assets: Record<string, string>;
  css: {
    classes: Record<string, string>;
    vars: Record<string, string>;
    keyframes: Record<string, string>;
  };
}

const root = resolve(import.meta.dir, '../../..');
const scratch = join(root, '.cache', 'css-obfuscation-tests');

function assertDefined<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

async function walkFiles(dir: string, prefix = ''): Promise<string[]> {
  const files: string[] = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort(
    (a, b) =>
      a.name < b.name ? -1
      : a.name > b.name ? 1
      : 0,
  )) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walkFiles(full, rel)));
    else files.push(rel);
  }
  return files;
}

function extractCssClasses(css: string): Set<string> {
  const cleaned = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""')
    .replace(/url\([^)]*\)/gi, 'url()');
  const classes = new Set<string>();
  const selectorRegex = /(?:^|[};])([^{};@]+)\{/g;
  for (const match of cleaned.matchAll(selectorRegex)) {
    const sel = match[1];
    if (!sel) continue;
    let inBracket = 0;
    for (let i = 0; i < sel.length; i++) {
      if (sel[i] === '[') inBracket++;
      else if (sel[i] === ']') inBracket = Math.max(0, inBracket - 1);
      else if (inBracket === 0 && sel[i] === '.') {
        const nameMatch = sel.slice(i + 1).match(/^([a-zA-Z_-][a-zA-Z0-9_-]*)/);
        if (nameMatch?.[1]) classes.add(nameMatch[1]);
      }
    }
  }
  return classes;
}

function extractHtmlInfo(html: string): {
  classes: Set<string>;
  stylesheets: string[];
  inlineScripts: string[];
} {
  const classes = new Set<string>();
  const stylesheets: string[] = [];
  const inlineScripts: string[] = [];
  let currentScript = '';

  new HTMLRewriter()
    .on('[class]', {
      element(el) {
        const classAttr = el.getAttribute('class') ?? '';
        for (const token of classAttr.trim().split(/\s+/).filter(Boolean))
          classes.add(token);
      },
    })
    .on('link[rel="stylesheet"]', {
      element(el) {
        const href = el.getAttribute('href');
        if (href) stylesheets.push(href);
      },
    })
    .on('script:not([src])', {
      element(el) {
        currentScript = '';
        el.onEndTag(() => {
          if (currentScript.trim()) inlineScripts.push(currentScript);
          currentScript = '';
        });
      },
      text(chunk) {
        currentScript += chunk.text;
      },
    })
    .transform(html);

  return { classes, stylesheets, inlineScripts };
}

describe('build-time CSS obfuscation', () => {
  test('obfuscates CSS classes, custom properties, and keyframes across built CSS, HTML, and JS while preserving contracts', async () => {
    await mkdir(scratch, { recursive: true });
    const work = await mkdtemp(join(scratch, 'site-'));
    try {
      await bundle(join(root, 'core/public_html'), work);
      const site = join(work, 'public_html');
      const compressed = join(work, 'compressed');
      const manifest = (await Bun.file(
        join(work, 'bun/public_html.manifest.json'),
      ).json()) as ObfuscationManifest;

      expect(manifest.css).toBeDefined();
      const { classes, vars, keyframes } = manifest.css;
      expect(Object.keys(classes).length).toBeGreaterThanOrEqual(35);
      expect(Object.keys(vars).length).toBeGreaterThanOrEqual(100);
      expect(Object.keys(keyframes).sort()).toEqual(['do-fade-in', 'do-spin']);

      // All generated identifiers are short, unique, valid CSS identifiers.
      const classValues = Object.values(classes);
      expect(new Set(classValues).size).toBe(classValues.length);
      for (const short of classValues)
        expect(short).toMatch(/^[a-zA-Z][a-zA-Z0-9]*$/);
      expect(classValues.every((name) => name.length <= 2)).toBe(true);
      expect(classValues.some((name) => name.length === 1)).toBe(true);

      const varValues = Object.values(vars);
      expect(new Set(varValues).size).toBe(varValues.length);
      for (const short of varValues)
        expect(short).toMatch(/^--[a-zA-Z][a-zA-Z0-9]*$/);

      const kfValues = Object.values(keyframes);
      expect(new Set(kfValues).size).toBe(kfValues.length);
      for (const short of kfValues)
        expect(short).toMatch(/^[a-zA-Z][a-zA-Z0-9]*$/);

      // Third-party hook g-recaptcha must NEVER be obfuscated.
      expect(classes['g-recaptcha']).toBeUndefined();

      // Load all built CSS files.
      const cssByUrl = new Map<string, string>();
      const cssClassesByUrl = new Map<string, Set<string>>();
      const allDeclaredVars = new Set<string>();
      const allReferencedVars = new Set<string>();
      for (const [srcPath, builtUrl] of Object.entries(manifest.assets)) {
        if (!srcPath.endsWith('.css')) continue;
        const text = await Bun.file(join(site, builtUrl)).text();
        cssByUrl.set(builtUrl, text);
        cssClassesByUrl.set(builtUrl, extractCssClasses(text));
        for (const match of text.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
          if (match[1]) allDeclaredVars.add(match[1]);
        }
        for (const match of text.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) {
          if (match[1]) allReferencedVars.add(match[1]);
        }
      }

      const allBuiltCss = [...cssByUrl.values()].join('\n');

      // Source readable class names, custom properties, and keyframes must be stripped from built CSS.
      for (const leakedClass of [
        'contact-card',
        'contact-actions',
        'contact-fields',
        'verification-choice',
        'field-error',
        'footer-meta',
        'footer-controls',
        'site-version',
        'hyperlink-selected',
        'project-container',
        'experience-container',
        'cookie-policy-card',
        'cookie-actions',
        'h-separator',
        'show-on-print',
        'fade-in-item',
        'fade-in',
        'visually-hidden',
        'social-symbols',
      ]) {
        expect(classes[leakedClass], `mapped ${leakedClass}`).toBeDefined();
        expect(allBuiltCss, `leaked .${leakedClass}`).not.toContain(
          `.${leakedClass}`,
        );
      }
      for (const leakedVar of [
        '--primary-color',
        '--bg-color-02',
        '--bg-color-03',
        '--font-color-01',
        '--accent-color',
        '--glass-bg',
        '--glass-filter',
        '--header-topbar-height',
        '--sprite-offset',
        '--submit-success-accent',
        '--contact-error',
        '--ease-elastic-3',
      ]) {
        expect(vars[leakedVar], `mapped ${leakedVar}`).toBeDefined();
        expect(allBuiltCss, `leaked ${leakedVar}`).not.toContain(leakedVar);
      }
      for (const kf of ['do-spin', 'do-fade-in']) {
        expect(allBuiltCss, `leaked keyframe ${kf}`).not.toContain(kf);
        expect(allBuiltCss, `missing @keyframes ${keyframes[kf]}`).toContain(
          `@keyframes ${keyframes[kf]}{`,
        );
      }

      // Every var(--x) referenced in built CSS must be declared in built CSS.
      for (const refVar of allReferencedVars)
        expect(allDeclaredVars.has(refVar), `undeclared ${refVar}`).toBe(true);

      // Third-party hook g-recaptcha remains literal in contact.css.
      const contactCssUrl = assertDefined(
        manifest.assets['/assets/styles/components/contact.css'],
        'contact.css',
      );
      const contactCss = cssByUrl.get(contactCssUrl);
      expect(contactCss).toContain('.g-recaptcha');

      // Preserved IDs, data attributes, media queries, and asset URLs remain intact.
      const mainCssUrl = assertDefined(
        manifest.assets['/assets/styles/main.css'],
        'main.css',
      );
      const mainCss = cssByUrl.get(mainCssUrl);
      expect(mainCss).toContain('#header-nav-state');
      expect(mainCss).toContain('#cookie-choices');
      expect(mainCss).toContain('#sun-and-moon');
      expect(mainCss).toContain('html[data-theme=dark]');
      expect(mainCss).toContain('forced-colors:active');
      expect(mainCss).toContain('prefers-reduced-transparency:reduce');
      const projectsCssUrl = assertDefined(
        manifest.assets['/assets/styles/components/projects.css'],
        'projects.css',
      );
      const projectsCss = cssByUrl.get(projectsCssUrl);
      expect(projectsCss).toMatch(
        /url\(\/assets\/images\/icons\/[0-9a-f]{8}\.svg\)/,
      );

      // Build reverse set of classes defined in built CSS and JS.
      const allBuiltCssClasses = new Set(
        [...cssClassesByUrl.values()].flatMap((set) => [...set]),
      );
      const tryFadeInCls = assertDefined(
        classes['try-fade-in'],
        'try-fade-in class',
      );
      const fadeInItemCls = assertDefined(
        classes['fade-in-item'],
        'fade-in-item class',
      );
      const fadeInCls = assertDefined(classes['fade-in'], 'fade-in class');
      const hyperlinkSelectedCls = assertDefined(
        classes['hyperlink-selected'],
        'hyperlink-selected class',
      );
      const verificationChoiceCls = assertDefined(
        classes['verification-choice'],
        'verification-choice class',
      );
      const fieldErrorTextCls = assertDefined(
        classes['field-error-text'],
        'field-error-text class',
      );
      const jsHookMangled = new Set([tryFadeInCls, fieldErrorTextCls]);
      const allMangledClasses = new Set(Object.values(classes));

      // Verify every built HTML page and contact-form-submit.php.
      for (const { output } of Object.values(manifest.pages)) {
        const html = await Bun.file(join(site, output)).text();
        const info = extractHtmlInfo(html);
        const pageCssClasses = new Set(
          info.stylesheets.flatMap((href) => [
            ...(cssClassesByUrl.get(href) ?? []),
          ]),
        );

        for (const cls of info.classes) {
          if (allMangledClasses.has(cls) && !jsHookMangled.has(cls)) {
            expect(
              pageCssClasses.has(cls),
              `${output}: mangled class "${cls}" missing from linked CSS`,
            ).toBe(true);
          }
        }

        if (output.endsWith('/contact/contact.html')) {
          expect(info.classes.has('g-recaptcha'), output).toBe(true);
          expect(html, output).not.toContain('contact-card');
          expect(html, output).not.toContain('verification-choice');
          expect(html, output).not.toContain('field-error-text');
          expect(html, output).toContain('href="#social-links"');
          expect(html, output).toContain('id="contact-form"');
          expect(html, output).toContain('data-field-announcer');
        }
        if (output === '/contact-form-submit.php') {
          expect(html).toContain('<?php');
          expect(html).toContain('<?= $html ?>');
          expect(html).toContain(mainCssUrl);
          expect(html).toContain(
            assertDefined(
              manifest.assets[
                '/assets/styles/components/contact-form-submit.css'
              ],
              'contact-form-submit.css',
            ),
          );
        }
      }

      // Built JS bundles use mangled classes and keep g-recaptcha intact.
      const footerJsUrl = assertDefined(
        manifest.assets['/assets/scripts/footer/entrypoints.ts'],
        'entrypoints.ts asset',
      );
      const footerJs = await Bun.file(join(site, footerJsUrl)).text();
      expect(footerJs).not.toContain('try-fade-in');
      expect(footerJs).not.toContain('fade-in-item');
      expect(footerJs).not.toContain('"fade-in"');
      expect(footerJs).toContain(`".${tryFadeInCls}"`);
      expect(footerJs).toContain(`"${fadeInItemCls}"`);
      expect(footerJs).toContain(`"${fadeInCls}"`);
      expect(footerJs).toContain('".g-recaptcha"');
      expect(allBuiltCssClasses.has(fadeInItemCls)).toBe(true);
      expect(allBuiltCssClasses.has(fadeInCls)).toBe(true);

      const contactJsUrl = assertDefined(
        manifest.assets['/assets/scripts/forms/contact.ts'],
        'contact.ts asset',
      );
      const contactJs = await Bun.file(join(site, contactJsUrl)).text();
      expect(contactJs).not.toContain('verification-choice');
      expect(contactJs).not.toContain('field-error-text');
      expect(contactJs).toContain(`".${verificationChoiceCls}"`);
      expect(contactJs).toContain(`".${fieldErrorTextCls}"`);
      expect(contactJs).toContain('".g-recaptcha"');

      // Runtime execution proof: inline selected-link script adds the mangled hyperlink-selected class.
      const aboutHtml = await Bun.file(join(site, 'en/about.html')).text();
      const aboutInfo = extractHtmlInfo(aboutHtml);
      const navScript = assertDefined(
        aboutInfo.inlineScripts.find((s) => s.includes('header-nav-')),
        'inline nav script',
      );
      expect(navScript).not.toContain('hyperlink-selected');
      const added: string[] = [];
      runInNewContext(navScript, {
        URL,
        document: {
          querySelector: (sel: string) =>
            sel === 'link[rel="canonical"]' ?
              { href: 'https://sebastienkeroack.com/en/about' }
            : null,
          getElementById: (id: string) =>
            id === 'header-nav-about' ?
              { classList: { add: (cls: string) => added.push(cls) } }
            : null,
        },
      });
      expect(added).toEqual([hyperlinkSelectedCls]);
      expect(allBuiltCssClasses.has(hyperlinkSelectedCls)).toBe(true);

      // Runtime execution proof: built obfuscated entrypoints.ts transitions try-fade-in -> fade-in-item -> fade-in.
      const h3Class = assertDefined(
        aboutHtml.match(/<h3\b[^>]*class="([^"]+)"/)?.[1],
        'about h3 class',
      );
      expect(h3Class).toBe(tryFadeInCls);
      const headingClasses = new Set<string>([h3Class]);
      const headingEl = {
        classList: {
          replace(from: string, to: string): boolean {
            if (!headingClasses.has(from)) return false;
            headingClasses.delete(from);
            headingClasses.add(to);
            return true;
          },
        },
      };
      let intersectionCallback:
        ((entries: Array<{ isIntersecting: boolean }>) => void) | undefined;
      let observedTarget: unknown = null;
      let disconnected = false;
      const stubForm = Object.assign(new EventTarget(), {
        dataset: { saved: '', temporary: '' },
        append() {},
        querySelector: (sel: string) => (sel === 'details' ? {} : null),
        querySelectorAll: () => [],
      });
      const stubDoc = Object.assign(new EventTarget(), {
        documentElement: { lang: 'en', dataset: { theme: 'light' } },
        getElementById: (id: string) => {
          if (id === 'sun-and-moon') {
            return Object.assign(new EventTarget(), { setAttribute() {} });
          }
          if (id === 'cookie-choices') return stubForm;
          if (id === 'cookie-status') return {};
          return null;
        },
        querySelector: (sel: string) => {
          if (sel === `.${tryFadeInCls}`) return headingEl;
          if (sel === 'select[name="userlang"]')
            return Object.assign(new EventTarget(), { value: 'en' });
          return null;
        },
        querySelectorAll: () => [],
        head: { append() {} },
        createElement: () => ({ dataset: {} }),
      });
      const stubWindow = Object.assign(new EventTarget(), {
        IntersectionObserver: class {
          constructor(
            cb: (entries: Array<{ isIntersecting: boolean }>) => void,
          ) {
            intersectionCallback = cb;
          }
          observe(target: unknown) {
            observedTarget = target;
          }
          disconnect() {
            disconnected = true;
          }
        },
      });
      runInNewContext(footerJs, {
        document: stubDoc,
        window: stubWindow,
        IntersectionObserver: stubWindow.IntersectionObserver,
        matchMedia: () => ({ matches: false, addEventListener() {} }),
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        Event,
        Date,
        setTimeout() {},
        clearTimeout() {},
      });
      expect(observedTarget).toBe(headingEl);
      expect([...headingClasses]).toEqual([fadeInItemCls]);
      intersectionCallback?.([{ isIntersecting: true }]);
      expect([...headingClasses]).toEqual([fadeInCls]);
      expect(disconnected).toBe(true);

      // Runtime execution proof: built obfuscated contact.ts uses mangled verification-choice & field-error-text and preserved g-recaptcha.
      const contactHtml = await Bun.file(
        join(site, 'en/contact/contact.html'),
      ).text();
      expect(contactHtml).toContain(`class="${verificationChoiceCls}"`);
      expect(contactHtml).toContain(`class="${fieldErrorTextCls}"`);
      expect(contactHtml).toContain('class="g-recaptcha"');
      const verificationNotice = { hidden: false };
      const captchaEl = {};
      const announcerEl = { textContent: '' };
      const emailField = Object.assign(new EventTarget(), {
        name: 'email',
        value: '',
        dataset: { error: 'contact-email-error' },
        labels: [{ textContent: 'E-mail *' }],
        matches: (sel: string) =>
          sel === 'input, textarea' || sel === ':user-invalid',
        getAttribute: () => null,
        setAttribute() {},
        removeAttribute() {},
        hasAttribute: () => false,
      });
      const subjectField = Object.assign(new EventTarget(), {
        name: 'subject',
        value: '',
        dataset: {},
        matches: () => false,
        getAttribute: () => null,
        setAttribute() {},
        removeAttribute() {},
        hasAttribute: () => false,
      });
      const messageField = Object.assign(new EventTarget(), {
        name: 'message',
        value: '',
        dataset: {},
        matches: () => false,
        getAttribute: () => null,
        setAttribute() {},
        removeAttribute() {},
        hasAttribute: () => false,
      });
      const contactFields = new Map<string, unknown>([
        ['email', emailField],
        ['subject', subjectField],
        ['message', messageField],
      ]);
      const formElements = new Map<string, unknown>([
        [
          'iframe',
          Object.assign(new EventTarget(), { before() {}, hidden: true }),
        ],
        ['button[type="submit"]', { disabled: true, style: {}, dataset: {} }],
        ['.g-recaptcha', captchaEl],
        ['[data-field-announcer]', announcerEl],
        [`.${verificationChoiceCls}`, verificationNotice],
      ]);
      const contactFormEl = Object.assign(new EventTarget(), {
        dataset: { submittedLabel: 'Submitted!', errorLabel: 'Try again.' },
        elements: { namedItem: (name: string) => contactFields.get(name) },
        querySelector: (sel: string) => formElements.get(sel) ?? null,
        querySelectorAll: () => [...contactFields.values()],
      });
      const contactPageRoot = {
        lang: 'en',
        dir: 'ltr',
        dataset: { theme: 'light', cookieChoices: '' },
      };
      const contactDoc = Object.assign(new EventTarget(), {
        documentElement: contactPageRoot,
        getElementById: (id: string) => {
          if (id === 'contact-form') return contactFormEl;
          if (id === 'contact-email-error')
            return {
              textContent: '! Enter a valid email.',
              querySelector: (sel: string) =>
                sel === `.${fieldErrorTextCls}` ?
                  { textContent: 'Enter a valid email.' }
                : null,
            };
          return null;
        },
        createElement: () => ({ setAttribute() {}, dataset: {} }),
        head: { append() {} },
      });
      const queuedTimers: Array<() => void> = [];
      runInNewContext(contactJs, {
        document: contactDoc,
        MutationObserver: class {
          observe() {}
        },
        fetch: () => Promise.resolve({ ok: false }),
        getComputedStyle: () => ({ width: '80px' }),
        setTimeout: (fn: () => void) => {
          queuedTimers.push(fn);
          return queuedTimers.length;
        },
        clearTimeout() {},
        URLSearchParams,
      });
      expect(verificationNotice.hidden).toBe(false);
      contactPageRoot.dataset.cookieChoices = 'verification';
      contactDoc.dispatchEvent(new Event('cookiechoices'));
      expect(verificationNotice.hidden).toBe(true);
      const blurEvent = new Event('blur');
      Object.defineProperty(blurEvent, 'target', { value: emailField });
      contactFormEl.dispatchEvent(blurEvent);
      expect(queuedTimers.length).toBeGreaterThan(0);
      queuedTimers.at(-1)?.();
      expect(announcerEl.textContent).toBe('E-mail: Enter a valid email.');

      // Obfuscated main.css strictly shrinks in bytes compared to plain Bun.build output.
      const {
        outputs: [plainMainCss],
      } = await Bun.build({
        entrypoints: [join(root, 'core/public_html/assets/styles/main.css')],
        root: join(root, 'core/public_html'),
        target: 'browser',
        minify: true,
      });
      const plainArtifact = assertDefined(plainMainCss, 'plain main.css');
      const plainBytes = Buffer.from(await plainArtifact.arrayBuffer());
      const rawMainCss = await Bun.file(join(site, mainCssUrl)).bytes();
      const brMainCss = await Bun.file(
        join(compressed, 'br', mainCssUrl),
      ).bytes();
      const gzMainCss = await Bun.file(
        join(compressed, 'gz', mainCssUrl),
      ).bytes();
      expect(rawMainCss.byteLength).toBeLessThan(plainBytes.byteLength);
      expect(gzMainCss.byteLength).toBeLessThan(
        Bun.gzipSync(plainBytes, { level: 9 }).byteLength,
      );
      expect(new Uint8Array(brotliDecompressSync(brMainCss))).toEqual(
        rawMainCss,
      );
      expect(Bun.gunzipSync(gzMainCss)).toEqual(rawMainCss);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  test('produces byte-for-byte identical outputs across repeated builds', async () => {
    await mkdir(scratch, { recursive: true });
    const work = await mkdtemp(join(scratch, 'repro-'));
    const outA = join(work, 'a');
    const outB = join(work, 'b');
    try {
      await bundle(join(root, 'core/public_html'), outA);
      await bundle(join(root, 'core/public_html'), outB);

      const manifestA = (await Bun.file(
        join(outA, 'bun/public_html.manifest.json'),
      ).json()) as ObfuscationManifest;
      expect(Object.keys(manifestA.css.classes).length).toBeGreaterThan(0);

      const filesA = await walkFiles(outA);
      const filesB = await walkFiles(outB);
      expect(filesB).toEqual(filesA);
      for (const rel of filesA) {
        const bytesA = await Bun.file(join(outA, rel)).bytes();
        const bytesB = await Bun.file(join(outB, rel)).bytes();
        expect(bytesB, rel).toEqual(bytesA);
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  test('assigns shortest identifiers by deterministic frequency order and respects CSS/JS/HTML syntax boundaries', async () => {
    await mkdir(scratch, { recursive: true });
    const work = await mkdtemp(join(scratch, 'edges-'));
    const src = join(work, 'public_html');
    const out = join(work, 'build');
    const site = join(out, 'public_html');
    try {
      await Bun.write(join(src, 'assets/sprite.svg'), '<svg/>');
      await Bun.write(
        join(src, 'assets/style.css'),
        [
          ':root { --theme-primary: #0050ff; --rare-token: 12px; }',
          '@keyframes slide-in { from { opacity: 0; } to { opacity: 1; } }',
          '.frequent-card { color: var(--theme-primary); padding: .5rem 1.25rem; background: url("./sprite.svg"); }',
          '.frequent-card::after { content: ".frequent-card --theme-primary slide-in"; }',
          '.frequent-card[data-kind="a.b"]:is(.alpha-state, .beta-state) { animation: 2s ease-in slide-in; }',
          '.rare-box { margin: var(--rare-token); animation: none; }',
          '.g-recaptcha { min-height: 78px; }',
        ].join('\n'),
      );
      await Bun.write(
        join(src, 'assets/app.ts'),
        [
          '// Comment mentioning .frequent-card and --theme-primary',
          'const note: string = ".frequent-card";',
          'const pattern: RegExp = /\\.frequent-card/g;',
          'const el = document.querySelector(".frequent-card:not(.alpha-state)");',
          'const hook = document.querySelector?.(".js-only-hook");',
          'const captcha = document.querySelector(".g-recaptcha");',
          'el?.classList.add("alpha-state", "beta-state");',
          'el?.classList.replace("js-only-hook", "rare-box");',
          'const list = document.getElementsByClassName("frequent-card beta-state");',
          'const prefix = `item-${pattern.source}`;',
          'getComputedStyle(el as Element).getPropertyValue("--theme-primary");',
          '(el as HTMLElement | null)?.style.setProperty("--rare-token", "16px");',
          'console.log(note, hook, captcha, list, prefix);',
        ].join('\n'),
      );
      await Bun.write(
        join(src, 'index.html'),
        [
          '<!DOCTYPE html>',
          '<link rel="stylesheet" href="/assets/style.css">',
          '<style>.inline-only { color: var(--theme-primary); }</style>',
          '<div class="frequent-card js-only-hook inline-only" style="--rare-token: 8px">',
          '  <span class="frequent-card alpha-state"></span>',
          '  <span class="frequent-card beta-state a"></span>',
          '  <div class="g-recaptcha"></div>',
          '</div>',
          '<script>document.querySelector(".frequent-card")?.classList.toggle("alpha-state");</script>',
          '<script type="module" src="/assets/app.ts"></script>',
        ].join('\n'),
      );

      await bundle(src, out);
      const manifest = (await Bun.file(
        join(out, 'bun/public_html.manifest.json'),
      ).json()) as ObfuscationManifest;
      const { classes, vars, keyframes } = manifest.css;

      // Most frequent class skips unstyled HTML-only class "a" to avoid collision, getting "b".
      // (--rare-token and --theme-primary both appear 4 times; tie breaks alphabetically: --rare-token -> --a, --theme-primary -> --b).
      expect(classes['frequent-card']).toBe('b');
      expect(classes['inline-only']).toBeDefined();
      expect(Object.values(classes)).not.toContain('a');
      expect(vars['--rare-token']).toBe('--a');
      expect(vars['--theme-primary']).toBe('--b');
      expect(keyframes['slide-in']).toBe('a');
      expect(classes['g-recaptcha']).toBeUndefined();

      const builtCss = await Bun.file(
        join(
          site,
          assertDefined(manifest.assets['/assets/style.css'], 'style'),
        ),
      ).text();
      const builtJs = await Bun.file(
        join(site, assertDefined(manifest.assets['/assets/app.ts'], 'app.ts')),
      ).text();
      const builtHtml = await Bun.file(join(site, 'index.html')).text();

      // CSS strings, URLs, decimals, attribute values, and animation:none stay intact.
      expect(builtCss).toContain('.b{color:var(--b);');
      expect(builtCss).toContain(
        'content:".frequent-card --theme-primary slide-in"',
      );
      expect(builtCss).toMatch(/url\(\/assets\/[0-9a-f]{8}\.svg\)/);
      expect(builtCss).toContain('.5rem 1.25rem');
      expect(builtCss).toContain('[data-kind=a\\.b]');
      expect(builtCss).toContain('animation:none');
      expect(builtCss).toContain('@keyframes a{');
      expect(builtCss).toContain('slide-in'); // Only inside content string!
      expect(builtCss.replace(/"[^"]*"/g, '')).not.toContain('slide-in');
      expect(builtCss.replace(/"[^"]*"/g, '')).not.toContain('frequent-card');
      expect(builtCss.replace(/"[^"]*"/g, '')).not.toContain('--theme-primary');
      expect(builtCss).toContain('.g-recaptcha{');

      // JS hooks are rewritten while non-hook strings & regexes remain intact.
      expect(builtJs).toContain('".frequent-card"'); // plain string variable `note`
      expect(builtJs).toContain('/\\.frequent-card/g'); // regex literal
      expect(builtJs).toContain(
        `querySelector(".${classes['frequent-card']}:not(.${classes['alpha-state']})")`,
      );
      expect(builtJs).toContain(
        `querySelector?.(".${classes['js-only-hook']}")`,
      );
      expect(builtJs).toContain('querySelector(".g-recaptcha")');
      expect(builtJs).toContain(
        `classList.add("${classes['alpha-state']}","${classes['beta-state']}")`,
      );
      expect(builtJs).toContain(
        `classList.replace("${classes['js-only-hook']}","${classes['rare-box']}")`,
      );
      expect(builtJs).toContain(
        `getElementsByClassName("${classes['frequent-card']} ${classes['beta-state']}")`,
      );
      expect(builtJs).toContain(
        `getPropertyValue("${vars['--theme-primary']}")`,
      );
      expect(builtJs).toContain(
        `setProperty("${vars['--rare-token']}","16px")`,
      );

      // HTML classes, inline <style>, inline style attributes, and inline scripts are rewritten.
      expect(builtHtml).toContain(
        `<style>.${classes['inline-only']} { color: var(${vars['--theme-primary']}); }</style>`,
      );
      expect(builtHtml).toContain(
        `class="${classes['frequent-card']} ${classes['js-only-hook']} ${classes['inline-only']}"`,
      );
      expect(builtHtml).toContain(`style="${vars['--rare-token']}: 8px"`);
      expect(builtHtml).toContain('class="g-recaptcha"');
      expect(builtHtml).toContain(
        `querySelector(".${classes['frequent-card']}")?.classList.toggle("${classes['alpha-state']}")`,
      );
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  test('handles empty maps, malformed CSS blocks, single-quoted JS strings, nested call args, and unclosed calls', () => {
    const emptyMap = createCssObfuscator().finalize();
    expect(emptyMap.hasAny).toBe(false);
    expect(rewriteCss('.card { color: red; }', emptyMap)).toBe(
      '.card { color: red; }',
    );
    expect(rewriteStyleAttr('--x: 1px;', emptyMap)).toBe('--x: 1px;');
    expect(rewriteClassAttr('card active', emptyMap)).toBe('card active');
    expect(rewriteJs('el.classList.add("card")', emptyMap)).toBe(
      'el.classList.add("card")',
    );

    // Class-only map skips style-attribute rewriting and preserves unmatched class attrs.
    const classOnly = createCssObfuscator();
    classOnly.collectCss('.z-item {} .a-item {}');
    const classOnlyMap = classOnly.finalize();
    expect(classOnlyMap.classes.get('a-item')).toBe('a');
    expect(classOnlyMap.classes.get('z-item')).toBe('b');
    expect(rewriteStyleAttr('color: red;', classOnlyMap)).toBe('color: red;');
    expect(rewriteClassAttr('unmapped-only', classOnlyMap)).toBe(
      'unmapped-only',
    );

    // Edge cases across CSS and JS tokenizers: unclosed CSS block, @page/@font-face/webkit keyframes,
    // leading regex, division after number, single-quoted JS strings with escapes & invalid escape fallback,
    // nested brackets/braces in call arguments, and unclosed call at EOF.
    const obf = createCssObfuscator();
    const cssEdge = [
      '@page { margin: var(--page-gap); }',
      '@font-face { font-family: "Test"; }',
      '@-webkit-keyframes pulse { from { opacity: 0; } to { opacity: 1; } }',
      '.card { animation: pulse 1s !important; color: var(--page-gap); }',
      '.broken { color: var(--page-gap);',
    ].join('\n');
    const jsEdge = [
      '/^start/.test("x");',
      'const ratio = 10 / 2;',
      `el.querySelector('.card[data-x="a\\'b"]');`,
      `el.classList.add('\\q');`,
      `el.classList.toggle('active', check([1, { k: (2) }]));`,
      `el.classList.add('active'`,
    ].join('\n');
    obf.collectCss(cssEdge);
    obf.collectStyleAttr('--page-gap: 4px; animation-name: pulse;');
    obf.collectJs(jsEdge);
    const map = obf.finalize();

    const rewrittenCss = rewriteCss(cssEdge, map);
    expect(rewrittenCss).toContain(`.${map.classes.get('card')}`);
    expect(rewrittenCss).toContain(`.${map.classes.get('broken')}`);
    expect(rewrittenCss).toContain(`var(${map.vars.get('--page-gap')})`);
    expect(rewrittenCss).toContain(
      `@-webkit-keyframes ${map.keyframes.get('pulse')}`,
    );
    expect(rewrittenCss).toContain('!important');

    const rewrittenStyle = rewriteStyleAttr(
      '--page-gap: 4px; animation-name: pulse;',
      map,
    );
    expect(rewrittenStyle).toBe(
      `${map.vars.get('--page-gap')}: 4px; animation-name: ${map.keyframes.get('pulse')};`,
    );

    const rewrittenJs = rewriteJs(jsEdge, map);
    expect(rewrittenJs).toContain(
      `el.querySelector(".${map.classes.get('card')}[data-x=\\"a'b\\"]")`,
    );
    expect(rewrittenJs).toContain(
      `el.classList.toggle("${map.classes.get('active')}", check([1, { k: (2) }]))`,
    );
    expect(rewrittenJs).toContain(`el.classList.add('active'`);
    expect(rewrittenJs).toContain('const ratio = 10 / 2;');
  });
});
