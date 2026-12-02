<?php

declare(strict_types=1);

namespace SKPortfolio\Forms;

final class ReCAPTCHAV2 {
  public static function verify(#[\SensitiveParameter] string $token): bool {
    $secret = $_ENV['RECAPTCHA_SECRET_KEY'] ?? '';
    if ($secret === '') {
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
    return is_array($result) &&
      ($result['success'] ?? null) === true &&
      (!array_key_exists('error-codes', $result) ||
        $result['error-codes'] === []);
  }
}
