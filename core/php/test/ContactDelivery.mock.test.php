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

it(
  'loads SMTP_PASSWORD_FILE with precedence over env and fails closed on invalid files',
  function () {
    $post = $_POST;
    $environment = $_ENV;
    $dir = sys_get_temp_dir() . '/sk-smtp-secret-' . bin2hex(random_bytes(8));
    mkdir($dir, 0o700, true);
    $secretFile = $dir . '/smtp-password';
    $emptyFile = $dir . '/empty';

    $_POST = [
      'g-recaptcha-response' => 'fixture',
      'name' => 'Example',
      'email' => 'submitter@example.test',
      'subject' => 'Example',
      'message' => 'Example',
    ];
    $_ENV = [
      'SMTP_USERNAME' => 'donotreply@sebastienkeroack.com',
      'SMTP_NAME' => 'Sébastien Kéroack',
      'SMTP_PASSWORD' => 'env-smtp-password',
      'SMTP_HOST' => 'smtp.forwardemail.net',
      'SMTP_CONTACT_RECIPIENT' => 'contact@sebastienkeroack.com',
    ];

    $newMailer = static fn(): PHPMailer => new class extends PHPMailer {
      public array $attempts = [];
      public int $closed = 0;

      public function __construct() {
        parent::__construct(true);
      }

      #[\Override]
      public function send(): bool {
        $this->attempts[] = $this->Password;
        return true;
      }

      #[\Override]
      public function smtpClose(): void {
        ++$this->closed;
      }
    };

    try {
      Lang::initialize('en');

      // Mounted secret file takes precedence and strips trailing line breaks.
      file_put_contents($secretFile, " mounted-smtp-password \r\n");
      $_ENV['SMTP_PASSWORD_FILE'] = $secretFile;
      $mail = $newMailer();
      $form = new Contact(static fn(): bool => true, $mail);
      $form->submit();
      expect($mail->Password)->toBe(' mounted-smtp-password ');
      expect($mail->attempts)->toHaveCount(2);
      expect($mail->closed)->toBe(1);
      expect($form->toHTML())->toContain("data-value='true'");

      // Empty *_FILE falls back to SMTP_PASSWORD in env.
      $_ENV['SMTP_PASSWORD_FILE'] = '';
      $mail = $newMailer();
      $form = new Contact(static fn(): bool => true, $mail);
      $form->submit();
      expect($mail->Password)->toBe('env-smtp-password');
      expect($mail->attempts)->toHaveCount(2);
      expect($mail->closed)->toBe(1);

      // Missing *_FILE fails closed without sending even when SMTP_PASSWORD is set.
      $_ENV['SMTP_PASSWORD_FILE'] = $dir . '/missing';
      $mail = $newMailer();
      $form = new Contact(static fn(): bool => true, $mail);
      $form->submit();
      expect($mail->attempts)->toBe([]);
      expect($mail->closed)->toBe(0);
      expect($form->toHTML())
        ->toContain("data-value='false'")
        ->toContain(Lang::get('mail_delivery_failed'));

      // Empty file at *_FILE fails closed without sending even when SMTP_PASSWORD is set.
      file_put_contents($emptyFile, "\r\n");
      $_ENV['SMTP_PASSWORD_FILE'] = $emptyFile;
      $mail = $newMailer();
      $form = new Contact(static fn(): bool => true, $mail);
      $form->submit();
      expect($mail->attempts)->toBe([]);
      expect($mail->closed)->toBe(0);
      expect($form->toHTML())
        ->toContain("data-value='false'")
        ->toContain(Lang::get('mail_delivery_failed'));
    } finally {
      $_POST = $post;
      $_ENV = $environment;
      Lang::clear();
      @unlink($secretFile);
      @unlink($emptyFile);
      @rmdir($dir);
    }
  },
);

it(
  'aligns Message-ID and EHLO hostname with the sender domain, omits X-Mailer, and marks only confirmations Auto-Submitted',
  function () {
    $post = $_POST;
    $environment = $_ENV;
    $server = $_SERVER;

    $_SERVER['SERVER_NAME'] = 'localhost';
    $_POST = [
      'g-recaptcha-response' => 'fixture',
      'name' => 'Example',
      'email' => 'submitter@example.test',
      'subject' => 'Hello',
      'message' => 'Real inquiry body.',
    ];
    $_ENV = [
      'SMTP_USERNAME' => 'donotreply@SebastienKeroack.com',
      'SMTP_NAME' => 'Sébastien Kéroack',
      'SMTP_PASSWORD' => 'fixture-password',
      'SMTP_HOST' => 'smtp.forwardemail.net',
      'SMTP_CONTACT_RECIPIENT' => 'contact@sebastienkeroack.com',
    ];

    try {
      Lang::initialize('en');
      $mail = new class extends PHPMailer {
        /** @var list<string> */
        public array $headers = [];

        public function __construct() {
          parent::__construct(true);
        }

        #[\Override]
        public function send(): bool {
          if (!$this->preSend()) {
            return false;
          }
          $this->headers[] = $this->MIMEHeader;
          return true;
        }

        #[\Override]
        public function smtpClose(): void {
          // No network socket opened by preSend().
        }
      };

      $form = new Contact(static fn(): bool => true, $mail);
      $form->submit();

      expect($form->toHTML())->toContain("data-value='true'");
      expect($mail->Hostname)->toBe('sebastienkeroack.com');
      expect($mail->headers)->toHaveCount(2);

      [$webmasterHeaders, $confirmationHeaders] = $mail->headers;
      expect($webmasterHeaders)
        ->toMatch('/^Message-ID: <[^@\r\n]+@sebastienkeroack\.com>\r\n/m')
        ->not->toContain('@localhost')
        ->not->toContain('X-Mailer:')
        ->not->toContain('Auto-Submitted:');
      expect($confirmationHeaders)
        ->toMatch('/^Message-ID: <[^@\r\n]+@sebastienkeroack\.com>\r\n/m')
        ->not->toContain('@localhost')
        ->not->toContain('X-Mailer:')
        ->toMatch('/^Auto-Submitted: auto-replied\r\n/m');
    } finally {
      $_POST = $post;
      $_ENV = $environment;
      $_SERVER = $server;
      Lang::clear();
    }
  },
);
