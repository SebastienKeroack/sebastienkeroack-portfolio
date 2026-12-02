/**
 * Provides version management utilities for the project, using version.txt
 * (strict SemVer 2.0.0 with leading `v`) as the source of truth and
 * package.json (bare SemVer 2.0.0) as a synced consumer of that version.
 *
 * @author
 * Sébastien Kéroack <code@sebastienkeroack.com>
 * @copyright
 * 2025 Sébastien Kéroack. All rights reserved.
 * @license
 * https://github.com/SebastienKeroack/sebastienkeroack-portfolio/blob/main/LICENSE
 * Apache License
 */

const VERSION_PATTERN =
  /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-(alpha|beta|rc)\.(0|[1-9][0-9]*))?$/;

function normalizeVersion(version) {
  const normalizedVersion = String(version).trim();

  if (!normalizedVersion) throw new Error('Missing version string');
  if (!VERSION_PATTERN.test(normalizedVersion))
    throw new Error(`Invalid version string: ${normalizedVersion}`);

  return normalizedVersion;
}

function getSingleVersionLine(text) {
  const stripped = String(text)
    .replace(/^\uFEFF/, '')
    .replace(/\r?\n$/, '');

  if (!stripped.trim()) throw new Error('Missing version string');
  if (/[\r\n]/.test(stripped))
    throw new Error('version.txt must contain a single version line');

  return normalizeVersion(stripped);
}

/**
 * Formats a strict single-line version.txt payload.
 *
 * @param {string} _text - Ignored previous version.txt contents.
 * @param {string} version - The normalized leading-v SemVer string to write.
 * @returns {string} Updated single-line version.txt contents with trailing newline.
 */
export function replaceVersionText(_text, version) {
  return `${normalizeVersion(version)}\n`;
}

/**
 * Represents a project version loaded from version.txt.
 */
export class Version {
  #value = '';

  /**
   * Constructs a Version instance with the provided leading-v SemVer string.
   *
   * @param {string} version - Leading-v SemVer 2.0.0 string.
   */
  constructor(version) {
    this.#value = normalizeVersion(version);
  }

  /**
   * Loads version information from a version.txt file at the given path.
   *
   * @param {string} path - Path to the version.txt file.
   * @returns {Promise<Version>} A Version instance with the loaded version.
   */
  static async load(path) {
    return Bun.file(path)
      .text()
      .then((text) => new Version(Version.extract(text)));
  }

  /**
   * Extracts the strict single-line leading-v SemVer string from version.txt contents.
   *
   * @param {string} text - version.txt contents.
   * @returns {string} The normalized leading-v SemVer string.
   */
  static extract(text) {
    return getSingleVersionLine(text);
  }

  /**
   * Normalizes a leading-v SemVer 2.0.0 string.
   *
   * @param {string} version - Leading-v SemVer string.
   * @returns {string} The normalized version string.
   */
  static normalize(version) {
    return normalizeVersion(version);
  }

  /**
   * Returns the canonical leading-v SemVer string (e.g. `v0.4.1`).
   *
   * @returns {string} The canonical version string.
   */
  toString() {
    return this.#value;
  }

  /**
   * Returns the bare SemVer 2.0.0 string without leading `v` for package.json (e.g. `0.4.1`).
   *
   * @returns {string} The bare SemVer string.
   */
  toPackageVersion() {
    return this.#value.slice(1);
  }

  /**
   * Writes the canonical leading-v version to version.txt and bare SemVer to package.json.
   *
   * @param {string} versionPath - Path to the version.txt file.
   * @param {string} packagePath - Path to the package.json file.
   * @returns {Promise<void>} Resolves when both files are written.
   */
  async write(versionPath, packagePath) {
    const [versionText, packageJson] = await Promise.all([
      Bun.file(versionPath).text(),
      Bun.file(packagePath).json(),
    ]);

    if (
      !packageJson ||
      typeof packageJson !== 'object' ||
      Array.isArray(packageJson)
    )
      throw new Error('package.json must be a JSON object');
    if (!Object.hasOwn(packageJson, 'version'))
      throw new Error('package.json must have a root version');

    packageJson.version = this.toPackageVersion();
    await Promise.all([
      Bun.write(versionPath, replaceVersionText(versionText, this.#value)),
      Bun.write(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`),
    ]);
  }
}
