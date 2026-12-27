<?php

declare(strict_types=1);

namespace SKPortfolio\Forms;

use SKPortfolio\Secret;

final class ReCAPTCHAV2 {
  public static function verify(#[\SensitiveParameter] string $token): bool {
    $secret = Secret::read('RECAPTCHA_SECRET_KEY');
    $allowedHosts = self::allowedHostnames();
    if ($secret === '' || $allowedHosts === []) {
      return false;
    }

    $handle = curl_init('https://www.google.com/recaptcha/api/siteverify');
    if (
      $handle === false ||
      !curl_setopt_array($handle, [
        CURLOPT_CONNECTTIMEOUT => 3,
        CURLOPT_TIMEOUT => 8,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_POSTFIELDS => http_build_query(
          [
            'secret' => $secret,
            'response' => $token,
          ],
          arg_separator: '&',
        ),
      ])
    ) {
      return false;
    }

    $body = curl_exec($handle);
    if (
      !is_string($body) ||
      curl_getinfo($handle, CURLINFO_RESPONSE_CODE) !== 200
    ) {
      return false;
    }

    $result = json_decode($body, associative: true, depth: 16);
    // SiteVerify can report success alongside a quota error.
    if (
      !is_array($result) ||
      ($result['success'] ?? null) !== true ||
      (array_key_exists('error-codes', $result) &&
        $result['error-codes'] !== [])
    ) {
      return false;
    }

    $hostname = $result['hostname'] ?? null;
    return is_string($hostname) &&
      in_array(strtolower($hostname), $allowedHosts, true);
  }

  /** @return list<string> */
  private static function allowedHostnames(): array {
    $configured = $_ENV['RECAPTCHA_ALLOWED_HOSTNAMES'] ?? null;
    if (is_string($configured) && trim($configured) !== '') {
      $hosts = [];
      foreach (explode(',', $configured) as $entry) {
        $host = self::normalizeHostname($entry);
        if ($host !== null) {
          $hosts[] = $host;
        }
      }
      return $hosts;
    }

    $requestHost = $_SERVER['HTTP_HOST'] ?? null;
    if (!is_string($requestHost)) {
      return [];
    }
    $host = self::normalizeHostname($requestHost);
    return $host === null ? [] : [$host];
  }

  private static function normalizeHostname(string $value): ?string {
    $trimmed = trim($value);
    if (
      preg_match(
        '/\A(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::\d{1,5})?\z/',
        $trimmed,
        $match,
      ) !== 1
    ) {
      return null;
    }
    return strtolower(trim($match[1], '[]'));
  }
}
