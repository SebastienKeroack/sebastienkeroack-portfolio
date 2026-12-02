<?php

namespace SKPortfolio\Test;

use ReflectionMethod;
use RuntimeException;
use SKPortfolio\Exceptions\Exception;
use SKPortfolio\Forms\Contact;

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
