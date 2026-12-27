<?php

declare(strict_types=1);

namespace SKPortfolio\Forms;

use SKPortfolio\Secret;

final class ReCAPTCHAEnterprise {
  public static function verify(#[\SensitiveParameter] string $token): bool {
    $apiKey = Secret::read('RECAPTCHA_API_KEY');
    $projectId = trim((string) ($_ENV['RECAPTCHA_PROJECT_ID'] ?? ''));
    $siteKey = trim((string) ($_ENV['RECAPTCHA_SITE_KEY'] ?? ''));
    $allowedHosts = self::allowedHostnames();
    if (
      $apiKey === '' ||
      preg_match('/\A[a-z][a-z0-9-]{4,28}[a-z0-9]\z/', $projectId) !== 1 ||
      $siteKey === '' ||
      preg_match('/\s/', $siteKey) === 1 ||
      trim($token) === '' ||
      $allowedHosts === []
    ) {
      return false;
    }

    $payload = json_encode([
      'event' => [
        'token' => $token,
        'siteKey' => $siteKey,
      ],
    ]);
    if (!is_string($payload)) {
      return false;
    }

    $endpoint =
      'https://recaptchaenterprise.googleapis.com/v1/projects/' .
      $projectId .
      '/assessments';
    $handle = curl_init($endpoint);
    if (
      $handle === false ||
      !curl_setopt_array($handle, [
        CURLOPT_CONNECTTIMEOUT => 3,
        CURLOPT_TIMEOUT => 8,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_POST => true,
        CURLOPT_HTTPHEADER => [
          'Content-Type: application/json; charset=utf-8',
          'X-Goog-Api-Key: ' . $apiKey,
        ],
        CURLOPT_POSTFIELDS => $payload,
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
    if (!is_array($result)) {
      return false;
    }

    $tokenProperties = $result['tokenProperties'] ?? null;
    if (
      !is_array($tokenProperties) ||
      ($tokenProperties['valid'] ?? null) !== true
    ) {
      return false;
    }

    if (array_key_exists('invalidReason', $tokenProperties)) {
      $invalidReason = $tokenProperties['invalidReason'];
      if (
        !is_string($invalidReason) ||
        ($invalidReason !== '' &&
          $invalidReason !== 'INVALID_REASON_UNSPECIFIED')
      ) {
        return false;
      }
    }

    if (isset($result['event'])) {
      if (
        !is_array($result['event']) ||
        (array_key_exists('siteKey', $result['event']) &&
          $result['event']['siteKey'] !== $siteKey)
      ) {
        return false;
      }
    }

    $hostname = $tokenProperties['hostname'] ?? null;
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
