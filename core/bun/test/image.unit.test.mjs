import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '../../..');
const exists = (path) => existsSync(join(root, path));
const read = (path) => readFileSync(join(root, path), 'utf8');
const phpImage = Bun.env.PORTFOLIO_PHP_IMAGE;

for (const [profile, image, budget] of [
  ['static', Bun.env.PORTFOLIO_STATIC_IMAGE, 10],
  ['PHP', phpImage, 68],
])
  test.skipIf(!image)(
    `ships the ${profile} runtime in under ${budget} MiB`,
    async () => {
      const size =
        await Bun.$`docker image inspect --format "{{.Size}}" ${image}`.json();
      expect(size).toBeLessThan(budget * 1024 * 1024);
    },
  );

test.skipIf(!phpImage)(
  'bounds the FPM opcode cache for the contact endpoint',
  async () => {
    const command =
      await Bun.$`docker image inspect --format "{{json .Config.Cmd}}" ${phpImage}`.json();
    const info = await Bun.$`docker run --rm ${phpImage} ${command} -i`.text();
    const settings = info
      .split('\n')
      .filter((line) => line.startsWith('opcache.'));
    expect(settings).toContain('opcache.memory_consumption => 8 => 8');
    expect(settings).toContain('opcache.interned_strings_buffer => 1 => 1');
    expect(settings).toContain('opcache.max_accelerated_files => 200 => 200');

    const modules = (
      await Bun.$`docker run --rm ${phpImage} /usr/local/sbin/php-fpm -m`.text()
    )
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('['));
    expect(modules).not.toContain('sodium');
    for (const required of ['curl', 'mbstring', 'openssl', 'Zend OPcache'])
      expect(modules).toContain(required);
  },
);

