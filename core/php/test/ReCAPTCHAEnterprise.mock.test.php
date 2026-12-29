<?php

namespace SKPortfolio\Test;

use SKPortfolio\Forms\CaptchaStub;
use SKPortfolio\Forms\Contact;
use SKPortfolio\Forms\ReCAPTCHAEnterprise;
use SKPortfolio\Lang;

beforeEach(function () {
  require_once __DIR__ . '/fixtures/captcha-stub.php';
  CaptchaStub::$options = [];
  CaptchaStub::$url = '';
  CaptchaStub::$status = 200;
  CaptchaStub::$throwOnExec = null;
  CaptchaStub::$response = json_encode([
    'tokenProperties' => [
      'valid' => true,
      'hostname' => 'sebastienkeroack.com',
      'invalidReason' => 'INVALID_REASON_UNSPECIFIED',
    ],
    'event' => [
      'siteKey' => '6LeEnterpriseSiteKeyFixture',
    ],
  ]);
  $this->post = $_POST;
  $this->environment = $_ENV;
  $this->server = $_SERVER;
  $_POST = [
    'g-recaptcha-response' => 'fixture+token',
    'name' => 'Fixture',
    'email' => 'submitter@example.test',
    'subject' => 'Fixture',
    'message' => 'Fixture',
  ];
  $_ENV = [
    'RECAPTCHA_PROJECT_ID' => 'my-portfolio-prod-1',
    'RECAPTCHA_SITE_KEY' => '6LeEnterpriseSiteKeyFixture',
    'RECAPTCHA_API_KEY' => 'fixture-api-key',
    'RECAPTCHA_ALLOWED_HOSTNAMES' => 'sebastienkeroack.com',
  ];
  $_SERVER['HTTP_HOST'] = 'sebastienkeroack.com';
});

afterEach(function () {
  CaptchaStub::$throwOnExec = null;
  $_POST = $this->post;
  $_ENV = $this->environment;
  $_SERVER = $this->server;
  Lang::clear();
});

it(
  'bounds assessment requests and sends the API key in X-Goog-Api-Key with a JSON event body',
  function () {
    expect(ReCAPTCHAEnterprise::verify('fixture+token'))->toBeTrue();
    expect(CaptchaStub::$options[CURLOPT_CONNECTTIMEOUT])->toBe(3);
    expect(CaptchaStub::$options[CURLOPT_TIMEOUT])->toBe(8);
    expect(CaptchaStub::$options[CURLOPT_RETURNTRANSFER])->toBeTrue();
    expect(CaptchaStub::$options[CURLOPT_POST])->toBeTrue();
    expect(CaptchaStub::$url)->toBe(
      'https://recaptchaenterprise.googleapis.com/v1/projects/my-portfolio-prod-1/assessments',
    );
    expect(CaptchaStub::$url)
      ->not->toContain('?')
      ->not->toContain('fixture-api-key');
    expect(CaptchaStub::$options[CURLOPT_HTTPHEADER])->toBe([
      'Content-Type: application/json; charset=utf-8',
      'X-Goog-Api-Key: fixture-api-key',
    ]);
    $payload = json_decode(
      CaptchaStub::$options[CURLOPT_POSTFIELDS],
      associative: true,
    );
    expect($payload)->toBe([
      'event' => [
        'token' => 'fixture+token',
        'siteKey' => '6LeEnterpriseSiteKeyFixture',
      ],
    ]);
  },
);

it(
  'accepts valid assessments when optional invalidReason or event fields are omitted or unspecified',
  function (string $response) {
    CaptchaStub::$response = $response;
    expect(ReCAPTCHAEnterprise::verify('fixture+token'))->toBeTrue();
  },
)->with([
  'omitted invalidReason and event' => [
    '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com"}}',
  ],
  'empty invalidReason' => [
    '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com","invalidReason":""}}',
  ],
  'event without siteKey' => [
    '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com"},"event":{}}',
  ],
]);

