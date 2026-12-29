<?php

declare(strict_types=1);

namespace SKPortfolio\Forms;

use Closure;
use DateTimeImmutable;
use DateTimeZone;
use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception as PHPMailerException;
use SKPortfolio\Lang;
use SKPortfolio\Secret;

final class Contact {
  private array $inputs = [];
  private array $errors = [];
  private ?string $result = null;

  /** @param Closure(string): bool $verifyCaptcha */
  public function __construct(
    private readonly Closure $verifyCaptcha = ReCAPTCHAEnterprise::verify(...),
    #[\SensitiveParameter] private readonly ?PHPMailer $mailer = null,
  ) {
    $this->add(
      'g-recaptcha-response',
      'unset_captcha',
      static fn(string $value): ?string => $value ?: null,
    );

    $fields = [
      'name' => [
        null,
        static fn(string $x): bool => preg_match(
          '/\A(?=.*\p{L})[\p{L}\p{M} .\'’-]+\z/u',
          $x,
        ) === 1,
      ],
      'email' => [null, PHPMailer::validateAddress(...)],
      'tel' => [
        '',
        static fn(string $x): bool => preg_match('/\A[0-9 .+\-()]*\z/', $x) ===
          1,
      ],
      'subject' => [
        null,
        static fn(string $value): bool => trim($value) !== '' &&
          preg_match('/[\r\n]/', $value) !== 1,
      ],
    ];
    foreach ($fields as $key => [$default, $valid]) {
      $this->add(
        $key,
        "invalid_$key",
        static function (string $value) use ($valid): ?string {
          // UTF-8 byte length bounds the UTF-16 length used by HTML maxlength.
          $limit = 255;
          if (strlen($value) > $limit) {
            $prefix = mb_substr($value, 0, $limit, 'UTF-8');
            $utf16 = mb_convert_encoding($prefix, 'UTF-16LE', 'UTF-8');
            $value = mb_convert_encoding(
              mb_strcut($utf16, 0, $limit * 2, 'UTF-16LE'),
              'UTF-8',
              'UTF-16LE',
            );
          }
          return $valid($value) ? $value : null;
        },
        $default,
      );
    }
    $this->add(
      'message',
      'invalid_message',
      static fn(string $value): ?string => trim($value) === '' ? null : $value,
      maxBytes: 16 * 1024,
    );
  }

  /** @param array<string, mixed> $server */
  public static function isSameOriginRequest(
    #[\SensitiveParameter] array $server,
  ): bool {
    $fetchSite = $server['HTTP_SEC_FETCH_SITE'] ?? null;
    if (
      is_string($fetchSite) &&
      $fetchSite !== '' &&
      strtolower(trim($fetchSite)) !== 'same-origin'
    ) {
      return false;
    }

    $origin = $server['HTTP_ORIGIN'] ?? null;
    if (!is_string($origin) || $origin === '') {
      return true;
    }

    $originPattern =
      '/\A(https?):\/\/(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?\z/i';
    if (preg_match($originPattern, trim($origin), $originMatch) !== 1) {
      return false;
    }

    $scheme = strtolower($originMatch[1]);
    $https = $server['HTTPS'] ?? '';
    $proto = $server['HTTP_X_FORWARDED_PROTO'] ?? '';
    $isHttps =
      (is_string($https) && $https !== '' && strtolower($https) !== 'off') ||
      (is_string($proto) && strtolower(trim($proto)) === 'https');
    if ($isHttps && $scheme !== 'https') {
      return false;
    }

    $hostHeader = $server['HTTP_HOST'] ?? null;
    $hostPattern = '/\A(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?\z/';
    if (
      !is_string($hostHeader) ||
      preg_match($hostPattern, trim($hostHeader), $hostMatch) !== 1
    ) {
      return false;
    }

    $defaultPort = $scheme === 'https' ? '443' : '80';
    $originPort = $originMatch[3] ?? '';
    $hostPort = $hostMatch[2] ?? '';
    if ($originPort === $defaultPort) {
      $originPort = '';
    }
    if ($hostPort === $defaultPort) {
      $hostPort = '';
    }

    return strtolower($originMatch[2]) === strtolower($hostMatch[1]) &&
      $originPort === $hostPort;
  }

  /** @param callable(string): ?string $parse */
  private function add(
    string $key,
    string $error,
    callable $parse,
    ?string $default = null,
    int $maxBytes = PHP_INT_MAX,
  ): void {
    $value = array_key_exists($key, $_POST) ? $_POST[$key] : $default;
    if (
      !is_string($value) ||
      !mb_check_encoding($value, 'UTF-8') ||
      ($value = $parse($value)) === null
    ) {
      $this->errors[] = Lang::get($error);
    } elseif (strlen($value) > $maxBytes) {
      $this->errors[] = Lang::get("{$key}_too_long");
    } else {
      $this->inputs[$key] = $value;
    }
  }

