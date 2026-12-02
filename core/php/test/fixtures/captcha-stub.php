<?php

namespace SKPortfolio\Forms;

use CurlHandle;

final class CaptchaStub {
  public static array $options;
  public static string $url;
  public static string|false $response;
}

function curl_setopt_array(CurlHandle $handle, array $options): bool {
  CaptchaStub::$options = $options;
  return \curl_setopt_array($handle, $options);
}

function curl_exec(CurlHandle $handle): string|false {
  CaptchaStub::$url = curl_getinfo($handle, CURLINFO_EFFECTIVE_URL);
  return CaptchaStub::$response;
}
