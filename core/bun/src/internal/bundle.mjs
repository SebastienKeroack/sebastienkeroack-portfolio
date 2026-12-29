import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import {
  basename,
  dirname,
  extname,
  join,
  posix,
  relative,
  resolve,
  sep,
} from 'node:path';
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib';
import {
  createCssObfuscator,
  rewriteClassAttr,
  rewriteCss,
  rewriteJs,
  rewriteStyleAttr,
} from './obfuscate-css.mjs';
import { buildVersion } from './version.mjs';

const siteOrigin = 'https://sebastienkeroack.com';
const compressibleExtensions = new Set([
  '.html',
  '.css',
  '.js',
  '.mjs',
  '.svg',
]);
const immutableAssetPattern =
  /^\/assets\/(?:.+\/)?(?:[0-9a-z]{8}\.min\.(?:css|m?js)|[0-9a-f]{8}\.svg)$/i;
const faviconSvgPattern = /(?:^|\/)favicon[^/]*\.svg$/i;
const compressionEncodings = [
  [
    'br',
    'br',
    (raw) =>
      brotliCompressSync(raw, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
      }),
  ],
  ['gzip', 'gz', (raw) => Bun.gzipSync(raw, { level: 9 })],
];
const pages = new Bun.Glob('**/[^_]*.{html,shtml,php}');
const publicFiles = new Bun.Glob(
  '**/{.htaccess,healthz,favicon*.{ico,jpeg,png,svg}}',
);
const bundleEntries = new Map([
  ['.css', ['loader', 'css']],
  ['.js', ['kind', 'entry-point']],
  ['.mjs', ['kind', 'entry-point']],
]);
const inlineScriptSelector =
  'script:not([src]):not([type]), script[type="module"]:not([src]), script[type="text/javascript"]:not([src])';
const inlineScript = new Bun.Transpiler({
  loader: 'js',
  minifyIdentifiers: true,
  minifySyntax: true,
  minifyWhitespace: true,
});
const assetAttributes = {
  'img[src], script[src]': 'src',
  'link[rel="stylesheet"], link[rel="icon"], link[rel="apple-touch-icon"]':
    'href',
  'meta[property="og:image"]': 'content',
};

function sitePath(root, file) {
  return '/' + relative(root, file).split(sep).join('/');
}

function findIncludeCycle(includes, from, target) {
  const stack = [[from, [from]]];
  const seen = new Set();
  while (stack.length > 0) {
    const [node, path] = stack.pop();
    if (node === target) return path;
    if (seen.has(node)) continue;
    seen.add(node);
    for (const neighbor of includes.get(node) ?? [])
      stack.push([neighbor, [...path, neighbor]]);
  }
  return null;
}

