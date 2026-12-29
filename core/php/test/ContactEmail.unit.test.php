<?php

namespace SKPortfolio\Test;

use DateTimeImmutable;
use DateTimeZone;
use SKPortfolio\Forms\ContactEmail;
use SKPortfolio\Lang;

describe('ContactEmail', function () {
  afterEach(function () {
    Lang::clear();
  });

  it(
    'builds bulletproof, accessible, localized HTML and plain-text admin notifications',
    function (
      string $locale,
      string $expectedSubjectPrefix,
      string $expectedLocaleLabel,
      string $expectedReplyPrefix,
      string $expectedFromLine,
      string $expectedFooterNote,
    ) {
      Lang::initialize($locale);
      // Non-UTC timestamp must convert accurately to UTC.
      $submittedAt = new DateTimeImmutable(
        '2026-12-27 20:32:00',
        new DateTimeZone('America/Toronto'),
      );

      $mail = ContactEmail::adminNotification(
        name: 'Élodie O\'Connor',
        email: 'elodie.oconnor@acme-labs.example',
        tel: '+1 (514) 555-0194',
        subject: 'C++ & ML — <script>alert(1)</script> "Q3"',
        message: "Hello Sébastien,\nFirst line\nSecond line\n\nSecond paragraph with éèêçà & <script>alert(1)</script>.",
        submittedAt: $submittedAt,
      );

      expect($mail->subject)->toBe(
        $expectedSubjectPrefix . ' C++ & ML — <script>alert(1)</script> "Q3"',
      );

      // Email-client resilience, accessibility, and security structure
      expect($mail->html)
        ->toStartWith('<!DOCTYPE html>')
        ->toContain("<html lang=\"{$locale}\"")
        ->toContain('charset="UTF-8"')
        ->toContain('name="viewport"')
        ->toContain('name="format-detection"')
        ->toContain('name="color-scheme" content="light dark"')
        ->toContain('name="supported-color-schemes" content="light dark"')
        ->toContain('a[x-apple-data-detectors]')
        ->toContain('prefers-color-scheme: dark')
        ->toContain('<!--[if mso]>')
        ->toContain('width="600"')
        ->toContain(
          "role=\"article\" aria-roledescription=\"email\" lang=\"{$locale}\" dir=\"ltr\"",
        )
        ->toContain('aria-hidden="true"')
        ->toContain('mso-hide:all')
        ->toContain('table-layout:fixed')
        ->toContain('word-break:break-word')
        ->toContain('Sébastien Kéroack')
        ->toContain("https://sebastienkeroack.com/{$locale}/")
        ->toContain('2026-12-28 01:32 UTC')
        ->toContain($expectedLocaleLabel)
        ->toContain('mailto:elodie.oconnor@acme-labs.example')
        ->toContain(
          'href="mailto:elodie.oconnor@acme-labs.example?subject=' .
            rawurlencode('Re: C++ & ML — <script>alert(1)</script> "Q3"') .
            '"',
        )
        ->toContain($expectedReplyPrefix . ' Élodie O&#039;Connor')
        ->toContain('href="tel:+15145550194"')
        ->toContain('+1 (514) 555-0194')
        ->toContain('First line<br>Second line')
        ->toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
        ->toContain('&amp;')
        ->toContain('&quot;Q3&quot;')
        ->toContain('éèêçà')
        ->not->toContain('<script>')
        ->not->toContain('<img ')
        ->not->toContain('<link ')
        ->not->toContain('javascript:')
        ->not->toContain('de Élodie');

      // Semantic heading structure (h1 + h2) and Outlook-safe table CTA
      expect($mail->html)->toMatch('/<h1\b[^>]*>/i');
      expect($mail->html)->toMatch('/<h2\b[^>]*>/i');
      expect($mail->html)->toMatch(
        '/<td\b[^>]*bgcolor="#0050FF"[^>]*>\s*<a\b[^>]*class="em-btn"/i',
      );

      // Every table must carry role="presentation"
      preg_match_all('/<table\b[^>]*>/i', $mail->html, $tables);
      expect($tables[0])->not->toBeEmpty();
      foreach ($tables[0] as $tableTag) {
        expect($tableTag)->toContain('role="presentation"');
      }

      // Plain-text AltBody parity (including localized colon spacing & footer)
      expect($mail->text)
        ->toContain($expectedFromLine)
        ->toContain('elodie.oconnor@acme-labs.example')
        ->toContain('+1 (514) 555-0194')
        ->toContain('C++ & ML — <script>alert(1)</script> "Q3"')
        ->toContain('2026-12-28 01:32 UTC')
        ->toContain($expectedLocaleLabel)
        ->toContain("Hello Sébastien,\nFirst line\nSecond line")
        ->toContain('Second paragraph with éèêçà & <script>alert(1)</script>.')
        ->toContain($expectedFooterNote)
        ->toContain("https://sebastienkeroack.com/{$locale}/");
    },
  )->with([
    'english' => [
      'en',
      'Contact form:',
      'English (EN)',
      'Reply to',
      'From: Élodie O\'Connor',
      'Sent from the portfolio contact form.',
    ],
    'french' => [
      'fr',
      'Formulaire de contact :',
      'Français (FR)',
      'Répondre à',
      'Expéditeur : Élodie O\'Connor',
      'Envoyé depuis le formulaire de contact du portfolio.',
    ],
  ]);

  it(
    'builds warm, accessible, localized HTML and plain-text sender confirmations',
    function (
      string $locale,
      string $expectedSubjectPrefix,
      string $expectedGreeting,
      string $expectedSummaryHeading,
      string $expectedMessageHeading,
      string $expectedFooterHint,
    ) {
      Lang::initialize($locale);
      $submittedAt = new DateTimeImmutable(
        '2026-12-27 20:32:00',
        new DateTimeZone('America/Toronto'),
      );

      $mail = ContactEmail::senderConfirmation(
        name: 'Élodie Beaulieu-Gagné',
        email: 'elodie@atelier-nord.example',
        tel: '+1 (418) 555-0142',
        subject: 'Mandat IA — éèêçà <script>alert(1)</script>',
        message: "Bonjour Sébastien,\n\nPremier paragraphe.\nLigne 2.\n\nMerci!",
        submittedAt: $submittedAt,
      );

      expect($mail->subject)->toBe(
        "{$expectedSubjectPrefix} Mandat IA — éèêçà <script>alert(1)</script> | Sébastien Kéroack",
      );

      expect($mail->html)
        ->toStartWith('<!DOCTYPE html>')
        ->toContain("<html lang=\"{$locale}\"")
        ->toContain('name="format-detection"')
        ->toContain('name="color-scheme" content="light dark"')
        ->toContain('prefers-color-scheme: dark')
        ->toContain('<!--[if mso]>')
        ->toContain(
          "role=\"article\" aria-roledescription=\"email\" lang=\"{$locale}\" dir=\"ltr\"",
        )
        ->toContain('mso-hide:all')
        ->toContain('<span aria-hidden="true">&#10003;</span>')
        ->toContain('<span aria-hidden="true">&rarr;</span>')
        ->toContain($expectedGreeting)
        ->toContain($expectedSummaryHeading)
        ->toContain($expectedMessageHeading)
        ->toContain('Mandat IA — éèêçà &lt;script&gt;alert(1)&lt;/script&gt;')
        ->toContain('elodie@atelier-nord.example')
        ->toContain('+1 (418) 555-0142')
        ->toContain('2026-12-28 01:32 UTC')
        ->toContain('Premier paragraphe.<br>Ligne 2.')
        ->toContain("https://sebastienkeroack.com/{$locale}/")
        ->toContain($expectedFooterHint)
        ->not->toContain('<script>')
        ->not->toContain('<img ')
        ->not->toContain('javascript:');

      // Semantic h2 headings for both Summary and Your message
      preg_match_all('/<h2\b[^>]*>([^<]+)<\/h2>/i', $mail->html, $h2s);
      expect($h2s[1])->toBe([$expectedSummaryHeading, $expectedMessageHeading]);

      preg_match_all('/<table\b[^>]*>/i', $mail->html, $tables);
      expect($tables[0])->not->toBeEmpty();
      foreach ($tables[0] as $tableTag) {
        expect($tableTag)->toContain('role="presentation"');
      }

      expect($mail->text)
        ->toContain($expectedGreeting)
        ->toContain('Mandat IA — éèêçà <script>alert(1)</script>')
        ->toContain('elodie@atelier-nord.example')
        ->toContain('+1 (418) 555-0142')
        ->toContain('2026-12-28 01:32 UTC')
        ->toContain("Premier paragraphe.\nLigne 2.")
        ->toContain("https://sebastienkeroack.com/{$locale}/")
        ->toContain($expectedFooterHint);
    },
  )->with([
    'english' => [
      'en',
      'Message received:',
      'Hi Élodie Beaulieu-Gagné,',
      'Your submission',
      'Your message',
      'please do not reply',
    ],
    'french' => [
      'fr',
      'Message reçu :',
      'Bonjour Élodie Beaulieu-Gagné,',
      'Récapitulatif',
      'Votre message',
      'merci de ne pas répondre',
    ],
  ]);

  it(
    'omits optional phone row when telephone is empty or whitespace in both emails',
    function () {
      Lang::initialize('en');
      $at = new DateTimeImmutable(
        '2026-12-28 01:32:00',
        new DateTimeZone('UTC'),
      );

      $admin = ContactEmail::adminNotification(
        name: 'Jordan Patel',
        email: 'jordan@northstar.example',
        tel: '   ',
        subject: 'Quick question',
        message: 'Hello!',
        submittedAt: $at,
      );
      $confirm = ContactEmail::senderConfirmation(
        name: 'Jordan Patel',
        email: 'jordan@northstar.example',
        tel: '',
        subject: 'Quick question',
        message: 'Hello!',
        submittedAt: $at,
      );

      expect($admin->html)
        ->not->toContain('Phone')
        ->not->toContain('href="tel:');
      expect($admin->text)->not->toContain('Phone:');
      expect($confirm->html)->not->toContain('Phone');
      expect($confirm->text)->not->toContain('Phone:');
    },
  );

  it(
    'hardens CRLF, control/Unicode line breaks, mailto quoted-@ and parameter injection, and caps long subjects/CTAs',
    function () {
      Lang::initialize('en');
      $at = new DateTimeImmutable(
        '2026-12-28 01:32:00',
        new DateTimeZone('UTC'),
      );

      $longName = str_repeat('Alexandrina ', 6) . 'Tremblay';
      $longSubject = str_repeat('Architecture ', 16) . 'Review';

      $admin = ContactEmail::adminNotification(
        name: "Evil\r\n\t\x00\u{2028}Bcc: victim@example.test",
        email: '"a@b?bcc=x"@example.test',
        tel: '---',
        subject: "Hello\r\n\u{2029}X-Injected: yes",
        message: "Line 1\r\n\r\n\r\nLine 2",
        submittedAt: $at,
      );
      $confirm = ContactEmail::senderConfirmation(
        name: "Evil\r\n\u{2028}Name",
        email: 'user@example.test',
        tel: '',
        subject: $longSubject,
        message: "Line 1\r\n\r\n\r\nLine 2",
        submittedAt: $at,
      );
      $adminLong = ContactEmail::adminNotification(
        name: $longName,
        email: 'alex@example.test',
        tel: '',
        subject: $longSubject,
        message: 'Short body',
        submittedAt: $at,
      );

      // Control/Unicode line breaks scrubbed
      expect($admin->subject)
        ->not->toMatch('/[\x00-\x1F\x7F\x{2028}\x{2029}]/u')
        ->toBe('Contact form: Hello X-Injected: yes');
      expect($confirm->html)->not->toMatch(
        '/[\x00-\x08\x0B\x0C\x0E-\x1F\x{2028}\x{2029}]/u',
      );

      // mailto: preserves final @ while encoding quoted local @ and ?bcc=
      expect($admin->html)
        ->toContain('href="mailto:%22a%40b%3Fbcc%3Dx%22@example.test"')
        ->not->toContain('href="tel:')
        ->toContain('---');

      // Long confirmation subject capped (<= 100 chars before brand suffix)
      expect(mb_strlen($confirm->subject, 'UTF-8'))->toBeLessThanOrEqual(140);
      expect($confirm->subject)->toContain('… | Sébastien Kéroack');

      // Long Reply CTA name capped and >140-char preheader truncated with ellipsis
      expect($adminLong->html)->toContain(
        'Reply to ' . rtrim(mb_substr($longName, 0, 39, 'UTF-8')) . '…',
      );
      preg_match('/mso-hide:all;">([^&]+)/', $adminLong->html, $pre);
      expect($pre[1] ?? '')->toEndWith('…');
      expect(mb_strlen($pre[1] ?? '', 'UTF-8'))->toBeLessThanOrEqual(140);

      expect($admin->text)->toContain("Line 1\n\nLine 2");
    },
  );

  it(
    'redacts visitor PII and message payloads in public factory stack traces',
    function (string $factory) {
      $invalidDate = 'not-a-date';
      $captured = captureExceptionTrace(static function () use (
        $factory,
        $invalidDate,
      ): void {
        ContactEmail::$factory(
          'Visitor Secret Name',
          'visitor-pii@example.test',
          '+1-555-0199',
          'Confidential Subject',
          'Private message body',
          $invalidDate,
        );
      });

      expect($captured['exception'])->toBeInstanceOf(\TypeError::class);
      $frame = $captured['trace'][0] ?? [];
      expect($frame['class'] ?? null)->toBe(ContactEmail::class);
      expect($frame['function'] ?? null)->toBe($factory);
      for ($index = 0; $index < 5; $index++) {
        expect($frame['args'][$index] ?? null)->toBeInstanceOf(
          \SensitiveParameterValue::class,
        );
      }
      expect($frame['args'][5] ?? null)->toBe('not-a-date');

      $traceAsString = $captured['traceAsString'];
      $traceDump = print_r($captured['trace'], true);
      expect($traceAsString)
        ->toContain('Object(SensitiveParameterValue)')
        ->toContain("'not-a-date'");

      $sensitiveValues = [
        'Visitor Secret Name',
        'visitor-pii@example.test',
        '+1-555-0199',
        'Confidential Subject',
        'Private message body',
      ];
      foreach ($sensitiveValues as $sensitiveValue) {
        expect($traceAsString)->not->toContain($sensitiveValue);
        expect($traceDump)->not->toContain($sensitiveValue);
      }
    },
  )->with(['adminNotification', 'senderConfirmation']);

  it(
    'redacts sensitive parameters across ContactEmail internal helper frames',
    function (
      string $method,
      array $args,
      array $sensitiveIndices,
      array $sensitiveValues,
    ) {
      $reflection = new \ReflectionMethod(ContactEmail::class, $method);
      $expectedNames = array_map(
        static fn(int $index): string => $reflection
          ->getParameters()
          [$index]->getName(),
        $sensitiveIndices,
      );
      $actualNames = [];
      foreach ($reflection->getParameters() as $param) {
        if ($param->getAttributes(\SensitiveParameter::class) !== []) {
          $actualNames[] = $param->getName();
        }
      }
      expect($actualNames)->toBe($expectedNames);

      $captured = captureExceptionTrace(static function () use (
        $method,
        $reflection,
        $args,
      ): void {
        $target =
          $method === '__construct'
            ? new \ReflectionClass(
              ContactEmail::class,
            )->newInstanceWithoutConstructor()
            : null;
        $reflection->invokeArgs($target, $args);
      });

      expect($captured['exception'])->toBeInstanceOf(\TypeError::class);
      $frame = $captured['trace'][0] ?? [];
      expect($frame['class'] ?? null)->toBe(ContactEmail::class);
      expect($frame['function'] ?? null)->toBe($method);

      foreach (array_keys($args) as $index) {
        if (in_array($index, $sensitiveIndices, true)) {
          expect($frame['args'][$index] ?? null)->toBeInstanceOf(
            \SensitiveParameterValue::class,
          );
        } else {
          expect($frame['args'][$index] ?? null)->not->toBeInstanceOf(
            \SensitiveParameterValue::class,
          );
        }
      }

      $frameLine = strtok($captured['traceAsString'], "\n") ?: '';
      $frameDump = print_r($frame, true);
      expect($frameLine)->toContain('Object(SensitiveParameterValue)');
      foreach ($sensitiveValues as $sensitiveValue) {
        expect($frameLine)->not->toContain($sensitiveValue);
        expect($frameDump)->not->toContain($sensitiveValue);
      }
    },
  )->with([
    '__construct' => [
      '__construct',
      ['pii-subject', '<p>pii-html</p>', ['pii-text']],
      [0, 1, 2],
      ['pii-subject', 'pii-html', 'pii-text'],
    ],
    'prepare' => [
      'prepare',
      [
        'pii-name',
        'pii-email@example.test',
        '+1-555-0199',
        'pii-subject',
        'pii-message',
        'bad-date',
      ],
      [0, 1, 2, 3, 4],
      [
        'pii-name',
        'pii-email@example.test',
        '+1-555-0199',
        'pii-subject',
        'pii-message',
      ],
    ],
    'render' => [
      'render',
      [['bad-kind'], ['email' => 'pii-in'], ['body' => 'pii-spec']],
      [1, 2],
      ['pii-in', 'pii-spec'],
    ],
    'renderHtml' => [
      'renderHtml',
      [['email' => 'pii-in'], 'pii-spec-secret'],
      [0, 1],
      ['pii-in', 'pii-spec-secret'],
    ],
    'renderText' => [
      'renderText',
      [['email' => 'pii-in'], 'pii-spec-secret'],
      [0, 1],
      ['pii-in', 'pii-spec-secret'],
    ],
    'box' => [
      'box',
      ['em-panel', '#fff', '16px', ['pii-inner-secret']],
      [3],
      ['pii-inner-secret'],
    ],
    'p' => [
      'p',
      ['<p>pii-inner-html</p>', ['bad-style'], 'em-text'],
      [0],
      ['pii-inner-html'],
    ],
    'renderIntroRow' => [
      'renderIntroRow',
      ['pii-intro-secret'],
      [0],
      ['pii-intro-secret'],
    ],
    'renderMetaRow' => [
      'renderMetaRow',
      ['Summary', 'pii-rows-secret'],
      [1],
      ['pii-rows-secret'],
    ],
    'renderMessageRow' => [
      'renderMessageRow',
      ['Message', ['pii-message-secret']],
      [1],
      ['pii-message-secret'],
    ],
    'renderTailRow' => [
      'renderTailRow',
      [['email' => 'pii-reply-secret'], 'bad-signoff'],
      [0],
      ['pii-reply-secret'],
    ],
    'singleLine' => [
      'singleLine',
      [['pii-single-line']],
      [0],
      ['pii-single-line'],
    ],
    'normalizeBody' => [
      'normalizeBody',
      [['pii-body-secret']],
      [0],
      ['pii-body-secret'],
    ],
    'truncate' => [
      'truncate',
      ['pii-truncate-secret', 'not-an-int'],
      [0],
      ['pii-truncate-secret'],
    ],
    'mailtoUrl' => [
      'mailtoUrl',
      ['pii-email@example.test', ['pii-subject-secret']],
      [0, 1],
      ['pii-email@example.test', 'pii-subject-secret'],
    ],
    'telUrl' => ['telUrl', [['pii-tel-secret']], [0], ['pii-tel-secret']],
    'esc' => ['esc', [['pii-esc-secret']], [0], ['pii-esc-secret']],
  ]);
});