it(
  'rejects unusable assessments without exposing the provider response',
  function (int $status, string|false $response) {
    CaptchaStub::$status = $status;
    CaptchaStub::$response = $response;
    Lang::initialize('fr');
    $form = new Contact();
    $form->submit();
    expect(CaptchaStub::$url)->toBe(
      'https://recaptchaenterprise.googleapis.com/v1/projects/my-portfolio-prod-1/assessments',
    );
    expect($form->toHTML())
      ->toContain(Lang::get('invalid_captcha'))
      ->not->toContain('fixture-api-key')
      ->not->toContain('raw details');
  },
)->with([
  'curl failure' => [200, false],
  'invalid JSON' => [200, 'invalid JSON'],
  'raw provider details' => [200, '{"fixture-api-key":"raw details"}'],
  'non-array tokenProperties' => [200, '{"tokenProperties":"invalid"}'],
  'string valid flag' => [
    200,
    '{"tokenProperties":{"valid":"true","hostname":"sebastienkeroack.com"}}',
  ],
  'valid false' => [
    200,
    '{"tokenProperties":{"valid":false,"hostname":"sebastienkeroack.com"}}',
  ],
  'HTTP 429 quota exceeded' => [
    429,
    '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com"}}',
  ],
  'HTTP 401 unauthorized' => [
    401,
    '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com"}}',
  ],
  'HTTP 403 forbidden' => [
    403,
    '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com"}}',
  ],
  'HTTP 503 unavailable' => [
    503,
    '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com"}}',
  ],
  'invalidReason present with valid true' => [
    200,
    '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com","invalidReason":"EXPIRED"}}',
  ],
  'null invalidReason' => [
    200,
    '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com","invalidReason":null}}',
  ],
  'numeric invalidReason' => [
    200,
    '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com","invalidReason":123}}',
  ],
  'non-array event' => [
    200,
    '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com"},"event":"invalid"}',
  ],
  'mismatched event siteKey' => [
    200,
    '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com"},"event":{"siteKey":"other-site-key"}}',
  ],
  'null event siteKey' => [
    200,
    '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com"},"event":{"siteKey":null}}',
  ],
  'missing hostname' => [200, '{"tokenProperties":{"valid":true}}'],
  'non-string hostname' => [
    200,
    '{"tokenProperties":{"valid":true,"hostname":123}}',
  ],
  'disallowed hostname' => [
    200,
    '{"tokenProperties":{"valid":true,"hostname":"evil.example"}}',
  ],
]);

it(
  'validates the verified hostname against the allowlist or request host and fails closed',
  function () {
    $_ENV['RECAPTCHA_ALLOWED_HOSTNAMES'] =
      ' dev.sebastienkeroack.com , SebastienKeroack.com ';
    CaptchaStub::$response =
      '{"tokenProperties":{"valid":true,"hostname":"DEV.sebastienkeroack.com"}}';
    expect(ReCAPTCHAEnterprise::verify('fixture+token'))->toBeTrue();

    // Explicit allowlist overrides an attacker-supplied HTTP_HOST.
    $_SERVER['HTTP_HOST'] = 'evil.example';
    CaptchaStub::$response =
      '{"tokenProperties":{"valid":true,"hostname":"evil.example"}}';
    expect(ReCAPTCHAEnterprise::verify('fixture+token'))->toBeFalse();

    // Without RECAPTCHA_ALLOWED_HOSTNAMES, fall back to normalized HTTP_HOST.
    unset($_ENV['RECAPTCHA_ALLOWED_HOSTNAMES']);
    $_SERVER['HTTP_HOST'] = 'SebastienKeroack.com:8080';
    CaptchaStub::$response =
      '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com"}}';
    expect(ReCAPTCHAEnterprise::verify('fixture+token'))->toBeTrue();

    CaptchaStub::$response =
      '{"tokenProperties":{"valid":true,"hostname":"other.example"}}';
    expect(ReCAPTCHAEnterprise::verify('fixture+token'))->toBeFalse();

    // Without allowlist or valid HTTP_HOST, fail closed before contacting Google.
    unset($_SERVER['HTTP_HOST']);
    CaptchaStub::$url = '';
    CaptchaStub::$response =
      '{"tokenProperties":{"valid":true,"hostname":"sebastienkeroack.com"}}';
    expect(ReCAPTCHAEnterprise::verify('fixture+token'))->toBeFalse();
    expect(CaptchaStub::$url)->toBe('');
  },
);

it(
  'fails closed before making a request when configuration or token is invalid',
  function (?callable $mutate, string $token = 'fixture+token') {
    if ($mutate !== null) {
      $mutate();
    }
    expect(ReCAPTCHAEnterprise::verify($token))->toBeFalse();
    expect(CaptchaStub::$url)->toBe('');
  },
)->with([
  'missing API key' => [
    static function (): void {
      unset($_ENV['RECAPTCHA_API_KEY']);
    },
  ],
  'missing project ID' => [
    static function (): void {
      unset($_ENV['RECAPTCHA_PROJECT_ID']);
    },
  ],
  'too-short project ID' => [
    static function (): void {
      $_ENV['RECAPTCHA_PROJECT_ID'] = 'abc12';
    },
  ],
  'too-long project ID' => [
    static function (): void {
      $_ENV['RECAPTCHA_PROJECT_ID'] = 'a' . str_repeat('b', 30);
    },
  ],
  'uppercase project ID' => [
    static function (): void {
      $_ENV['RECAPTCHA_PROJECT_ID'] = 'My-Portfolio-1';
    },
  ],
  'project ID starting with digit' => [
    static function (): void {
      $_ENV['RECAPTCHA_PROJECT_ID'] = '1portfolio-prod';
    },
  ],
  'project ID ending with hyphen' => [
    static function (): void {
      $_ENV['RECAPTCHA_PROJECT_ID'] = 'portfolio-prod-';
    },
  ],
  'project ID with path traversal' => [
    static function (): void {
      $_ENV['RECAPTCHA_PROJECT_ID'] = 'portfolio/../other';
    },
  ],
  'missing site key' => [
    static function (): void {
      unset($_ENV['RECAPTCHA_SITE_KEY']);
    },
  ],
  'blank site key' => [
    static function (): void {
      $_ENV['RECAPTCHA_SITE_KEY'] = '   ';
    },
  ],
  'site key with whitespace' => [
    static function (): void {
      $_ENV['RECAPTCHA_SITE_KEY'] = 'site key';
    },
  ],
  'empty token' => [null, ''],
  'whitespace token' => [null, " \t\n "],
  'invalid UTF-8 token' => [null, "\x80"],
]);

