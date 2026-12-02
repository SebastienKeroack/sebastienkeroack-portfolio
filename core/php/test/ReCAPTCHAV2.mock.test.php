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
  CaptchaStub::$response = '{"success":true}';
  $this->post = $_POST;
  $this->environment = $_ENV;
  $_POST = [
    'g-recaptcha-response' => 'fixture+response',
    'name' => 'Fixture',
    'email' => 'submitter@example.test',
    'subject' => 'Fixture',
    'message' => 'Fixture',
  ];
  $_ENV = ['RECAPTCHA_SECRET_KEY' => 'fixture+secret'];
});

afterEach(function () {
  $_POST = $this->post;
  $_ENV = $this->environment;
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
  [503, '{"success":true}'],
  [200, '{"success":true,"error-codes":["Over free quota."]}'],
]);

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
