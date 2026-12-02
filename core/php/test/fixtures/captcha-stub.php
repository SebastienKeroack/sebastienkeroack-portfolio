<?php

namespace SKPortfolio\Forms;

use CurlHandle;

final class CaptchaStub {
  public static array $options;
  public static string $url;
  public static string|false $response;
  public static int $status;
}

function curl_setopt_array(CurlHandle $handle, array $options): bool {
  CaptchaStub::$options = $options;
  return \curl_setopt_array($handle, $options);
}

function curl_exec(CurlHandle $handle): string|false {
  CaptchaStub::$url = curl_getinfo($handle, CURLINFO_EFFECTIVE_URL);
  return CaptchaStub::$response;
}

function curl_getinfo(CurlHandle $handle, int $option): mixed {
  return $option === CURLINFO_RESPONSE_CODE
    ? CaptchaStub::$status
    : \curl_getinfo($handle, $option);
}
