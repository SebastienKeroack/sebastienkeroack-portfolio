import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { buildVersion, parseRelease } from '../src/internal/version.ts';

const scratch = resolve(import.meta.dir, '../../../.cache/version-tests');
const gitEnv: Record<string, string | undefined> = {
  PATH: process.env['PATH'],
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

describe('parseRelease', () => {
  test('Extracts a single-line leading-v SemVer string', () => {
    const release = parseRelease('v1.2.3\n');

    expect(typeof release).toBe('string');
    expect(release).toBe('v1.2.3');
  });

  test('Normalizes surrounding spaces and allowed prerelease channels', () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['   v2.3.4-alpha.0   \n', 'v2.3.4-alpha.0'],
      ['\uFEFFv2.3.4-beta.1\r\n', 'v2.3.4-beta.1'],
      ['v2.3.4-rc.12\n', 'v2.3.4-rc.12'],
    ];
    for (const [input, expected] of cases) {
      expect(parseRelease(input)).toBe(expected);
    }
  });

  test('Throws when the file is empty', () => {
    expect(() => parseRelease('   \n')).toThrow('Missing version string');
  });

  test('Throws on multi-line version.txt files', () => {
    expect(() => parseRelease('v1.2.3\n\n## Also at:\n')).toThrow(
      'version.txt must contain a single version line',
    );
  });

  for (const invalid of [
    '1.2.3',
    'v01.2.3',
    'v1.02.3',
    'v1.2.03',
    'v1.2.3-dev.1',
    'v1.2.3-beta.01',
    'v1.2.3+build.9',
    'version: v1.2.3',
  ]) {
    test(`Throws on invalid version ${invalid}`, () => {
      expect(() => parseRelease(`${invalid}\n`)).toThrow(
        `Invalid version string: ${invalid}`,
      );
    });
  }
});

describe('buildVersion', () => {
  test('rejects a malformed PROJECT_GIT_OID when no .git directory is present', async () => {
    await mkdir(scratch, { recursive: true });
    const work = await mkdtemp(join(scratch, 'oid-'));
    const versionPath = join(work, 'version.txt');
    const previousOid = Bun.env['PROJECT_GIT_OID'];
    try {
      await Bun.write(versionPath, 'v1.2.3\n');
      Bun.env['PROJECT_GIT_OID'] = 'not-a-hex-oid!';
      await expect(buildVersion(versionPath)).rejects.toThrow(
        'PROJECT_GIT_OID must name the source commit',
      );
    } finally {
      if (previousOid === undefined) delete Bun.env['PROJECT_GIT_OID'];
      else Bun.env['PROJECT_GIT_OID'] = previousOid;
      await rm(work, { recursive: true, force: true });
    }
  });

  test('falls back to unknown on an unborn Git repository and fails when git status fails', async () => {
    await mkdir(scratch, { recursive: true });
    const work = await mkdtemp(join(scratch, 'git-'));
    const versionPath = join(work, 'version.txt');

    function git(...args: string[]): string {
      const { exitCode, stdout, stderr } = Bun.spawnSync(['git', ...args], {
        cwd: work,
        env: gitEnv,
      });
      expect(exitCode, stderr.toString()).toBe(0);
      return stdout.toString().trim();
    }

    try {
      await Bun.write(versionPath, 'v1.2.3\n');
      git('init', '--quiet');
      expect(await buildVersion(versionPath)).toBe('1.2.3+unknown');

      git('add', 'version.txt');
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
      git('config', 'core.bare', 'true');
      await expect(buildVersion(versionPath)).rejects.toThrow(
        'Unable to read the Git worktree status',
      );
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });
});