async function renderPage(src, pathname, asset, options) {
  const path = join(src, pathname);
  const php = extname(path) === '.php';
  const references = new Set();
  const rewriter = new globalThis.HTMLRewriter();

  rewriter.on('[data-site-version]', {
    element(element) {
      element.removeAttribute('data-site-version');
      element.setAttribute('title', options.version);
      element.setInnerContent(options.release);
    },
  });

  async function rewriteUrl(value) {
    if (
      !value ||
      (!value.startsWith('/') && !value.startsWith(siteOrigin + '/'))
    )
      return value;
    const url = new URL(value, siteOrigin);
    if (url.origin !== siteOrigin) return value;
    references.add(url.pathname);
    const prefix = value.startsWith('/') ? '' : url.origin;
    return prefix + (await asset(url.pathname)) + url.search + url.hash;
  }

  for (const [selector, attribute] of Object.entries(assetAttributes))
    rewriter.on(selector, {
      async element(element) {
        if (element.removed) return;
        const value = element.getAttribute(attribute);
        const rewritten = await rewriteUrl(value);
        if (rewritten !== value) element.setAttribute(attribute, rewritten);
      },
    });

  rewriter.on('img[srcset], source[srcset]', {
    async element(element) {
      const srcset = element.getAttribute('srcset');
      let rewritten = '';
      let end = 0;
      // A URL can contain commas. Only a trailing comma separates candidates.
      for (const match of srcset.matchAll(
        /(?:^|(?<=,))[\t\n\f\r ]*([^,\t\n\f\r ][^\t\n\f\r ]*)/g,
      )) {
        const url = match[1].replace(/,+$/, '');
        const start = match.index + match[0].length - match[1].length;
        rewritten += srcset.slice(end, start) + (await rewriteUrl(url));
        end = start + url.length;
      }
      rewritten += srcset.slice(end);
      if (rewritten !== srcset) element.setAttribute('srcset', rewritten);
    },
  });

  if (!php) {
    rewriter.onDocument({
      async comments(comment) {
        if (!/^\s*(?:[#!]|\[)/.test(comment.text)) return comment.remove();
        const include = comment.text.match(
          /^#include\s+virtual=["'](\/(?!\/)[^"']+)["']\s*$/,
        );
        if (!include) return;
        const next = new URL(include[1], siteOrigin).pathname;
        const cycle = findIncludeCycle(options.includes, next, pathname);
        if (cycle)
          throw new Error(
            `Recursive SSI include: ${[pathname, ...cycle].join(' → ')}`,
          );
        options.includes
          .getOrInsertComputed(pathname, () => new Set())
          .add(next);
        const fragment = await options.fragments.getOrInsertComputed(next, () =>
          renderPage(src, next, asset, options),
        );
        for (const reference of fragment.references) references.add(reference);
        comment.replace(fragment.html, { html: true });
      },
    });

    let script = '';
    rewriter.on(inlineScriptSelector, {
      async text(chunk) {
        script += chunk.text;
        if (!chunk.lastInTextNode) {
          chunk.remove();
          return;
        }
        const source = script.trim();
        script = '';
        if (!source) return;
        let code = inlineScript.transformSync(source);
        for (const { path } of inlineScript.scanImports(code)) {
          const rewritten = await rewriteUrl(path);
          if (rewritten !== path)
            code = code.replaceAll(
              JSON.stringify(path),
              JSON.stringify(rewritten),
            );
        }
        chunk.replace(
          code.replace(/<\/script/gi, (tag) => tag.replace('/', '\\/')),
          { html: true },
        );
      },
    });
  }

  const html = await rewriter.transform(new Response(Bun.file(path))).text();
  return { html, references: [...references] };
}

function remapBundledUrl(value, finalAssetUrls) {
  if (!value || (!value.startsWith('/') && !value.startsWith(siteOrigin + '/')))
    return value;
  const url = new URL(value, siteOrigin);
  if (url.origin !== siteOrigin) return value;
  const mapped = finalAssetUrls.get(url.pathname);
  if (!mapped) return value;
  const prefix = value.startsWith('/') ? '' : url.origin;
  return prefix + mapped + url.search + url.hash;
}

function scanPageHooks(html, { php }) {
  const styles = [];
  const scripts = [];
  const classAttrs = [];
  const styleAttrs = [];
  const rewriter = new globalThis.HTMLRewriter()
    .on('[class]', {
      element(element) {
        const value = element.getAttribute('class');
        if (value) classAttrs.push(value);
      },
    })
    .on('[style]', {
      element(element) {
        const value = element.getAttribute('style');
        if (value) styleAttrs.push(value);
      },
    });

  if (!php) {
    let styleText = '';
    rewriter.on('style', {
      text(chunk) {
        styleText += chunk.text;
        if (!chunk.lastInTextNode) return;
        if (styleText.trim()) styles.push(styleText);
        styleText = '';
      },
    });

    let scriptText = '';
    rewriter.on(inlineScriptSelector, {
      text(chunk) {
        scriptText += chunk.text;
        if (!chunk.lastInTextNode) return;
        if (scriptText.trim()) scripts.push(scriptText);
        scriptText = '';
      },
    });
  }

  rewriter.transform(html);
  return { styles, scripts, classAttrs, styleAttrs };
}

function finalizePageHtml(html, { php, finalAssetUrls, cssMap }) {
  const rewriter = new globalThis.HTMLRewriter();

  for (const [selector, attribute] of Object.entries(assetAttributes))
    rewriter.on(selector, {
      element(element) {
        if (element.removed) return;
        const value = element.getAttribute(attribute);
        const rewritten = remapBundledUrl(value, finalAssetUrls);
        if (rewritten !== value) element.setAttribute(attribute, rewritten);
      },
    });

  if (cssMap.classes.size > 0)
    rewriter.on('[class]', {
      element(element) {
        const value = element.getAttribute('class');
        const rewritten = rewriteClassAttr(value, cssMap);
        if (rewritten !== value) element.setAttribute('class', rewritten);
      },
    });

  if (cssMap.vars.size > 0 || cssMap.keyframes.size > 0)
    rewriter.on('[style]', {
      element(element) {
        const value = element.getAttribute('style');
        const rewritten = rewriteStyleAttr(value, cssMap);
        if (rewritten !== value) element.setAttribute('style', rewritten);
      },
    });

  if (!php) {
    if (cssMap.hasAny) {
      let styleText = '';
      rewriter.on('style', {
        text(chunk) {
          styleText += chunk.text;
          if (!chunk.lastInTextNode) {
            chunk.remove();
            return;
          }
          const source = styleText;
          styleText = '';
          if (!source.trim()) return;
          const rewritten = rewriteCss(source, cssMap);
          chunk.replace(
            rewritten.replace(/<\/style/gi, (tag) => tag.replace('/', '\\/')),
            { html: true },
          );
        },
      });
    }

    if (
      finalAssetUrls.size > 0 ||
      cssMap.classes.size > 0 ||
      cssMap.vars.size > 0
    ) {
      let scriptText = '';
      rewriter.on(inlineScriptSelector, {
        text(chunk) {
          scriptText += chunk.text;
          if (!chunk.lastInTextNode) {
            chunk.remove();
            return;
          }
          const source = scriptText;
          scriptText = '';
          if (!source.trim()) return;
          let code = rewriteJs(source, cssMap);
          if (finalAssetUrls.size > 0) {
            for (const { path } of inlineScript.scanImports(code)) {
              const rewritten = remapBundledUrl(path, finalAssetUrls);
              if (rewritten !== path)
                code = code.replaceAll(
                  JSON.stringify(path),
                  JSON.stringify(rewritten),
                );
            }
          }
          chunk.replace(
            code.replace(/<\/script/gi, (tag) => tag.replace('/', '\\/')),
            { html: true },
          );
        },
      });
    }
  }

  return rewriter.transform(html);
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/"/g, '\\"');
}

function escapeConf(value) {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function compareRoutes([a], [b]) {
  return (
    b.length - a.length ||
    (a < b ? -1
    : a > b ? 1
    : 0)
  );
}

function htmlRoutesForOutput(output) {
  if (/(?:^|\/)404\.html$/.test(output)) return [];
  if (output.endsWith('/index.html'))
    return [output.slice(0, -'index.html'.length)];
  const about = output.match(/^\/(en|fr)\/about\.html$/);
  if (about) return [`/${about[1]}/`, `/${about[1]}/about`];
  const directoryIndex = output.match(/^\/(en|fr)\/([^/]+)\/\2\.html$/);
  if (directoryIndex) return [`/${directoryIndex[1]}/${directoryIndex[2]}/`];
  return [];
}

function formatTierBlock(prefix, entries, cacheControl, encoding, dirName) {
  const sorted = [...entries].sort(compareRoutes);
  const condition =
    sorted.length === 1 ?
      `$HTTP["url"] == "${escapeConf(sorted[0][0])}"`
    : `$HTTP["url"] =~ "^(?:${sorted.map(([url]) => escapeRegex(url)).join('|')})$"`;
  const aliases = sorted
    .map(
      ([url, file]) =>
        `        "${escapeConf(url)}" => "/var/www/compressed/${dirName}${escapeConf(file)}"`,
    )
    .join(',\n');
  return [
    `      ${prefix}${condition} {`,
    '        alias.url := (',
    aliases,
    '        )',
    '        setenv.add-response-header = (',
    `          "Cache-Control" => "${cacheControl}",`,
    `          "Content-Encoding" => "${encoding}"`,
    '        )',
    '      }',
  ].join('\n');
}

function formatEncodingBranch(prefix, encoding, dirName, tiers) {
  const blocks = [];
  for (const [entries, cacheControl] of tiers) {
    if (entries.length === 0) continue;
    blocks.push(
      formatTierBlock(
        blocks.length === 0 ? '' : 'else ',
        entries,
        cacheControl,
        encoding,
        dirName,
      ),
    );
  }
  if (blocks.length === 0) return '';
  return [
    `    ${prefix}$REQUEST_HEADER["Accept-Encoding"] =~ "(?i)(?:^|,)[\\t ]*${encoding}(?:[\\t ]*,|$)" {`,
    ...blocks,
    '    }',
  ].join('\n');
}

async function emitPrecompressed(candidate, manifest, stagedCompressed) {
  const tierRoutes = [
    [[], 'public, no-cache, no-transform'],
    [[], 'public, max-age=604800, immutable'],
    [[], 'public, no-cache'],
  ];
  const files = new Set();

  for (const { output } of Object.values(manifest.pages)) {
    const routes = htmlRoutesForOutput(output);
    if (routes.length === 0) continue;
    files.add(output);
    for (const route of routes) tierRoutes[0][0].push([route, output]);
  }
  for (const built of new Set(Object.values(manifest.assets))) {
    if (!compressibleExtensions.has(extname(built).toLowerCase())) continue;
    if (faviconSvgPattern.test(built)) {
      files.add(built);
      tierRoutes[2][0].push([built, built]);
    } else if (immutableAssetPattern.test(built)) {
      files.add(built);
      tierRoutes[1][0].push([built, built]);
    }
  }

  const encoded = new Map(
    compressionEncodings.map(([encoding]) => [encoding, new Set()]),
  );
  await Promise.all(
    Array.from(files)
      .sort()
      .map(async (filePath) => {
        const raw = await Bun.file(join(candidate, filePath)).bytes();
        await Promise.all(
          compressionEncodings.map(async ([encoding, dirName, compress]) => {
            const compressed = compress(raw);
            if (compressed.byteLength >= raw.byteLength) return;
            await Bun.write(
              join(stagedCompressed, dirName, filePath),
              compressed,
            );
            encoded.get(encoding).add(filePath);
          }),
        );
      }),
  );

  const branches = [];
  for (const [encoding, dirName] of compressionEncodings) {
    const present = encoded.get(encoding);
    const branch = formatEncodingBranch(
      branches.length === 0 ? '' : 'else ',
      encoding,
      dirName,
      tierRoutes.map(([entries, cacheControl]) => [
        entries.filter(([, file]) => present.has(file)),
        cacheControl,
      ]),
    );
    if (branch) branches.push(branch);
  }

  const conf =
    branches.length === 0 ?
      ''
    : [
        '$REQUEST_HEADER["Range"] == "" {',
        '  $REQUEST_HEADER["Accept-Encoding"] !~ ";" {',
        ...branches,
        '  }',
        '}',
        '',
      ].join('\n');
  await Bun.write(join(stagedCompressed, 'precompressed.conf'), conf);
}

async function publishSite(directories, stagedManifest, manifest) {
  const [{ destination: primary }] = directories;
  const publication = join(dirname(primary), `.publish-${basename(primary)}`);
  await mkdir(publication);
  const moved = [];
  let retainBackup = false;
  try {
    for (const { name, staged, destination } of directories) {
      const backup = join(publication, name);
      let hadPrevious = true;
      try {
        await rename(destination, backup);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        hadPrevious = false;
      }
      const state = {
        staged,
        destination,
        backup,
        hadPrevious,
        installed: false,
      };
      moved.push(state);
      await rename(staged, destination);
      state.installed = true;
    }
    await rename(stagedManifest, manifest);
  } catch (error) {
    try {
      for (const state of moved.reverse()) {
        if (state.installed) await rename(state.destination, state.staged);
        if (state.hadPrevious) await rename(state.backup, state.destination);
      }
    } catch (restoreError) {
      retainBackup = true;
      throw new AggregateError(
        [error, restoreError],
        `Could not restore the previous site. Inspect ${publication}`,
        { cause: restoreError },
      );
    }
    throw error;
  } finally {
    if (!retainBackup) await rm(publication, { recursive: true, force: true });
  }
}

export async function bundle(
  src,
  out,
  {
    recaptchaSiteKey = '',
    versionPath = resolve(import.meta.dir, '../../../../version.txt'),
  } = {},
) {
  const version = await buildVersion(versionPath);
  const options = {
    release: `v${version.split('+', 1)[0]}`,
    version,
    fragments: new Map(),
    includes: new Map(),
  };
  const name = basename(src);
  await mkdir(out, { recursive: true });
  const work = await mkdtemp(join(out, '.site-'));
  const candidate = join(work, 'site');
  const manifest = { version, pages: {}, assets: {} };
  const published = new Map();
  const bundledAssets = new Map();
  const pageOutputs = new Set();

  function asset(pathname) {
    return published.getOrInsertComputed(pathname, buildAsset);
  }

  const externalImages = {
    name: 'portfolio-images',
    setup(build) {
      // Bun embeds CSS images by default. Keep the sprite separately cacheable.
      build.onResolve(
        { filter: /\.(?:ico|jpeg|jpg|png|svg|webp)(?:[?#]|$)/i },
        async (args) => {
          if (args.resolveDir === '' || /^(?:[\w+.-]+:|\/\/)/.test(args.path))
            return;
          const [, path, suffix] = args.path.match(/^([^?#]+)(.*)$/);
          const file =
            path.startsWith('/') ?
              join(src, path)
            : resolve(args.resolveDir, path);
          const pathname = sitePath(src, file);
          if (pathname.startsWith('/../')) return;
          return { path: (await asset(pathname)) + suffix, external: true };
        },
      );
    },
  };

  async function buildAsset(pathname) {
    const file = join(src, pathname);
    const extension = extname(file);
    const output = bundleEntries.get(extension);
    if (output) {
      const { outputs } = await Bun.build({
        entrypoints: [file],
        root: src,
        target: 'browser',
        minify: true,
        naming: '[dir]/[hash].min.[ext]',
        publicPath: '/',
        plugins: [externalImages],
        write: false,
      });
      const [attribute, value] = output;
      const entry = outputs.find((artifact) => artifact[attribute] === value);
      bundledAssets.set(pathname, {
        ext: extname(entry.path),
        code: await entry.text(),
      });
      return pathname;
    }

    const input = Bun.file(file);
    if (publicFiles.match(pathname.slice(1))) {
      const data =
        basename(file) === '.htaccess' ?
          (await input.text()).replaceAll('.shtml', '.html')
        : input;
      await Bun.write(join(candidate, pathname), data);
      return pathname;
    }

    const bytes = await input.bytes();
    const hash = Bun.CryptoHasher.hash('sha256', bytes, 'hex').slice(0, 8);
    const built = posix.join(posix.dirname(pathname), hash + extension);
    await Bun.write(join(candidate, built), bytes);
    return built;
  }

  try {
    const publicEntries = Array.from(
      publicFiles.scanSync({ cwd: src, dot: true }),
    ).sort();
    const pageEntries = [];
    for (const file of Array.from(pages.scanSync({ cwd: src })).sort()) {
      const pathname = '/' + file.split(sep).join('/');
      const output = pathname.replace(/\.shtml$/, '.html');
      if (pageOutputs.has(output))
        throw new Error(`Multiple pages publish ${output}`);
      pageOutputs.add(output);
      pageEntries.push([pathname, output]);
    }
    const [, renderedPages] = await Promise.all([
      Promise.all(
        publicEntries.map((file) => asset('/' + file.split(sep).join('/'))),
      ),
      Promise.all(
        pageEntries.map(async ([pathname, output]) => {
          const page = await renderPage(src, pathname, asset, options);
          return [pathname, output, page];
        }),
      ),
    ]);

    const bundledPaths = Array.from(bundledAssets.keys()).sort();
    const obfuscator = createCssObfuscator();
    const scannedPages = renderedPages.map(([pathname, , page]) =>
      scanPageHooks(page.html, { php: extname(pathname) === '.php' }),
    );
    for (const pathname of bundledPaths) {
      const entry = bundledAssets.get(pathname);
      if (entry.ext === '.css') obfuscator.collectCss(entry.code);
    }
    for (const { styles } of scannedPages)
      for (const style of styles) obfuscator.collectCss(style);
    for (const pathname of bundledPaths) {
      const entry = bundledAssets.get(pathname);
      if (entry.ext !== '.css') obfuscator.collectJs(entry.code);
    }
    for (const { scripts } of scannedPages)
      for (const script of scripts) obfuscator.collectJs(script);
    for (const { styleAttrs } of scannedPages)
      for (const style of styleAttrs) obfuscator.collectStyleAttr(style);
    for (const { classAttrs } of scannedPages)
      for (const classAttr of classAttrs)
        obfuscator.collectHtmlClasses(classAttr);
    const cssMap = obfuscator.finalize();

    const finalAssetUrls = new Map();
    await Promise.all(
      bundledPaths.map(async (pathname) => {
        const entry = bundledAssets.get(pathname);
        const rewritten =
          entry.ext === '.css' ?
            rewriteCss(entry.code, cssMap)
          : rewriteJs(entry.code, cssMap);
        const bytes = Buffer.from(rewritten);
        const hash = Bun.CryptoHasher.hash('sha256', bytes, 'hex').slice(0, 8);
        const built = posix.join(
          posix.dirname(pathname),
          `${hash}.min${entry.ext}`,
        );
        await Bun.write(join(candidate, built), bytes);
        finalAssetUrls.set(pathname, built);
      }),
    );

    await Promise.all(
      renderedPages.map(async ([pathname, output, page]) => {
        const html =
          finalAssetUrls.size > 0 || cssMap.hasAny ?
            finalizePageHtml(page.html, {
              php: extname(pathname) === '.php',
              finalAssetUrls,
              cssMap,
            })
          : page.html;
        await Bun.write(join(candidate, output), html);
      }),
    );

    for (const [pathname, output, page] of renderedPages)
      manifest.pages[pathname] = { output, assets: page.references };
    for (const pathname of Array.from(published.keys()).sort())
      manifest.assets[pathname] =
        finalAssetUrls.get(pathname) ?? (await published.get(pathname));
    manifest.css = cssMap.toManifest();

    const stagedCompressed = join(work, 'compressed');
    await emitPrecompressed(candidate, manifest, stagedCompressed);

    const stagedRuntime = join(work, 'runtime');
    await Bun.write(
      join(stagedRuntime, 'contact.json'),
      JSON.stringify({ recaptchaSiteKey }) + '\n',
    );

    const metadata = join(out, 'bun', name + '.manifest.json');
    const stagedManifest = join(work, 'manifest.json');
    await mkdir(dirname(metadata), { recursive: true });
    await Bun.write(stagedManifest, JSON.stringify(manifest, null, 2) + '\n');
    await publishSite(
      [
        { name: 'site', staged: candidate, destination: join(out, name) },
        {
          name: 'compressed',
          staged: stagedCompressed,
          destination: join(out, 'compressed'),
        },
        {
          name: 'runtime',
          staged: stagedRuntime,
          destination: join(out, 'runtime'),
        },
      ],
      stagedManifest,
      metadata,
    );
  } finally {
    await rm(work, { force: true, recursive: true });
  }
  return version;
}
