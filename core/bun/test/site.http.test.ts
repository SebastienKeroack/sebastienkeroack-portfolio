import { describe, expect, test } from 'bun:test';
import { extname } from 'node:path';

type ContentCheck = string | readonly [string, string] | undefined;
type RouteRow = readonly [
  path: string,
  status: number,
  location?: string | null | undefined,
  content?: ContentCheck,
  lacks?: readonly string[],
  init?: RequestInit,
];

// The origin of a running runtime-frontend image: http://127.0.0.1:18271, say.
const base = process.env['PORTFOLIO_FRONTEND_URL'];

const refresh = 'content="0; url=';
const php = '<?php';
const en404 = '404 - Page can not be found!';
const fr404 = '404 - Page introuvable!';
const form = '/en/contact/contact-form-submit';
const canonical = (path: string): string =>
  `href="https://sebastienkeroack.com${path}"`;
const enAbout = [canonical('/en/about'), 'SOFTWARE DEVELOPER'] as const;
const frAbout = [canonical('/fr/about'), 'DÉVELOPPEUR LOGICIEL'] as const;
const enError = [
  en404,
  'Sorry, the page you are looking for could not be found!',
] as const;
const frError = [
  fr404,
  'Désolé, la page que vous recherchez est introuvable!',
] as const;
const defaultCsp =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com; frame-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";
const contactCsp =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/; frame-src 'self' https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";
const contactSubmitCsp =
  "default-src 'self'; style-src 'self'; img-src 'self'; frame-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; object-src 'none'";
const contactConfigCsp =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";

function assertDefined<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function expectSecurityHeaders(
  response: Response,
  label: string,
  { frameOptions = 'DENY', csp = defaultCsp } = {},
): void {
  expect(response.headers.has('server'), label).toBe(false);
  expect(response.headers.get('x-content-type-options'), label).toBe('nosniff');
  expect(response.headers.get('referrer-policy'), label).toBe(
    'strict-origin-when-cross-origin',
  );
  expect(response.headers.get('permissions-policy'), label).toBe(
    'camera=(), geolocation=(), microphone=(), payment=(), usb=()',
  );
  expect(response.headers.get('x-frame-options'), label).toBe(frameOptions);
  expect(response.headers.get('content-security-policy'), label).toBe(csp);
}

const assetTypes: Record<string, string> = {
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};
const fixedIcons = new Set([
  '/favicon.ico',
  '/favicon.svg',
  '/assets/images/icons/favicon-1x1.png',
]);
const post: RequestInit = {
  method: 'POST',
  body: new URLSearchParams({
    name: 'a',
    email: 'a@example.invalid',
    message: 'b',
  }),
};

// Only these paths follow redirects; their rows assert the final status and
// body alone.
const followed = new Set(['/', '/en/', '/fr/']);

