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
import { promisify } from 'node:util';
import { brotliCompress, constants as zlibConstants } from 'node:zlib';
import {
  type CssManifest,
  type CssObfuscationMap,
  createCssObfuscator,
  rewriteClassAttr,
  rewriteCss,
  rewriteJs,
  rewriteStyleAttr,
} from './obfuscate-css.ts';
import { buildVersion } from './version.ts';

export interface BundleOptions {
  recaptchaSiteKey?: string | undefined;
  versionPath?: string | undefined;
}

export interface PageManifestEntry {
  output: string;
  assets: string[];
}

export interface SiteManifest {
  version: string;
  pages: Record<string, PageManifestEntry>;
  assets: Record<string, string>;
  css: CssManifest;
}

interface PageHooks {
  readonly styles: string[];
  readonly scripts: string[];
  readonly classAttrs: string[];
  readonly styleAttrs: string[];
}

interface RenderedPage {
  readonly html: string;
  readonly references: string[];
  readonly hooks: PageHooks;
}

interface RenderOptions {
  readonly release: string;
  readonly version: string;
  readonly fragments: Map<string, Promise<RenderedPage>>;
  readonly includes: Map<string, Set<string>>;
}

interface BundledAsset {
  readonly ext: string;
  readonly code: string;
}

interface PublishDirectory {
  readonly name: string;
  readonly staged: string;
  readonly destination: string;
}

interface MovedDirectory {
  readonly staged: string;
  readonly destination: string;
  readonly backup: string;
  readonly hadPrevious: boolean;
  installed: boolean;
}

type BundleEntryKind = 'css' | 'script';
type RouteAlias = readonly [url: string, file: string];
type CompressionEncoding = readonly [
  encoding: string,
  dirName: string,
  compress: (
    raw: Uint8Array<ArrayBuffer>,
  ) => Uint8Array<ArrayBufferLike> | Promise<Uint8Array<ArrayBufferLike>>,
];

const brotliCompressAsync = promisify(brotliCompress);
const textEncoder = new TextEncoder();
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
const compressionEncodings: readonly CompressionEncoding[] = [
  [
    'br',
    'br',
    (raw) =>
      brotliCompressAsync(raw, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
          [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
        },
      }),
  ],
  ['gzip', 'gz', (raw) => Bun.gzipSync(raw, { level: 9 })],
];
const pages = new Bun.Glob('**/[^_]*.{html,shtml,php}');
const publicFiles = new Bun.Glob(
  '**/{.htaccess,healthz,favicon*.{ico,jpeg,png,svg}}',
);
const bundleEntries = new Map<string, BundleEntryKind>([
  ['.css', 'css'],
  ['.js', 'script'],
  ['.mjs', 'script'],
  ['.ts', 'script'],
  ['.mts', 'script'],
]);
const inlineScriptSelector =
  'script:not([src]):not([type]), script[type="module"]:not([src]), script[type="text/javascript"]:not([src])';
const inlineScript = new Bun.Transpiler({
  loader: 'js',
  minifyWhitespace: true,
});
const assetAttributes: readonly (readonly [
  selector: string,
  attribute: string,
])[] = [
  ['img[src], script[src]', 'src'],
  [
    'link[rel="stylesheet"], link[rel="icon"], link[rel="apple-touch-icon"]',
    'href',
  ],
  ['meta[property="og:image"]', 'content'],
];

function sitePath(root: string, file: string): string {
  return '/' + relative(root, file).split(sep).join('/');
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT'
  );
}

function findIncludeCycle(
  includes: ReadonlyMap<string, ReadonlySet<string>>,
  from: string,
  target: string,
): string[] | null {
  const stack: (readonly [string, string[]])[] = [[from, [from]]];
  const seen = new Set<string>();
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    const [node, path] = item;
    if (node === target) return path;
    if (seen.has(node)) continue;
    seen.add(node);
    for (const neighbor of includes.get(node) ?? [])
      stack.push([neighbor, [...path, neighbor]]);
  }
  return null;
}

