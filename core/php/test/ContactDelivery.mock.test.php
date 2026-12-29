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

it(
  'delivers multipart HTML and plain-text emails with localized content and optional phone handling',
  function (string $locale, string $tel, string $expectedAdminPrefix) {
    $post = $_POST;
    $environment = $_ENV;

    $_POST = [
      'g-recaptcha-response' => 'fixture',
      'name' => 'Claire O\'Connor',
      'email' => 'claire@example.test',
      'tel' => $tel,
      'subject' => 'Architecture & <script>alert(1)</script>',
      'message' => "First paragraph.\n\nSecond paragraph.",
    ];
    $_ENV = [
      'SMTP_USERNAME' => 'donotreply@sebastienkeroack.com',
      'SMTP_NAME' => 'Sébastien Kéroack',
      'SMTP_PASSWORD' => 'fixture-password',
      'SMTP_HOST' => 'smtp.forwardemail.net',
      'SMTP_CONTACT_RECIPIENT' => 'contact@sebastienkeroack.com',
    ];

    try {
      Lang::initialize($locale);
      $mail = new class extends PHPMailer {
        /** @var list<array{subject: string, mimeHeader: string, mimeBody: string, body: string, altBody: string}> */
        public array $sent = [];

        public function __construct() {
          parent::__construct(true);
        }

        #[\Override]
        public function send(): bool {
          if (!$this->preSend()) {
            return false;
          }
          $this->sent[] = [
            'subject' => $this->Subject,
            'mimeHeader' => $this->MIMEHeader,
            'mimeBody' => $this->MIMEBody,
            'body' => $this->Body,
            'altBody' => $this->AltBody,
          ];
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
      expect($mail->sent)->toHaveCount(2);

      [$admin, $confirm] = $mail->sent;

      expect($admin['subject'])->toStartWith($expectedAdminPrefix);
      expect($admin['mimeHeader'])->toMatch(
        '/^Content-Type: multipart\/alternative;/im',
      );
      expect($admin['mimeBody'])
        ->toContain('Content-Type: text/plain; charset=utf-8')
        ->toContain('Content-Type: text/html; charset=utf-8');
      expect($admin['body'])
        ->toStartWith('<!DOCTYPE html>')
        ->toContain('mailto:claire@example.test')
        ->toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
        ->not->toContain('<script>');
      expect($admin['altBody'])
        ->toContain('Claire O\'Connor')
        ->toContain('First paragraph.')
        ->toContain('Second paragraph.');

      expect($confirm['subject'])->toContain(
        'Architecture & <script>alert(1)</script>',
      );
      expect($confirm['mimeHeader'])->toMatch(
        '/^Content-Type: multipart\/alternative;/im',
      );
      expect($confirm['mimeBody'])
        ->toContain('Content-Type: text/plain; charset=utf-8')
        ->toContain('Content-Type: text/html; charset=utf-8');
      expect($confirm['body'])
        ->toStartWith('<!DOCTYPE html>')
        ->toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
        ->not->toContain('<script>')
        ->not->toContain('mailto:claire@example.test');
      expect($confirm['altBody'])
        ->toContain('Claire O\'Connor')
        ->toContain('Architecture & <script>alert(1)</script>')
        ->toContain('First paragraph.');

      if ($tel === '') {
        expect($admin['body'])->not->toContain('href="tel:');
        expect($admin['altBody'])->not->toMatch('/^(?:Phone|Téléphone)\s*:/m');
        expect($confirm['altBody'])->not->toMatch(
          '/^(?:Phone|Téléphone)\s*:/m',
        );
      } else {
        expect($admin['body'])->toContain('href="tel:+15145550194"');
        expect($admin['altBody'])->toContain($tel);
        expect($confirm['altBody'])->toContain($tel);
      }
    } finally {
      $_POST = $post;
      $_ENV = $environment;
      Lang::clear();
    }
  },
)->with([
  'english without phone' => ['en', '', 'Contact form: '],
  'english with phone' => ['en', '+1 (514) 555-0194', 'Contact form: '],
  'french without phone' => ['fr', '', 'Formulaire de contact : '],
]);

it(
  'redacts SMTP credentials and visitor PII in stack traces when delivery throws',
  function (int $failingAttempt, string $outerMethod) {
    $post = $_POST;
    $environment = $_ENV;
    $_POST = [
      'g-recaptcha-response' => 'fixture-captcha-token',
      'name' => 'Trace Test Visitor',
      'email' => 'visitor-secret@example.test',
      'tel' => '+1-555-0199',
      'subject' => 'Confidential Trace Subject',
      'message' => 'Private trace message body',
    ];
    $_ENV = [
      'SMTP_USERNAME' => 'smtp-secret-user@example.test',
      'SMTP_NAME' => 'Example',
      'SMTP_PASSWORD' => 'smtp-super-secret-password',
      'SMTP_HOST' => 'smtp.example.test',
      'SMTP_CONTACT_RECIPIENT' => 'webmaster@example.test',
    ];

    try {
      Lang::initialize('en');
      $mail = new class ($failingAttempt) extends PHPMailer {
        private int $attempts = 0;

        public function __construct(private readonly int $failingAttempt) {
          parent::__construct(true);
        }

        #[\Override]
        public function send(): bool {
          if (++$this->attempts === $this->failingAttempt) {
            throw new \RuntimeException('Simulated transport failure');
          }
          return true;
        }

        #[\Override]
        public function smtpClose(): void {
          // No network socket opened in transport-failure test.
        }
      };

      $form = new Contact(static fn(): bool => true, $mail);
      $captured = captureExceptionTrace(static function () use ($form): void {
        $form->submit();
      });

      expect($captured['exception'])->toBeInstanceOf(\RuntimeException::class);

      $trace = $captured['trace'];
      $sendEmailFrame = null;
      $outerFrame = null;
      foreach ($trace as $frame) {
        if (($frame['class'] ?? null) !== Contact::class) {
          continue;
        }
        if (($frame['function'] ?? null) === 'sendEmail') {
          $sendEmailFrame = $frame;
        } elseif (($frame['function'] ?? null) === $outerMethod) {
          $outerFrame = $frame;
        }
      }

      expect($sendEmailFrame)->not->toBeNull();
      expect($sendEmailFrame['args'][0] ?? null)->toBeInstanceOf(
        \SensitiveParameterValue::class,
      );
      expect($sendEmailFrame['args'][1] ?? null)->toBeInstanceOf(
        \SensitiveParameterValue::class,
      );

      expect($outerFrame)->not->toBeNull();
      expect($outerFrame['args'][0] ?? null)->toBeInstanceOf(
        \SensitiveParameterValue::class,
      );
      expect($outerFrame['args'][1] ?? null)->toBeInstanceOf(
        \DateTimeImmutable::class,
      );

      $traceAsString = $captured['traceAsString'];
      $traceDump = print_r($trace, true);
      expect($traceAsString)->toContain('Object(SensitiveParameterValue)');

      $sensitiveValues = [
        'smtp-super-secret-password',
        'smtp-secret-user@example.test',
        'Trace Test Visitor',
        'visitor-secret@example.test',
        '+1-555-0199',
        'Confidential Trace Subject',
        'Private trace message body',
      ];
      foreach ($sensitiveValues as $sensitiveValue) {
        expect($traceAsString)->not->toContain($sensitiveValue);
        expect($traceDump)->not->toContain($sensitiveValue);
      }
    } finally {
      $_POST = $post;
      $_ENV = $environment;
      Lang::clear();
    }
  },
)->with([
  'webmaster delivery' => [1, 'sendFormToWebmaster'],
  'confirmation delivery' => [2, 'sendConfirmationToUser'],
]);