// Each row: path, status, location (null: absent; undefined: not asserted),
// the required body marker (optionally paired with a heading), the substrings
// the body lacks, the request options.
const rows: readonly RouteRow[] = [
  ['/', 200, undefined, 'content="0; url=/en/"'],
  ['/healthz', 200, null, 'ok\n'],
  ['/en/about', 200, null, enAbout, [refresh]],
  ['/fr/about', 200, null, frAbout, [refresh]],
  [
    '/en/experience/',
    200,
    null,
    [canonical('/en/experience/'), 'Professional experience'],
    [refresh],
  ],
  [
    '/fr/experience/',
    200,
    null,
    [canonical('/fr/experience/'), 'Expérience professionnelle'],
    [refresh],
  ],
  [
    '/en/projects/',
    200,
    null,
    [canonical('/en/projects/'), 'Personal projects'],
    [refresh],
  ],
  [
    '/fr/projects/',
    200,
    null,
    [canonical('/fr/projects/'), 'Projets personnels'],
    [refresh],
  ],
  [
    '/en/cookies/',
    200,
    null,
    [canonical('/en/cookies/'), 'Cookies and privacy choices'],
  ],
  [
    '/fr/cookies/',
    200,
    null,
    [canonical('/fr/cookies/'), 'Témoins et choix de confidentialité'],
  ],
  ['/en/', 200, undefined, enAbout, [refresh]],
  ['/fr/', 200, undefined, frAbout, [refresh]],
  ['/en/projects', 301, '/en/projects/'],
  ['/fr/contact', 301, '/fr/contact/'],
  ['/index.html', 308, '/'],
  ['/index.html?lang=en&ref=home', 308, '/?lang=en&ref=home'],
  ['/en/index.html', 308, '/en/'],
  ['/fr/index.html?ref=home', 308, '/fr/?ref=home'],
  ['/en/projects/index.html', 308, '/en/projects/'],
  ['/en/about.html', 308, '/en/about'],
  ['/en/about.html?lang=en&ref=home', 308, '/en/about?lang=en&ref=home'],
  ['/fr/about.html', 308, '/fr/about'],
  ['/en/experience/experience.html', 308, '/en/experience/'],
  ['/fr/projects/projects', 308, '/fr/projects/'],
  [
    '/fr/projects/projects?lang=fr&ref=a%26b',
    308,
    '/fr/projects/?lang=fr&ref=a%26b',
  ],
  ['/en/no-such-page', 404, null, enError, [refresh]],
  ['/fr/no-such-page', 404, null, frError],
  ['/no-such-page', 404, null, 'content="0; url=/en/404"'],
  ['/404', 404, null, 'content="0; url=/en/404"'],
  ['/404.html', 404, null, 'content="0; url=/en/404"'],
  ['/en/404', 404, null, enError, [refresh]],
  ['/fr/404', 404, null, frError],
  ['/en/404.html', 404, null, enError, [refresh]],
  ['/fr/404.html', 404, null, frError],
  ['/en/about/', 404, null, enError, [refresh]],
  ['/en/about/nonexistent', 404, null, enError, [refresh]],
  ['/fr/about/nonexistent', 404, null, frError],
  ['/en/404.html/foo', 404, null, enError, [refresh]],
  ['/404.html/foo', 404, null, 'content="0; url=/en/404"'],
  ['/en/contact/contact.html/foo', 404, null, enError, [refresh]],
  ['/healthz/foo', 404, null, 'content="0; url=/en/404"'],
  ['/en/about/12345678.min.js', 404, null, enError, [refresh]],
  ['/en/projects/projects.html/12345678.min.js', 404, null, enError, [refresh]],
  ['/.htaccess', 403],
  ['/en/.htaccess', 403],
  ['/.git/config', 403],
  [`${form}.PHP`, 404, null, en404, [php, refresh]],
  [`${form}.php/`, 404, null, en404, [php, refresh]],
  [`${form}.php/index`, 404, null, en404, [php, refresh]],
  [form, 404, null, en404, [php, refresh]],
];