async function renderPage(
  src: string,
  pathname: string,
  asset: (pathname: string) => Promise<string>,
  options: RenderOptions,
): Promise<RenderedPage> {
  const path = join(src, pathname);
  const php = extname(path) === '.php';
  const references = new Set<string>();
  const styles: string[] = [];
  const scripts: string[] = [];
  const classAttrs: string[] = [];
  const styleAttrs: string[] = [];
  const rewriter = new HTMLRewriter();

  rewriter
    .on('[data-site-version]', {
      element(element) {
        element.removeAttribute('data-site-version');
        element.setAttribute('title', options.version);
        element.setInnerContent(options.release);
      },
    })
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

  async function rewriteUrl(value: string | null): Promise<string | null> {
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

  for (const [selector, attribute] of assetAttributes) {
    rewriter.on(selector, {
      async element(element) {
        if (element.removed) return;
        const value = element.getAttribute(attribute);
        const rewritten = await rewriteUrl(value);
        if (rewritten !== null && rewritten !== value)
          element.setAttribute(attribute, rewritten);
      },
    });
  }

  rewriter.on('img[srcset], source[srcset]', {
    async element(element) {
      const srcset = element.getAttribute('srcset');
      if (!srcset) return;
      let rewritten = '';
      let end = 0;
      // A URL can contain commas. Only a trailing comma separates candidates.
      for (const match of srcset.matchAll(
        /(?:^|(?<=,))[\t\n\f\r ]*([^,\t\n\f\r ][^\t\n\f\r ]*)/g,
      )) {
        const raw = match[1];
        if (raw === undefined) continue;
        const url = raw.replace(/,+$/, '');
        const start = match.index + match[0].length - raw.length;
        rewritten +=
          srcset.slice(end, start) + ((await rewriteUrl(url)) ?? url);
        end = start + url.length;
      }
      rewritten += srcset.slice(end);
      if (rewritten !== srcset) element.setAttribute('srcset', rewritten);
    },
  });

  if (!php) {
    rewriter.onDocument({
      async comments(comment) {
        if (!/^\s*(?:[#!]|\[)/.test(comment.text)) {
          comment.remove();
          return;
        }
        const include = comment.text.match(
          /^#include\s+virtual=["'](\/(?!\/)[^"']+)["']\s*$/,
        );
        const target = include?.[1];
        if (target === undefined) return;
        const next = new URL(target, siteOrigin).pathname;
        const cycle = findIncludeCycle(options.includes, next, pathname);
        if (cycle) {
          throw new Error(
            `Recursive SSI include: ${[pathname, ...cycle].join(' → ')}`,
          );
        }
        options.includes
          .getOrInsertComputed(pathname, () => new Set())
          .add(next);
        const fragment = await options.fragments.getOrInsertComputed(next, () =>
          renderPage(src, next, asset, options),
        );
        for (const reference of fragment.references) references.add(reference);
        styles.push(...fragment.hooks.styles);
        scripts.push(...fragment.hooks.scripts);
        classAttrs.push(...fragment.hooks.classAttrs);
        styleAttrs.push(...fragment.hooks.styleAttrs);
        comment.replace(fragment.html, { html: true });
      },
    });

    let styleText = '';
    rewriter.on('style', {
      text(chunk) {
        styleText += chunk.text;
        if (!chunk.lastInTextNode) return;
        if (styleText.trim()) styles.push(styleText);
        styleText = '';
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
        for (const { path: specifier } of inlineScript.scanImports(code)) {
          const rewritten = await rewriteUrl(specifier);
          if (rewritten !== null && rewritten !== specifier) {
            code = code.replaceAll(
              JSON.stringify(specifier),
              JSON.stringify(rewritten),
            );
          }
        }
        const escaped = code.replace(/<\/script/gi, (tag) =>
          tag.replace('/', '\\/'),
        );
        scripts.push(escaped);
        chunk.replace(escaped, { html: true });
      },
    });
  }

  const html = await rewriter.transform(new Response(Bun.file(path))).text();
  return {
    html,
    references: [...references],
    hooks: { styles, scripts, classAttrs, styleAttrs },
  };
}

function remapBundledUrl(
  value: string | null,
  finalAssetUrls: ReadonlyMap<string, string>,
): string | null {
  if (!value || (!value.startsWith('/') && !value.startsWith(siteOrigin + '/')))
    return value;
  const url = new URL(value, siteOrigin);
  if (url.origin !== siteOrigin) return value;
  const mapped = finalAssetUrls.get(url.pathname);
  if (mapped === undefined) return value;
  const prefix = value.startsWith('/') ? '' : url.origin;
  return prefix + mapped + url.search + url.hash;
}

function finalizePageHtml(
  html: string,
  {
    php,
    finalAssetUrls,
    cssMap,
  }: {
    php: boolean;
    finalAssetUrls: ReadonlyMap<string, string>;
    cssMap: CssObfuscationMap;
  },
): string {
  const rewriter = new HTMLRewriter();

  if (finalAssetUrls.size > 0) {
    for (const [selector, attribute] of assetAttributes) {
      rewriter.on(selector, {
        element(element) {
          if (element.removed) return;
          const value = element.getAttribute(attribute);
          const rewritten = remapBundledUrl(value, finalAssetUrls);
          if (rewritten !== null && rewritten !== value)
            element.setAttribute(attribute, rewritten);
        },
      });
    }
  }

  if (cssMap.classes.size > 0) {
    rewriter.on('[class]', {
      element(element) {
        const value = element.getAttribute('class');
        if (!value) return;
        const rewritten = rewriteClassAttr(value, cssMap);
        if (rewritten !== value) element.setAttribute('class', rewritten);
      },
    });
  }

  if (cssMap.vars.size > 0 || cssMap.keyframes.size > 0) {
    rewriter.on('[style]', {
      element(element) {
        const value = element.getAttribute('style');
        if (!value) return;
        const rewritten = rewriteStyleAttr(value, cssMap);
        if (rewritten !== value) element.setAttribute('style', rewritten);
      },
    });
  }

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
              if (rewritten !== null && rewritten !== path) {
                code = code.replaceAll(
                  JSON.stringify(path),
                  JSON.stringify(rewritten),
                );
              }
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

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/"/g, '\\"');
}

function escapeConf(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function compareRoutes([a]: RouteAlias, [b]: RouteAlias): number {
  return (
    b.length - a.length ||
    (a < b ? -1
    : a > b ? 1
    : 0)
  );
}

function htmlRoutesForOutput(output: string): string[] {
  if (/(?:^|\/)404\.html$/.test(output)) return [];
  if (output.endsWith('/index.html'))
    return [output.slice(0, -'index.html'.length)];
  const about = output.match(/^\/(en|fr)\/about\.html$/);
  if (about?.[1]) return [`/${about[1]}/`, `/${about[1]}/about`];
  const directoryIndex = output.match(/^\/(en|fr)\/([^/]+)\/\2\.html$/);
  if (directoryIndex?.[1] && directoryIndex[2])
    return [`/${directoryIndex[1]}/${directoryIndex[2]}/`];
  return [];
}

function formatTierBlock(
  prefix: string,
  entries: readonly RouteAlias[],
  cacheControl: string,
  encoding: string,
  dirName: string,
): string {
  const sorted = [...entries].sort(compareRoutes);
  const first = sorted[0];
  const condition =
    sorted.length === 1 && first !== undefined ?
      `$HTTP["url"] == "${escapeConf(first[0])}"`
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

function formatEncodingBranch(
  prefix: string,
  encoding: string,
  dirName: string,
  tiers: readonly (readonly [readonly RouteAlias[], string])[],
): string {
  const blocks: string[] = [];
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

async function emitPrecompressed(
  manifest: SiteManifest,
  stagedCompressed: string,
  contentByPath: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
): Promise<void> {
  const htmlTier: RouteAlias[] = [];
  const immutableTier: RouteAlias[] = [];
  const faviconTier: RouteAlias[] = [];
  const tierRoutes: readonly (readonly [RouteAlias[], string])[] = [
    [htmlTier, 'public, no-cache, no-transform'],
    [immutableTier, 'public, max-age=604800, immutable'],
    [faviconTier, 'public, no-cache'],
  ];
  const files = new Set<string>();

  for (const { output } of Object.values(manifest.pages)) {
    const routes = htmlRoutesForOutput(output);
    if (routes.length === 0) continue;
    files.add(output);
    for (const route of routes) htmlTier.push([route, output]);
  }
  for (const built of new Set(Object.values(manifest.assets))) {
    if (!compressibleExtensions.has(extname(built).toLowerCase())) continue;
    if (faviconSvgPattern.test(built)) {
      files.add(built);
      faviconTier.push([built, built]);
    } else if (immutableAssetPattern.test(built)) {
      files.add(built);
      immutableTier.push([built, built]);
    }
  }

  const encoded = new Map<string, Set<string>>(
    compressionEncodings.map(([encoding]) => [encoding, new Set<string>()]),
  );
  await Promise.all(
    Array.from(files)
      .sort()
      .map(async (filePath) => {
        const raw = contentByPath.get(filePath);
        if (raw === undefined) return;
        await Promise.all(
          compressionEncodings.map(async ([encoding, dirName, compress]) => {
            const compressed = await compress(raw);
            if (compressed.byteLength >= raw.byteLength) return;
            await Bun.write(
              join(stagedCompressed, dirName, filePath),
              compressed,
            );
            encoded.get(encoding)?.add(filePath);
          }),
        );
      }),
  );

  const branches: string[] = [];
  for (const [encoding, dirName] of compressionEncodings) {
    const present = encoded.get(encoding) ?? new Set<string>();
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

async function publishSite(
  directories: readonly [PublishDirectory, ...PublishDirectory[]],
  stagedManifest: string,
  manifest: string,
): Promise<void> {
  const [{ destination: primary }] = directories;
  const publication = join(dirname(primary), `.publish-${basename(primary)}`);
  await mkdir(publication);
  const moved: MovedDirectory[] = [];
  let retainBackup = false;
  try {
    for (const { name, staged, destination } of directories) {
      const backup = join(publication, name);
      let hadPrevious = true;
      try {
        await rename(destination, backup);
      } catch (error: unknown) {
        if (!isEnoent(error)) throw error;
        hadPrevious = false;
      }
      const state: MovedDirectory = {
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
  } catch (error: unknown) {
    try {
      for (const state of moved.reverse()) {
        if (state.installed) await rename(state.destination, state.staged);
        if (state.hadPrevious) await rename(state.backup, state.destination);
      }
    } catch (restoreError: unknown) {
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

function expectedBundleOutput(pathname: string, kind: BundleEntryKind): string {
  if (kind === 'css') return pathname;
  return pathname.slice(0, -extname(pathname).length) + '.js';
}

export async function bundle(
  src: string,
  out: string,
  {
    recaptchaSiteKey = '',
    versionPath = resolve(import.meta.dir, '../../../../version.txt'),
  }: BundleOptions = {},
): Promise<string> {
  const version = await buildVersion(versionPath);
  const options: RenderOptions = {
    release: `v${version.split('+', 1)[0]}`,
    version,
    fragments: new Map(),
    includes: new Map(),
  };
  const name = basename(src);
  await mkdir(out, { recursive: true });
  const work = await mkdtemp(join(out, '.site-'));
  const candidate = join(work, 'site');
  const published = new Map<string, Promise<string>>();
  const pendingBundled = new Map<string, BundleEntryKind>();
  const bundledAssets = new Map<string, BundledAsset>();
  const contentByPath = new Map<string, Uint8Array<ArrayBuffer>>();
  const pageOutputs = new Set<string>();

  function asset(pathname: string): Promise<string> {
    return published.getOrInsertComputed(pathname, buildAsset);
  }

  const externalImages: Bun.BunPlugin = {
    name: 'portfolio-images',
    setup(build) {
      // Bun embeds CSS images by default. Keep the sprite separately cacheable.
      build.onResolve(
        { filter: /\.(?:ico|jpeg|jpg|png|svg|webp)(?:[?#]|$)/i },
        async (args) => {
          if (args.resolveDir === '' || /^(?:[\w+.-]+:|\/\/)/.test(args.path))
            return undefined;
          const splitAt = args.path.search(/[?#]/);
          const path = splitAt === -1 ? args.path : args.path.slice(0, splitAt);
          const suffix = splitAt === -1 ? '' : args.path.slice(splitAt);
          const file =
            path.startsWith('/') ?
              join(src, path)
            : resolve(args.resolveDir, path);
          const pathname = sitePath(src, file);
          if (pathname.startsWith('/../')) return undefined;
          return { path: (await asset(pathname)) + suffix, external: true };
        },
      );
    },
  };

  async function buildAsset(pathname: string): Promise<string> {
    const file = join(src, pathname);
    const extension = extname(file);
    const kind = bundleEntries.get(extension);
    if (kind !== undefined) {
      pendingBundled.set(pathname, kind);
      return pathname;
    }

    const input = Bun.file(file);
    if (publicFiles.match(pathname.slice(1))) {
      if (basename(file) === '.htaccess') {
        await Bun.write(
          join(candidate, pathname),
          (await input.text()).replaceAll('.shtml', '.html'),
        );
      } else if (compressibleExtensions.has(extension.toLowerCase())) {
        const bytes = await input.bytes();
        contentByPath.set(pathname, bytes);
        await Bun.write(join(candidate, pathname), bytes);
      } else {
        await Bun.write(join(candidate, pathname), input);
      }
      return pathname;
    }

    const bytes = await input.bytes();
    const hash = Bun.CryptoHasher.hash('sha256', bytes, 'hex').slice(0, 8);
    const built = posix.join(posix.dirname(pathname), hash + extension);
    if (compressibleExtensions.has(extension.toLowerCase()))
      contentByPath.set(built, bytes);
    await Bun.write(join(candidate, built), bytes);
    return built;
  }

  async function buildBundledAssets(): Promise<void> {
    const sorted = Array.from(pendingBundled.entries()).sort(([a], [b]) =>
      a < b ? -1
      : a > b ? 1
      : 0,
    );
    const waves: Map<string, readonly [string, BundleEntryKind]>[] = [];
    for (const [pathname, kind] of sorted) {
      const key = expectedBundleOutput(pathname, kind);
      let wave = waves.find((candidateWave) => !candidateWave.has(key));
      if (wave === undefined) {
        wave = new Map();
        waves.push(wave);
      }
      wave.set(key, [pathname, kind]);
    }

    for (const wave of waves) {
      const entrypoints = Array.from(wave.values(), ([pathname]) =>
        join(src, pathname),
      );
      const { outputs } = await Bun.build({
        entrypoints,
        root: src,
        target: 'browser',
        minify: {
          whitespace: true,
          syntax: true,
          identifiers: true,
          restructure: true,
        },
        naming: '[dir]/[name].[ext]',
        publicPath: '/',
        plugins: [externalImages],
      });
      await Promise.all(
        outputs.map(async (artifact) => {
          const outputPath = '/' + artifact.path.replace(/^\.\//, '');
          const match = wave.get(outputPath);
          if (match === undefined) return;
          const [pathname, kind] = match;
          const valid =
            kind === 'css' ?
              artifact.loader === 'css'
            : artifact.kind === 'entry-point';
          if (!valid) return;
          bundledAssets.set(pathname, {
            ext: extname(artifact.path),
            code: await artifact.text(),
          });
        }),
      );
    }
  }

  try {
    const publicEntries = Array.from(
      publicFiles.scanSync({ cwd: src, dot: true }),
    ).sort();
    const pageEntries: (readonly [string, string])[] = [];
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
        pageEntries.map(
          async ([pathname, output]): Promise<
            readonly [string, string, RenderedPage]
          > => {
            const page = await renderPage(src, pathname, asset, options);
            return [pathname, output, page];
          },
        ),
      ),
    ]);

    if (pendingBundled.size > 0) await buildBundledAssets();

    const bundledPaths = Array.from(bundledAssets.keys()).sort();
    const obfuscator = createCssObfuscator();
    for (const pathname of bundledPaths) {
      const entry = bundledAssets.get(pathname);
      if (entry?.ext === '.css') obfuscator.collectCss(entry.code);
    }
    for (const [, , page] of renderedPages)
      for (const style of page.hooks.styles) obfuscator.collectCss(style);
    for (const pathname of bundledPaths) {
      const entry = bundledAssets.get(pathname);
      if (entry !== undefined && entry.ext !== '.css')
        obfuscator.collectJs(entry.code);
    }
    for (const [, , page] of renderedPages)
      for (const script of page.hooks.scripts) obfuscator.collectJs(script);
    for (const [, , page] of renderedPages) {
      for (const style of page.hooks.styleAttrs)
        obfuscator.collectStyleAttr(style);
    }
    for (const [, , page] of renderedPages) {
      for (const classAttr of page.hooks.classAttrs)
        obfuscator.collectHtmlClasses(classAttr);
    }
    const cssMap = obfuscator.finalize();

    const finalAssetUrls = new Map<string, string>();
    await Promise.all(
      bundledPaths.map(async (pathname) => {
        const entry = bundledAssets.get(pathname);
        if (entry === undefined) return;
        const rewritten =
          entry.ext === '.css' ?
            rewriteCss(entry.code, cssMap)
          : rewriteJs(entry.code, cssMap);
        const bytes = textEncoder.encode(rewritten);
        const hash = Bun.CryptoHasher.hash('sha256', bytes, 'hex').slice(0, 8);
        const built = posix.join(
          posix.dirname(pathname),
          `${hash}.min${entry.ext}`,
        );
        contentByPath.set(built, bytes);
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
        const bytes = textEncoder.encode(html);
        if (htmlRoutesForOutput(output).length > 0)
          contentByPath.set(output, bytes);
        await Bun.write(join(candidate, output), bytes);
      }),
    );

    const manifest: SiteManifest = {
      version,
      pages: {},
      assets: {},
      css: cssMap.toManifest(),
    };
    for (const [pathname, output, page] of renderedPages)
      manifest.pages[pathname] = { output, assets: page.references };
    for (const pathname of Array.from(published.keys()).sort()) {
      const built = finalAssetUrls.get(pathname);
      if (built !== undefined) {
        manifest.assets[pathname] = built;
      } else {
        const resolved = published.get(pathname);
        if (resolved !== undefined) manifest.assets[pathname] = await resolved;
      }
    }

    const stagedCompressed = join(work, 'compressed');
    await emitPrecompressed(manifest, stagedCompressed, contentByPath);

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
