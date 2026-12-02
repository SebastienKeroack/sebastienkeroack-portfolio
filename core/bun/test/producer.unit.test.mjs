import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '../../..');
const { scripts } = await Bun.file(join(root, 'package.json')).json();

describe('native producer inputs', () => {
  // The Docker build omits source-control metadata and the recipe itself.
  test.skipIf(!existsSync(join(root, '.git')))(
    'admits the Bun lock to source and the Docker build',
    () => {
      expect(existsSync(join(root, 'bun.lock'))).toBe(true);
      expect(
        Bun.spawnSync(
          ['git', 'check-ignore', '--no-index', '--quiet', 'bun.lock'],
          {
            cwd: root,
          },
        ).exitCode,
      ).toBe(1);

      const dockerfile = readFileSync(join(root, 'ci/Dockerfile'), 'utf8');
      expect(dockerfile).toMatch(/^COPY .*\bbun\.lock\b.*$/m);
      expect(dockerfile).toMatch(/^\s*bun ci --ignore-scripts$/m);
    },
  );

  test.skipIf(!existsSync(join(root, '.git')))(
    'rejects the retired Kubernetes launcher before creating local files',
    () => {
      const scratch = join(root, '.cache', 'compose-launcher');
      mkdirSync(scratch, { recursive: true });
      const fixture = mkdtempSync(join(scratch, 'project-'));
      try {
        copyFileSync(join(root, 'setup.sh'), join(fixture, 'setup.sh'));
        writeFileSync(join(fixture, '.env.example'), 'BUILD_RUN_TESTS=true\n');
        const result = Bun.spawnSync(['bash', 'setup.sh', 'kubernetes'], {
          cwd: fixture,
          env: { PATH: process.env.PATH },
        });
        expect(existsSync(join(fixture, '.env'))).toBe(false);
        expect(result.exitCode).toBe(2);
        expect(result.stderr.toString()).toBe(
          'Usage: setup.sh {refresh [--check]|docker|hooks}\n',
        );
      } finally {
        rmSync(fixture, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(!existsSync(join(root, '.git')))(
    'preserves caller overrides when launching Compose',
    () => {
      const scratch = join(root, '.cache', 'compose-launcher');
      mkdirSync(scratch, { recursive: true });
      const fixture = mkdtempSync(join(scratch, 'project-'));
      try {
        for (const file of ['setup.sh', '.envrc'])
          copyFileSync(join(root, file), join(fixture, file));
        writeFileSync(join(fixture, 'version.txt'), 'v0.0.9\n');
        writeFileSync(
          join(fixture, '.env'),
          'RECAPTCHA_SITE_KEY=file-fixture\nBUILD_RUN_LINT=true\nBUILD_RUN_TESTS=true\n',
        );
        writeFileSync(
          join(fixture, 'docker'),
          '#!/bin/bash\nprintf "%s\\n" "$RECAPTCHA_SITE_KEY/$BUILD_RUN_LINT/$BUILD_RUN_TESTS/$PROJECT_VERSION"\n',
          { mode: 0o755 },
        );
        const result = Bun.spawnSync(['bash', 'setup.sh', 'docker'], {
          cwd: fixture,
          env: {
            PATH: `${fixture}${delimiter}${process.env.PATH}`,
            RECAPTCHA_SITE_KEY: 'caller-fixture',
            BUILD_RUN_LINT: 'false',
            BUILD_RUN_TESTS: 'false',
            PROJECT_VERSION: 'v9.9.9',
          },
        });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        expect(result.stdout.toString()).toContain(
          'caller-fixture/false/false/v0.0.9\n',
        );
      } finally {
        rmSync(fixture, { recursive: true, force: true });
      }
    },
  );

  test('names the native Bun test obligation', () => {
    expect(scripts['test:bun']).toBe('bun test');
  });
});

describe('native aggregates', () => {
  let fixture;

  beforeEach(() => {
    const scratch = join(root, '.cache', 'native-aggregates');
    mkdirSync(scratch, { recursive: true });
    fixture = mkdtempSync(join(scratch, 'aggregate-'));
    symlinkSync(join(root, 'node_modules'), join(fixture, 'node_modules'));
    writeFileSync(
      join(fixture, 'bunfig.toml'),
      '[install]\nauto = "disable"\n',
    );
  });

  afterEach(() => rmSync(fixture, { recursive: true, force: true }));

  test('fix:all runs every fixer in order without a separate runner package', () => {
    rmSync(join(fixture, 'node_modules'));
    const fixers = ['fix:eslint', 'fix:prettier', 'fix:phpcs', 'fix:stylelint'];
    writeFileSync(
      join(fixture, 'package.json'),
      JSON.stringify({
        scripts: {
          'fix:all': scripts['fix:all'],
          ...Object.fromEntries(
            fixers.map((fixer, index) => [
              fixer,
              `echo ${fixer} >> executed; exit ${Number(index === 1)}`,
            ]),
          ),
        },
      }),
    );

    const result = Bun.spawnSync([process.execPath, 'run', 'fix:all'], {
      cwd: fixture,
    });
    expect(existsSync(join(fixture, 'executed'))).toBe(true);
    expect(
      readFileSync(join(fixture, 'executed'), 'utf8').trim().split('\n'),
    ).toEqual(fixers);
    expect(result.exitCode).not.toBe(0);
  });

  for (const [aggregate, parts] of [
    ['test:all', ['test:bun', 'test:php']],
    [
      'lint:all',
      ['lint:eslint', 'lint:prettier', 'lint:phpcs', 'lint:stylelint'],
    ],
  ]) {
    for (let failures = 0; failures < 2 ** parts.length; failures++) {
      const statuses = parts.map((_, index) => (failures >> index) & 1);

      test(`${aggregate} with exits ${statuses.join(', ')}`, () => {
        writeFileSync(
          join(fixture, 'package.json'),
          JSON.stringify({
            scripts: {
              [aggregate]: scripts[aggregate],
              ...Object.fromEntries(
                parts.map((part, index) => [
                  part,
                  `echo ${part} >> executed; exit ${statuses[index]}`,
                ]),
              ),
              'lint:html-validator': 'echo lint:html-validator >> executed',
            },
          }),
        );
        // The old test:all invokes bun test directly instead of test:bun.
        writeFileSync(
          join(fixture, 'part.test.mjs'),
          `import { appendFileSync } from 'node:fs';
appendFileSync('executed', 'test:bun\\n');
process.exit(${statuses[0]});
`,
        );

        const result = Bun.spawnSync([process.execPath, 'run', aggregate], {
          cwd: fixture,
        });
        if (failures === 0) expect(result.exitCode).toBe(0);
        else expect(result.exitCode).not.toBe(0);

        const executed = readFileSync(join(fixture, 'executed'), 'utf8')
          .trim()
          .split('\n');
        if (aggregate === 'test:all') expect(executed).toEqual(parts);
        else expect(executed.sort()).toEqual([...parts].sort());
      });
    }
  }
});
