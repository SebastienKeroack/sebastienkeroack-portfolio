<?php

namespace SKPortfolio\Test;

use ReflectionMethod;
use RuntimeException;
use SKPortfolio\Exceptions\Exception;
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
    $form = new Contact();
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

  it('preserves accented names within the browser length limit', function () {
    $_POST['name'] = str_repeat('é', 128);
    $form = new Contact();
    expect($form->anyError())->toBeFalse();
    expect($form->name)->toBe($_POST['name']);
  });

  it(
    'enforces the browser subject limit without splitting a character',
    function () {
      $prefix = str_repeat('é', 253) . '😀';
      $_POST['subject'] = $prefix . 'é';
      expect((new Contact())->subject)->toBe($prefix);

      $prefix = str_repeat('a', 254);
      $_POST['subject'] = $prefix . '😀';
      expect((new Contact())->subject)->toBe($prefix);
    },
  );

  it(
    'enforces the message byte budget without splitting a character',
    function () {
      $prefix = str_repeat('a', 16383);
      $_POST['message'] = $prefix . 'é';
      $message = (new Contact())->message;
      expect(strlen($message))->toBe(16383);
      expect($message)->toBe($prefix);
    },
  );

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
    expect((new Contact())->toHTML())->toContain(Lang::get('invalid_subject'));
  });

  it('rejects invalid UTF-8 in user text', function () {
    $_POST['subject'] = "invalid \xc3";
    $form = new Contact();
    expect($form->anyError())->toBeTrue();
    expect($form->toHTML())->toContain(Lang::get('invalid_subject'));
  });
});

it(
  'preserves the previous exception while translating the message',
  function () {
    $cause = new RuntimeException('Details');
    $error = new Exception('invalid_email', previous: $cause);
    expect($error->getPrevious())->toBe($cause);
    expect($error->getMessage())->toBe('Please enter a valid email.');
  },
);

it('bounds SMTP and keeps both deliveries on one session', function () {
  $environment = $_ENV;
  $_ENV = [
    'SMTP_USERNAME' => 'mailbox@example.test',
    'SMTP_NAME' => 'Test',
    'SMTP_PASSWORD' => 'fixture-password',
    'SMTP_HOST' => 'smtp.example.test',
  ];

  try {
    $mailer = (new ReflectionMethod(Contact::class, 'getMailer'))->invoke(
      new Contact(),
    );
    expect($mailer->SMTPKeepAlive)->toBeTrue();
    expect($mailer->Timeout)->toBeGreaterThan(0)->toBeLessThanOrEqual(8);
    expect($mailer->getSMTPInstance()->Timelimit)->toBe($mailer->Timeout);
  } finally {
    $_ENV = $environment;
  }
});
