import { expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { bundle } from '../src/internal/bundle.mjs';

const scratch = resolve(import.meta.dir, '../../../.cache/bundle-tests');

test.each(['directory', 'manifest', 'publisher'])(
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
      async (path, data, options) => {
        await write(image, 'Changed asset');
        return write(path, data, options);
      },
    );
    try {
      await bundle(src, out);
    } finally {
      copies.mockRestore();
    }

    const manifest = await Bun.file(
      join(out, 'bun', 'public_html.manifest.json'),
    ).json();
    const url = manifest.assets['/images/cover.webp'];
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

test('builds contact affordances and assets for the selected profile', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'contact-'));
  const src = join(work, 'public_html');
  const out = join(work, 'build');
  const page = Bun.file(join(out, 'public_html', 'en', 'contact.html'));
  const script = join(src, 'assets', 'contact.mjs');
  try {
    await Bun.write(
      join(src, 'en', 'contact.shtml'),
      '<!--#include virtual="/en/_contact-{profile}.html"-->',
    );
    await Bun.write(
      join(src, 'en', '_contact-%7Bprofile%7D.html'),
      '<form id="contact-form"></form>',
    );
    await Bun.write(
      join(src, 'en', '_contact-static.html'),
      '<p id="contact-details">Links</p>',
    );
    await Bun.write(
      join(src, 'en', '_contact-full.html'),
      '<form id="contact-form"></form>' +
        '<script type="module" src="/assets/contact.mjs"></script>',
    );

    await Bun.write(join(src, 'en', 'submit.php'), '<?php echo 1;');
    const php = Bun.file(join(out, 'public_html', 'en', 'submit.php'));
    const runtimeConfig = Bun.file(join(out, 'runtime', 'contact.json'));

    // The frontend controller does not belong to the static build's asset graph.
    await bundle(src, out, { profile: 'static' });
    expect((await page.text()).trim()).toBe(
      '<p id="contact-details">Links</p>',
    );
    expect(await php.exists()).toBe(false);
    expect(await runtimeConfig.exists()).toBe(false);

    await Bun.write(script, 'console.log("contact");');
    await bundle(src, out, { profile: 'full' });
    expect(await runtimeConfig.text()).toBe('{"recaptchaSiteKey":""}\n');

    await bundle(src, out, {
      profile: 'full',
      recaptchaSiteKey: 'public-fixture',
    });
    const html = await page.text();
    expect(html).not.toContain('data-recaptcha-site-key');
    expect(html).not.toContain('public-fixture');
    expect(html).toMatch(/src="\/assets\/[a-z0-9]+\.min\.js"/);
    expect(html).not.toContain('contact-details');
    expect(await php.exists()).toBe(true);
    expect(await runtimeConfig.text()).toBe(
      '{"recaptchaSiteKey":"public-fixture"}\n',
    );

    await bundle(src, out, { profile: 'static' });
    expect(await runtimeConfig.exists()).toBe(false);
    await expect(bundle(src, out, { profile: 'typo' })).rejects.toThrow(
      'Unknown site profile',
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

    async function spritePath() {
      const html = await Bun.file(join(site, 'en', 'index.html')).text();
      expect(html).toContain('<span>Icons</span>');
      expect(html).not.toContain(' note -->');
      expect(html).toContain('<!--! Attribution -->');
      expect(await Bun.file(join(site, 'fr', 'index.html')).text()).toBe(html);
      expect(await Bun.file(join(site, '_icons.html')).exists()).toBe(false);
      const cssUrl = html.match(/href="([^"]+\.min\.css)"/)[1];
      const css = await Bun.file(join(site, cssUrl)).text();
      expect(css).not.toContain('Source comment');
      expect(css).toMatch(/url\(["']?[^"')]+\.svg["']?\)/);
      const url = css.match(/url\(["']?([^"')]+\.svg)["']?\)/)[1];
      return join(site, new URL(url, `https://example.test${cssUrl}`).pathname);
    }

    const reads = spyOn(Bun, 'file');
    try {
      await bundle(src, out);
      expect(
        reads.mock.calls.filter(([file]) => file === join(src, '_icons.html')),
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
  ];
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
    const [small, large, print] = paths.map((path) => {
      const digest = new Bun.CryptoHasher('sha256').update(path).digest('hex');
      return `/assets/${digest.slice(0, 8)}.${path.split('.').at(-1)}`;
    });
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
        '<script type="module" src="/assets/scripts/app.mjs"></script>' +
        '<img src="/assets/images/photo.webp">' +
        body,
    );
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
      join(src, 'assets', 'scripts', 'app.mjs'),
      'export const greet = (name) => `Hello ${name}, welcome to the portfolio site!`;\n' +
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

    await bundle(src, out, { profile: 'static' });

    const manifest = await Bun.file(
      join(out, 'bun', 'public_html.manifest.json'),
    ).json();
    const cssUrl = manifest.assets['/assets/styles/main.css'];
    const jsUrl = manifest.assets['/assets/scripts/app.mjs'];
    const svgUrl = manifest.assets['/assets/images/sprite.svg'];
    const webpUrl = manifest.assets['/assets/images/photo.webp'];

    for (const pathname of [
      '/index.html',
      '/en/about.html',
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
      expect(brotliDecompressSync(br), `br decode ${pathname}`).toEqual(raw);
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

    // Longer URLs must precede shorter prefixes so alias.url never shadows them.
    const projectsIdx = conf.indexOf('"/en/projects/" =>');
    const aboutIdx = conf.indexOf('"/en/about" =>');
    const enIdx = conf.indexOf('"/en/" =>');
    const rootIdx = conf.indexOf('"/" =>');
    expect(projectsIdx).toBeGreaterThan(-1);
    expect(projectsIdx).toBeLessThan(aboutIdx);
    expect(aboutIdx).toBeLessThan(enIdx);
    expect(enIdx).toBeLessThan(rootIdx);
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

test('injects the release and build version into [data-site-version] across profiles and SSI fragments', async () => {
  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'site-version-'));
  const src = join(work, 'public_html');
  const out = join(work, 'build');
  const site = join(out, 'public_html');
  const versionPath = join(work, 'version.txt');
  const previousOid = Bun.env.PROJECT_GIT_OID;
  const gitEnv = {
    PATH: process.env.PATH,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };

  function git(...args) {
    const { exitCode, stdout, stderr } = Bun.spawnSync(['git', ...args], {
      cwd: work,
      env: gitEnv,
    });
    expect(exitCode, stderr.toString()).toBe(0);
    return stdout.toString().trim();
  }

  async function expectVersion(expectedRelease, expectedVersion, revision) {
    if (revision === undefined) delete Bun.env.PROJECT_GIT_OID;
    else Bun.env.PROJECT_GIT_OID = revision;

    for (const profile of ['full', 'static']) {
      const built = await bundle(src, out, { profile, versionPath });
      expect(built, profile).toBe(expectedVersion);

      const enHtml = await Bun.file(join(site, 'en', 'index.html')).text();
      const frHtml = await Bun.file(join(site, 'fr', 'index.html')).text();
      for (const [label, html] of [
        [`${profile} en`, enHtml],
        [`${profile} fr`, frHtml],
      ]) {
        expect(html, label).not.toContain('data-site-version');
        expect(html, label).toContain(
          `<small class="site-version" title="${expectedVersion}">${expectedRelease}</small>`,
        );
      }
      expect(enHtml, profile).toContain(
        `<span class="badge" title="${expectedVersion}">${expectedRelease}</span>`,
      );
      expect(enHtml, profile).not.toContain('>dev<');
    }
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
    if (previousOid === undefined) delete Bun.env.PROJECT_GIT_OID;
    else Bun.env.PROJECT_GIT_OID = previousOid;
    await rm(work, { recursive: true, force: true });
  }
});
