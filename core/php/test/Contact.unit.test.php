<?php

namespace SKPortfolio\Test;

use ReflectionMethod;
use PHPMailer\PHPMailer\PHPMailer;
use SKPortfolio\Forms\Contact;
use SKPortfolio\Lang;

it('rejects an invalid email before contacting external services', function () {
  $post = $_POST;
  $_POST = [
    'g-recaptcha-response' => 'test',
    'name' => 'Example',
    'email' => 'invalid',
    'tel' => '',
    'subject' => 'Testing',
    'message' => 'Testing',
  ];

  try {
    $form = new Contact(static function (): bool {
      throw new \LogicException('Invalid input reached the CAPTCHA verifier.');
    });
    $form->submit();
    expect($form->toHTML())->toContain('Please enter a valid email.');
  } finally {
    $_POST = $post;
  }
});

describe('contact inputs', function () {
  beforeEach(function () {
    $this->post = $_POST;
    $_POST = [
      'g-recaptcha-response' => 'fixture',
      'name' => 'Example',
      'email' => 'user@example.test',
      'tel' => '',
      'subject' => 'Testing',
      'message' => 'Testing',
    ];
  });

  afterEach(function () {
    $_POST = $this->post;
    Lang::clear();
  });

  it('accepts an omitted optional telephone', function () {
    unset($_POST['tel']);
    $form = new Contact();
    expect($form->anyError())->toBeFalse();
    expect($form->tel)->toBe('');
  });

  it('distinguishes zero from an empty required field', function (
    string $field,
  ) {
    $_POST[$field] = '0';
    $form = new Contact();
    expect($form->anyError())->toBeFalse();
    expect($form->$field)->toBe('0');

    $_POST[$field] = '';
    expect(new Contact()->toHTML())->toContain(Lang::get("invalid_$field"));
  })->with(['subject', 'message']);

  it('reports no success before a valid form has been submitted', function () {
    $form = new Contact();
    expect($form->anyError())->toBeFalse();
    expect($form->toHTML())->toContain("data-value='false'");
  });

  it('preserves accented names within the browser length limit', function () {
    $_POST['name'] = str_repeat('é', 128);
    $form = new Contact();
    expect($form->anyError())->toBeFalse();
    expect($form->name)->toBe($_POST['name']);
  });

  it('preserves international names', function (string $name) {
    $_POST['name'] = $name;
    $form = new Contact();
    expect($form->anyError())->toBeFalse();
    expect($form->name)->toBe($name);
  })->with(["O'Connor", 'D’Angelo', 'Nguyễn', '李明', "Jose\u{0301}"]);

  it('requires a letter in the name', function (string $name) {
    $_POST['name'] = $name;
    $form = new Contact();
    expect($form->anyError())->toBeTrue();
    expect($form->toHTML())->toContain(Lang::get('invalid_name'));
  })->with(['---', '   ']);

  it(
    'enforces the browser subject limit without splitting a character',
    function () {
      $prefix = str_repeat('é', 253) . '😀';
      $_POST['subject'] = $prefix . 'é';
      expect(new Contact()->subject)->toBe($prefix);

      $prefix = str_repeat('a', 254);
      $_POST['subject'] = $prefix . '😀';
      expect(new Contact()->subject)->toBe($prefix);
    },
  );

  it(
    'rejects an oversized message with localized feedback instead of truncating it',
    function (
      string $locale,
      string $boundary,
      string $extra,
      string $feedback,
    ) {
      Lang::initialize($locale);
      $_POST['message'] = $boundary;
      $form = new Contact();
      expect($form->anyError())->toBeFalse();
      expect($form->message)->toBe($boundary);

      $_POST['message'] = $boundary . $extra;
      $form = new Contact();
      expect($form->anyError())->toBeTrue();
      expect($form->toHTML())->toContain($feedback);
    },
  )->with([
    ['en', str_repeat('a', 16383), 'é', 'Your message is too long.'],
    ['fr', str_repeat('é', 8192), 'é', 'Votre message est trop long.'],
  ]);

  it('localizes malformed inputs', function (string $field, string $error) {
    Lang::initialize('fr');
    $_POST[$field] = ['malformed'];
    expect(fn() => new Contact())->not->toThrow(\TypeError::class);
    $form = new Contact();
    expect($form->anyError())->toBeTrue();
    expect($form->toHTML())->toContain(Lang::get($error));
  })->with([
    ['name', 'invalid_name'],
    ['tel', 'invalid_tel'],
    ['g-recaptcha-response', 'unset_captcha'],
  ]);

  it('localizes a missing required input', function () {
    Lang::initialize('fr');
    unset($_POST['subject']);
    expect(new Contact()->toHTML())->toContain(Lang::get('invalid_subject'));
  });

  it('rejects invalid UTF-8 in user text', function () {
    $_POST['subject'] = "invalid \xc3";
    $form = new Contact();
    expect($form->anyError())->toBeTrue();
    expect($form->toHTML())->toContain(Lang::get('invalid_subject'));
  });

  it('rejects telephone numbers containing newlines', function (string $tel) {
    $_POST['tel'] = $tel;
    $form = new Contact();
    expect($form->anyError())->toBeTrue();
    expect($form->toHTML())->toContain(Lang::get('invalid_tel'));
  })->with(["555-1234\n", "555\n1234", "555-1234\r\n"]);

  it('rejects blank or multiline subjects', function (string $subject) {
    $_POST['subject'] = $subject;
    $form = new Contact();
    expect($form->anyError())->toBeTrue();
    expect($form->toHTML())->toContain(Lang::get('invalid_subject'));
  })->with(['   ', "\t", "\r\n", "Hello\r\nBcc: evil@example.test", "A\nB"]);

  it(
    'preserves angle-bracket text in plain-text fields without echoing it in HTML',
    function () {
      $_POST['subject'] = 'C++ <vector> & <string>';
      $_POST['message'] = 'Use std::vector<int> and <script>alert(1)</script>';
      $form = new Contact();
      expect($form->anyError())->toBeFalse();
      expect($form->subject)->toBe('C++ <vector> & <string>');
      expect($form->message)->toBe(
        'Use std::vector<int> and <script>alert(1)</script>',
      );
      expect($form->toHTML())
        ->not->toContain('<vector>')
        ->not->toContain('<script>');
    },
  );
});