// Without a URL there is no server to ask.
describe.skipIf(!base)('the portfolio frontend', () => {
  const origin = base ?? '';

  for (const encoding of ['gzip', 'br'])
    test(`serves and revalidates ${encoding} HTML`, async () => {
      const url = new URL('/en/about', origin);
      const headers = { 'accept-encoding': encoding };
      const identity = await fetch(url, {
        headers: { 'accept-encoding': 'identity' },
      });
      const first = await fetch(url, { headers });
      expect(first.status).toBe(200);
      expect(first.headers.get('content-encoding')).toBe(encoding);
      expect(first.headers.get('vary')).toMatch(/accept-encoding/i);
      expect(identity.headers.get('vary')).toMatch(/accept-encoding/i);
      const validator = first.headers.get('etag');
      expect(validator).toBeTruthy();
      expect(await first.text()).toBe(await identity.text());
      const second = await fetch(url, {
        headers: { ...headers, 'if-none-match': validator ?? '' },
      });
      expect(second.status).toBe(304);
      expect(await second.text()).toBe('');
    });

  for (const encoding of ['br', 'gzip'])
    test(`compresses the shared JavaScript bundle with ${encoding}`, async () => {
      const page = await fetch(new URL('/en/contact/', origin));
      const src = assertDefined(
        (await page.text()).match(
          /<script\b[^>]*\bsrc="([^"]+\.min\.js)"/,
        )?.[1],
        'script bundle src',
      );
      const response = await fetch(new URL(src, origin), {
        headers: { 'accept-encoding': encoding },
      });
      expect(response.headers.get('content-encoding')).toBe(encoding);
      expect(response.headers.get('vary')).toMatch(/accept-encoding/i);
      expect(Number(response.headers.get('content-length'))).toBeLessThan(
        (await response.bytes()).length,
      );
    });

  test('respects clients that reject compression and serves byte ranges of the original', async () => {
    const url = new URL('/en/about', origin);
    const identity = await fetch(url, {
      headers: { 'accept-encoding': 'br;q=0, gzip;q=0' },
    });
    expect(identity.headers.get('content-encoding')).toBeNull();
    const original = await identity.bytes();
    const range = await fetch(url, {
      headers: { range: 'bytes=0-4095', 'accept-encoding': 'br, gzip' },
    });
    expect(range.status).toBe(206);
    expect(range.headers.get('content-encoding')).toBeNull();
    expect(await range.bytes()).toEqual(original.subarray(0, 4096));
  });

  test('keeps localized missing assets out of the immutable cache', async () => {
    for (const path of [
      '/fr/ffffffff.webp',
      '/en/about/12345678.min.js',
      '/en/projects/projects.html/12345678.min.js',
    ]) {
      const response = await fetch(new URL(path, origin));
      expect(response.status, path).toBe(404);
      const cache = response.headers.get('cache-control') ?? '';
      expect(cache, path).not.toContain('immutable');
      expect(cache, path).toContain('no-transform');
      expect(await response.text(), path).toContain(
        path.startsWith('/fr/') ? fr404 : en404,
      );
    }
  });

  for (const [path, status, location, content, lacks = [], init] of rows)
    test(`${init?.method ?? 'GET'} ${path}`, async () => {
      const response = await fetch(new URL(path, origin), {
        ...init,
        redirect: followed.has(path) ? 'follow' : 'manual',
      });
      expect(response.status).toBe(status);
      expectSecurityHeaders(response, path);
      if (
        (status === 200 || status === 404) &&
        response.headers.get('content-type')?.startsWith('text/html')
      )
        expect(response.headers.get('cache-control'), path).toContain(
          'no-transform',
        );
      if (location !== undefined)
        expect(response.headers.get('location')).toBe(location);
      const text = await response.text();
      if (status === 404) {
        expect(text, path).toContain('content="noindex, follow"');
        expect(text, path).not.toContain('content="index, follow"');
        expect(text, path).not.toContain('s.whc.ca');
      }
      const [contains, heading]: readonly [
        string | undefined,
        string | undefined,
      ] =
        typeof content === 'string' || content === undefined ?
          [content, undefined]
        : content;
      if (contains) expect(text).toContain(contains);
      for (const absent of lacks) expect(text).not.toContain(absent);
      if (heading) {
        const contentType = response.headers.get('content-type');
        expect(contentType?.split(';', 1)[0]?.trim().toLowerCase()).toBe(
          'text/html',
        );
        const state: { lang: string | null } = { lang: null };
        let headingText = '';
        const headings: string[] = [];
        new HTMLRewriter()
          .on('html', {
            element(html) {
              state.lang = html.getAttribute('lang');
            },
          })
          .on('main h1, main h2', {
            element(element) {
              element.onEndTag(() => {
                headings.push(headingText.trim());
                headingText = '';
              });
            },
            text(chunk) {
              headingText += chunk.text;
            },
          })
          .transform(text);
        expect(state.lang).toBe(path.split('/')[1] ?? null);
        expect(headings).toContain(heading);
      }
    });

  test('shares a single cached technology sprite across both languages', async () => {
    const sprites: string[] = [];
    for (const lang of ['en', 'fr']) {
      const page = await fetch(new URL(`/${lang}/projects/`, origin));
      const labels = new Set<string>();
      const stylesheets: string[] = [];
      let separateIconCount = 0;
      new HTMLRewriter()
        .on('main > div > ul [role="img"]', {
          element(icon) {
            const label = icon.getAttribute('aria-label');
            if (label) labels.add(label);
          },
        })
        .on('main > div > ul img', {
          element() {
            separateIconCount++;
          },
        })
        .on('link[rel="stylesheet"]', {
          element(link) {
            const href = link.getAttribute('href');
            if (href) stylesheets.push(href);
          },
        })
        .transform(await page.text());
      expect([...labels].sort()).toEqual([
        'C++',
        'CSS3',
        'HTML5',
        'JavaScript',
        'PHP',
        'Python',
        'k8s',
        'n8n',
      ]);
      expect(separateIconCount).toBe(0);

      const images = new Set<string>();
      for (const href of stylesheets) {
        const css = await fetch(new URL(href, page.url));
        expect(css.status).toBe(200);
        for (const match of (await css.text()).matchAll(
          /url\(["']?([^"')]+\.svg)["']?\)/g,
        )) {
          if (match[1]) images.add(new URL(match[1], css.url).pathname);
        }
      }
      expect(images.size).toBe(1);
      sprites.push(assertDefined([...images][0], `${lang} sprite`));
    }
    const spritePath = assertDefined(sprites[0], 'en sprite');
    expect(sprites[1]).toBe(spritePath);
    const sprite = await fetch(new URL(spritePath, origin));
    expect(sprite.status).toBe(200);
    expect(sprite.headers.get('content-type')).toContain('image/svg+xml');
    expect(sprite.headers.get('cache-control')).toContain('immutable');
    const bytes = await fetch(new URL(spritePath, origin), {
      headers: { range: 'bytes=0-15', 'accept-encoding': 'gzip' },
    });
    expect(bytes.status).toBe(206);
    expect(bytes.headers.get('content-encoding')).toBeNull();
    expect(bytes.headers.get('content-range')).toMatch(/^bytes 0-15\/\d+$/);
    expect((await bytes.arrayBuffer()).byteLength).toBe(16);
  });

  for (const lang of ['en', 'fr']) {
    test(`links ${lang} navigation directly to the directory routes`, async () => {
      const page = await fetch(new URL(`/${lang}/contact/`, origin));
      const hrefs: Array<string | null> = [];
      const html = await page.text();
      new HTMLRewriter()
        .on('header a', {
          element(link) {
            hrefs.push(link.getAttribute('href'));
          },
        })
        .transform(html);
      expect(hrefs).toEqual(
        ['', '', 'experience/', 'projects/', 'contact/'].map(
          (directory) => `/${lang}/${directory}`,
        ),
      );
    });

    test(`defers below-first project covers in ${lang}`, async () => {
      const page = await fetch(new URL(`/${lang}/projects/`, origin));
      const covers: Array<{
        loading: string | null;
        srcset: string | null;
        dimensions: readonly [string | null, string | null];
      }> = [];
      new HTMLRewriter()
        .on('main > div img', {
          element(image) {
            covers.push({
              loading: image.getAttribute('loading'),
              srcset: image.getAttribute('srcset'),
              dimensions: [
                image.getAttribute('width'),
                image.getAttribute('height'),
              ],
            });
          },
        })
        .transform(await page.text());
      expect(covers.map(({ loading }) => loading)).toEqual([
        null,
        'lazy',
        'lazy',
        'lazy',
        'lazy',
      ]);
      for (const { dimensions, srcset } of covers) {
        expect(dimensions).toEqual(['1024', '1024']);
        expect(srcset).toMatch(/\.webp 416w, \S+\.webp 768w, \S+\.webp 1024w$/);
      }
    });
  }

  for (const path of ['/en/about', '/fr/about'])
    test(`caches the fingerprinted assets and revalidates icons on ${path}`, async () => {
      const page = await fetch(new URL(path, origin), {
        redirect: 'manual',
      });
      const html = await page.text();
      expect(html).toMatch(
        /<source media="print" srcset="\/assets\/images\/qr-codes\/[0-9a-f]{8}\.jpeg">/,
      );
      expect(html).toMatch(/<img[^>]+src="data:,"[^>]*>/);
      const assets: string[] = [];
      for (const match of html.matchAll(
        /(?:href|src)="(\/[^"]+\.(?:css|js|png|svg|ico|webp))"/g,
      )) {
        if (match[1]) assets.push(match[1]);
      }
      for (const match of html.matchAll(/srcset="([^"]+)"/g)) {
        const srcset = match[1];
        if (!srcset) continue;
        for (const candidate of srcset.split(', ')) {
          const url = candidate.split(' ')[0];
          if (url) assets.push(url);
        }
      }
      const assetExtensions = assets.map(extname);
      for (const extension of Object.keys(assetTypes))
        expect(assetExtensions).toContain(extension);
      for (const asset of new Set(assets)) {
        const response = await fetch(new URL(asset, origin), {
          redirect: 'manual',
        });
        expect(response.status, asset).toBe(200);
        expectSecurityHeaders(response, asset);
        const cache = response.headers.get('cache-control');
        if (fixedIcons.has(asset)) {
          expect(cache, asset).toContain('no-cache');
          expect(cache, asset).not.toContain('immutable');
        } else {
          expect(cache, asset).toContain('immutable');
        }

        const extension = extname(asset);
        const type = assetTypes[extension];
        if (!type) continue;
        expect(response.headers.get('content-type')?.split(';')[0], asset).toBe(
          type,
        );
        if (extension === '.jpeg') {
          const bytes = new Uint8Array(await response.arrayBuffer());
          expect(bytes.length, asset).toBeGreaterThan(4);
          expect([...bytes.subarray(0, 3)], asset).toEqual([0xff, 0xd8, 0xff]);
          expect([...bytes.subarray(-2)], asset).toEqual([0xff, 0xd9]);
        } else if (extension === '.webp') {
          const bytes = await response.bytes();
          expect(String.fromCharCode(...bytes.subarray(0, 4)), asset).toBe(
            'RIFF',
          );
          expect(String.fromCharCode(...bytes.subarray(8, 12)), asset).toBe(
            'WEBP',
          );
        } else {
          expect((await response.text()).trim(), asset).toMatch(/^[^<]/);
        }
      }
    });

  test('serves runtime /contact-config.json with strict no-store JSON headers and rejects subpaths', async () => {
    const response = await fetch(new URL('/contact-config.json', origin), {
      redirect: 'manual',
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(
      'application/json; charset=utf-8',
    );
    expect(response.headers.get('cache-control')).toBe(
      'no-store, no-transform',
    );
    expectSecurityHeaders(response, '/contact-config.json', {
      csp: contactConfigCsp,
    });
    const config = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(config)).toEqual(['recaptchaSiteKey']);
    expect(typeof config['recaptchaSiteKey']).toBe('string');

    const subpath = await fetch(new URL('/contact-config.json/foo', origin), {
      redirect: 'manual',
    });
    expect(subpath.status).toBe(404);
    expect(subpath.headers.get('content-type')).not.toContain(
      'application/json',
    );
  });

  const feedbackByLocale: Record<string, string> = {
    en: 'Please enter a valid subject.',
    fr: 'veuillez saisir un sujet valide.',
  };
  for (const [lang, feedback] of Object.entries(feedbackByLocale)) {
    test(`serves the configured form and canonical endpoint in ${lang}`, async () => {
      const page = await fetch(new URL(`/${lang}/contact/`, origin));
      expect(page.status).toBe(200);
      expectSecurityHeaders(page, `/${lang}/contact/`, { csp: contactCsp });
      const html = await page.text();
      expect(html).toContain('id="contact-form"');
      expect(html).toContain('value="verification"');
      expect(html).toContain('value="drafts"');
      expect(html).not.toMatch(/tabindex="[1-9]/);
      expect(html).toContain('href="#social-links"');
      expect(html).not.toContain('data-recaptcha-site-key');
      expect(html).toMatch(/src="\/assets\/scripts\/forms\/[^"]+\.min\.js"/);
      expect(html).not.toContain('id="contact-details"');
      const endpoint = new URL(
        'contact-form-submit.php?source=contact',
        page.url,
      );
      for (const method of ['GET', 'HEAD', 'PUT']) {
        const redirect = await fetch(endpoint, { method, redirect: 'manual' });
        expect(redirect.status, method).toBe(302);
        expect(redirect.headers.get('location'), method).toBe(
          `/${lang}/contact/`,
        );
        expect(redirect.headers.has('x-powered-by'), method).toBe(false);
        expectSecurityHeaders(redirect, `${method} ${endpoint.pathname}`);
        expect(await redirect.text(), method).toBe('');
      }
      const invalid = await fetch(endpoint, post);
      expect(invalid.status).toBe(200);
      expect(invalid.headers.has('x-powered-by')).toBe(false);
      expectSecurityHeaders(invalid, `POST ${endpoint.pathname}`, {
        frameOptions: 'SAMEORIGIN',
        csp: contactSubmitCsp,
      });
      expect(invalid.headers.get('cache-control')).toContain('no-store');
      expect(invalid.headers.get('cache-control')).toContain('no-transform');
      const result = await invalid.text();
      expect(result).toMatch(/data-value=['"]false['"]/);
      expect(result).toContain(feedback);

      const sameOrigin = await fetch(endpoint, {
        ...post,
        headers: {
          origin: new URL(origin).origin,
          'sec-fetch-site': 'same-origin',
        },
      });
      expect(sameOrigin.status).toBe(200);
      expect(await sameOrigin.text()).toContain(feedback);

      for (const headers of [
        { origin: 'https://evil.example' },
        { origin: 'null' },
        { 'sec-fetch-site': 'cross-site' },
      ] as ReadonlyArray<Record<string, string>>) {
        const blocked = await fetch(endpoint, { ...post, headers });
        expect(blocked.status, JSON.stringify(headers)).toBe(403);
        const blockedBody = await blocked.text();
        expect(blockedBody, JSON.stringify(headers)).toMatch(
          /data-value=['"]false['"]/,
        );
        expect(blockedBody, JSON.stringify(headers)).not.toContain(feedback);
      }

      const styles = [...result.matchAll(/href="([^"]+\.min\.css)"/g)];
      expect(styles).toHaveLength(2);
      for (const match of styles) {
        const href = assertDefined(match[1], 'submit stylesheet href');
        expect((await fetch(new URL(href, origin))).status).toBe(200);
      }
    });
  }
});
