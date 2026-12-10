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
import { buildVersion } from './version.mjs';

const siteOrigin = 'https://sebastienkeroack.com';
const profilePages = new Map([
  ['static', new Bun.Glob('**/[^_]*.{html,shtml}')],
  ['full', new Bun.Glob('**/[^_]*.{html,shtml,php}')],
]);
const testRecaptchaSiteKey = '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI';
const publicFiles = new Bun.Glob(
  '**/{.htaccess,healthz,favicon*.{ico,jpeg,png,svg}}',
);
const bundleEntries = new Map([
  ['.css', ['loader', 'css']],
  ['.js', ['kind', 'entry-point']],
  ['.mjs', ['kind', 'entry-point']],
]);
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

async function renderPage(src, pathname, asset, options, chain = []) {
  const path = join(src, pathname);
  const php = extname(path) === '.php';
  const references = new Set();
  const rewriter = new globalThis.HTMLRewriter();

  rewriter.on('[data-contact-only]', {
    element(element) {
      if (options.profile === 'static') element.remove();
      else element.removeAttribute('data-contact-only');
    },
  });
  rewriter.on('form[data-recaptcha-site-key]', {
    element(form) {
      form.setAttribute('data-recaptcha-site-key', options.recaptchaSiteKey);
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
        const next = new URL(
          include[1].replace('{profile}', options.profile),
          siteOrigin,
        ).pathname;
        if (chain.includes(next) || next === pathname)
          throw new Error(
            `Recursive SSI include: ${[...chain, pathname, next].join(' → ')}`,
          );
        let fragment = options.fragments.get(next);
        if (!fragment) {
          fragment = await renderPage(src, next, asset, options, [
            ...chain,
            pathname,
          ]);
          options.fragments.set(next, fragment);
        }
        for (const reference of fragment.references) references.add(reference);
        comment.replace(fragment.html, { html: true });
      },
    });

    let script = '';
    rewriter.on(
      'script:not([src]):not([type]), script[type="module"]:not([src]), script[type="text/javascript"]:not([src])',
      {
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
      },
    );
  }

  const html = await rewriter.transform(new Response(Bun.file(path))).text();
  return { html, references: [...references] };
}

async function publishSite(candidate, destination, stagedManifest, manifest) {
  const publication = join(
    dirname(destination),
    `.publish-${basename(destination)}`,
  );
  const previous = join(publication, 'previous');
  await mkdir(publication);
  let retainBackup = false;
  try {
    let hadPrevious = true;
    try {
      await rename(destination, previous);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      hadPrevious = false;
    }

    let installed = false;
    try {
      await rename(candidate, destination);
      installed = true;
      await rename(stagedManifest, manifest);
    } catch (error) {
      try {
        if (installed) await rename(destination, candidate);
        if (hadPrevious) await rename(previous, destination);
      } catch (restoreError) {
        retainBackup = true;
        throw new AggregateError(
          [error, restoreError],
          `Could not restore the previous site. Inspect ${publication}`,
          { cause: restoreError },
        );
      }
      throw error;
    }
  } finally {
    if (!retainBackup) await rm(publication, { recursive: true, force: true });
  }
}

export async function bundle(
  src,
  out,
  {
    profile = 'full',
    recaptchaSiteKey = testRecaptchaSiteKey,
    versionPath = resolve(import.meta.dir, '../../../../version.txt'),
  } = {},
) {
  const pages = profilePages.get(profile);
  if (!pages) throw new Error(`Unknown site profile: ${profile}`);
  const options = { profile, recaptchaSiteKey, fragments: new Map() };
  const version = await buildVersion(versionPath);
  const name = basename(src);
  await mkdir(out, { recursive: true });
  const work = await mkdtemp(join(out, '.site-'));
  const candidate = join(work, 'site');
  const manifest = { version, pages: {}, assets: {} };
  const published = new Map();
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
        outdir: candidate,
        target: 'browser',
        minify: true,
        naming: '[dir]/[hash].min.[ext]',
        publicPath: '/',
        plugins: [externalImages],
      });
      const [attribute, value] = output;
      const entry = outputs.find((artifact) => artifact[attribute] === value);
      return sitePath(candidate, entry.path);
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

    const directory = posix.dirname(pathname);
    const staged = join(candidate, directory, `.asset-${crypto.randomUUID()}`);
    await Bun.write(staged, input);
    const hash = new Bun.CryptoHasher('sha256');
    for await (const chunk of Bun.file(staged).stream()) hash.update(chunk);
    const built = posix.join(
      directory,
      hash.digest('hex').slice(0, 8) + extension,
    );
    await rename(staged, join(candidate, built));
    return built;
  }

  try {
    for (const file of Array.from(
      publicFiles.scanSync({ cwd: src, dot: true }),
    ).sort())
      await asset('/' + file.split(sep).join('/'));
    for (const file of Array.from(pages.scanSync({ cwd: src })).sort()) {
      const pathname = '/' + file.split(sep).join('/');
      const output = pathname.replace(/\.shtml$/, '.html');
      if (pageOutputs.has(output))
        throw new Error(`Multiple pages publish ${output}`);
      pageOutputs.add(output);
      const page = await renderPage(src, pathname, asset, options);
      await Bun.write(join(candidate, output), page.html);
      manifest.pages[pathname] = { output, assets: page.references };
    }
    for (const pathname of Array.from(published.keys()).sort())
      manifest.assets[pathname] = await published.get(pathname);

    const metadata = join(out, 'bun', name + '.manifest.json');
    const stagedManifest = join(work, 'manifest.json');
    await mkdir(dirname(metadata), { recursive: true });
    await Bun.write(stagedManifest, JSON.stringify(manifest, null, 2) + '\n');
    await publishSite(candidate, join(out, name), stagedManifest, metadata);
  } finally {
    await rm(work, { force: true, recursive: true });
  }
  return version;
}
