import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

test('records the release and source revision without rewriting the inputs', async () => {
  const project = resolve(import.meta.dir, '../../..');
  const scratch = join(project, '.cache', 'bundle-tests');
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(join(scratch, 'version-'));
  const versionPath = join(root, 'version.txt');
  const release = 'v2.3.4-rc.1\n';
  const packagePath = join(root, 'package.json');
  const metadata = '{"private":true}\n';
  const env = {
    PATH: process.env.PATH,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };

  function git(...args) {
    const { exitCode, stdout, stderr } = Bun.spawnSync(['git', ...args], {
      cwd: root,
      env,
    });
    expect(exitCode, stderr.toString()).toBe(0);
    return stdout.toString().trim();
  }

  async function build(expected, revision = '') {
    const { exitCode, stdout, stderr } = Bun.spawnSync(
      [process.execPath, join(root, 'core/bun/src/build.mjs'), 'static'],
      { cwd: scratch, env: { ...env, PROJECT_GIT_OID: revision } },
    );
    expect(exitCode, stderr.toString()).toBe(0);
    const manifest = Bun.file(
      join(root, 'build/bun/public_html.manifest.json'),
    );
    expect(await manifest.exists(), stdout.toString()).toBe(true);
    expect((await manifest.json()).version).toBe(expected);
    expect(stdout.toString()).toContain(expected);
    expect(await Bun.file(versionPath).text()).toBe(release);
    expect(await Bun.file(packagePath).text()).toBe(metadata);
  }

  try {
    for (const source of [
      'core/bun/src/build.mjs',
      'core/bun/src/internal/bundle.mjs',
      'core/bun/src/internal/version.mjs',
    ]) {
      await Bun.write(join(root, source), Bun.file(join(project, source)));
    }
    const page = join(root, 'core/public_html/index.html');
    await Bun.write(page, '<h1>Version fixture</h1>');
    await Bun.write(versionPath, release);
    await Bun.write(packagePath, metadata);
    await Bun.write(join(root, '.gitignore'), '/build/\n');
    await build('2.3.4-rc.1+abc1234', 'abc1234');
    await build('2.3.4-rc.1+unknown');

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
    await build(`2.3.4-rc.1+${oid}`, 'abc1234');
    await Bun.write(join(root, 'core/public_html/new.html'), '<p>New</p>');
    await build(`2.3.4-rc.1+${oid}.dirty`);

    const custom = Bun.spawnSync(
      [
        process.execPath,
        join(root, 'core/bun/src/build.mjs'),
        'static',
        'build/static',
      ],
      { cwd: scratch, env },
    );
    expect(custom.exitCode, custom.stderr.toString()).toBe(0);
    expect(
      await Bun.file(
        join(root, 'build/static/public_html/index.html'),
      ).exists(),
    ).toBe(true);
    expect(
      await Bun.file(
        join(root, 'build/static/compressed/precompressed.conf'),
      ).exists(),
    ).toBe(true);
    expect(
      await Bun.file(
        join(root, 'build/static/bun/public_html.manifest.json'),
      ).exists(),
    ).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
