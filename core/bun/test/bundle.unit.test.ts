import { expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { bundle } from '../src/internal/bundle.ts';

interface BundleManifest {
  version: string;
  pages: Record<string, { output: string; assets: string[] }>;
  assets: Record<string, string>;
}

const scratch = resolve(import.meta.dir, '../../../.cache/bundle-tests');

function assertDefined<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

test.each(['directory', 'manifest', 'publisher'] as const)(
  'preserves the served site when publication is blocked at the %s',
  async (blocked) => {
    await mkdir(scratch, { recursive: true });
    const work = await mkdtemp(join(scratch, 'publish-'));
    const src = join(work, 'public_html');
    const out = join(work, 'build');
    const source = join(src, 'index.html');
    const page = join(out, 'public_html', 'index.html');
    const compressedPage = join(out, 'compressed', 'br', 'index.html');
    const compressedConf = join(out, 'compressed', 'precompressed.conf');
    const runtimeConfig = join(out, 'runtime', 'contact.json');
    const metadata = join(out, 'bun', 'public_html.manifest.json');
    const previousHtml =
      '<h1>Previous build</h1>' + '<p>Previous content repeated.</p>'.repeat(4);
    try {
      await Bun.write(source, previousHtml);
      await bundle(src, out, { recaptchaSiteKey: 'previous-key' });
      const previous = await Bun.file(metadata).text();
      const previousConf = await Bun.file(compressedConf).text();
      const previousRuntime = await Bun.file(runtimeConfig).text();
      if (blocked === 'directory') {
        await rename(join(out, 'bun'), join(work, 'previous-metadata'));
        await Bun.write(join(out, 'bun'), 'Existing file');
      } else if (blocked === 'manifest') {
        await rename(metadata, join(work, 'previous-manifest'));
        await Bun.write(join(metadata, 'owned'), 'Existing directory contents');
      } else {
        await Bun.write(
          join(out, '.publish-public_html', 'owned'),
          'Other build',
        );
      }

      await Bun.write(
        source,
        '<h1>Unpublished build</h1>' +
          '<p>Unpublished content repeated.</p>'.repeat(4),
      );
      await expect(
        bundle(src, out, { recaptchaSiteKey: 'unpublished-key' }),
      ).rejects.toThrow();
      expect(await Bun.file(page).text()).toBe(previousHtml);
      expect(
        brotliDecompressSync(await Bun.file(compressedPage).bytes()).toString(),
      ).toBe(previousHtml);
      expect(await Bun.file(compressedConf).text()).toBe(previousConf);
      expect(await Bun.file(runtimeConfig).text()).toBe(previousRuntime);
      if (blocked === 'directory') {
        expect(await Bun.file(join(out, 'bun')).text()).toBe('Existing file');
      } else if (blocked === 'manifest') {
        expect(await Bun.file(join(metadata, 'owned')).text()).toBe(
          'Existing directory contents',
        );
      } else {
        expect(await Bun.file(metadata).text()).toBe(previous);
        expect(
          await Bun.file(join(out, '.publish-public_html', 'owned')).text(),
        ).toBe('Other build');
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  },
);

test('leaves no served site when the first manifest cannot be published', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'publish-'));
  const src = join(work, 'public_html');
  const out = join(work, 'build');
  try {
    await Bun.write(join(src, 'index.html'), '<h1>First build</h1>');
    await mkdir(join(out, 'bun', 'public_html.manifest.json'), {
      recursive: true,
    });
    await expect(bundle(src, out)).rejects.toThrow();
    expect(
      await Bun.file(join(out, 'public_html', 'index.html')).exists(),
    ).toBe(false);
    expect(
      await Bun.file(join(out, 'compressed', 'precompressed.conf')).exists(),
    ).toBe(false);
    expect(await Bun.file(join(out, 'runtime', 'contact.json')).exists()).toBe(
      false,
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('refuses two source pages with the same published path', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'publish-'));
  const src = join(work, 'public_html');
  const out = join(work, 'build');
  try {
    await Bun.write(join(src, 'index.html'), '<h1>Previous build</h1>');
    await bundle(src, out);
    await Bun.write(join(src, 'index.shtml'), '<h1>Conflicting page</h1>');

    await expect(bundle(src, out)).rejects.toThrow(
      'Multiple pages publish /index.html',
    );
    expect(await Bun.file(join(out, 'public_html', 'index.html')).text()).toBe(
      '<h1>Previous build</h1>',
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('fingerprints the bytes actually published when an asset changes during the build', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'assets-'));
  const src = join(work, 'public_html');
  const out = join(work, 'build');
  const image = join(src, 'images', 'cover.webp');
  const write = Bun.write.bind(Bun);
  try {
    await write(image, 'Original asset');
    await write(join(src, 'index.html'), '<img src="/images/cover.webp">');
    const copies = spyOn(Bun, 'write').mockImplementationOnce(
      async (...args) => {
        await write(image, 'Changed asset');
        return Reflect.apply(write, Bun, args) as Promise<number>;
      },
    );
    try {
      await bundle(src, out);
    } finally {
      copies.mockRestore();
    }

    const manifest = (await Bun.file(
      join(out, 'bun', 'public_html.manifest.json'),
    ).json()) as BundleManifest;
    const url = assertDefined(
      manifest.assets['/images/cover.webp'],
      'cover.webp asset',
    );
    const published = await Bun.file(join(out, 'public_html', url)).text();
    const digest = Bun.CryptoHasher.hash('sha256', published, 'hex').slice(
      0,
      8,
    );
    expect(await Bun.file(image).text()).toBe('Changed asset');
    expect(published).toBe('Original asset');
    expect(url).toBe(`/images/${digest}.webp`);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('publishes contact form assets, PHP endpoints, and runtime/contact.json', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'contact-'));
  const src = join(work, 'public_html');
  const out = join(work, 'build');
  const page = Bun.file(join(out, 'public_html', 'en', 'contact.html'));
  const script = join(src, 'assets', 'contact.ts');
  try {
    await Bun.write(
      join(src, 'en', 'contact.shtml'),
      '<!--#include virtual="/en/_contact.html"-->',
    );
    await Bun.write(
      join(src, 'en', '_contact.html'),
      '<form id="contact-form"></form>' +
        '<script type="module" src="/assets/contact.ts"></script>',
    );
    await Bun.write(
      script,
      'const label: string = "contact"; console.log(label);',
    );
    await Bun.write(join(src, 'en', 'submit.php'), '<?php echo 1;');
    const php = Bun.file(join(out, 'public_html', 'en', 'submit.php'));
    const runtimeConfig = Bun.file(join(out, 'runtime', 'contact.json'));

    await bundle(src, out);
    expect(await runtimeConfig.text()).toBe('{"recaptchaSiteKey":""}\n');

    await bundle(src, out, { recaptchaSiteKey: 'public-fixture' });
    const html = await page.text();
    expect(html).not.toContain('data-recaptcha-site-key');
    expect(html).not.toContain('public-fixture');
    expect(html).toMatch(/src="\/assets\/[a-z0-9]+\.min\.js"/);
    expect(await php.exists()).toBe(true);
    expect(await runtimeConfig.text()).toBe(
      '{"recaptchaSiteKey":"public-fixture"}\n',
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('bundles .ts entrypoints, rewrites inline module imports, root-relative CSS images, and .htaccess', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'ts-entry-'));
  const src = join(work, 'public_html');
  const out = join(work, 'build');
  const site = join(out, 'public_html');
  try {
    await Bun.write(
      join(src, 'assets', 'helper.ts'),
      'export function greet(name: string): string { return `Hello ${name}`; }\n',
    );
    await Bun.write(
      join(src, 'assets', 'entry.ts'),
      'import { greet } from "./helper.ts";\nconst target: string = "entry";\nconsole.log(greet(target));\n',
    );
    await Bun.write(join(src, 'assets', 'meta.json'), '{"ok":true}\n');
    await Bun.write(
      join(src, 'assets', 'logo.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>',
    );
    await Bun.write(
      join(src, 'assets', 'styles', 'root-img.css'),
      [
        '.brand { background-image: url("/assets/logo.svg#pin"); }',
        '.remote { background-image: url("https://example.test/external.svg"); }',
      ].join('\n'),
    );
    await Bun.write(
      join(src, '.htaccess'),
      'RewriteRule ^old\\.shtml$ /new.shtml [L]\n',
    );
    await Bun.write(
      join(src, 'index.html'),
      [
        '<link rel="stylesheet" href="/assets/styles/root-img.css">',
        '<style>   </style>',
        '<script>   </script>',
        '<script type="module" src="/assets/entry.ts"></script>',
        '<script type="module">import { greet } from "/assets/helper.ts"; import "/assets/meta.json"; console.log(greet("inline"));</script>',
      ].join('\n'),
    );

    await bundle(src, out);
    const manifest = (await Bun.file(
      join(out, 'bun', 'public_html.manifest.json'),
    ).json()) as BundleManifest;

    const entryUrl = assertDefined(
      manifest.assets['/assets/entry.ts'],
      'entry.ts asset',
    );
    const helperUrl = assertDefined(
      manifest.assets['/assets/helper.ts'],
      'helper.ts asset',
    );
    const metaUrl = assertDefined(
      manifest.assets['/assets/meta.json'],
      'meta.json asset',
    );
    const logoUrl = assertDefined(
      manifest.assets['/assets/logo.svg'],
      'logo.svg asset',
    );
    const cssUrl = assertDefined(
      manifest.assets['/assets/styles/root-img.css'],
      'root-img.css asset',
    );

    expect(entryUrl).toMatch(/^\/assets\/[a-z0-9]+\.min\.js$/);
    expect(helperUrl).toMatch(/^\/assets\/[a-z0-9]+\.min\.js$/);
    expect(metaUrl).toMatch(/^\/assets\/[0-9a-f]{8}\.json$/);
    expect(logoUrl).toMatch(/^\/assets\/[0-9a-f]{8}\.svg$/);

    const entryCode = await Bun.file(join(site, entryUrl)).text();
    const helperCode = await Bun.file(join(site, helperUrl)).text();
    expect(entryCode).not.toContain(': string');
    expect(helperCode).not.toContain(': string');
    expect(helperCode).toContain('Hello ');

    const html = await Bun.file(join(site, 'index.html')).text();
    expect(html).toContain(`src="${entryUrl}"`);
    expect(html).toContain(JSON.stringify(helperUrl));
    expect(html).toContain(JSON.stringify(metaUrl));
    expect(html).not.toContain('/assets/entry.ts');
    expect(html).not.toContain('/assets/helper.ts');
    expect(html).not.toContain('/assets/meta.json');

    const css = await Bun.file(join(site, cssUrl)).text();
    expect(css).toContain(`${logoUrl}#pin`);
    expect(css).toContain('https://example.test/external.svg');

    expect(await Bun.file(join(site, '.htaccess')).text()).toBe(
      'RewriteRule ^old\\.html$ /new.html [L]\n',
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('publishes and refreshes one hashed sprite from a shared stylesheet', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'site-'));
  const src = join(work, 'public_html');
  const out = join(work, 'build');
  const site = join(out, 'public_html');
  const image = join(src, 'assets', 'icons.svg');
  const include = '<!-- Page note --><!--#include virtual="/_icons.html"-->';
  try {
    await Bun.write(join(src, 'en', 'index.shtml'), include);
    await Bun.write(join(src, 'fr', 'index.shtml'), include);
    await Bun.write(
      join(src, '_icons.html'),
      '<!-- Fragment note --><!--! Attribution -->' +
        '<link rel="stylesheet" href="/assets/main.css"><span>Icons</span>',
    );
    await Bun.write(
      join(src, 'assets', 'main.css'),
      '/* Source comment */\n.icon { background-image: url("./icons.svg"); }\n',
    );
    await Bun.write(image, '<svg xmlns="http://www.w3.org/2000/svg"/>');

    async function spritePath(): Promise<string> {
      const html = await Bun.file(join(site, 'en', 'index.html')).text();
      expect(html).toContain('<span>Icons</span>');
      expect(html).not.toContain(' note -->');
      expect(html).toContain('<!--! Attribution -->');
      expect(await Bun.file(join(site, 'fr', 'index.html')).text()).toBe(html);
      expect(await Bun.file(join(site, '_icons.html')).exists()).toBe(false);
      const cssUrl = assertDefined(
        html.match(/href="([^"]+\.min\.css)"/)?.[1],
        'CSS href',
      );
      const css = await Bun.file(join(site, cssUrl)).text();
      expect(css).not.toContain('Source comment');
      expect(css).toMatch(/url\(["']?[^"')]+\.svg["']?\)/);
      const url = assertDefined(
        css.match(/url\(["']?([^"')]+\.svg)["']?\)/)?.[1],
        'SVG url',
      );
      return join(site, new URL(url, `https://example.test${cssUrl}`).pathname);
    }

    const reads = spyOn(Bun, 'file');
    try {
      await bundle(src, out);
      expect(
        reads.mock.calls.filter(
          ([file]) => String(file) === join(src, '_icons.html'),
        ),
      ).toHaveLength(1);
    } finally {
      reads.mockRestore();
    }
    const firstSprite = await spritePath();
    expect(await Bun.file(firstSprite).exists()).toBe(true);

    await Bun.write(
      image,
      '<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>',
    );
    await bundle(src, out);
    const nextSprite = await spritePath();
    expect(nextSprite).not.toBe(firstSprite);
    expect(await Bun.file(nextSprite).text()).toContain('<g/>');
    expect(await Bun.file(firstSprite).exists()).toBe(false);

    await Bun.write(join(src, 'en', 'index.shtml'), '<h1>Unpublished</h1>');
    await Bun.write(
      join(src, 'fr', 'index.shtml'),
      '<script src="/assets/missing.js"></script>',
    );
    await expect(bundle(src, out)).rejects.toThrow('Bundle failed');
    expect(await spritePath()).toBe(nextSprite);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('publishes image candidates from img and source srcset attributes', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'srcset-'));
  const src = join(work, 'public_html');
  const out = join(work, 'build');
  const site = join(out, 'public_html');
  const paths = [
    '/assets/small.webp',
    '/assets/large.webp',
    '/assets/print.jpeg',
  ] as const;
  try {
    for (const path of paths) await Bun.write(join(src, path), path);
    await Bun.write(
      join(src, 'index.html'),
      '<img src="/assets/small.webp" srcset="/assets/small.webp 416w, /assets/large.webp 768w">' +
        '<img srcset="data:,/example 1x, /assets/large.webp?v=a,b 2x">' +
        '<picture><source media="print" srcset="/assets/print.jpeg"><img src="data:,"></picture>',
    );
    await bundle(src, out);

    const html = await Bun.file(join(site, 'index.html')).text();
    const hashed = paths.map((path) => {
      const digest = new Bun.CryptoHasher('sha256').update(path).digest('hex');
      return `/assets/${digest.slice(0, 8)}.${path.split('.').at(-1)}`;
    });
    const small = assertDefined(hashed[0], 'small hashed path');
    const large = assertDefined(hashed[1], 'large hashed path');
    const print = assertDefined(hashed[2], 'print hashed path');
    expect(html).toContain(
      `src="${small}" srcset="${small} 416w, ${large} 768w"`,
    );
    expect(html).toContain(`srcset="data:,/example 1x, ${large}?v=a,b 2x"`);
    expect(html).toContain(`media="print" srcset="${print}"`);
    expect(await Bun.file(join(site, large)).text()).toBe(paths[1]);
    expect(await Bun.file(join(site, print)).text()).toBe(paths[2]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('emits Brotli and gzip pre-compressed assets and sorted Lighttpd config', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'precompress-'));
  const src = join(work, 'public_html');
  const out = join(work, 'build');
  const site = join(out, 'public_html');
  const compressed = join(out, 'compressed');
  const body =
    '<p>Repeated compressible content for Brotli and gzip.</p>'.repeat(6);
  try {
    await Bun.write(
      join(src, 'index.html'),
      `<!doctype html><title>Root</title>${body}`,
    );
    await Bun.write(join(src, '404.shtml'), `<h1>Root 404</h1>${body}`);
    await Bun.write(join(src, 'en', '404.shtml'), `<h1>EN 404</h1>${body}`);
    await Bun.write(
      join(src, 'en', 'about.shtml'),
      '<link rel="stylesheet" href="/assets/styles/main.css">' +
        '<script type="module" src="/assets/scripts/app.ts"></script>' +
        '<img src="/assets/images/photo.webp">' +
        body,
    );
    await Bun.write(join(src, 'fr', 'about.shtml'), `<h1>À propos</h1>${body}`);
    await Bun.write(
      join(src, 'en', 'projects', 'projects.shtml'),
      `<h1>Projects</h1>${body}`,
    );
    await Bun.write(
      join(src, 'assets', 'styles', 'main.css'),
      '.icon { background-image: url("../images/sprite.svg"); }\n' +
        '.card { margin: 1rem; padding: 1rem; display: block; }\n'.repeat(6),
    );
    await Bun.write(
      join(src, 'assets', 'scripts', 'app.ts'),
      'export const greet = (name: string): string => `Hello ${name}, welcome to the portfolio site!`;\n' +
        'console.log(greet("visitor"), greet("guest"), greet("reader"));\n'.repeat(
          4,
        ),
    );
    await Bun.write(
      join(src, 'assets', 'images', 'sprite.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg">' +
        '<path d="M0 0h10v10H0z"/>'.repeat(10) +
        '</svg>',
    );
    await Bun.write(
      join(src, 'assets', 'images', 'photo.webp'),
      'RIFF0000WEBP' + 'a'.repeat(200),
    );
    await Bun.write(
      join(src, 'favicon.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg">' +
        '<rect width="16" height="16"/>'.repeat(8) +
        '</svg>',
    );
    await Bun.write(join(src, 'favicon-tiny.svg'), '<svg/>');

    await bundle(src, out);

    const manifest = (await Bun.file(
      join(out, 'bun', 'public_html.manifest.json'),
    ).json()) as BundleManifest;
    const cssUrl = assertDefined(
      manifest.assets['/assets/styles/main.css'],
      'main.css asset',
    );
    const jsUrl = assertDefined(
      manifest.assets['/assets/scripts/app.ts'],
      'app.ts asset',
    );
    const svgUrl = assertDefined(
      manifest.assets['/assets/images/sprite.svg'],
      'sprite.svg asset',
    );
    const webpUrl = assertDefined(
      manifest.assets['/assets/images/photo.webp'],
      'photo.webp asset',
    );

    for (const pathname of [
      '/index.html',
      '/en/about.html',
      '/fr/about.html',
      '/en/projects/projects.html',
      cssUrl,
      jsUrl,
      svgUrl,
      '/favicon.svg',
    ]) {
      const raw = await Bun.file(join(site, pathname)).bytes();
      const br = await Bun.file(join(compressed, 'br', pathname)).bytes();
      const gz = await Bun.file(join(compressed, 'gz', pathname)).bytes();
      expect(br.byteLength, `br ${pathname}`).toBeLessThan(raw.byteLength);
      expect(gz.byteLength, `gz ${pathname}`).toBeLessThan(raw.byteLength);
      expect(
        new Uint8Array(brotliDecompressSync(br)),
        `br decode ${pathname}`,
      ).toEqual(raw);
      expect(Bun.gunzipSync(gz), `gz decode ${pathname}`).toEqual(raw);
    }

    for (const excluded of [
      '/404.html',
      '/en/404.html',
      webpUrl,
      '/favicon-tiny.svg',
    ]) {
      expect(
        await Bun.file(join(compressed, 'br', excluded)).exists(),
        `br excludes ${excluded}`,
      ).toBe(false);
      expect(
        await Bun.file(join(compressed, 'gz', excluded)).exists(),
        `gz excludes ${excluded}`,
      ).toBe(false);
    }

    const siteEntries = await readdir(site);
    expect(siteEntries).not.toContain('precompressed.conf');

    const conf = await Bun.file(join(compressed, 'precompressed.conf')).text();
    expect(conf).toContain('$REQUEST_HEADER["Range"] == ""');
    expect(conf).toContain('$REQUEST_HEADER["Accept-Encoding"] !~ ";"');
    expect(conf).toContain(
      '"Cache-Control" => "public, no-cache, no-transform"',
    );
    expect(conf).toContain(
      '"Cache-Control" => "public, max-age=604800, immutable"',
    );
    expect(conf).toContain('"Cache-Control" => "public, no-cache"');
    expect(conf).toContain('"Content-Encoding" => "br"');
    expect(conf).toContain('"Content-Encoding" => "gzip"');
    expect(conf.indexOf('"Content-Encoding" => "br"')).toBeLessThan(
      conf.indexOf('"Content-Encoding" => "gzip"'),
    );
    expect(conf).not.toContain('404.html');
    expect(conf).not.toContain('favicon-tiny.svg');

    // Longer URLs must precede shorter prefixes, with equal lengths ordered lexicographically.
    const projectsIdx = conf.indexOf('"/en/projects/" =>');
    const enAboutIdx = conf.indexOf('"/en/about" =>');
    const frAboutIdx = conf.indexOf('"/fr/about" =>');
    const enIdx = conf.indexOf('"/en/" =>');
    const frIdx = conf.indexOf('"/fr/" =>');
    const rootIdx = conf.indexOf('"/" =>');
    expect(projectsIdx).toBeGreaterThan(-1);
    expect(projectsIdx).toBeLessThan(enAboutIdx);
    expect(enAboutIdx).toBeLessThan(frAboutIdx);
    expect(frAboutIdx).toBeLessThan(enIdx);
    expect(enIdx).toBeLessThan(frIdx);
    expect(frIdx).toBeLessThan(rootIdx);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('rejects concurrent mutual SSI include cycles instead of deadlocking', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'cycle-'));
  const src = join(work, 'public_html');
  const out = join(work, 'build');
  try {
    await Bun.write(join(src, '1.webp'), 'one');
    await Bun.write(join(src, '2.webp'), 'two');
    await Bun.write(join(src, 'a.shtml'), '<!--#include virtual="/_x.html"-->');
    await Bun.write(join(src, 'b.shtml'), '<!--#include virtual="/_y.html"-->');
    await Bun.write(
      join(src, '_x.html'),
      '<img src="/1.webp"><!--#include virtual="/_y.html"-->',
    );
    await Bun.write(
      join(src, '_y.html'),
      '<img src="/2.webp"><!--#include virtual="/_x.html"-->',
    );

    await expect(bundle(src, out)).rejects.toThrow('Recursive SSI include');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test('injects the release and build version into [data-site-version] across SSI fragments', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'site-version-'));
  const src = join(work, 'public_html');
  const out = join(work, 'build');
  const site = join(out, 'public_html');
  const versionPath = join(work, 'version.txt');
  const previousOid = Bun.env['PROJECT_GIT_OID'];
  const gitEnv: Record<string, string | undefined> = {
    PATH: process.env['PATH'],
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };

  function git(...args: string[]): string {
    const { exitCode, stdout, stderr } = Bun.spawnSync(['git', ...args], {
      cwd: work,
      env: gitEnv,
    });
    expect(exitCode, stderr.toString()).toBe(0);
    return stdout.toString().trim();
  }

  async function expectVersion(
    expectedRelease: string,
    expectedVersion: string,
    revision?: string,
  ): Promise<void> {
    if (revision === undefined) delete Bun.env['PROJECT_GIT_OID'];
    else Bun.env['PROJECT_GIT_OID'] = revision;

    const built = await bundle(src, out, { versionPath });
    expect(built).toBe(expectedVersion);

    const enHtml = await Bun.file(join(site, 'en', 'index.html')).text();
    const frHtml = await Bun.file(join(site, 'fr', 'index.html')).text();
    for (const [label, html] of [
      ['en', enHtml],
      ['fr', frHtml],
    ] as const) {
      expect(html, label).not.toContain('data-site-version');
      expect(html, label).toContain(
        `<small class="site-version" title="${expectedVersion}">${expectedRelease}</small>`,
      );
    }
    expect(enHtml).toContain(
      `<span class="badge" title="${expectedVersion}">${expectedRelease}</span>`,
    );
    expect(enHtml).not.toContain('>dev<');
  }

  try {
    await Bun.write(join(work, '.gitignore'), '/build/\n');
    await Bun.write(
      join(src, '_footer.html'),
      '<footer><small class="site-version" data-site-version></small></footer>',
    );
    await Bun.write(
      join(src, 'en', 'index.shtml'),
      '<main><span class="badge" data-site-version>dev</span></main>' +
        '<!--#include virtual="/_footer.html"-->',
    );
    await Bun.write(
      join(src, 'fr', 'index.shtml'),
      '<main>Accueil</main><!--#include virtual="/_footer.html"-->',
    );

    await Bun.write(versionPath, 'v1.4.2\n');
    await expectVersion('v1.4.2', '1.4.2+unknown');
    await expectVersion('v1.4.2', '1.4.2+abc1234', 'abc1234');

    await Bun.write(versionPath, 'v2.3.4-rc.1\n');
    git('init', '--quiet');
    git('add', '.');
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '--quiet',
      '-m',
      'fixture',
    );
    const oid = git('rev-parse', '--short', 'HEAD');
    await expectVersion('v2.3.4-rc.1', `2.3.4-rc.1+${oid}`, 'abc1234');

    await Bun.write(join(src, 'en', 'dirty.html'), '<p>Dirty</p>');
    await expectVersion('v2.3.4-rc.1', `2.3.4-rc.1+${oid}.dirty`);
  } finally {
    if (previousOid === undefined) delete Bun.env['PROJECT_GIT_OID'];
    else Bun.env['PROJECT_GIT_OID'] = previousOid;
    await rm(work, { recursive: true, force: true });
  }
});
