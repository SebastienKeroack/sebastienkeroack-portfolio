// # Native gap: Bun has no native benchmark runner CLI for micro-benchmarks.
import { fullGC, heapStats } from 'bun:jsc';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { extname, join, relative, resolve, sep } from 'node:path';
import { type SiteManifest, bundle } from '../src/internal/bundle.ts';
import {
  type CssManifest,
  createCssObfuscator,
  rewriteClassAttr,
  rewriteCss,
  rewriteJs,
  rewriteStyleAttr,
} from '../src/internal/obfuscate-css.ts';
import { buildVersion } from '../src/internal/version.ts';

interface BenchmarkSummary {
  readonly name: string;
  readonly warmup: number;
  readonly iterations: number;
  readonly minMs: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly heapDeltaBytes: number;
}

interface ObfuscateCorpus {
  readonly manifestCss: CssManifest;
  readonly bundledCss: readonly string[];
  readonly bundledJs: readonly string[];
  readonly inlineStyles: readonly string[];
  readonly inlineScripts: readonly string[];
  readonly classAttrs: readonly string[];
  readonly styleAttrs: readonly string[];
}

const root = resolve(import.meta.dir, '../../..');
const srcDir = join(root, 'core/public_html');
const versionPath = join(root, 'version.txt');
const scratchRoot = join(root, '.cache/bench');
const siteOrigin = 'https://sebastienkeroack.com';
const bundledExts = new Set(['.css', '.js', '.mjs', '.ts', '.mts']);
const inlineScriptSelector =
  'script:not([src]):not([type]), script[type="module"]:not([src]), script[type="text/javascript"]:not([src])';
const inlineTranspiler = new Bun.Transpiler({
  loader: 'js',
  minifyWhitespace: true,
});

function roundMs(value: number): number {
  return Number(value.toFixed(3));
}