const infraPin = () =>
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

  test('hides the server version and configures security headers', () => {
    const config = read('ci/lighttpd/lighttpd.conf');
    const fastcgi = read('ci/lighttpd/fastcgi.conf');
    expect(config).toMatch(/^server\.tag = ""$/m);
    for (const header of [
      'X-Content-Type-Options',
      'Referrer-Policy',
      'Permissions-Policy',
      'X-Frame-Options',
      'Content-Security-Policy',
    ])
      expect(config).toContain(`"${header}" =>`);
    expect(fastcgi).toContain('"X-Frame-Options" => "SAMEORIGIN"');
    expect(fastcgi).toContain('https://www.google.com/recaptcha/');
    const connectSrc = fastcgi.match(/connect-src ([^;"]+)/)?.[1] ?? '';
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
    const fastcgi = read('ci/lighttpd/fastcgi.conf');
    expect(config).toMatch(/^server\.follow-symlink = "disable"$/m);
    expect(config).not.toContain('server.follow-symlink = "enable"');
    expect(config).toMatch(
      /\$HTTP\["url"\] !~ "\(\?i\)\[\.\]\(\?:[^"]*json[^"]*\)\$"/,
    );

    const block = fastcgi.match(
      /\$HTTP\["url"\] == "\/contact-config\.json"\s*\{[^}]*\}/,
    )?.[0];
    expect(block).toBeDefined();
    expect(block).toContain('server.follow-symlink = "enable"');
    expect(
      fastcgi.match(/server\.follow-symlink\s*=\s*"enable"/g),
    ).toHaveLength(1);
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
describe.skipIf(!existsSync(join(root, '.git')))('the static image', () => {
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

  test('declares static, full, and php images that the publisher sends to the Sites project', () => {
    expect(exists('.keroack/images.json')).toBe(true);
    const descriptor = JSON.parse(read('.keroack/images.json'));
    expect(Object.keys(descriptor).sort()).toEqual([
      'bake_file',
      'images',
      'schema',
    ]);
    expect(descriptor.schema).toBe(1);
    expect(Object.keys(descriptor.images)).toEqual(['static', 'full', 'php']);
    expect(exists(descriptor.bake_file)).toBe(true);
    const bakeTargets = JSON.parse(read(descriptor.bake_file)).target;

    const expectedRepositories = {
      static:
        'registry.mgmt-prod.yqb1.keroack.internal:18443/sites/portfolio-static',
      full: 'registry.mgmt-prod.yqb1.keroack.internal:18443/sites/portfolio-full',
      php: 'registry.mgmt-prod.yqb1.keroack.internal:18443/sites/portfolio-php',
    };
    for (const [name, repository] of Object.entries(expectedRepositories)) {
      const image = descriptor.images[name];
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
      expect(image.build_paths, name).toContain(bakeTargets[name].dockerfile);
      expect(image.build_paths, name).not.toContain('.keroack/images.json');
      expect(image.build_paths, name).not.toContain(descriptor.bake_file);
    }
    expect(descriptor.images.full.build_paths).toContain(
      'ci/lighttpd/fastcgi.conf',
    );
    for (const phpPath of [
      'ci/php/pool.conf',
      'core/php/composer.json',
      'core/php/composer.lock',
      'core/php/language',
      'core/php/src',
    ])
      expect(descriptor.images.php.build_paths).toContain(phpPath);
  });

  test('declares Bake targets for static, full, php, and ci with all published images as default', () => {
    expect(exists('.keroack/images.json')).toBe(true);
    const { bake_file } = JSON.parse(read('.keroack/images.json'));
    expect(exists(bake_file)).toBe(true);
    const bake = JSON.parse(read(bake_file));
    expect(Object.keys(bake).sort()).toEqual(['group', 'target']);
    expect(bake.group).toEqual({
      default: { targets: ['static', 'full', 'php'] },
    });
    expect(Object.keys(bake.target).sort()).toEqual([
      'ci',
      'full',
      'php',
      'static',
    ]);
    expect(bake.target.static).toEqual({
      context: '.',
      dockerfile: 'ci/Dockerfile',
      target: 'runtime-static',
    });
    expect(bake.target.full).toEqual({
      context: '.',
      dockerfile: 'ci/Dockerfile',
      target: 'runtime-full',
    });
    expect(bake.target.php).toEqual({
      context: '.',
      dockerfile: 'ci/Dockerfile',
      target: 'runtime-php',
    });
    expect(bake.target.ci).toEqual({
      context: '.',
      dockerfile: 'ci/Dockerfile',
      target: 'ci',
    });
    const dockerfile = read('ci/Dockerfile');
    expect(dockerfile).toMatch(/^FROM \S+ AS runtime-static$/m);
    expect(dockerfile).toMatch(/^FROM \S+ AS runtime-full$/m);
    expect(dockerfile).toMatch(/^FROM \S+ AS runtime-php$/m);
    expect(dockerfile).toMatch(/^FROM \S+ AS ci$/m);
    expect(dockerfile).not.toContain('validated-site');

    const runtimeFull = dockerfile
      .split(/^FROM /m)
      .find((stage) => /^\S+ AS runtime-full$/m.test(stage));
    expect(runtimeFull).toContain(
      'COPY --from=site /workspace/build/public_html /var/www/public_html',
    );
    expect(runtimeFull).toContain(
      'COPY --from=site /workspace/build/compressed /var/www/compressed',
    );
    expect(runtimeFull).toContain(
      'COPY --from=site /workspace/build/runtime/contact.json /etc/portfolio/runtime/contact.json',
    );
  });

  test('caches Java independently and validates the tested workspace', () => {
    const dockerfile = read('ci/Dockerfile');
    const ci = dockerfile
      .split(/^FROM /m)
      .find((stage) => /^\S+ AS ci$/m.test(stage));
    expect(ci).not.toMatch(/^build AS ci/);
    expect(ci).toMatch(
      /openjdk21-jre-headless\nRUN --network=none --mount=from=build,source=\/workspace,target=\/workspace,rw /,
    );
    expect(ci).toContain(
      'bun --no-install core/bun/src/build.mjs static build/static',
    );
    expect(ci).toContain(
      'bun run lint:html-validator build/static/public_html',
    );
    expect(ci).not.toContain('bun --bun');

    const tools = dockerfile
      .split(/^FROM /m)
      .find((stage) => /^\S+ AS tools$/m.test(stage));
    expect(tools).toContain('ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=0');

    const buildStage = dockerfile
      .split(/^FROM /m)
      .find((stage) => /^\S+ AS build$/m.test(stage));
    expect(buildStage).not.toContain('bun --bun');

    expect(dockerfile).not.toContain('lighttpd-mod-deflate');
    expect(dockerfile).not.toContain('mod_deflate.so');

    const mbstringBuild = dockerfile
      .split(/^FROM /m)
      .find((stage) => /^\S+ AS php-mbstring-build$/m.test(stage));
    expect(mbstringBuild).toBeDefined();
    expect(mbstringBuild).toMatch(/^RUN apk add --no-cache \$PHPIZE_DEPS$/m);
    expect(mbstringBuild).toMatch(
      /^RUN --network=none docker-php-ext-configure mbstring --disable-mbregex \\\n\s+&& docker-php-ext-install -j"\$\(nproc\)" mbstring$/m,
    );

    const phpRuntime = dockerfile
      .split(/^FROM /m)
      .find((stage) => /^\S+ AS php-runtime$/m.test(stage));
    expect(phpRuntime).toBeDefined();
    expect(phpRuntime).not.toContain('apk add');
    expect(phpRuntime).toContain('COPY --from=php-mbstring-build');
    expect(dockerfile).toContain('docker-php-ext-sodium.ini');
  });

  test('declares path-scoped Bake CI checks', () => {
    expect(exists('.keroack/ci.json')).toBe(true);
    expect(read('.keroack/project.toml')).not.toMatch(/^\s*public\s*=/m);
    const ci = JSON.parse(read('.keroack/ci.json'));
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
    expect(Object.keys(ci.checks.ci)).toEqual(['paths']);
    expect(ci.checks.ci.paths.length).toBeGreaterThan(0);
    expect(ci.checks.ci.paths).toContain('ci/lighttpd');
    expect(ci.checks.ci.paths).toContain('ci/php');
    expect(ci.checks.ci.paths.filter((path) => !exists(path))).toEqual([]);
    const buildStage = read('ci/Dockerfile')
      .split(/^FROM /m)
      .find((stage) => /^\S+ AS build$/m.test(stage));
    expect(buildStage).toContain('COPY ci/lighttpd ci/lighttpd');
  });

  test("runs image builds through Infra's pinned images action on admitted runners", () => {
    const path = '.github/workflows/build-image.yaml';
    expect(exists(path)).toBe(true);
    const text = read(path);
    // Bun's YAML 1.2 core schema keeps `on` a string key.
    const workflow = Bun.YAML.parse(text);
    expect(Object.keys(workflow.on).sort()).toEqual([
      'workflow_dispatch',
      'workflow_run',
    ]);
    expect(workflow.on.workflow_run).toEqual({
      workflows: ['Quality'],
      types: ['completed'],
      branches: ['main'],
    });
    expect(workflow.permissions).toEqual({ contents: 'read' });

    const jobs = Object.values(workflow.jobs);
    expect(jobs).toHaveLength(1);
    const [job] = jobs;
    expect(job.if.replace(/\s+/g, ' ')).toBe(
      "vars.ACT != 'true' && vars.KEROACK_ARC_ENABLED == 'true' " +
        "&& (github.event_name != 'workflow_run' || (github.event.workflow_run.conclusion == 'success' " +
        "&& github.event.workflow_run.head_branch == 'main' " +
        '&& github.event.workflow_run.head_repository.full_name == github.repository ' +
        '&& github.event.workflow_run.head_sha == github.sha))',
    );
    expect(job['runs-on']).toBe(runner);
    expect(job.services).toBeUndefined();
    expect(job.container.image).toMatch(runnerImage);
    // Pinned remote actions only: no local action, no docker:// image, no tag.
    for (const { uses } of job.steps)
      if (uses !== undefined)
        expect(uses).toMatch(/^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/);
    expect(text).not.toMatch(/secrets\./);
    expect(text).not.toMatch(/github\.token/);

    const steps = (action) =>
      job.steps.filter(({ uses }) => uses?.startsWith(`${action}@`));
    expect(steps('actions/checkout')[0].with).toEqual(checkoutOptions);
    expect(steps('keroack/infra/.github/actions/images')).toHaveLength(1);
    expect(steps('keroack/infra/.github/actions/images')[0].uses).toBe(
      `keroack/infra/.github/actions/images@${infraPin()}`,
    );
    expect(Object.keys(workflow.on.workflow_dispatch.inputs).sort()).toEqual([
      'targets',
      'verify_reproducibility',
    ]);
    expect(
      steps('actions/upload-artifact').map((step) => ({
        if: step.if,
        with: step.with,
      })),
    ).toEqual([
      ...['full', 'php', 'static'].map((target) => ({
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
    const workflow = Bun.YAML.parse(text);
    expect(Object.keys(workflow.on).sort()).toEqual([
      'pull_request',
      'push',
      'workflow_dispatch',
    ]);
    expect(workflow.on.push).toEqual({ branches: ['main'] });
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(Object.keys(workflow.jobs).sort()).toEqual([
      'checks-arc',
      'checks-hosted',
      'quality',
    ]);
    expect(text).not.toMatch(/secrets\./);
    // The one job that may write releases new versions, and runs nothing of the repository.
    const { permissions, steps } = workflow.jobs.quality;
    expect(permissions).toEqual({ contents: 'write' });
    expect(steps.filter(({ uses }) => uses !== undefined)).toEqual([]);
    const [verdict, release] = steps;
    expect(JSON.stringify(verdict)).not.toMatch(/github\.token/);
    expect(release.if).toBe(
      "github.event_name == 'push' && github.ref == 'refs/heads/main'",
    );

    const pin = infraPin();
    for (const name of ['checks-arc', 'checks-hosted']) {
      expect(JSON.stringify(workflow.jobs[name])).not.toMatch(/github\.token/);
      const job = workflow.jobs[name];
      for (const { uses } of job.steps)
        if (uses !== undefined)
          expect(uses).toMatch(/^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/);
      const checkout = job.steps.find(({ uses }) =>
        uses?.startsWith('actions/checkout@'),
      );
      expect(checkout.with).toEqual(checkoutOptions);
      const bake = job.steps.find(({ uses }) =>
        uses?.startsWith('keroack/infra/.github/actions/bake@'),
      );
      expect(bake.uses).toBe(`keroack/infra/.github/actions/bake@${pin}`);
      expect(bake.with).toEqual({ targets: '${{ inputs.targets }}' });
    }

    const arc = workflow.jobs['checks-arc'];
    expect(arc['runs-on']).toBe(runner);
    expect(arc.if).toContain("vars.KEROACK_ARC_ENABLED == 'true'");
    expect(arc.container.image).toMatch(runnerImage);
    const hosted = workflow.jobs['checks-hosted'];
    expect(hosted['runs-on']).toBe('ubuntu-24.04');
    expect(hosted.if).toContain(
      "|| vars.ACT == 'true' && github.repository_id == ''",
    );
    expect(hosted.steps.find(({ id }) => id === 'checkout').if).toBe(
      "vars.ACT != 'true'",
    );
    expect(workflow.jobs.quality.name).toBe('Project checks');
    expect(workflow.jobs.quality.needs).toEqual([
      'checks-arc',
      'checks-hosted',
    ]);
  });
});
