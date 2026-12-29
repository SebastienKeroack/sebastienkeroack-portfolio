import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface ImageSpec {
  build_paths: string[];
  platforms: string[];
  repository: string;
}

interface ImagesDescriptor {
  schema: number;
  bake_file: string;
  images: Record<string, ImageSpec>;
}

interface BakeConfig {
  group: Record<string, { targets: string[] }>;
  target: Record<
    string,
    { context: string; dockerfile: string; target: string }
  >;
}

interface CiDescriptor {
  schema: number;
  bake_file: string;
  infra_checkout: boolean;
  checks: Record<string, { paths: string[] }>;
}

interface WorkflowStep {
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
}

interface WorkflowJob {
  name?: string;
  if?: string;
  needs?: string[];
  permissions?: Record<string, string>;
  'runs-on'?: string;
  services?: unknown;
  container?: { image: string };
  steps: WorkflowStep[];
}

interface WorkflowDocument {
  on: Record<string, Record<string, unknown>>;
  permissions: Record<string, string>;
  jobs: Record<string, WorkflowJob>;
}

const root = resolve(import.meta.dir, '../../..');
const exists = (path: string): boolean => existsSync(join(root, path));
const read = (path: string): string => readFileSync(join(root, path), 'utf8');
const backendImage = Bun.env['PORTFOLIO_BACKEND_IMAGE'];

function findStage(dockerfile: string, name: string): string | undefined {
  return dockerfile
    .split(/^FROM /m)
    .find((stage) => new RegExp(`^[^\\n]+ AS ${name}\\r?$`, 'm').test(stage));
}

function assertDefined<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

for (const [target, image, budget] of [
  ['frontend', Bun.env['PORTFOLIO_FRONTEND_IMAGE'], 10],
  ['backend', backendImage, 68],
] as const)
  test.skipIf(!image)(
    `ships the ${target} runtime in under ${budget} MiB`,
    async () => {
      const size =
        (await Bun.$`docker image inspect --format "{{.Size}}" ${image}`.json()) as number;
      expect(size).toBeLessThan(budget * 1024 * 1024);
    },
  );

test.skipIf(!backendImage)(
  'bounds the FPM opcode cache for the contact endpoint',
  async () => {
    const command =
      (await Bun.$`docker image inspect --format "{{json .Config.Cmd}}" ${backendImage}`.json()) as string[];
    const info =
      await Bun.$`docker run --rm ${backendImage} ${command} -i`.text();
    const settings = info
      .split('\n')
      .filter((line) => line.startsWith('opcache.'));
    expect(settings).toContain('opcache.memory_consumption => 8 => 8');
    expect(settings).toContain('opcache.interned_strings_buffer => 1 => 1');
    expect(settings).toContain('opcache.max_accelerated_files => 200 => 200');

    const modules = (
      await Bun.$`docker run --rm ${backendImage} /usr/local/sbin/php-fpm -m`.text()
    )
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('['));
    expect(modules).not.toContain('sodium');
    for (const required of ['curl', 'mbstring', 'openssl', 'Zend OPcache'])
      expect(modules).toContain(required);
  },
);

const infraPin = (): string =>
  Bun.spawnSync(
    ['git', '-C', 'third_party/keroack/infra', 'rev-parse', 'HEAD'],
    {
      cwd: root,
    },
  )
    .stdout.toString()
    .trim();