  public function __get(string $key): string {
    return $this->inputs[$key];
  }

  public function anyError(): bool {
    return $this->errors !== [];
  }

  public function toHTML(): string {
    if ($this->errors) {
      $errors = implode('</li><li>', $this->errors);
      return "<div data-value='false'><ul><li>$errors</li></ul></div>";
    }

    return $this->result === null
      ? "<div data-value='false'></div>"
      : "<div data-value='true'>{$this->result}</div>";
  }

  public function submit(): void {
    if ($this->anyError() || $this->result !== null) {
      return;
    }
    $verified = ($this->verifyCaptcha)($this->inputs['g-recaptcha-response']);
    if (!$verified) {
      $this->errors[] = Lang::get('invalid_captcha');
      return;
    }

    $mail = null;
    $delivered = $confirmed = false;
    $submittedAt = new DateTimeImmutable('now', new DateTimeZone('UTC'));
    try {
      $mail = $this->getMailer();
      $delivered = $this->sendFormToWebmaster($mail, $submittedAt);
      if ($delivered) {
        $mail->clearAddresses();
        $mail->clearReplyTos();
        $mail->clearCustomHeaders();
        $confirmed = $this->sendConfirmationToUser($mail, $submittedAt);
      }
    } catch (PHPMailerException) {
      // The completed sends determine feedback without exposing SMTP details.
    } finally {
      $mail?->smtpClose();
    }

    if ($delivered) {
      $this->result = Lang::get(
        $confirmed ? 'mail_delivered' : 'mail_confirmation_failed',
      );
    } else {
      $this->errors[] = Lang::get('mail_delivery_failed');
    }
  }

  private function getMailer(): PHPMailer {
    $mail = $this->mailer ?? new PHPMailer(true);
    PHPMailer::setLanguage(Lang::get('lang_code'));
    $mail->Username = $_ENV['SMTP_USERNAME'] ?? '';
    $mail->setFrom($mail->Username, $_ENV['SMTP_NAME'] ?? '');
    $domain = strrchr($mail->Username, '@');
    if ($domain !== false && strlen($domain) > 1) {
      $mail->Hostname = strtolower(substr($domain, 1));
    }
    $mail->XMailer = null;
    $mail->isSMTP();
    $mail->SMTPKeepAlive = true;
    $mail->Timeout = 8;
    $mail->getSMTPInstance()->Timelimit = $mail->Timeout;
    $mail->SMTPAuth = true;
    $mail->SMTPSecure = PHPMailer::ENCRYPTION_SMTPS;
    $password = Secret::read('SMTP_PASSWORD');
    if ($password === '') {
      throw new PHPMailerException('Missing SMTP password.');
    }
    $mail->Password = $password;
    $mail->CharSet = PHPMailer::CHARSET_UTF8;
    $mail->Host = $_ENV['SMTP_HOST'] ?? '';
    $mail->Port = 465;
    $mail->isHTML(true);
    return $mail;
  }

  private function sendEmail(
    #[\SensitiveParameter] PHPMailer $mail,
    #[\SensitiveParameter] ContactEmail $email,
  ): bool {
    $mail->Subject = $email->subject;
    $mail->Body = $email->html;
    $mail->AltBody = $email->text;
    return $mail->send();
  }

  private function sendFormToWebmaster(
    #[\SensitiveParameter] PHPMailer $mail,
    DateTimeImmutable $submittedAt,
  ): bool {
    $mail->addAddress($_ENV['SMTP_CONTACT_RECIPIENT'] ?? '');
    $mail->addReplyTo($this->email, $this->name);
    return $this->sendEmail(
      $mail,
      ContactEmail::adminNotification(
        $this->name,
        $this->email,
        $this->tel,
        $this->subject,
        $this->message,
        $submittedAt,
      ),
    );
  }

  private function sendConfirmationToUser(
    #[\SensitiveParameter] PHPMailer $mail,
    DateTimeImmutable $submittedAt,
  ): bool {
    $mail->addAddress($this->email, $this->name);
    $mail->addCustomHeader('Auto-Submitted', 'auto-replied');
    return $this->sendEmail(
      $mail,
      ContactEmail::senderConfirmation(
        $this->name,
        $this->email,
        $this->tel,
        $this->subject,
        $this->message,
        $submittedAt,
      ),
    );
  }
}
