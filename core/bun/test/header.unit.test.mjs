import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { bundle } from '../src/internal/bundle.mjs';

const root = resolve(import.meta.dir, '../../..');
const stylesDir = resolve(import.meta.dir, '../../public_html/assets/styles');
const scratch = join(root, '.cache', 'header-tests');

async function readStyles() {
  const [globalCss, headerCss, cookieCss] = await Promise.all([
    Bun.file(join(stylesDir, 'settings/global.css')).text(),
    Bun.file(join(stylesDir, 'skeleton/header.css')).text(),
    Bun.file(join(stylesDir, 'components/cookie-choices.css')).text(),
  ]);
  return { globalCss, headerCss, cookieCss };
}

test('global.css defines shared glassmorphism surface tokens, fallbacks, and accessible accents', async () => {
  const { globalCss } = await readStyles();

  expect(globalCss).toContain('--glass-bg: var(--bg-color-03);');
  expect(globalCss).toContain('--glass-filter: none;');
  expect(globalCss).toMatch(
    /--glass-border:\s*color-mix\(\s*in srgb,\s*var\(--font-color-01\) 18%,\s*transparent\s*\);/,
  );
  expect(globalCss).toContain('--glass-highlight:');
  expect(globalCss).toContain('--glass-shadow:');
  expect(globalCss).toContain('--accent-color: var(--primary-color);');
  expect(globalCss).toMatch(
    /html\[data-theme='dark'\][\s\S]*?--accent-color:\s*color-mix\(\s*in srgb,\s*var\(--primary-color\) 42%,\s*var\(--font-color-01\)\s*\);/,
  );
  expect(globalCss).toMatch(
    /html\[data-theme='light'\][\s\S]*?--accent-color:\s*color-mix\(\s*in srgb,\s*var\(--primary-color\) 72%,\s*var\(--font-color-01\)\s*\);/,
  );
  expect(globalCss).toMatch(
    /@supports \(backdrop-filter: blur\(1px\)\)[\s\S]*?--glass-bg:\s*color-mix\(\s*in srgb,\s*var\(--bg-color-03\) 76%,\s*transparent\s*\);[\s\S]*?--glass-filter:\s*blur\(16px\) saturate\(140%\);/,
  );
  expect(globalCss).toMatch(
    /@media \(prefers-reduced-transparency: reduce\)[\s\S]*?--glass-bg:\s*var\(--bg-color-03\);[\s\S]*?--glass-filter:\s*none;/,
  );
  const forcedColorsBlock = globalCss.match(
    /@media \(forced-colors: active\)\s*\{([\s\S]*?\n\})/,
  );
  expect(forcedColorsBlock).not.toBeNull();
  expect(forcedColorsBlock[1]).toContain('--glass-bg: Canvas;');
  expect(forcedColorsBlock[1]).toContain('--glass-border: CanvasText;');
  expect(forcedColorsBlock[1]).toContain('--glass-filter: none;');
  expect(forcedColorsBlock[1]).not.toContain('--glass-shadow');
  expect(forcedColorsBlock[1]).not.toContain('--glass-highlight');
  expect(forcedColorsBlock[1]).not.toContain('--glass-drawer-shadow');
});