function summarize(
  name: string,
  warmup: number,
  samples: readonly number[],
  heapDeltaBytes: number,
): BenchmarkSummary {
  const sorted = [...samples].sort((a, b) => a - b);
  const count = sorted.length;
  const mid = Math.floor(count / 2);
  const median =
    count % 2 === 1 ?
      (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  const p95Index = Math.min(count - 1, Math.ceil(count * 0.95) - 1);
  return {
    name,
    warmup,
    iterations: count,
    minMs: roundMs(sorted[0] ?? 0),
    medianMs: roundMs(median),
    p95Ms: roundMs(sorted[p95Index] ?? 0),
    maxMs: roundMs(sorted[count - 1] ?? 0),
    heapDeltaBytes,
  };
}

function measureHeapBytes(): number {
  fullGC();
  return heapStats().heapSize;
}

async function prepareObfuscateCorpus(
  outDir: string,
): Promise<ObfuscateCorpus> {
  const manifest = (await Bun.file(
    join(outDir, 'bun/public_html.manifest.json'),
  ).json()) as SiteManifest;

  const externalImages: Bun.BunPlugin = {
    name: 'portfolio-images-bench',
    setup(build) {
      build.onResolve(
        { filter: /\.(?:ico|jpeg|jpg|png|svg|webp)(?:[?#]|$)/i },
        (args) => {
          if (args.resolveDir === '' || /^(?:[\w+.-]+:|\/\/)/.test(args.path))
            return undefined;
          const splitAt = args.path.search(/[?#]/);
          const path = splitAt === -1 ? args.path : args.path.slice(0, splitAt);
          const suffix = splitAt === -1 ? '' : args.path.slice(splitAt);
          const file =
            path.startsWith('/') ?
              join(srcDir, path)
            : resolve(args.resolveDir, path);
          const pathname = '/' + relative(srcDir, file).split(sep).join('/');
          if (pathname.startsWith('/../')) return undefined;
          const built = manifest.assets[pathname] ?? pathname;
          return { path: built + suffix, external: true };
        },
      );
    },
  };

  const bundledPaths = Object.keys(manifest.assets)
    .filter((pathname) => bundledExts.has(extname(pathname)))
    .sort();
  const { outputs } = await Bun.build({
    entrypoints: bundledPaths.map((pathname) => join(srcDir, pathname)),
    root: srcDir,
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

  const bundledCss: string[] = [];
  const bundledJs: string[] = [];
  for (const artifact of outputs.toSorted((a, b) =>
    a.path < b.path ? -1
    : a.path > b.path ? 1
    : 0,
  )) {
    const code = await artifact.text();
    if (artifact.loader === 'css') bundledCss.push(code);
    else if (artifact.kind === 'entry-point') bundledJs.push(code);
  }

  const fragmentCache = new Map<string, string>();
  async function expandPage(pathname: string): Promise<string> {
    const filePath = join(srcDir, pathname);
    const php = extname(filePath) === '.php';
    const rewriter = new HTMLRewriter();
    if (!php) {
      rewriter.onDocument({
        async comments(comment) {
          if (!/^\s*(?:[#!]|\[)/.test(comment.text)) {
            comment.remove();
            return;
          }
          const inc = comment.text.match(
            /^#include\s+virtual=["'](\/(?!\/)[^"']+)["']\s*$/,
          );
          const target = inc?.[1];
          if (target === undefined) return;
          const next = new URL(target, siteOrigin).pathname;
          let html = fragmentCache.get(next);
          if (html === undefined) {
            html = await expandPage(next);
            fragmentCache.set(next, html);
          }
          comment.replace(html, { html: true });
        },
      });
      let script = '';
      rewriter.on(inlineScriptSelector, {
        text(chunk) {
          script += chunk.text;
          if (!chunk.lastInTextNode) {
            chunk.remove();
            return;
          }
          const source = script.trim();
          script = '';
          if (!source) return;
          const code = inlineTranspiler.transformSync(source);
          chunk.replace(
            code.replace(/<\/script/gi, (tag) => tag.replace('/', '\\/')),
            { html: true },
          );
        },
      });
    }
    return rewriter.transform(new Response(Bun.file(filePath))).text();
  }

  const inlineStyles: string[] = [];
  const inlineScripts: string[] = [];
  const classAttrs: string[] = [];
  const styleAttrs: string[] = [];
  for (const pathname of Object.keys(manifest.pages).sort()) {
    const php = extname(pathname) === '.php';
    const html = await expandPage(pathname);
    const rewriter = new HTMLRewriter()
      .on('[class]', {
        element(el) {
          const val = el.getAttribute('class');
          if (val) classAttrs.push(val);
        },
      })
      .on('[style]', {
        element(el) {
          const val = el.getAttribute('style');
          if (val) styleAttrs.push(val);
        },
      });
    if (!php) {
      let styleText = '';
      rewriter.on('style', {
        text(chunk) {
          styleText += chunk.text;
          if (!chunk.lastInTextNode) return;
          if (styleText.trim()) inlineStyles.push(styleText);
          styleText = '';
        },
      });
      let scriptText = '';
      rewriter.on(inlineScriptSelector, {
        text(chunk) {
          scriptText += chunk.text;
          if (!chunk.lastInTextNode) return;
          if (scriptText.trim()) inlineScripts.push(scriptText);
          scriptText = '';
        },
      });
    }
    rewriter.transform(html);
  }

  return {
    manifestCss: manifest.css,
    bundledCss,
    bundledJs,
    inlineStyles,
    inlineScripts,
    classAttrs,
    styleAttrs,
  };
}

async function benchBundle(
  outDir: string,
  warmup: number,
  iterations: number,
): Promise<BenchmarkSummary> {
  for (let i = 0; i < warmup; i++) {
    await rm(outDir, { recursive: true, force: true });
    await bundle(srcDir, outDir, { recaptchaSiteKey: '' });
  }
  const heapBefore = measureHeapBytes();
  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    await rm(outDir, { recursive: true, force: true });
    const t0 = Bun.nanoseconds();
    await bundle(srcDir, outDir, { recaptchaSiteKey: '' });
    samples.push((Bun.nanoseconds() - t0) / 1e6);
  }
  const heapAfter = measureHeapBytes();
  return summarize('bundle()', warmup, samples, heapAfter - heapBefore);
}

function benchObfuscateCss(
  corpus: ObfuscateCorpus,
  warmup: number,
  iterations: number,
): readonly [BenchmarkSummary, BenchmarkSummary, BenchmarkSummary] {
  function runOnce(): {
    collectMs: number;
    rewriteMs: number;
    totalMs: number;
    manifest: CssManifest;
  } {
    const t0 = Bun.nanoseconds();
    const obf = createCssObfuscator();
    for (const code of corpus.bundledCss) obf.collectCss(code);
    for (const style of corpus.inlineStyles) obf.collectCss(style);
    for (const code of corpus.bundledJs) obf.collectJs(code);
    for (const script of corpus.inlineScripts) obf.collectJs(script);
    for (const style of corpus.styleAttrs) obf.collectStyleAttr(style);
    for (const cls of corpus.classAttrs) obf.collectHtmlClasses(cls);
    const cssMap = obf.finalize();
    const t1 = Bun.nanoseconds();

    let outBytes = 0;
    for (const code of corpus.bundledCss)
      outBytes += rewriteCss(code, cssMap).length;
    for (const style of corpus.inlineStyles)
      outBytes += rewriteCss(style, cssMap).length;
    for (const code of corpus.bundledJs)
      outBytes += rewriteJs(code, cssMap).length;
    for (const script of corpus.inlineScripts)
      outBytes += rewriteJs(script, cssMap).length;
    for (const cls of corpus.classAttrs)
      outBytes += rewriteClassAttr(cls, cssMap).length;
    for (const style of corpus.styleAttrs)
      outBytes += rewriteStyleAttr(style, cssMap).length;
    const t2 = Bun.nanoseconds();
    if (outBytes === 0) throw new Error('Expected non-empty rewritten output');

    return {
      collectMs: (t1 - t0) / 1e6,
      rewriteMs: (t2 - t1) / 1e6,
      totalMs: (t2 - t0) / 1e6,
      manifest: cssMap.toManifest(),
    };
  }

  let verifiedManifest: CssManifest | null = null;
  for (let i = 0; i < warmup; i++) verifiedManifest = runOnce().manifest;
  if (JSON.stringify(verifiedManifest) !== JSON.stringify(corpus.manifestCss))
    throw new Error('Isolated obfuscate-css corpus mismatch vs manifest.css');

  const heapBefore = measureHeapBytes();
  const collectSamples: number[] = [];
  const rewriteSamples: number[] = [];
  const totalSamples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const sample = runOnce();
    collectSamples.push(sample.collectMs);
    rewriteSamples.push(sample.rewriteMs);
    totalSamples.push(sample.totalMs);
  }
  const heapAfter = measureHeapBytes();
  const heapDelta = heapAfter - heapBefore;

  return [
    summarize(
      'obfuscate-css (collect+finalize)',
      warmup,
      collectSamples,
      heapDelta,
    ),
    summarize('obfuscate-css (rewrite)', warmup, rewriteSamples, 0),
    summarize('obfuscate-css (total)', warmup, totalSamples, heapDelta),
  ];
}

async function benchBuildVersion(
  warmup: number,
  iterations: number,
): Promise<BenchmarkSummary> {
  for (let i = 0; i < warmup; i++) await buildVersion(versionPath);
  const heapBefore = measureHeapBytes();
  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = Bun.nanoseconds();
    await buildVersion(versionPath);
    samples.push((Bun.nanoseconds() - t0) / 1e6);
  }
  const heapAfter = measureHeapBytes();
  return summarize('buildVersion()', warmup, samples, heapAfter - heapBefore);
}

function formatTable(results: readonly BenchmarkSummary[]): string {
  const headers = [
    'Benchmark',
    'Runs',
    'Min (ms)',
    'Median (ms)',
    'P95 (ms)',
    'Max (ms)',
    'Heap Δ (KiB)',
  ] as const;
  const rows = results.map((r) => [
    r.name,
    `${r.warmup}+${r.iterations}`,
    r.minMs.toFixed(2),
    r.medianMs.toFixed(2),
    r.p95Ms.toFixed(2),
    r.maxMs.toFixed(2),
    (r.heapDeltaBytes / 1024).toFixed(1),
  ]);
  const widths = headers.map((header, idx) =>
    Math.max(header.length, ...rows.map((row) => (row[idx] ?? '').length)),
  );
  const formatRow = (cols: readonly string[]): string =>
    cols
      .map((col, idx) =>
        idx === 0 ?
          col.padEnd(widths[idx] ?? 0)
        : col.padStart(widths[idx] ?? 0),
      )
      .join('  ');
  const separator = widths.map((w) => '-'.repeat(w)).join('  ');
  return [formatRow(headers), separator, ...rows.map(formatRow)].join('\n');
}

const jsonMode = process.argv.includes('--json');

await mkdir(scratchRoot, { recursive: true });
const workDir = await mkdtemp(join(scratchRoot, 'run-'));
const outDir = join(workDir, 'out');
try {
  const bundleResult = await benchBundle(outDir, 3, 15);
  const corpus = await prepareObfuscateCorpus(outDir);
  const obfuscateResults = benchObfuscateCss(corpus, 5, 30);
  const versionResult = await benchBuildVersion(3, 20);
  const results: readonly BenchmarkSummary[] = [
    bundleResult,
    ...obfuscateResults,
    versionResult,
  ];
  if (jsonMode) {
    console.log(
      JSON.stringify(
        {
          bun: Bun.version,
          timestamp: new Date().toISOString(),
          results,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`Portfolio Bun benchmarks (Bun ${Bun.version})\n`);
    console.log(formatTable(results));
  }
} finally {
  await rm(workDir, { recursive: true, force: true });
}
