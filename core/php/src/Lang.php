<?php

namespace SKPortfolio;

final class Lang {
  private static array $data = [];

  /**
   * Get the language parts from a language code.
   *
   * @param string $langCode The language code to validate.
   * @return array Returns the matches array if valid,
   *               or an empty array if invalid.
   */
  public static function getLangParts(string $langCode): array {
    $matches = [];
    if (
      preg_match(
        '/^([a-z]{2})(_[a-z]{4})?(_[a-z]{2})?$/',
        strtolower($langCode),
        $matches,
      )
    ) {
      return [
        0 => $matches[0],
        'lang' => $matches[1],
        'script' => $matches[2] ?? '',
        'country' => $matches[3] ?? '',
      ];
    }
    return [];
  }

  public static function getLangCode(string $filename): string {
    $matches = [];
    preg_match('/^app\.lang-([a-z_]{2,})\.php$/', $filename, $matches);
    return $matches[1] ?? '';
  }

  public static function getLangCodes(string $langCode): array {
    if (!($langParts = self::getLangParts($langCode))) {
      return [];
    }

    $langCodes = [];
    if ($langParts['script'] && $langParts['country']) {
      $langCodes[] =
        $langParts['lang'] . $langParts['script'] . $langParts['country'];
    }
    if ($langParts['country']) {
      $langCodes[] = $langParts['lang'] . $langParts['country'];
    }
    if ($langParts['script']) {
      $langCodes[] = $langParts['lang'] . $langParts['script'];
    }
    $langCodes[] = $langParts['lang'];

    return $langCodes;
  }

  public static function getLangPath(
    array $langCodes,
    string $dirPath,
  ): string {
    foreach ($langCodes as $code) {
      $filePath = $dirPath . DIRECTORY_SEPARATOR . 'app.lang-' . $code . '.php';
      if (is_readable($filePath)) {
        return $filePath;
      }
    }

    return '';
  }

  public static function loadLanguage(string $path): array {
    $data = is_file($path) && is_readable($path) ? require $path : [];
    return is_array($data) ? $data : [];
  }

  /**
   * Set the language for application.
   * The default language is English.
   *
   * @param string $langCode ISO 639-1 2-character language code
   *                         (e.g. French is "fr") Optionally, the language code
   *                         can be enhanced with a 4-character script
   *                         annotation and/or a 2-character country annotation.
   * @param string $langPath Path to the language file directory,
   *                         with trailing separator (slash).
   *
   * @return bool Returns true if the requested language was loaded,
   *              false otherwise.
   */
  public static function initialize(
    string $langCode = 'en',
    string $langDir = '',
  ): bool {
    $catalogs = dirname(__DIR__) . '/language';
    $default = $catalogs . '/app.lang-en.php';
    $path =
      strtolower($langCode) === 'en'
        ? $default
        : self::getLangPath(
          self::getLangCodes($langCode),
          $langDir ?: $catalogs,
        );
    $data = self::loadLanguage($path);
    self::$data = $data ?: self::loadLanguage($default);
    return $data !== [];
  }

  public static function get(string $key): string {
    self::ensureInitialized();
    return self::$data[$key] ?? $key;
  }

  public static function getAll(): array {
    self::ensureInitialized();
    return self::$data;
  }

  public static function clear(): void {
    self::$data = [];
  }

  private static function ensureInitialized(): void {
    if (!self::$data) {
      self::initialize();
    }
  }
}
