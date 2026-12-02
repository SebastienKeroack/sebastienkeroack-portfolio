/**
 * Provides unit tests for version management utilities and the Version class.
 * Ensures strict SemVer 2.0.0 parsing (leading `v` in version.txt, bare SemVer
 * in package.json) and formatting.
 *
 * @author
 * Sébastien Kéroack <code@sebastienkeroack.com>
 * @copyright
 * 2025 Sébastien Kéroack. All rights reserved.
 * @license
 * https://github.com/SebastienKeroack/sebastienkeroack-portfolio/blob/main/LICENSE
 * Apache License
 */

import { describe, expect, test } from 'bun:test';
import { replaceVersionText, Version } from '../src/internal/version.mjs';

describe('replaceVersionText', () => {
  test('Formats strict single-line leading-v SemVer regardless of legacy lines', () => {
    const ans = replaceVersionText(
      '0.3.0-6+2eb9e8f\n\n## Also at:\n## - package.toml\n',
      'v0.4.0',
    );

    expect(typeof ans).toBe('string');
    expect(ans).toBe('v0.4.0\n');
  });

  test('Preserves allowed prerelease channels in single-line output', () => {
    const ans = replaceVersionText('', 'v1.2.3-rc.1');

    expect(typeof ans).toBe('string');
    expect(ans).toBe('v1.2.3-rc.1\n');
  });
});

describe('Version.extract', () => {
  test('Extracts a single-line leading-v SemVer string', () => {
    const ans = Version.extract('v1.2.3\n');

    expect(typeof ans).toBe('string');
    expect(ans).toBe('v1.2.3');
  });

  test('Normalizes surrounding spaces and allowed prerelease channels', () => {
    for (const [input, expected] of [
      ['   v2.3.4-alpha.0   \n', 'v2.3.4-alpha.0'],
      ['\uFEFFv2.3.4-beta.1\r\n', 'v2.3.4-beta.1'],
      ['v2.3.4-rc.12\n', 'v2.3.4-rc.12'],
    ]) {
      expect(Version.extract(input)).toBe(expected);
    }
  });

  test('Throws when the file is empty', () => {
    expect(() => Version.extract('   \n')).toThrow('Missing version string');
  });

  test('Throws on multi-line version.txt files', () => {
    expect(() => Version.extract('v1.2.3\n\n## Also at:\n')).toThrow(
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
      expect(() => Version.extract(`${invalid}\n`)).toThrow(
        `Invalid version string: ${invalid}`,
      );
    });
  }
});

describe('Version formatting', () => {
  test('Returns canonical leading-v toString and bare toPackageVersion', () => {
    const ver = new Version('v1.2.3-beta.1');

    expect(ver.toString()).toBe('v1.2.3-beta.1');
    expect(ver.toPackageVersion()).toBe('1.2.3-beta.1');
  });
});
