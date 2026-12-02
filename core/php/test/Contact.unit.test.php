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
