<?php

namespace SKPortfolio\Test;

use PHPMailer\PHPMailer\Exception;
use PHPMailer\PHPMailer\PHPMailer;
use SKPortfolio\Forms\Contact;
use SKPortfolio\Lang;

it('bases submission success on the webmaster message', function (
  string $locale,
  int $failingAttempt,
  bool $throws,
  bool $accepted,
  string $feedback,
) {
  $post = $_POST;
  $environment = $_ENV;
  $_POST = [
    'g-recaptcha-response' => 'fixture',
    'name' => 'Example',
    'email' => 'submitter@example.test',
    'subject' => 'Example',
    'message' => 'Example',
  ];
  $_ENV = [
    'SMTP_USERNAME' => 'mailer@example.test',
    'SMTP_NAME' => 'Example',
    'SMTP_PASSWORD' => 'fixture-password',
    'SMTP_HOST' => 'smtp.example.test',
    'SMTP_CONTACT_RECIPIENT' => 'webmaster@example.test',
  ];

  try {
    Lang::initialize($locale);
    $mail = new class ($failingAttempt, $throws) extends PHPMailer {
      public array $attempts = [];
      public int $closed = 0;

      public function __construct(
        private readonly int $failingAttempt,
        private readonly bool $throws,
      ) {
        parent::__construct(true);
      }

      #[\Override]
      public function send(): bool {
        $this->attempts[] = [
          array_column($this->getToAddresses(), 0),
          array_column($this->getReplyToAddresses(), 0),
        ];
        if (count($this->attempts) !== $this->failingAttempt) {
          return true;
        }
        if ($this->throws) {
          throw new Exception('Internal SMTP failure');
        }
        return false;
      }

      #[\Override]
      public function smtpClose(): void {
        ++$this->closed;
      }
    };
    $form = new Contact(static fn(): bool => true, $mail);
    $form->submit();

    $expected = [[['webmaster@example.test'], ['submitter@example.test']]];
    if ($accepted) {
      $expected[] = [['submitter@example.test'], []];
    }
    expect($mail->attempts)->toBe($expected);
    expect($form->toHTML())
      ->toContain($accepted ? "data-value='true'" : "data-value='false'")
      ->toContain($feedback)
      ->not->toContain('Internal SMTP failure');

    $form->submit();
    expect($mail->attempts)->toBe($expected);
    expect($mail->closed)->toBe(1);
  } finally {
    $_POST = $post;
    $_ENV = $environment;
    Lang::clear();
  }
})->with([
  'both accepted' => ['en', 0, false, true, 'Thank you!'],
  'webmaster declined' => ['en', 1, false, false, 'Please try again later.'],
  'webmaster error' => ['fr', 1, true, false, 'Réessayez plus tard.'],
  'confirmation declined' => [
    'en',
    2,
    false,
    true,
    'Your message was received. The confirmation email could not be sent.',
  ],
  'confirmation error' => [
    'fr',
    2,
    true,
    true,
    'Votre message a bien été reçu. Le courriel de confirmation n’a pas pu être envoyé.',
  ],
]);
