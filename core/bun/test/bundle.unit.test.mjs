import { expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { bundle } from '../src/internal/bundle.mjs';

const scratch = resolve(import.meta.dir, '../../../.cache/bundle-tests');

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
      '<form id="contact-form" data-recaptcha-site-key></form>' +
        '<script type="module" src="/assets/contact.mjs"></script>',
    );

    await Bun.write(join(src, 'en', 'submit.php'), '<?php echo 1;');
    const php = Bun.file(join(out, 'public_html', 'en', 'submit.php'));

    // The frontend controller does not belong to the static build's asset graph.
    await bundle(src, out, { profile: 'static' });
    expect((await page.text()).trim()).toBe(
      '<p id="contact-details">Links</p>',
    );
    expect(await php.exists()).toBe(false);

    await Bun.write(script, 'console.log("contact");');
    await bundle(src, out, {
      profile: 'full',
      recaptchaSiteKey: 'public-fixture',
    });
    const html = await page.text();
    expect(html).toContain('data-recaptcha-site-key="public-fixture"');
    expect(html).toMatch(/src="\/assets\/[a-z0-9]+\.min\.js"/);
    expect(html).not.toContain('contact-details');
    expect(await php.exists()).toBe(true);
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
  const include = '<!--#include virtual="/_icons.html"-->';
  try {
    await Bun.write(join(src, 'en', 'index.shtml'), include);
    await Bun.write(join(src, 'fr', 'index.shtml'), include);
    await Bun.write(
      join(src, '_icons.html'),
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
