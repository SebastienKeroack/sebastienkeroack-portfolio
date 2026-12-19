<?php

namespace SKPortfolio\Test;

use SKPortfolio\Forms\CaptchaStub;
use SKPortfolio\Forms\Contact;
use SKPortfolio\Forms\ReCAPTCHAV2;
use SKPortfolio\Lang;

beforeEach(function () {
  require_once __DIR__ . '/fixtures/captcha-stub.php';
  CaptchaStub::$options = [];
  CaptchaStub::$url = '';
  CaptchaStub::$status = 200;
  CaptchaStub::$response = '{"success":true,"hostname":"sebastienkeroack.com"}';
  $this->post = $_POST;
  $this->environment = $_ENV;
  $this->server = $_SERVER;
  $_POST = [
    'g-recaptcha-response' => 'fixture+response',
    'name' => 'Fixture',
    'email' => 'submitter@example.test',
    'subject' => 'Fixture',
    'message' => 'Fixture',
  ];
  $_ENV = [
    'RECAPTCHA_SECRET_KEY' => 'fixture+secret',
    'RECAPTCHA_ALLOWED_HOSTNAMES' => 'sebastienkeroack.com',
  ];
  $_SERVER['HTTP_HOST'] = 'sebastienkeroack.com';
});

afterEach(function () {
  $_POST = $this->post;
  $_ENV = $this->environment;
  $_SERVER = $this->server;
  Lang::clear();
});

it(
  'bounds verification and sends the secret and response in the POST body',
  function () {
    expect(ReCAPTCHAV2::verify('fixture+response'))->toBeTrue();
    expect(CaptchaStub::$options[CURLOPT_CONNECTTIMEOUT])->toBe(3);
    expect(CaptchaStub::$options[CURLOPT_TIMEOUT])->toBe(8);
    expect(CaptchaStub::$url)->toBe(
      'https://www.google.com/recaptcha/api/siteverify',
    );
    parse_str(CaptchaStub::$options[CURLOPT_POSTFIELDS], $fields);
    expect($fields)->toBe([
      'secret' => 'fixture+secret',
      'response' => 'fixture+response',
    ]);
  },
);

it(
  'rejects unusable verification without exposing the provider response',
  function (int $status, string|false $response) {
    CaptchaStub::$status = $status;
    CaptchaStub::$response = $response;
    Lang::initialize('fr');
    $form = new Contact();
    $form->submit();
    expect($form->toHTML())
      ->toContain(Lang::get('invalid_captcha'))
      ->not->toContain('fixture-secret');
  },
)->with([
  [200, false],
  [200, 'invalid JSON'],
  [200, '{"fixture-secret":"raw details"}'],
  [200, '{"success":"true"}'],
  [503, '{"success":true,"hostname":"sebastienkeroack.com"}'],
  [
    200,
    '{"success":true,"hostname":"sebastienkeroack.com","error-codes":["Over free quota."]}',
  ],
  [200, '{"success":true}'],
  [200, '{"success":true,"hostname":123}'],
  [200, '{"success":true,"hostname":"evil.example"}'],
]);

it(
  'validates the verified hostname against the allowlist or request host and fails closed',
  function () {
    $_ENV['RECAPTCHA_ALLOWED_HOSTNAMES'] =
      ' dev.sebastienkeroack.com , SebastienKeroack.com ';
    CaptchaStub::$response =
      '{"success":true,"hostname":"DEV.sebastienkeroack.com"}';
    expect(ReCAPTCHAV2::verify('fixture+response'))->toBeTrue();

    // Explicit allowlist overrides an attacker-supplied HTTP_HOST.
    $_SERVER['HTTP_HOST'] = 'evil.example';
    CaptchaStub::$response = '{"success":true,"hostname":"evil.example"}';
    expect(ReCAPTCHAV2::verify('fixture+response'))->toBeFalse();

    // Without RECAPTCHA_ALLOWED_HOSTNAMES, fall back to normalized HTTP_HOST.
    unset($_ENV['RECAPTCHA_ALLOWED_HOSTNAMES']);
    $_SERVER['HTTP_HOST'] = 'SebastienKeroack.com:8080';
    CaptchaStub::$response =
      '{"success":true,"hostname":"sebastienkeroack.com"}';
    expect(ReCAPTCHAV2::verify('fixture+response'))->toBeTrue();

    CaptchaStub::$response = '{"success":true,"hostname":"other.example"}';
    expect(ReCAPTCHAV2::verify('fixture+response'))->toBeFalse();

    // Without allowlist or valid HTTP_HOST, fail closed before contacting Google.
    unset($_SERVER['HTTP_HOST']);
    CaptchaStub::$url = '';
    CaptchaStub::$response =
      '{"success":true,"hostname":"sebastienkeroack.com"}';
    expect(ReCAPTCHAV2::verify('fixture+response'))->toBeFalse();
    expect(CaptchaStub::$url)->toBe('');
  },
);

it(
  'rejects missing verification configuration before making a request',
  function () {
    unset($_ENV['RECAPTCHA_SECRET_KEY']);
    expect(ReCAPTCHAV2::verify('fixture-response'))->toBeFalse();
    expect(CaptchaStub::$url)->toBe('');
  },
);

it(
  'uses the supplied verifier and keeps SMTP setup errors out of the form response',
  function () {
    $_ENV['SMTP_USERNAME'] = 'fixture-invalid-address';
    $_ENV['SMTP_NAME'] = 'Fixture';
    $token = null;
    $form = new Contact(static function (string $response) use (&$token): bool {
      $token = $response;
      return true;
    });
    $form->submit();
    expect($token)->toBe('fixture+response');
    expect(CaptchaStub::$url)->toBe('');
    expect($form->toHTML())
      ->toContain('Sorry, there seems to be a problem.')
      ->not->toContain('fixture-invalid-address');
  },
);
