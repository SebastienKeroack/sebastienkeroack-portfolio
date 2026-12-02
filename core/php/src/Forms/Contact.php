<?php

/**
 * Handles the submission of the contact form, including reCAPTCHA validation
 * and email sending.
 *
 * @author
 * Sébastien Kéroack <code@sebastienkeroack.com>
 * @copyright
 * 2025 Sébastien Kéroack. All rights reserved.
 * @license
 * https://github.com/SebastienKeroack/sebastienkeroack-portfolio/blob/main/LICENSE
 * Apache License
 */

namespace SKPortfolio\Forms;

use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception as PHPMailerException;
use SKPortfolio\Exceptions\Exception;
use SKPortfolio\Lang;

final class Contact extends ReCAPTCHAV2 {
  public function __construct() {
    parent::__construct();

    $fields = [
      'name' => [
        null,
        static fn(string $x): bool => preg_match(
          '/^[a-zàâçéèêëîïôûùüÿñæœ .-]+$/iu',
          $x,
        ) === 1,
      ],
      'email' => [null, PHPMailer::validateAddress(...)],
      'tel' => [
        '',
        static fn(string $x): bool => preg_match('/^[0-9 .+\-()]*$/', $x) === 1,
      ],
      'subject' => [null, static fn(string $x): bool => !empty($x)],
    ];
    foreach ($fields as $key => [$default, $valid]) {
      $this->add(
        $key,
        "invalid_$key",
        static function (string $value) use ($valid): ?string {
          // HTML maxlength counts UTF-16 code units.
          $limit = 255;
          $value = mb_substr(strip_tags($value), 0, $limit, 'UTF-8');
          $utf16 = mb_convert_encoding($value, 'UTF-16LE', 'UTF-8');
          $value = mb_convert_encoding(
            mb_strcut($utf16, 0, $limit * 2, 'UTF-16LE'),
            'UTF-8',
            'UTF-16LE',
          );
          return $valid($value) ? $value : null;
        },
        $default,
      );
    }
    $this->add(
      'message',
      'invalid_message',
      static fn(string $value): ?string => mb_strcut(
        strip_tags($value),
        0,
        16384,
        'UTF-8',
      ) ?:
      null,
    );
  }

  /**
   * Magic method to get form input values.
   *
   * @param string $key The key of the form input.
   * @return string The value of the form input.
   */
  public function __get(string $key): string {
    return $this->inputs[$key];
  }

  public function submit(): void {
    if ($this->anyError()) {
      return;
    }

    $mail = null;
    try {
      parent::submit();
      $mail = $this->getMailer();
      $this->sendFormToWebmaster($mail);
      $mail->clearAddresses();
      $mail->clearReplyTos();
      $this->sendConfirmationToUser($mail);
      $this->result = Lang::get('mail_delivered');
    } catch (Exception $e) {
      $this->errors[] = $e->getMessage();
    } catch (\Exception) {
      $this->errors[] = Lang::get('mail_delivery_failed');
    } finally {
      $mail?->smtpClose();
    }
  }

  private function getMailer(): PHPMailer {
    $mail = new PHPMailer(true);
    $mail->setLanguage(
      Lang::get('lang_code'),
      'vendor/phpmailer/phpmailer/language',
    );
    $mail->setFrom($_ENV['SMTP_USERNAME'], $_ENV['SMTP_NAME']);
    $mail->isSMTP();
    $mail->SMTPKeepAlive = true;
    $mail->Timeout = 8;
    $mail->getSMTPInstance()->Timelimit = $mail->Timeout;
    $mail->SMTPAuth = true;
    $mail->SMTPSecure = 'ssl';
    $mail->Username = $_ENV['SMTP_USERNAME'];
    $mail->Password = $_ENV['SMTP_PASSWORD'];
    $mail->CharSet = PHPMailer::CHARSET_UTF8;
    $mail->Host = $_ENV['SMTP_HOST'];
    $mail->Port = 465;
    $mail->isHTML(false);
    return $mail;
  }

  /**
   * Sends the form submission details to the webmaster.
   *
   * @param PHPMailer $mail The PHPMailer instance.
   * @throws PHPMailerException if there is an error sending the email.
   */
  private function sendFormToWebmaster(PHPMailer $mail): void {
    $mail->addAddress($_ENV['SMTP_CONTACT_RECIPIENT']);
    $mail->addReplyTo($this->email, $this->name);
    $mail->Subject = "Contact form: $this->subject";
    $mail->Body = <<<EOT
    Contact form submission
    Name: $this->name
    Phone: $this->tel
    Email: $this->email
    Message: $this->message
    EOT;
    $mail->send();
  }

  /**
   * Sends a confirmation email to the user.
   *
   * @param PHPMailer $mail The PHPMailer instance.
   * @throws PHPMailerException if there is an error sending the email.
   */
  private function sendConfirmationToUser(PHPMailer $mail): void {
    $mail->addAddress($this->email, $this->name);
    $mail->Subject = Lang::get('mail_contact_form_subject_confirmation');
    $mail->Body = Lang::get('mail_contact_form_message_confirmation');
    $mail->send();
  }
}
