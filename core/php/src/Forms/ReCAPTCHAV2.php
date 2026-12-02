<?php

/**
 * Handles reCAPTCHA v2 validation for form submissions.
 * Adds a validation rule for the 'g-recaptcha-response' input field and
 * verifies the reCAPTCHA response.
 *
 * @author
 * Sébastien Kéroack <code@sebastienkeroack.com>
 * @copyright
 * 2025 Sébastien Kéroack. All rights reserved.
 * @license
 * https://github.com/SebastienKeroack/sebastienkeroack-portfolio/blob/main/LICENSE
 * Apache License
 */

namespace SKPortfolio\Forms;

use SKPortfolio\Exceptions\Exception;

class ReCAPTCHAV2 extends Form {
  /**
   * Constructor method for the ReCAPTCHAV2 class.
   * Adds a validation rule for the 'g-recaptcha-response' input field.
   */
  public function __construct() {
    $this->add('g-recaptcha-response', function ($x) {
      if (empty($x)) {
        throw new Exception('unset_captcha');
      }

      return $x;
    });
  }

  /** @throws Exception if verification fails. */
  public function submit(): void {
    if ($this->anyError()) {
      return;
    }

    $ch = curl_init('https://www.google.com/recaptcha/api/siteverify');
    curl_setopt_array($ch, [
      CURLOPT_CONNECTTIMEOUT => 3,
      CURLOPT_TIMEOUT => 8,
      CURLOPT_RETURNTRANSFER => true,
      CURLOPT_POSTFIELDS => http_build_query([
        'secret' => $_ENV['RECAPTCHA_SECRET_KEY'],
        'response' => $this->inputs['g-recaptcha-response'],
      ]),
    ]);
    $result = json_decode(curl_exec($ch) ?: '', true);
    if (($result['success'] ?? null) !== true) {
      throw new Exception('invalid_captcha');
    }
  }
}