it(
  'reads RECAPTCHA_API_KEY_FILE with precedence over env and fails closed on invalid files',
  function () {
    $dir =
      sys_get_temp_dir() . '/sk-captcha-api-key-' . bin2hex(random_bytes(8));
    mkdir($dir, 0o700, true);
    $keyFile = $dir . '/recaptcha-api-key';
    $emptyFile = $dir . '/empty';

    try {
      file_put_contents($keyFile, "mounted-recaptcha-api-key\r\n");
      $_ENV['RECAPTCHA_API_KEY'] = 'env-api-key';
      $_ENV['RECAPTCHA_API_KEY_FILE'] = $keyFile;

      expect(ReCAPTCHAEnterprise::verify('fixture+token'))->toBeTrue();
      expect(CaptchaStub::$options[CURLOPT_HTTPHEADER])->toContain(
        'X-Goog-Api-Key: mounted-recaptcha-api-key',
      );

      // Empty *_FILE falls back to the environment variable.
      $_ENV['RECAPTCHA_API_KEY_FILE'] = '';
      expect(ReCAPTCHAEnterprise::verify('fixture+token'))->toBeTrue();
      expect(CaptchaStub::$options[CURLOPT_HTTPHEADER])->toContain(
        'X-Goog-Api-Key: env-api-key',
      );

      // Missing *_FILE fails closed before contacting Google even when env is set.
      CaptchaStub::$url = '';
      $_ENV['RECAPTCHA_API_KEY_FILE'] = $dir . '/missing';
      expect(ReCAPTCHAEnterprise::verify('fixture+token'))->toBeFalse();
      expect(CaptchaStub::$url)->toBe('');

      // Empty file at *_FILE fails closed before contacting Google even when env is set.
      file_put_contents($emptyFile, "\n");
      CaptchaStub::$url = '';
      $_ENV['RECAPTCHA_API_KEY_FILE'] = $emptyFile;
      expect(ReCAPTCHAEnterprise::verify('fixture+token'))->toBeFalse();
      expect(CaptchaStub::$url)->toBe('');
    } finally {
      @unlink($keyFile);
      @unlink($emptyFile);
      @rmdir($dir);
    }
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
    expect($token)->toBe('fixture+token');
    expect(CaptchaStub::$url)->toBe('');
    expect($form->toHTML())
      ->toContain('Sorry, there seems to be a problem.')
      ->not->toContain('fixture-invalid-address');
  },
);

it(
  'redacts the reCAPTCHA token in stack traces when verification throws',
  function () {
    $token = 'super-secret-recaptcha-token';
    $param = new \ReflectionMethod(
      ReCAPTCHAEnterprise::class,
      'verify',
    )->getParameters()[0];
    expect($param->getAttributes(\SensitiveParameter::class))->toHaveCount(1);

    CaptchaStub::$throwOnExec = 'Simulated cURL transport failure';
    $captured = captureExceptionTrace(static function () use ($token): void {
      ReCAPTCHAEnterprise::verify($token);
    });

    expect($captured['exception'])->toBeInstanceOf(\RuntimeException::class);
    $trace = $captured['trace'];
    $verifyFrame = null;
    foreach ($trace as $frame) {
      if (
        ($frame['class'] ?? null) === ReCAPTCHAEnterprise::class &&
        ($frame['function'] ?? null) === 'verify'
      ) {
        $verifyFrame = $frame;
        break;
      }
    }

    expect($verifyFrame)->not->toBeNull();
    expect($verifyFrame['args'][0] ?? null)->toBeInstanceOf(
      \SensitiveParameterValue::class,
    );

    $traceAsString = $captured['traceAsString'];
    $traceDump = print_r($trace, true);
    expect($traceAsString)
      ->toContain('Object(SensitiveParameterValue)')
      ->not->toContain($token)
      ->not->toContain('fixture-api-key');
    expect($traceDump)
      ->not->toContain($token)
      ->not->toContain('fixture-api-key');
  },
);