describe('same-origin request guard', function () {
  it('allows same-origin browser requests and headerless form tests', function (
    array $server,
  ) {
    expect(Contact::isSameOriginRequest($server))->toBeTrue();
  })->with([
    'same-origin https behind proxy' => [
      [
        'HTTP_HOST' => 'sebastienkeroack.com',
        'HTTP_ORIGIN' => 'https://sebastienkeroack.com',
        'HTTP_SEC_FETCH_SITE' => 'same-origin',
      ],
    ],
    'same-origin default https port' => [
      [
        'HTTP_HOST' => 'sebastienkeroack.com:443',
        'HTTP_ORIGIN' => 'https://sebastienkeroack.com',
        'HTTP_SEC_FETCH_SITE' => 'same-origin',
      ],
    ],
    'same-origin localhost custom port' => [
      [
        'HTTP_HOST' => '127.0.0.1:18271',
        'HTTP_ORIGIN' => 'http://127.0.0.1:18271',
        'HTTP_SEC_FETCH_SITE' => 'same-origin',
      ],
    ],
    'same-origin ipv6' => [
      [
        'HTTP_HOST' => '[::1]:8080',
        'HTTP_ORIGIN' => 'http://[::1]:8080',
        'HTTP_SEC_FETCH_SITE' => 'same-origin',
      ],
    ],
    'headerless direct test request' => [
      [
        'HTTP_HOST' => '127.0.0.1:18271',
      ],
    ],
  ]);

  it('rejects cross-site or mismatched-origin requests', function (
    array $server,
  ) {
    expect(Contact::isSameOriginRequest($server))->toBeFalse();
  })->with([
    'cross-site fetch metadata' => [
      [
        'HTTP_HOST' => 'sebastienkeroack.com',
        'HTTP_SEC_FETCH_SITE' => 'cross-site',
      ],
    ],
    'same-site different origin fetch metadata' => [
      [
        'HTTP_HOST' => 'sebastienkeroack.com',
        'HTTP_SEC_FETCH_SITE' => 'same-site',
      ],
    ],
    'mismatched origin host' => [
      [
        'HTTP_HOST' => 'sebastienkeroack.com',
        'HTTP_ORIGIN' => 'https://evil.example',
      ],
    ],
    'prefix-spoofed origin host' => [
      [
        'HTTP_HOST' => 'sebastienkeroack.com',
        'HTTP_ORIGIN' => 'https://sebastienkeroack.com.evil.example',
      ],
    ],
    'mismatched port' => [
      [
        'HTTP_HOST' => '127.0.0.1:18271',
        'HTTP_ORIGIN' => 'http://127.0.0.1:9999',
      ],
    ],
    'null origin' => [
      [
        'HTTP_HOST' => 'sebastienkeroack.com',
        'HTTP_ORIGIN' => 'null',
      ],
    ],
    'mismatched origin despite same-origin sec-fetch-site' => [
      [
        'HTTP_HOST' => 'sebastienkeroack.com',
        'HTTP_ORIGIN' => 'https://evil.example',
        'HTTP_SEC_FETCH_SITE' => 'same-origin',
      ],
    ],
    'origin with missing host header' => [
      [
        'HTTP_ORIGIN' => 'https://sebastienkeroack.com',
      ],
    ],
    'http origin on https request' => [
      [
        'HTTPS' => 'on',
        'HTTP_HOST' => 'sebastienkeroack.com',
        'HTTP_ORIGIN' => 'http://sebastienkeroack.com',
        'HTTP_SEC_FETCH_SITE' => 'same-origin',
      ],
    ],
    'origin containing path or userinfo' => [
      [
        'HTTP_HOST' => 'sebastienkeroack.com',
        'HTTP_ORIGIN' => 'https://user@sebastienkeroack.com',
      ],
    ],
  ]);
});

