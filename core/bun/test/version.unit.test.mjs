import { describe, expect, test } from 'bun:test';
import { parseRelease } from '../src/internal/version.mjs';

describe('parseRelease', () => {
  test('Extracts a single-line leading-v SemVer string', () => {
    const ans = parseRelease('v1.2.3\n');

    expect(typeof ans).toBe('string');
    expect(ans).toBe('v1.2.3');
  });

  test('Normalizes surrounding spaces and allowed prerelease channels', () => {
    for (const [input, expected] of [
      ['   v2.3.4-alpha.0   \n', 'v2.3.4-alpha.0'],
      ['\uFEFFv2.3.4-beta.1\r\n', 'v2.3.4-beta.1'],
      ['v2.3.4-rc.12\n', 'v2.3.4-rc.12'],
    ]) {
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
