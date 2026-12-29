import { describe, expect, test } from 'bun:test';
import type { Dirent } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { bundle } from '../src/internal/bundle.ts';
import { buildVersion, parseRelease } from '../src/internal/version.ts';

type HeadingTag = 'h1' | 'h2';
type PageSpec = readonly [
  name: string,
  lang: string,
  heading: readonly [HeadingTag, string] | null,
];

interface SiteManifest {
  version: string;
  assets: Record<string, string>;
  css: {
    classes: Record<string, string>;
  };
}

interface ImageFileLike {
  image: () => { metadata: () => Promise<{ width: number }> };
}

const root = resolve(import.meta.dir, '../../..');
const scratch = join(root, '.cache', 'site-output-tests');
const siteOrigin = 'https://sebastienkeroack.com';

const localizedPages: ReadonlyArray<
  readonly [string, HeadingTag, string, string]
> = [
  ['about.html', 'h2', 'SOFTWARE DEVELOPER', 'DÉVELOPPEUR LOGICIEL'],
  [
    '404.html',
    'h1',
    'Sorry, the page you are looking for could not be found!',
    'Désolé, la page que vous recherchez est introuvable!',
  ],
  [
    'experience/experience.html',
    'h1',
    'Professional experience',
    'Expérience professionnelle',
  ],
  ['projects/projects.html', 'h1', 'Personal projects', 'Projets personnels'],
  ['contact/contact.html', 'h1', 'Contact', 'Contact'],
  [
    'cookies/cookies.html',
    'h1',
    'Cookies and privacy choices',
    'Témoins et choix de confidentialité',
  ],
];

const pages: readonly PageSpec[] = [
  ['index.html', 'en', null],
  ['404.html', 'en', null],
  ...(['en', 'fr'] as const).flatMap((lang, index) =>
    localizedPages.map(([name, tag, enHeading, frHeading]): PageSpec => [
      `${lang}/${name}`,
      lang,
      [tag, index === 0 ? enHeading : frHeading],
    ]),
  ),
];

function assertDefined<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function srcsetUrls(value: string): string[] {
  const urls: string[] = [];
  let remaining = value;
  while (remaining) {
    const match = remaining.match(/[^,\t\n\f\r ][^\t\n\f\r ]*/);
    if (!match?.[0] || match.index === undefined) break;
    const url = match[0];
    urls.push(url.replace(/,+$/, ''));
    remaining = remaining.slice(match.index + url.length);
    if (!url.endsWith(',')) {
      const comma = remaining.indexOf(',');
      remaining = comma === -1 ? '' : remaining.slice(comma + 1);
    }
  }
  return urls;
}