it(
  'uses the bundled locale and keeps both deliveries on one bounded SMTPS session',
  function () {
    $environment = $_ENV;
    $_ENV = [
      'SMTP_USERNAME' => 'mailbox@example.test',
      'SMTP_NAME' => 'Test',
      'SMTP_PASSWORD' => 'fixture-password',
      'SMTP_HOST' => 'smtp.example.test',
    ];

    try {
      Lang::initialize('fr');
      $mailer = new ReflectionMethod(Contact::class, 'getMailer')->invoke(
        new Contact(),
      );
      expect($mailer->getTranslations()['authenticate'])->toContain(
        'authentification',
      );
      expect($mailer->SMTPSecure)->toBe(PHPMailer::ENCRYPTION_SMTPS);
      expect($mailer->SMTPKeepAlive)->toBeTrue();
      expect($mailer->Timeout)->toBeGreaterThan(0)->toBeLessThanOrEqual(8);
      expect($mailer->getSMTPInstance()->Timelimit)->toBe($mailer->Timeout);
    } finally {
      $_ENV = $environment;
      Lang::clear();
    }
  },
);

describe('stack-trace parameter redaction', function () {
  it(
    'redacts the PHPMailer instance passed to Contact::__construct',
    function () {
      $mailer = new PHPMailer(true);
      $mailer->Username = 'ctor-secret-user@example.test';
      $mailer->Password = 'ctor-super-secret-password';
      $invalidVerifier = 'not-a-closure';

      $captured = captureExceptionTrace(static function () use (
        $invalidVerifier,
        $mailer,
      ): void {
        new Contact($invalidVerifier, $mailer);
      });

      expect($captured['exception'])->toBeInstanceOf(\TypeError::class);
      $frame = $captured['trace'][0] ?? [];
      expect($frame['class'] ?? null)->toBe(Contact::class);
      expect($frame['function'] ?? null)->toBe('__construct');
      expect($frame['args'][0] ?? null)->toBe('not-a-closure');
      expect($frame['args'][1] ?? null)->toBeInstanceOf(
        \SensitiveParameterValue::class,
      );

      $traceDump = print_r($captured['trace'], true);
      expect($captured['traceAsString'])
        ->toContain("'not-a-closure'")
        ->toContain('Object(SensitiveParameterValue)')
        ->not->toContain('ctor-super-secret-password')
        ->not->toContain('ctor-secret-user@example.test');
      expect($traceDump)
        ->not->toContain('ctor-super-secret-password')
        ->not->toContain('ctor-secret-user@example.test');
    },
  );

  it(
    'redacts the server array parameter passed to Contact::isSameOriginRequest',
    function () {
      $invalidServer = 'SMTP_PASSWORD=server-trace-secret';

      $captured = captureExceptionTrace(static function () use (
        $invalidServer,
      ): void {
        Contact::isSameOriginRequest($invalidServer);
      });

      expect($captured['exception'])->toBeInstanceOf(\TypeError::class);
      $frame = $captured['trace'][0] ?? [];
      expect($frame['class'] ?? null)->toBe(Contact::class);
      expect($frame['function'] ?? null)->toBe('isSameOriginRequest');
      expect($frame['args'][0] ?? null)->toBeInstanceOf(
        \SensitiveParameterValue::class,
      );

      $traceDump = print_r($captured['trace'], true);
      expect($captured['traceAsString'])
        ->toContain('Object(SensitiveParameterValue)')
        ->not->toContain('server-trace-secret');
      expect($traceDump)->not->toContain('server-trace-secret');
    },
  );

  it(
    'marks sensitive Contact parameters with SensitiveParameter while keeping non-sensitive metadata visible',
    function (string $method, array $expectedSensitive) {
      $reflection = new ReflectionMethod(Contact::class, $method);
      $actual = [];
      foreach ($reflection->getParameters() as $param) {
        if ($param->getAttributes(\SensitiveParameter::class) !== []) {
          $actual[] = $param->getName();
        }
      }
      expect($actual)->toBe($expectedSensitive);
    },
  )->with([
    '__construct' => ['__construct', ['mailer']],
    'isSameOriginRequest' => ['isSameOriginRequest', ['server']],
    'sendEmail' => ['sendEmail', ['mail', 'email']],
    'sendFormToWebmaster' => ['sendFormToWebmaster', ['mail']],
    'sendConfirmationToUser' => ['sendConfirmationToUser', ['mail']],
  ]);
});