test('header.css applies frosted glass on header::before without creating a backdrop-filter containing block on header', async () => {
  const { headerCss } = await readStyles();

  const headerTopDeclarations = headerCss.match(
    /^header\s*\{([\s\S]*?)(?=\n\s*&::before|\n\s*>)/m,
  );
  expect(headerTopDeclarations).not.toBeNull();
  const topRules = headerTopDeclarations[1].replace(/\/\*[\s\S]*?\*\//g, '');
  expect(topRules).not.toContain('backdrop-filter');
  expect(topRules).not.toContain('background-color');
  expect(topRules).not.toContain('box-shadow');

  expect(headerCss).toMatch(
    /&::before\s*\{[\s\S]*?backdrop-filter:\s*var\(--glass-filter\);[\s\S]*?background-color:\s*var\(--glass-bg\);[\s\S]*?border-bottom:\s*1px solid var\(--glass-border\);[\s\S]*?inset:\s*0;[\s\S]*?pointer-events:\s*none;[\s\S]*?position:\s*absolute;[\s\S]*?z-index:\s*-1;/,
  );
  expect(headerCss).toMatch(
    /&:has\(~ #cookie-choices:not\(\[hidden\]\)\)::before[\s\S]*?box-shadow:\s*none;/,
  );
  expect(headerCss).not.toContain('0 0 15px 5px rgb(0 0 0 / 25%)');
});

test('header.css styles the mobile frosted nav drawer, clean backdrop mask, accessible links, and media guards', async () => {
  const { headerCss } = await readStyles();

  expect(headerCss).not.toContain('-5px 5px 10px 0 var(--bg-color-03) inset');
  expect(headerCss).toMatch(
    /@media only screen and \(width <= 1023\.98px\)[\s\S]*?&:has\(> #header-nav-state:checked\)::before\s*\{[\s\S]*?box-shadow:\s*none;/,
  );
  expect(headerCss).toMatch(
    /@media only screen and \(width <= 1023\.98px\)[\s\S]*?>\s*nav\s*\{[\s\S]*?backdrop-filter:\s*var\(--glass-filter\);[\s\S]*?background-color:\s*var\(--glass-bg\);[\s\S]*?border-inline-start:\s*1px solid var\(--glass-border\);[\s\S]*?position:\s*fixed;/,
  );
  expect(headerCss).toMatch(
    /#header-nav-state:checked[\s\S]*?~\s*nav\s*\{[\s\S]*?box-shadow:\s*var\(--glass-drawer-shadow\);[\s\S]*?transform:\s*translateX\(calc\(0px - var\(--header-sidebar-width\)\)\);/,
  );
  expect(headerCss).toContain('color: var(--accent-color);');
  expect(headerCss).toContain('outline: 2px solid var(--accent-color);');
  expect(headerCss).toMatch(
    /@media only screen and \(width >= 1023\.99px\)[\s\S]*?>\s*a\.hyperlink-selected\s*\{[\s\S]*?text-decoration:\s*underline;/,
  );
  expect(headerCss).toContain('header:hover > a > .favicon');
  expect(headerCss).toContain('@media (prefers-reduced-motion: reduce)');
  expect(headerCss).toContain('@media (forced-colors: active)');
  expect(headerCss).toMatch(
    /@media print\s*\{[\s\S]*?header\s*\{[\s\S]*?display:\s*none;/,
  );
});

test('cookie-choices.css shares global glass surface tokens and bundled main.css preserves glassmorphism rules', async () => {
  const { cookieCss } = await readStyles();

  expect(cookieCss).toContain('backdrop-filter: var(--glass-filter);');
  expect(cookieCss).toContain('background: var(--glass-bg);');
  expect(cookieCss).toContain('border-bottom: 1px solid var(--glass-border);');
  expect(cookieCss).toContain('--cookie-active-color: var(--accent-color);');

  await mkdir(scratch, { recursive: true });
  const work = await mkdtemp(join(scratch, 'bundle-'));
  try {
    await bundle(join(root, 'core/public_html'), work);
    const manifest = await Bun.file(
      join(work, 'bun/public_html.manifest.json'),
    ).json();
    const mainCssPath = manifest.assets['/assets/styles/main.css'];
    const bundledCss = await Bun.file(
      join(work, 'public_html', mainCssPath),
    ).text();

    expect(bundledCss).toContain(
      `backdrop-filter:var(${manifest.css.vars['--glass-filter']})`,
    );
    expect(bundledCss).not.toContain('--glass-filter');
    expect(bundledCss).toContain('prefers-reduced-transparency:reduce');
    expect(bundledCss).toContain('forced-colors:active');
    expect(bundledCss).toContain('header:before');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