function inspectHtml(html: string, cssClasses: Record<string, string> = {}) {
  const cls = (name: string): string => cssClasses[name] ?? name;
  const tags = new Set<string>();
  const headings: Record<HeadingTag, Set<string>> = {
    h1: new Set<string>(),
    h2: new Set<string>(),
  };
  const assets = new Set<string>();
  const alternates = new Map<string, string>();
  const unnamedLinks: Array<string | null> = [];
  const state: {
    userlangId: string | null;
    navToggleLabel: string | null;
    language: string | null;
    ogImage: string | null;
    robots: string | null;
  } = {
    userlangId: null,
    navToggleLabel: null,
    language: null,
    ogImage: null,
    robots: null,
  };
  const userlangLabels = new Map<string, string>();
  let inUserlangLabel = false;
  let userlangSpanLang: string | null = null;
  let hasAppleTouchIcon = false;
  let hasAnySizeIcon = false;
  let contactForm = false;
  let contactDetails = false;
  let unresolvedInclude = false;
  let headingTag: HeadingTag | null = null;
  let headingText = '';
  let moduleText = '';
  const linkStack: Array<{ href: string | null; label: string; text: string }> =
    [];
  let hiddenSvgDepth = 0;
  let hasDataSiteVersion = false;
  let inSiteVersion: { title: string | null; text: string } | null = null;
  const siteVersions: Array<{ title: string | null; text: string }> = [];

  const rewriter = new HTMLRewriter()
    .on('*', {
      element(element) {
        const tag = element.tagName.toLowerCase();
        tags.add(tag);
        if (tag === 'html') state.language = element.getAttribute('lang');
        if (tag === 'form' && element.getAttribute('id') === 'contact-form')
          contactForm = true;
        if (element.getAttribute('id') === 'contact-details')
          contactDetails = true;
        if (tag === 'select' && element.getAttribute('name') === 'userlang')
          state.userlangId = element.getAttribute('id');
        if (tag === 'label' && element.getAttribute('for') === 'userlang') {
          inUserlangLabel = true;
          element.onEndTag(() => {
            inUserlangLabel = false;
          });
        }
        const spanLang = element.getAttribute('lang');
        if (inUserlangLabel && tag === 'span' && spanLang) {
          userlangSpanLang = spanLang;
          userlangLabels.set(spanLang, '');
          element.onEndTag(() => {
            userlangSpanLang = null;
          });
        }
        if (
          tag === 'input' &&
          element.getAttribute('id') === 'header-nav-state'
        )
          state.navToggleLabel = element.getAttribute('aria-label');
        if (tag === 'link') {
          const rel = element.getAttribute('rel');
          const hreflang = element.getAttribute('hreflang');
          const href = element.getAttribute('href');
          if (rel === 'alternate' && hreflang && href !== null)
            alternates.set(hreflang, href);
          if (rel === 'apple-touch-icon') hasAppleTouchIcon = true;
          if (rel === 'icon' && element.getAttribute('sizes') === 'any')
            hasAnySizeIcon = true;
        }
        if (tag === 'svg' && element.getAttribute('aria-hidden') === 'true') {
          hiddenSvgDepth++;
          element.onEndTag(() => {
            hiddenSvgDepth--;
          });
        }
        if (tag === 'a') {
          const current = {
            href: element.getAttribute('href'),
            label: element.getAttribute('aria-label')?.trim() ?? '',
            text: '',
          };
          linkStack.push(current);
          element.onEndTag(() => {
            const finished = linkStack.pop();
            if (finished && !finished.label && !finished.text.trim())
              unnamedLinks.push(finished.href);
          });
        }

        let reference: string | null = null;
        if (tag === 'img' || tag === 'script')
          reference = element.getAttribute('src');
        else if (
          tag === 'link' &&
          ['stylesheet', 'icon', 'apple-touch-icon'].includes(
            element.getAttribute('rel') ?? '',
          )
        )
          reference = element.getAttribute('href');
        else if (tag === 'meta' && element.getAttribute('name') === 'robots')
          state.robots = element.getAttribute('content');
        else if (
          tag === 'meta' &&
          element.getAttribute('property') === 'og:image'
        ) {
          state.ogImage = element.getAttribute('content');
          reference = state.ogImage;
        }
        if (reference) assets.add(reference);

        if (tag === 'img' || tag === 'source') {
          const srcset = element.getAttribute('srcset');
          if (srcset) for (const url of srcsetUrls(srcset)) assets.add(url);
        }
      },
      text(chunk) {
        const currentLink = linkStack.at(-1);
        if (currentLink && hiddenSvgDepth === 0) currentLink.text += chunk.text;
        if (userlangSpanLang)
          userlangLabels.set(
            userlangSpanLang,
            (userlangLabels.get(userlangSpanLang) ?? '') + chunk.text,
          );
      },
    })
    .on('h1, h2', {
      element(element) {
        const tag = element.tagName.toLowerCase();
        if (tag !== 'h1' && tag !== 'h2') return;
        headingTag = tag;
        headingText = '';
        element.onEndTag(() => {
          headings[tag].add(headingText.trim().replace(/\s+/g, ' '));
          headingTag = null;
        });
      },
      text(chunk) {
        if (headingTag) headingText += chunk.text;
      },
    })
    .on('script[type="module"]:not([src])', {
      element(element) {
        moduleText = '';
        element.onEndTag(() => {
          for (const match of moduleText.matchAll(
            /\bfrom\s*(["'])([^"']+)\1/g,
          )) {
            if (match[2]) assets.add(match[2]);
          }
        });
      },
      text(chunk) {
        moduleText += chunk.text;
      },
    })
    .on('[data-site-version]', {
      element() {
        hasDataSiteVersion = true;
      },
    })
    .on(`footer .${cls('footer-meta')} .${cls('site-version')}`, {
      element(element) {
        const entry = {
          title: element.getAttribute('title'),
          text: '',
        };
        siteVersions.push(entry);
        inSiteVersion = entry;
        element.onEndTag(() => {
          inSiteVersion = null;
        });
      },
      text(chunk) {
        if (inSiteVersion) inSiteVersion.text += chunk.text;
      },
    })
    .onDocument({
      comments(comment) {
        if (comment.text.trimStart().startsWith('#include'))
          unresolvedInclude = true;
      },
    });

  rewriter.transform(html);
  return {
    alternates,
    assets,
    contactDetails,
    contactForm,
    hasAnySizeIcon,
    hasAppleTouchIcon,
    hasDataSiteVersion,
    headings,
    language: state.language,
    navToggleLabel: state.navToggleLabel,
    ogImage: state.ogImage,
    robots: state.robots,
    siteVersions,
    tags,
    unnamedLinks,
    unresolvedInclude,
    userlangId: state.userlangId,
    userlangLabels,
  };
}

async function walkEntries(
  directory: string,
): Promise<Array<{ entry: Dirent; full: string }>> {
  const results: Array<{ entry: Dirent; full: string }> = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    results.push({ entry, full });
    if (entry.isDirectory()) results.push(...(await walkEntries(full)));
  }
  return results;
}

describe('built site output', () => {
  test('publishes localized pages, contact form, PHP endpoint, runtime config, resolved assets, and favicons without symlinks', async () => {
    await mkdir(scratch, { recursive: true });
    const work = await mkdtemp(join(scratch, 'site-'));
    try {
      await bundle(join(root, 'core/public_html'), work);
      const site = join(work, 'public_html');
      await expect(Bun.file(join(site, 'healthz')).text()).resolves.toBe(
        'ok\n',
      );
      await expect(
        Bun.file(join(work, 'runtime/contact.json')).text(),
      ).resolves.toBe('{"recaptchaSiteKey":""}\n');

      const manifest = (await Bun.file(
        join(work, 'bun/public_html.manifest.json'),
      ).json()) as SiteManifest;
      expect(
        manifest.assets['/assets/styles/components/contact.css'],
      ).toBeDefined();
      expect(
        manifest.assets['/assets/styles/components/contact-static.css'],
      ).toBeUndefined();
      expect(manifest.assets['/assets/scripts/footer/entrypoints.ts']).toMatch(
        /^\/assets\/scripts\/footer\/[a-z0-9]+\.min\.js$/,
      );
      expect(manifest.assets['/assets/scripts/forms/contact.ts']).toMatch(
        /^\/assets\/scripts\/forms\/[a-z0-9]+\.min\.js$/,
      );
      expect(
        manifest.assets['/assets/scripts/footer/entrypoints.mjs'],
      ).toBeUndefined();
      expect(
        manifest.assets['/assets/scripts/forms/contact.mjs'],
      ).toBeUndefined();

      const entries = await walkEntries(site);
      expect(entries.length).toBeGreaterThan(0);
      const phpFiles: string[] = [];
      for (const { entry, full } of entries) {
        expect(entry.isSymbolicLink(), full).toBe(false);
        if (entry.name.toLowerCase().endsWith('.php'))
          phpFiles.push(entry.name);
      }
      expect(phpFiles).toEqual(['contact-form-submit.php']);
      for (const icon of ['favicon.ico', 'favicon.svg']) {
        const file = Bun.file(join(site, icon));
        expect(await file.exists(), icon).toBe(true);
        expect(file.size, icon).toBeGreaterThan(0);
      }

      const cls = (name: string): string => manifest.css.classes[name] ?? '';
      const hreflangRoutes: Record<string, readonly [string, string]> = {
        'index.html': ['about', 'about'],
        'en/about.html': ['about', 'about'],
        'fr/about.html': ['about', 'about'],
        'en/experience/experience.html': ['experience/', 'experience/'],
        'fr/experience/experience.html': ['experience/', 'experience/'],
        'en/projects/projects.html': ['projects/', 'projects/'],
        'fr/projects/projects.html': ['projects/', 'projects/'],
        'en/contact/contact.html': ['contact/', 'contact/'],
        'fr/contact/contact.html': ['contact/', 'contact/'],
        'en/cookies/cookies.html': ['cookies/', 'cookies/'],
        'fr/cookies/cookies.html': ['cookies/', 'cookies/'],
      };

      for (const [name, lang, heading] of pages) {
        const html = await Bun.file(join(site, name)).text();
        const page = inspectHtml(html, manifest.css.classes);

        expect(page.language, name).toBe(lang);
        expect(page.unresolvedInclude, name).toBe(false);
        for (const required of ['html', 'head', 'title', 'body'])
          expect(page.tags.has(required), `${name} missing <${required}>`).toBe(
            true,
          );

        const localAssets = new Set<string>();
        for (const reference of page.assets) {
          const url = new URL(reference, `${siteOrigin}/${name}`);
          if (url.origin !== siteOrigin) continue;
          const asset = decodeURIComponent(url.pathname).replace(/^\/+/, '');
          const file = Bun.file(join(site, asset));
          expect(await file.exists(), `${name} -> /${asset}`).toBe(true);
          const bytes = await file.bytes();
          expect(bytes.byteLength, `/${asset}`).toBeGreaterThan(0);
          if (asset.endsWith('.jpeg') || asset.endsWith('.webp')) {
            const digest = Bun.CryptoHasher.hash('sha256', bytes, 'hex').slice(
              0,
              8,
            );
            expect(basename(asset, extname(asset)), `/${asset}`).toBe(digest);
          }
          localAssets.add(asset);
        }

        expect(html.match(/rel="icon"/g), name).toHaveLength(1);
        expect(page.hasAnySizeIcon, name).toBe(true);
        expect(page.hasAppleTouchIcon, name).toBe(true);
        expect(page.unnamedLinks, name).toEqual([]);

        const route = hreflangRoutes[name];
        if (route) {
          const [enPath, frPath] = route;
          expect(Object.fromEntries(page.alternates), name).toEqual({
            en: `${siteOrigin}/en/${enPath}`,
            fr: `${siteOrigin}/fr/${frPath}`,
            'x-default': `${siteOrigin}/en/${enPath}`,
          });
        }

        if (heading) {
          const [tag, expectedText] = heading;
          expect(page.userlangId, name).toBe('userlang');
          expect(page.userlangLabels.get(lang)?.trim(), name).toBe(
            lang === 'fr' ? 'Langue' : 'Language',
          );
          expect(page.navToggleLabel?.trim(), name).toBeTruthy();
          expect(html, name).toContain(`href="/${lang}/cookies/"`);
          expect(html, name).toContain('id="cookie-choices"');
          expect(html, name).toContain('value="verification"');
          expect(html, name).toContain('value="drafts"');
          expect(html, name).toContain('value="metrics"');
          expect(html, name).not.toContain('data-metrics');
          expect(html, name).not.toContain('data-contact-only');
          expect(html, name).not.toMatch(
            /<(?:script|iframe|img)[^>]+src=["']https?:/i,
          );
          for (const required of ['header', 'main', 'h1', 'footer'])
            expect(
              page.tags.has(required),
              `${name} missing <${required}>`,
            ).toBe(true);
          expect(page.headings[tag].has(expectedText), name).toBe(true);
          expect(
            [...localAssets].some((asset) => asset.endsWith('.min.css')),
            name,
          ).toBe(true);
          expect(
            [...localAssets].some(
              (asset) =>
                asset.endsWith('.min.js') || asset.endsWith('.min.mjs'),
            ),
            name,
          ).toBe(true);
          const theme = html.match(/<script>[^<]*localStorage[^<]*<\/script>/);
          expect(theme, name).not.toBeNull();
          expect(theme?.index, name).toBeLessThan(
            html.indexOf('<link rel="stylesheet"'),
          );
        }

        if (name.endsWith('/projects/projects.html')) {
          const covers = [...localAssets].filter((path) =>
            path.startsWith('assets/images/projects/'),
          );
          expect(covers, name).toHaveLength(15);
          const bytes = covers.reduce(
            (total, path) => total + Bun.file(join(site, path)).size,
            0,
          );
          expect(bytes, name).toBeLessThan(309_000);
        }

        if (name.endsWith('/about.html')) {
          const script = assertDefined(
            [...localAssets].find((asset) => asset.endsWith('.min.js')),
            'about footer bundle',
          );
          expect(Bun.file(join(site, script)).size).toBeLessThan(3700);
          expect(html.match(/<script [^>]*src=/g), name).toHaveLength(1);
          const budgets: Record<number, number> = {
            360: 26_000,
            480: 35_000,
            768: 90_000,
            1080: 180_000,
          };
          const forest = [...localAssets].filter((path) =>
            path.startsWith('assets/images/backgrounds/'),
          );
          const variants = await Promise.all(
            forest.map(async (path) => {
              const file = Bun.file(join(site, path));
              const { width } = await (file as unknown as ImageFileLike)
                .image()
                .metadata();
              const budget = assertDefined(
                budgets[width],
                `budget for width ${width}`,
              );
              expect(file.size, path).toBeLessThan(budget);
              return width;
            }),
          );
          expect(
            variants.sort((a, b) => a - b),
            name,
          ).toEqual(Object.keys(budgets).map(Number));
        }

        if (name === '404.html' || name.endsWith('/404.html')) {
          expect(page.robots, name).toBe('noindex, follow');
          expect(page.ogImage, name).toBeNull();
        }

        if (/\/(?:cookies|404)\.html$/.test(name))
          expect(html.match(/rel="stylesheet"/g), name).toHaveLength(1);

        if (name.endsWith('/cookies/cookies.html')) {
          expect(html, name).toContain(
            `class="${cls('titled')} ${cls('cookie-policy')}"`,
          );
          expect(html, name).toContain(`class="${cls('favicon')}"`);
          expect(html, name).toContain(`class="${cls('cookie-policy-card')}"`);
          expect(html, name).not.toContain('cookie-policy-card');
        }

        if (name.endsWith('/contact/contact.html')) {
          expect(html.match(/rel="stylesheet"/g), name).toHaveLength(2);
          expect(page.contactForm, name).toBe(true);
          expect(page.contactDetails, name).toBe(false);
        }
      }

      const mainCss = assertDefined(
        manifest.assets['/assets/styles/main.css'],
        'main.css asset',
      );
      const css = await Bun.file(join(site, mainCss)).text();
      expect(css).toContain('clip-path:inset(50%)');
      expect(css).toContain('#header-nav-state:focus-visible');
      expect(css).toContain('label[for=userlang]');
      expect(css).toContain(`.${cls('site-version')}`);
      expect(css).not.toContain('.site-version');
      expect(css).not.toContain('data-site-version');
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  test('injects the version.txt release and build version into footer', async () => {
    await mkdir(scratch, { recursive: true });
    const work = await mkdtemp(join(scratch, 'version-'));
    const versionPath = join(root, 'version.txt');
    const expectedRelease = parseRelease(await Bun.file(versionPath).text());
    const expectedVersion = await buildVersion(versionPath);
    try {
      const builtVersion = await bundle(join(root, 'core/public_html'), work);
      expect(builtVersion).toBe(expectedVersion);

      const manifest = (await Bun.file(
        join(work, 'bun/public_html.manifest.json'),
      ).json()) as SiteManifest;
      expect(manifest.version).toBe(expectedVersion);

      const site = join(work, 'public_html');
      const cls = (name: string): string => manifest.css.classes[name] ?? '';
      for (const [name, , heading] of pages) {
        const html = await Bun.file(join(site, name)).text();
        const page = inspectHtml(html, manifest.css.classes);
        expect(page.hasDataSiteVersion, name).toBe(false);
        if (heading) {
          expect(page.siteVersions, name).toEqual([
            { title: expectedVersion, text: expectedRelease },
          ]);
          const footer = html.slice(html.indexOf('<footer>'));
          const cookieIdx = footer.indexOf(`class="${cls('cookie-links')}"`);
          const separatorIdx = footer.indexOf(`class="${cls('h-separator')}"`);
          const metaIdx = footer.indexOf(`class="${cls('footer-meta')}"`);
          expect(cookieIdx, name).toBeGreaterThan(-1);
          expect(cookieIdx, name).toBeLessThan(separatorIdx);
          expect(separatorIdx, name).toBeLessThan(metaIdx);
        }
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });
});
