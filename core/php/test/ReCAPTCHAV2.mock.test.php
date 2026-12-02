<?php

namespace SKPortfolio\Test;

use SKPortfolio\Exceptions\Exception;
use SKPortfolio\Forms\CaptchaStub;
use SKPortfolio\Forms\Contact;
use SKPortfolio\Forms\ReCAPTCHAV2;

beforeEach(function () {
  require_once __DIR__ . '/fixtures/captcha-stub.php';
  CaptchaStub::$options = [];
  CaptchaStub::$url = '';
});

it(
  'bounds verification and sends the secret and response in the POST body',
  function () {
    $post = $_POST;
    $environment = $_ENV;
    $_POST['g-recaptcha-response'] = 'fixture+response';
    $_ENV['RECAPTCHA_SECRET_KEY'] = 'fixture+secret';
    CaptchaStub::$response = '{"success":true}';

    try {
      (new ReCAPTCHAV2())->submit();

      expect(CaptchaStub::$options[CURLOPT_CONNECTTIMEOUT] ?? 0)
        ->toBeGreaterThan(0)
        ->toBeLessThanOrEqual(3);
      expect(CaptchaStub::$options[CURLOPT_TIMEOUT] ?? 0)
        ->toBeGreaterThanOrEqual(CaptchaStub::$options[CURLOPT_CONNECTTIMEOUT])
        ->toBeLessThanOrEqual(8);
      expect(CaptchaStub::$url)->toBe(
        'https://www.google.com/recaptcha/api/siteverify',
      );
      parse_str(CaptchaStub::$options[CURLOPT_POSTFIELDS], $fields);
      expect($fields)->toBe([
        'secret' => 'fixture+secret',
        'response' => 'fixture+response',
      ]);
    } finally {
      $_POST = $post;
      $_ENV = $environment;
    }
  },
);

it(
  'rejects unavailable and malformed verification without exposing its response',
  function (string|false $response) {
    $post = $_POST;
    $environment = $_ENV;
    $_POST['g-recaptcha-response'] = 'fixture-response';
    $_ENV['RECAPTCHA_SECRET_KEY'] = 'fixture-secret';
    CaptchaStub::$response = $response;

    try {
      expect(fn() => (new ReCAPTCHAV2())->submit())->toThrow(
        Exception::class,
        'Please fill out the captcha form correctly.',
      );
    } finally {
      $_POST = $post;
      $_ENV = $environment;
    }
  },
)->with([false, '{"fixture-secret":"raw details"}', '{"success":"true"}']);

it('keeps SMTP setup errors out of the form response', function () {
  $post = $_POST;
  $environment = $_ENV;
  $_POST = [
    'g-recaptcha-response' => 'fixture-response',
    'name' => 'Fixture',
    'email' => 'submitter@example.test',
    'tel' => '',
    'subject' => 'Fixture',
    'message' => 'Fixture',
  ];
  $_ENV = [
    'RECAPTCHA_SECRET_KEY' => 'fixture-secret',
    'SMTP_USERNAME' => 'fixture-invalid-address',
    'SMTP_NAME' => 'Fixture',
  ];
  CaptchaStub::$response = '{"success":true}';

  try {
    $form = new Contact();
    $form->submit();

    expect(CaptchaStub::$url)->toBe(
      'https://www.google.com/recaptcha/api/siteverify',
    );
    expect($form->toHTML())
      ->toContain('Sorry, there seems to be a problem.')
      ->not->toContain('fixture-invalid-address');
  } finally {
    $_POST = $post;
    $_ENV = $environment;
  }
});
