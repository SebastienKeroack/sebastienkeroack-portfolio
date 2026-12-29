import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

interface PackageManifest {
  scripts: Record<string, string>;
}

const root = resolve(import.meta.dir, '../../..');
const { scripts } = (await Bun.file(
  join(root, 'package.json'),
).json()) as PackageManifest;

function tomlSection(source: string, name: string): string {
  const match = source.match(
    new RegExp(
      `^\\[${name}\\][^\\n]*\\n([\\s\\S]*?)(?=^\\[|$(?![\\r\\n]))`,
      'm',
    ),
  );
  return match?.[1] ?? '';
}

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
      expect(dockerfile).toMatch(/--mount=type=bind,source=bun\.lock\b/);
      expect(dockerfile).toMatch(/\bbun ci --ignore-scripts\b/);
    },
  );

  test('names the native Bun lint, typecheck, format, and test obligations', () => {
    expect(scripts['build']).toBe('bun run core/bun/src/build.ts');
    expect(scripts['bench']).toBe('bun run core/bun/bench/bundle.bench.ts');
    expect(scripts['lint:bun']).toBe('bun lint');
    expect(scripts['lint:typecheck']).toBe('bun check -b');
    expect(scripts['lint:prettier']).toBe('bun fmt --check');
    expect(scripts['fix:bun']).toBe('bun lint --fix');
    expect(scripts['format']).toBe('bun fmt');
    expect(scripts['test:bun']).toBe('bun test --parallel --coverage');
    expect(scripts['test:all']).toContain('--parallel');
    expect(existsSync(join(root, 'core/bun/eslint.config.js'))).toBe(false);
    expect(existsSync(join(root, 'jsconfig.json'))).toBe(false);

    const bunfig = readFileSync(join(root, 'bunfig.toml'), 'utf8');
    const fmtSection = tomlSection(bunfig, 'fmt');
    expect(fmtSection).toMatch(/^config = "core\/bun\/\.prettierrc\.yaml"$/m);
    expect(fmtSection).toMatch(/^ignorePath = "core\/bun\/\.prettierignore"$/m);

    const lintSection = tomlSection(bunfig, 'lint');
    expect(lintSection).toMatch(
      /^ignorePath = "core\/bun\/\.prettierignore"$/m,
    );
    expect(lintSection).toMatch(/^maxWarnings = 0$/m);
    expect(lintSection).toMatch(/^typeAware = true$/m);

    const runSection = tomlSection(bunfig, 'run');
    expect(runSection).toMatch(/^bun = true$/m);
    expect(runSection).toMatch(/^noOrphans = true$/m);

    const testSection = tomlSection(bunfig, 'test');
    expect(testSection).toMatch(/^root = "core\/bun\/test"$/m);
    expect(testSection).toMatch(/^coverageDir = "\.cache\/coverage"$/m);
    expect(testSection).toMatch(/^coverageThreshold\b/m);
  });

  test.skipIf(!existsSync(join(root, 'tsconfig.base.json')))(
    'keeps bun check stateless without root tsbuildinfo artifacts',
    async () => {
      const baseTsconfig = (await Bun.file(
        join(root, 'tsconfig.base.json'),
      ).json()) as { compilerOptions?: { incremental?: boolean } };
      expect(baseTsconfig.compilerOptions?.incremental).toBe(false);
    },
  );
});

describe('native aggregates', () => {
  let fixture = '';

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
    const fixers = ['fix:bun', 'fix:prettier', 'fix:phpcs', 'fix:stylelint'];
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

  const aggregates: ReadonlyArray<readonly [string, readonly string[]]> = [
    ['test:all', ['test:bun', 'test:php']],
    [
      'lint:all',
      [
        'lint:bun',
        'lint:typecheck',
        'lint:prettier',
        'lint:phpcs',
        'lint:stylelint',
      ],
    ],
  ];

  for (const [aggregate, parts] of aggregates) {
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
        // Guard against regressions that invoke bun test directly instead of test:bun.
        writeFileSync(
          join(fixture, 'part.test.ts'),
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
        expect(executed.sort()).toEqual([...parts].sort());
      });
    }
  }
});
