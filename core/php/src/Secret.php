<?php

declare(strict_types=1);

namespace SKPortfolio;

final class Secret {
  public static function read(string $name): string {
    $path = $_ENV["{$name}_FILE"] ?? null;
    if (is_string($path) && $path !== '') {
      if (!is_file($path) || !is_readable($path)) {
        return '';
      }
      $raw = file_get_contents($path);
      return is_string($raw) ? rtrim($raw, "\r\n") : '';
    }

    $value = $_ENV[$name] ?? '';
    return is_string($value) ? $value : '';
  }
}