describe('the Lighttpd configuration', () => {
  test('listens on both IPv4 and IPv6 on port 8080', () => {
    const config = read('ci/lighttpd/lighttpd.conf');
    expect(config).toMatch(/^server\.port = 8080$/m);
    expect(config).toMatch(
      /^\$SERVER\["socket"\] == "\[::\]:" \+ server\.port/m,
    );
  });

  test('keeps idle connections open past the gateway’s 60-second timeout', () => {
    const config = read('ci/lighttpd/lighttpd.conf');
    const seconds = config.match(/^server\.max-keep-alive-idle\s*=\s*(\d+)$/m);
    expect(Number(seconds?.[1])).toBeGreaterThan(60);
  });

  test('hides the server version, wires FastCGI, and configures security headers in one config', () => {
    expect(exists('ci/lighttpd/fastcgi.conf')).toBe(false);
    const config = read('ci/lighttpd/lighttpd.conf');
    expect(config).toMatch(/^server\.tag = ""$/m);
    expect(config).toContain('"mod_fastcgi"');
    expect(config).toContain(
      'fastcgi.server = (".php" => (("host" => "portfolio-backend", "port" => 9000)))',
    );
    for (const header of [
      'X-Content-Type-Options',
      'Referrer-Policy',
      'Permissions-Policy',
      'X-Frame-Options',
      'Content-Security-Policy',
    ])
      expect(config).toContain(`"${header}" =>`);
    expect(config).toContain('"X-Frame-Options" => "SAMEORIGIN"');
    expect(config).toContain('https://www.google.com/recaptcha/');
    const contactBlock = config.match(
      /\$HTTP\["url"\] =~ "\^\/\(\?:en\|fr\)\/contact\/\$"\s*\{[^}]*\}/,
    )?.[0];
    expect(contactBlock).toBeDefined();
    const connectSrc = contactBlock?.match(/connect-src ([^;"]+)/)?.[1] ?? '';
    expect(connectSrc).toContain('https://www.google.com/recaptcha/');
    expect(connectSrc).toContain('https://recaptcha.google.com/recaptcha/');
  });

  test('redirects index.html to its directory before stripping .html', () => {
    const config = read('ci/lighttpd/lighttpd.conf');
    const indexRule = config.indexOf('/index[.]html');
    const htmlRule = config.indexOf('^([^?]+)[.]html');
    expect(indexRule).toBeGreaterThan(-1);
    expect(htmlRule).toBeGreaterThan(indexRule);
  });

  test('serves localized 404 pages without exposing /404 aliases as 200 OK', () => {
    const config = read('ci/lighttpd/lighttpd.conf');
    expect(config).not.toMatch(/["']\/(?:(?:en|fr)\/)?404["']\s*=>/);
    expect(config).toContain('server.errorfile-prefix = var.site + "/"');
    expect(config).toContain('server.errorfile-prefix = var.site + "/en/"');
    expect(config).toContain('server.errorfile-prefix = var.site + "/fr/"');
  });

  test('scopes /about aliases, rejects static PATH_INFO, and anchors immutable caching under /assets/', () => {
    const config = read('ci/lighttpd/lighttpd.conf');
    expect(config).toMatch(
      /\$HTTP\["url"\] =~ "\^\/\(\?:en\|fr\)\/about\$"\s*\{\s*alias\.url = \(/,
    );
    expect(config).not.toMatch(/^alias\.url = \(/m);
    expect(config).toContain('404[.]html(?:$|/)');
    expect(config).toContain('/healthz/[^?]*');
    expect(config).toMatch(/\[\.\]\(\?:html\|php\|/);
    expect(config).toMatch(
      /\$HTTP\["url"\] =~ "\(\?i\)\^\/assets\/.*immutable"/s,
    );
  });

  test('serves build-time pre-compressed assets without mod_deflate', () => {
    const config = read('ci/lighttpd/lighttpd.conf');
    expect(config).not.toContain('mod_deflate');
    expect(config).not.toContain('deflate.');
    expect(config).toContain(
      'include "/var/www/compressed/precompressed.conf"',
    );
  });

  test('serves /contact-config.json with scoped symlink following and no-store JSON headers', () => {
    const config = read('ci/lighttpd/lighttpd.conf');
    expect(config).toMatch(/^server\.follow-symlink = "disable"$/m);
    expect(config.match(/server\.follow-symlink\s*=\s*"enable"/g)).toHaveLength(
      1,
    );
    expect(config).toMatch(
      /\$HTTP\["url"\] !~ "\(\?i\)\[\.\]\(\?:[^"]*json[^"]*\)\$"/,
    );

    const block = config.match(
      /\$HTTP\["url"\] == "\/contact-config\.json"\s*\{[^}]*\}/,
    )?.[0];
    expect(block).toBeDefined();
    expect(block).toContain('server.follow-symlink = "enable"');
    expect(block).toContain(
      'mimetype.assign = (".json" => "application/json; charset=utf-8")',
    );
    expect(block).toContain(
      'alias.url = ("/contact-config.json" => "/etc/portfolio/runtime/contact.json")',
    );
    expect(block).toContain('"Cache-Control" => "no-store, no-transform"');
    expect(block).toContain(
      "\"Content-Security-Policy\" => \"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'\"",
    );
  });
});

// The Docker build omits source-control metadata and the recipe itself.
describe.skipIf(!existsSync(join(root, '.git')))('the portfolio images', () => {
  const runner = 'ubuntu-24.04-2c-3g';
  const runnerImage =
    /^ghcr\.io\/actions\/actions-runner:2\.339\.1@sha256:[0-9a-f]{64}$/;
  const checkoutOptions = {
    'persist-credentials': false,
    'fetch-depth': 0,
    filter: 'blob:none',
  };

  test('pins the bases of all image targets by digest', () => {
    const dockerfile = read('ci/Dockerfile');
    for (const name of [
      'BUN_IMAGE',
      'ORIGIN_IMAGE',
      'PHP_IMAGE',
      'COMPOSER_IMAGE',
    ])
      expect(
        dockerfile.match(new RegExp(`^ARG ${name}=(.*)$`, 'm'))?.[1],
      ).toMatch(/@sha256:[0-9a-f]{64}$/);
  });

  test('declares frontend and backend images that the publisher sends to the Sites project', () => {
    expect(exists('.keroack/images.json')).toBe(true);
    const descriptor = JSON.parse(
      read('.keroack/images.json'),
    ) as ImagesDescriptor;
    expect(Object.keys(descriptor).sort()).toEqual([
      'bake_file',
      'images',
      'schema',
    ]);
    expect(descriptor.schema).toBe(1);
    expect(Object.keys(descriptor.images)).toEqual(['frontend', 'backend']);
    expect(exists(descriptor.bake_file)).toBe(true);
    const bakeTargets = (JSON.parse(read(descriptor.bake_file)) as BakeConfig)
      .target;

    const expectedRepositories: Record<string, string> = {
      frontend:
        'registry.mgmt-prod.yqb1.keroack.internal:18443/sites/portfolio-frontend',
      backend:
        'registry.mgmt-prod.yqb1.keroack.internal:18443/sites/portfolio-backend',
    };
    for (const [name, repository] of Object.entries(expectedRepositories)) {
      const image = assertDefined(descriptor.images[name], `image ${name}`);
      const bakeTarget = assertDefined(bakeTargets[name], `target ${name}`);
      expect(Object.keys(image).sort(), name).toEqual([
        'build_paths',
        'platforms',
        'repository',
      ]);
      expect(image.repository, name).toBe(repository);
      expect(image.platforms, name).toEqual(['linux/amd64', 'linux/arm64']);
      expect(
        image.build_paths.filter((path) => !exists(path)),
        name,
      ).toEqual([]);
      expect(image.build_paths, name).toContain(bakeTarget.dockerfile);
      expect(image.build_paths, name).not.toContain('.keroack/images.json');
      expect(image.build_paths, name).not.toContain(descriptor.bake_file);
    }
    expect(descriptor.images['frontend']?.build_paths).toEqual([
      'ci/Dockerfile',
      'ci/Dockerfile.dockerignore',
      'ci/lighttpd/lighttpd.conf',
      'core/bun/src',
      'core/public_html',
      'version.txt',
    ]);
    expect(descriptor.images['backend']?.build_paths).toEqual([
      'ci/Dockerfile',
      'ci/Dockerfile.dockerignore',
      'ci/php/pool.conf',
      'core/bun/src',
      'core/php/composer.json',
      'core/php/composer.lock',
      'core/php/language',
      'core/php/src',
      'core/public_html',
      'version.txt',
    ]);
  });

  test('declares Bake targets for frontend, backend, and ci with all published images as default', () => {
    expect(exists('.keroack/images.json')).toBe(true);
    const { bake_file } = JSON.parse(
      read('.keroack/images.json'),
    ) as ImagesDescriptor;
    expect(exists(bake_file)).toBe(true);
    const bake = JSON.parse(read(bake_file)) as BakeConfig;
    expect(Object.keys(bake).sort()).toEqual(['group', 'target']);
    expect(bake.group).toEqual({
      default: { targets: ['frontend', 'backend'] },
    });
    expect(Object.keys(bake.target).sort()).toEqual([
      'backend',
      'ci',
      'frontend',
    ]);
    expect(bake.target['frontend']).toEqual({
      context: '.',
      dockerfile: 'ci/Dockerfile',
      target: 'runtime-frontend',
    });
    expect(bake.target['backend']).toEqual({
      context: '.',
      dockerfile: 'ci/Dockerfile',
      target: 'runtime-backend',
    });
    expect(bake.target['ci']).toEqual({
      context: '.',
      dockerfile: 'ci/Dockerfile',
      target: 'ci',
    });
    const dockerfile = read('ci/Dockerfile');
    expect(dockerfile).toMatch(/^FROM scratch AS runtime-frontend$/m);
    expect(dockerfile).toMatch(/^FROM scratch AS runtime-backend$/m);
    expect(dockerfile).toMatch(/^FROM scratch AS ci$/m);
    expect(dockerfile).not.toContain('runtime-static');
    expect(dockerfile).not.toContain('runtime-full');
    expect(dockerfile).not.toContain('runtime-php');
    expect(dockerfile).not.toContain('site-static');
    expect(dockerfile).not.toContain('build.mjs');
    expect(dockerfile).not.toContain('fastcgi.conf');
    expect(dockerfile).not.toContain('validated-site');

    const site = findStage(dockerfile, 'site');
    expect(site).toBeDefined();
    expect(site).toMatch(/^COPY --link version\.txt \.\//m);
    expect(site).toMatch(/^COPY --link core\/bun\/src core\/bun\/src$/m);
    expect(site).toMatch(/^COPY --link core\/public_html core\/public_html$/m);
    expect(site).toMatch(
      /^RUN --network=none bun --no-install core\/bun\/src\/build\.ts$/m,
    );

    const runtimeFrontend = findStage(dockerfile, 'runtime-frontend');
    expect(runtimeFrontend).toBeDefined();
    expect(runtimeFrontend).toContain(
      'COPY --link --from=origin-files /runtime /',
    );
    expect(runtimeFrontend).toContain(
      'COPY --link ci/lighttpd/lighttpd.conf /etc/portfolio/',
    );
    expect(runtimeFrontend).toContain(
      'COPY --link --from=site /workspace/build/public_html /var/www/public_html',
    );
    expect(runtimeFrontend).toContain(
      'COPY --link --from=site /workspace/build/compressed /var/www/compressed',
    );
    expect(runtimeFrontend).toContain(
      'COPY --link --from=site /workspace/build/runtime/contact.json /etc/portfolio/runtime/contact.json',
    );
    expect(runtimeFrontend).toContain('CMD ["/etc/portfolio/lighttpd.conf"]');

    const runtimeBackend = findStage(dockerfile, 'runtime-backend');
    expect(runtimeBackend).toBeDefined();
    expect(runtimeBackend).toContain('COPY --link --from=php-files /runtime /');
    expect(runtimeBackend).toContain(
      'COPY --link core/php/language core/php/language',
    );
    expect(runtimeBackend).toContain('COPY --link core/php/src core/php/src');
    expect(runtimeBackend).toContain(
      'COPY --link --from=prod-autoload /workspace/core/php/vendor core/php/vendor',
    );
    expect(runtimeBackend).toContain(
      'COPY --link --from=site /workspace/build/public_html/contact-form-submit.php public_html/',
    );
    expect(runtimeBackend).toContain(
      'COPY --link ci/php/pool.conf /usr/local/etc/php-fpm.d/zzz-portfolio.conf',
    );
  });

  test('runs parallel cache-isolated CI check stages and keeps build-platform dependency installs reproducible', () => {
    const dockerfile = read('ci/Dockerfile');

    const bunStage = findStage(dockerfile, 'bun');
    expect(bunStage).toBeDefined();
    expect(bunStage).toContain('--platform=$BUILDPLATFORM');
    expect(bunStage).toContain('ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=0');

    const composerDeps = findStage(dockerfile, 'composer-deps');
    expect(composerDeps).toBeDefined();
    expect(composerDeps).toContain('--platform=$BUILDPLATFORM');
    expect(composerDeps).toContain(
      'COPY --link --from=composer /composer /usr/local/bin/composer',
    );

    const vnuRuntime = findStage(dockerfile, 'vnu-runtime');
    expect(vnuRuntime).toBeDefined();
    expect(vnuRuntime).toMatch(/^bun AS vnu-runtime$/m);
    expect(vnuRuntime).toContain('openjdk21-jre-headless');

    const bunTools = findStage(dockerfile, 'bun-tools');
    expect(bunTools).toBeDefined();
    expect(bunTools).toMatch(/^bun AS bun-tools$/m);
    expect(bunTools).toMatch(/\bgit\b/);

    const checkHtml = findStage(dockerfile, 'check-html');
    expect(checkHtml).toBeDefined();
    expect(checkHtml).toMatch(/^vnu-runtime AS check-html$/m);
    expect(checkHtml).toContain('--network=none');
    expect(checkHtml).toContain('from=bun-deps');
    expect(checkHtml).toContain('vnu-jar');
    expect(checkHtml).toContain('from=site');
    expect(checkHtml).toContain('bun run lint:html-validator');

    const lintTs = findStage(dockerfile, 'lint-ts');
    expect(lintTs).toBeDefined();
    expect(lintTs).toMatch(/^bun AS lint-ts$/m);
    expect(lintTs).toContain('--network=none');
    expect(lintTs).toContain('lint:bun');
    expect(lintTs).toContain('lint:typecheck');

    const lintStyle = findStage(dockerfile, 'lint-style');
    expect(lintStyle).toBeDefined();
    expect(lintStyle).toMatch(/^bun AS lint-style$/m);
    expect(lintStyle).toContain('--network=none');
    expect(lintStyle).toContain('bun run lint:stylelint');

    const lintFmt = findStage(dockerfile, 'lint-fmt');
    expect(lintFmt).toBeDefined();
    expect(lintFmt).toMatch(/^bun AS lint-fmt$/m);
    expect(lintFmt).toContain('--network=none');
    expect(lintFmt).toContain('bun run lint:prettier');

    const testBun = findStage(dockerfile, 'test-bun');
    expect(testBun).toBeDefined();
    expect(testBun).toMatch(/^bun-tools AS test-bun$/m);
    expect(testBun).toContain('--network=none');
    expect(testBun).toContain('source=tsconfig.base.json');
    expect(testBun).toContain('source=ci/lighttpd');
    expect(testBun).toContain('bun run test:bun');

    const checkPhp = findStage(dockerfile, 'check-php');
    expect(checkPhp).toBeDefined();
    expect(checkPhp).toMatch(/^php-runtime AS check-php$/m);
    expect(checkPhp).toContain('--network=none');
    expect(checkPhp).toContain('from=dev-deps');
    expect(checkPhp).toContain('target=/workspace/core/php/vendor,rw');
    expect(checkPhp).toContain('phpcs');
    expect(checkPhp).toContain('pest');

    const ci = findStage(dockerfile, 'ci');
    expect(ci).toBeDefined();
    expect(ci).toMatch(/^scratch AS ci$/m);
    for (const stage of [
      'check-html',
      'lint-ts',
      'lint-style',
      'lint-fmt',
      'test-bun',
      'check-php',
    ]) {
      expect(ci, `ci aggregates ${stage}`).toContain(`--from=${stage}`);
    }

    expect(dockerfile).not.toContain('build/static');
    expect(dockerfile).not.toContain('bun --bun');
    expect(dockerfile).not.toContain('jsconfig.json');
    expect(dockerfile).not.toContain('lighttpd-mod-deflate');
    expect(dockerfile).not.toContain('mod_deflate.so');

    const mbstringBuild = findStage(dockerfile, 'php-mbstring-build');
    expect(mbstringBuild).toBeDefined();
    expect(mbstringBuild).toMatch(/^RUN apk add --no-cache \$PHPIZE_DEPS$/m);
    expect(mbstringBuild).toMatch(
      /^RUN --network=none docker-php-ext-configure mbstring --disable-mbregex \\\n\s+&& docker-php-ext-install -j"\$\(nproc\)" mbstring$/m,
    );

    const phpRuntime = findStage(dockerfile, 'php-runtime');
    expect(phpRuntime).toBeDefined();
    expect(phpRuntime).not.toContain('apk add');
    expect(phpRuntime).toContain('COPY --link --from=php-mbstring-build');
    expect(dockerfile).toContain('docker-php-ext-sodium.ini');
  });

  test('declares path-scoped Bake CI checks', () => {
    expect(exists('.keroack/ci.json')).toBe(true);
    expect(read('.keroack/project.toml')).not.toMatch(/^\s*public\s*=/m);
    const ci = JSON.parse(read('.keroack/ci.json')) as CiDescriptor;
    expect(Object.keys(ci).sort()).toEqual([
      'bake_file',
      'checks',
      'infra_checkout',
      'schema',
    ]);
    expect(ci.infra_checkout).toBe(false);
    expect(ci.schema).toBe(1);
    expect(ci.bake_file).toBe('docker-bake.json');
    expect(Object.keys(ci.checks)).toEqual(['ci']);
    const ciCheck = assertDefined(ci.checks['ci'], 'ci check');
    expect(Object.keys(ciCheck)).toEqual(['paths']);
    expect(ciCheck.paths.length).toBeGreaterThan(0);
    for (const expectedPath of [
      '.editorconfig',
      'ci/lighttpd',
      'ci/php',
      'tsconfig.base.json',
      'tsconfig.browser.json',
      'tsconfig.bun.json',
      'tsconfig.json',
    ]) {
      expect(ciCheck.paths, expectedPath).toContain(expectedPath);
    }
    expect(ciCheck.paths).not.toContain('jsconfig.json');
    expect(ciCheck.paths.filter((path) => !exists(path))).toEqual([]);
    const testBunStage = findStage(read('ci/Dockerfile'), 'test-bun');
    expect(testBunStage).toContain('source=ci/lighttpd');
  });

  test("runs image builds through Infra's pinned images action on admitted runners", () => {
    const path = '.github/workflows/build-image.yaml';
    expect(exists(path)).toBe(true);
    const text = read(path);
    // Bun's YAML 1.2 core schema keeps `on` a string key.
    const workflow = Bun.YAML.parse(text) as WorkflowDocument;
    expect(Object.keys(workflow.on).sort()).toEqual([
      'workflow_dispatch',
      'workflow_run',
    ]);
    expect(workflow.on['workflow_run']).toEqual({
      workflows: ['Quality'],
      types: ['completed'],
      branches: ['main'],
    });
    expect(workflow.permissions).toEqual({ contents: 'read' });

    const jobs = Object.values(workflow.jobs);
    expect(jobs).toHaveLength(1);
    const job = assertDefined(jobs[0], 'build-image job');
    expect((job.if ?? '').replace(/\s+/g, ' ')).toBe(
      "vars.ACT != 'true' && vars.KEROACK_ARC_ENABLED == 'true' " +
        "&& (github.event_name != 'workflow_run' || (github.event.workflow_run.conclusion == 'success' " +
        "&& github.event.workflow_run.head_branch == 'main' " +
        '&& github.event.workflow_run.head_repository.full_name == github.repository ' +
        '&& github.event.workflow_run.head_sha == github.sha))',
    );
    expect(job['runs-on']).toBe(runner);
    expect(job.services).toBeUndefined();
    expect(job.container?.image).toMatch(runnerImage);
    // Pinned remote actions only: no local action, no docker:// image, no tag.
    for (const { uses } of job.steps)
      if (uses !== undefined)
        expect(uses).toMatch(/^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/);
    expect(text).not.toMatch(/secrets\./);
    expect(text).not.toMatch(/github\.token/);

    const steps = (action: string): WorkflowStep[] =>
      job.steps.filter(({ uses }) => uses?.startsWith(`${action}@`));
    expect(steps('actions/checkout')[0]?.with).toEqual(checkoutOptions);
    expect(steps('keroack/infra/.github/actions/images')).toHaveLength(1);
    expect(steps('keroack/infra/.github/actions/images')[0]?.uses).toBe(
      `keroack/infra/.github/actions/images@${infraPin()}`,
    );
    const dispatchInputs = workflow.on['workflow_dispatch']?.['inputs'] as
      Record<string, unknown> | undefined;
    expect(Object.keys(dispatchInputs ?? {}).sort()).toEqual([
      'targets',
      'verify_reproducibility',
    ]);
    expect(
      steps('actions/upload-artifact').map((step) => ({
        if: step.if,
        with: step.with,
      })),
    ).toEqual([
      ...['backend', 'frontend'].map((target) => ({
        if: `fromJSON(steps.images.outputs.archives || '{}')['${target}'] != null`,
        with: {
          path: `\${{ fromJSON(steps.images.outputs.archives || '{}')['${target}'] }}`,
          archive: false,
          'retention-days': 1,
          'if-no-files-found': 'error',
        },
      })),
      {
        if: "steps.images.outputs.receipt != ''",
        with: {
          path: '${{ steps.images.outputs.receipt }}',
          archive: false,
          'retention-days': 1,
          'if-no-files-found': 'error',
        },
      },
    ]);
  });

  test("runs Bake quality checks through Infra's pinned bake action", () => {
    const path = '.github/workflows/quality.yaml';
    expect(exists(path)).toBe(true);
    const text = read(path);
    const workflow = Bun.YAML.parse(text) as WorkflowDocument;
    expect(Object.keys(workflow.on).sort()).toEqual([
      'pull_request',
      'push',
      'workflow_dispatch',
    ]);
    expect(workflow.on['push']).toEqual({ branches: ['main'] });
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(Object.keys(workflow.jobs).sort()).toEqual([
      'checks-arc',
      'checks-hosted',
      'quality',
    ]);
    expect(text).not.toMatch(/secrets\./);
    // The one job that may write releases new versions, and runs nothing of the repository.
    const qualityJob = assertDefined(workflow.jobs['quality'], 'quality job');
    const { permissions, steps } = qualityJob;
    expect(permissions).toEqual({ contents: 'write' });
    expect(steps.filter(({ uses }) => uses !== undefined)).toEqual([]);
    const [verdict, release] = steps;
    expect(JSON.stringify(verdict)).not.toMatch(/github\.token/);
    expect(release?.if).toBe(
      "github.event_name == 'push' && github.ref == 'refs/heads/main'",
    );

    const pin = infraPin();
    for (const name of ['checks-arc', 'checks-hosted']) {
      const job = assertDefined(workflow.jobs[name], `job ${name}`);
      expect(JSON.stringify(job)).not.toMatch(/github\.token/);
      for (const { uses } of job.steps)
        if (uses !== undefined)
          expect(uses).toMatch(/^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/);
      const checkout = job.steps.find(({ uses }) =>
        uses?.startsWith('actions/checkout@'),
      );
      expect(checkout?.with).toEqual(checkoutOptions);
      const bake = job.steps.find(({ uses }) =>
        uses?.startsWith('keroack/infra/.github/actions/bake@'),
      );
      expect(bake?.uses).toBe(`keroack/infra/.github/actions/bake@${pin}`);
      expect(bake?.with).toEqual({ targets: '${{ inputs.targets }}' });
    }

    const arc = assertDefined(workflow.jobs['checks-arc'], 'checks-arc');
    expect(arc['runs-on']).toBe(runner);
    expect(arc.if).toContain("vars.KEROACK_ARC_ENABLED == 'true'");
    expect(arc.container?.image).toMatch(runnerImage);
    const hosted = assertDefined(
      workflow.jobs['checks-hosted'],
      'checks-hosted',
    );
    expect(hosted['runs-on']).toBe('ubuntu-24.04');
    expect(hosted.if).toContain(
      "|| vars.ACT == 'true' && github.repository_id == ''",
    );
    expect(hosted.steps.find(({ id }) => id === 'checkout')?.if).toBe(
      "vars.ACT != 'true'",
    );
    expect(qualityJob.name).toBe('Project checks');
    expect(qualityJob.needs).toEqual(['checks-arc', 'checks-hosted']);
  });
});
