import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { bundle } from '../src/internal/bundle.mjs';

test('publishes and refreshes one hashed sprite from a shared stylesheet', async () => {
  const scratch = join(globalThis.root, '.cache', 'bundle-tests');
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

    await bundle(src, out);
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
