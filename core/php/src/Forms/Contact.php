<?php

declare(strict_types=1);

namespace SKPortfolio\Forms;

use Closure;
use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception as PHPMailerException;
use SKPortfolio\Lang;

final class Contact {
  private array $inputs = [];
  private array $errors = [];
  private ?string $result = null;

  /** @param Closure(string): bool $verifyCaptcha */
  public function __construct(
    private readonly Closure $verifyCaptcha = ReCAPTCHAV2::verify(...),
    private readonly ?PHPMailer $mailer = null,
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
        static fn(string $x): bool => preg_match('/^[0-9 .+\-()]*$/', $x) === 1,
      ],
      'subject' => [null, static fn(string $value): bool => $value !== ''],
    ];
    foreach ($fields as $key => [$default, $valid]) {
      $this->add(
        $key,
        "invalid_$key",
        static function (string $value) use ($valid): ?string {
          // UTF-8 byte length bounds the UTF-16 length used by HTML maxlength.
          $limit = 255;
          $value = strip_tags($value);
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
      static function (string $value): ?string {
        $message = strip_tags($value);
        return $message === '' ? null : $message;
      },
      maxBytes: 16 * 1024,
    );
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
    try {
      $mail = $this->getMailer();
      $delivered = $this->sendFormToWebmaster($mail);
      if ($delivered) {
        $mail->clearAddresses();
        $mail->clearReplyTos();
        $confirmed = $this->sendConfirmationToUser($mail);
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
    $mail->isSMTP();
    $mail->SMTPKeepAlive = true;
    $mail->Timeout = 8;
    $mail->getSMTPInstance()->Timelimit = $mail->Timeout;
    $mail->SMTPAuth = true;
    $mail->SMTPSecure = PHPMailer::ENCRYPTION_SMTPS;
    $mail->Password = $_ENV['SMTP_PASSWORD'] ?? '';
    $mail->CharSet = PHPMailer::CHARSET_UTF8;
    $mail->Host = $_ENV['SMTP_HOST'] ?? '';
    $mail->Port = 465;
    $mail->isHTML(false);
    return $mail;
  }

  private function sendFormToWebmaster(PHPMailer $mail): bool {
    $mail->addAddress($_ENV['SMTP_CONTACT_RECIPIENT'] ?? '');
    $mail->addReplyTo($this->email, $this->name);
    $mail->Subject = "Contact form: $this->subject";
    $mail->Body = <<<EOT
    Contact form submission
    Name: $this->name
    Phone: $this->tel
    Email: $this->email
    Message: $this->message
    EOT;
    return $mail->send();
  }

  private function sendConfirmationToUser(PHPMailer $mail): bool {
    $mail->addAddress($this->email, $this->name);
    $mail->Subject = Lang::get('mail_contact_form_subject_confirmation');
    $mail->Body = Lang::get('mail_contact_form_message_confirmation');
    return $mail->send();
  }
}
