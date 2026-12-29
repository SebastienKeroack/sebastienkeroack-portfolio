<?php

declare(strict_types=1);

namespace SKPortfolio\Forms;

use DateTimeImmutable;
use DateTimeZone;
use SKPortfolio\Lang;

final readonly class ContactEmail {
  private const string BRAND = 'Sébastien Kéroack';
  private const string HOST = 'sebastienkeroack.com';
  private const string FONT =
    "system-ui,-apple-system,'Segoe UI'," . 'Roboto,Helvetica,Arial,sans-serif';
  private const string TBL =
    'role="presentation" cellpadding="0"' . ' cellspacing="0" border="0"';
  private const string WRAP = 'overflow-wrap:anywhere;word-break:break-word;';
  private const array VARIANTS = [
    'admin' => [
      'badgeClass' => 'em-badge-info',
      'badgeStyle' =>
        'background:#EEF3FF;color:#0039B8;border:1px solid #D3E0FF;',
      'badgeCheck' => false,
      'metaHeading' => null,
      'msgHeading' => 'mail_field_message',
      'footerLink' => true,
    ],
    'confirm' => [
      'badgeClass' => 'em-badge-ok',
      'badgeStyle' =>
        'background:#EBF7F0;color:#115E38;border:1px solid #C6EBD5;',
      'badgeCheck' => true,
      'metaHeading' => 'mail_confirm_summary',
      'msgHeading' => 'mail_confirm_message_heading',
      'footerLink' => false,
    ],
  ];

  private function __construct(
    #[\SensitiveParameter] public string $subject,
    #[\SensitiveParameter] public string $html,
    #[\SensitiveParameter] public string $text,
  ) {
    // Immutable rendered email.
  }

  public static function adminNotification(
    #[\SensitiveParameter] string $name,
    #[\SensitiveParameter] string $email,
    #[\SensitiveParameter] string $tel,
    #[\SensitiveParameter] string $subject,
    #[\SensitiveParameter] string $message,
    DateTimeImmutable $submittedAt,
  ): self {
    $in = self::prepare($name, $email, $tel, $subject, $message, $submittedAt);
    $rows = array_values(
      array_filter([
        ['mail_field_from', $in['name'], 'strong', null],
        [
          'mail_field_email',
          $in['email'],
          'link',
          self::mailtoUrl($in['email']),
        ],
        $in['tel'] !== ''
          ? ['mail_field_phone', $in['tel'], 'text', self::telUrl($in['tel'])]
          : null,
        ['mail_field_subject', $in['subject'], 'strong', null],
        [
          'mail_field_received',
          $in['timestamp'] . ' · ' . Lang::get('mail_locale_label'),
          'muted',
          null,
        ],
      ]),
    );

    return self::render('admin', $in, [
      'subject' =>
        Lang::get('mail_admin_subject_prefix') . ' ' . $in['subject'],
      'preheader' => self::truncate(
        sprintf(Lang::get('mail_admin_preheader'), $in['name'], $in['subject']),
        140,
      ),
      'intro' => [],
      'rows' => $rows,
      'reply' => [
        'href' => self::mailtoUrl($in['email'], 'Re: ' . $in['subject']),
        'label' => sprintf(
          Lang::get('mail_admin_reply_cta'),
          self::truncate($in['name'], 40),
        ),
        'hint' => sprintf(Lang::get('mail_admin_reply_hint'), $in['email']),
      ],
      'signOff' => null,
    ]);
  }

  public static function senderConfirmation(
    #[\SensitiveParameter] string $name,
    #[\SensitiveParameter] string $email,
    #[\SensitiveParameter] string $tel,
    #[\SensitiveParameter] string $subject,
    #[\SensitiveParameter] string $message,
    DateTimeImmutable $submittedAt,
  ): self {
    $in = self::prepare($name, $email, $tel, $subject, $message, $submittedAt);
    $rows = array_values(
      array_filter([
        ['mail_field_subject', $in['subject'], 'strong', null],
        ['mail_field_email', $in['email'], 'text', null],
        $in['tel'] !== ''
          ? ['mail_field_phone', $in['tel'], 'text', null]
          : null,
        ['mail_field_sent', $in['timestamp'], 'muted', null],
      ]),
    );

    return self::render('confirm', $in, [
      'subject' => sprintf(
        Lang::get('mail_contact_form_subject_confirmation'),
        self::truncate($in['subject'], 100),
      ),
      'preheader' => self::truncate(
        sprintf(Lang::get('mail_confirm_preheader'), $in['subject']),
        140,
      ),
      'intro' => [
        sprintf(Lang::get('mail_confirm_greeting'), $in['name']),
        Lang::get('mail_contact_form_message_confirmation'),
      ],
      'rows' => $rows,
      'reply' => null,
      'signOff' => [
        'closing' => Lang::get('mail_confirm_signoff'),
        'role' => Lang::get('mail_brand_role'),
        'ctaLabel' => Lang::get('mail_confirm_cta'),
        'ctaUrl' => $in['siteUrl'],
      ],
    ]);
  }

  /** @return array<string, string> */
  private static function prepare(
    #[\SensitiveParameter] string $name,
    #[\SensitiveParameter] string $email,
    #[\SensitiveParameter] string $tel,
    #[\SensitiveParameter] string $subject,
    #[\SensitiveParameter] string $message,
    DateTimeImmutable $submittedAt,
  ): array {
    $code = strtolower(Lang::get('lang_code'));
    $lang = preg_match('/\A[a-z]{2}\z/', $code) === 1 ? $code : 'en';
    return [
      'name' => self::singleLine($name),
      'email' => self::singleLine($email),
      'tel' => self::singleLine($tel),
      'subject' => self::singleLine($subject),
      'message' => self::normalizeBody($message),
      'lang' => $lang,
      'siteUrl' => 'https://' . self::HOST . "/{$lang}/",
      'timestamp' =>
        $submittedAt
          ->setTimezone(new DateTimeZone('UTC'))
          ->format('Y-m-d H:i') . ' UTC',
    ];
  }

  /**
   * @param array<string, string> $in
   * @param array<string, mixed> $spec
   */
  private static function render(
    string $kind,
    #[\SensitiveParameter] array $in,
    #[\SensitiveParameter] array $spec,
  ): self {
    $v = self::VARIANTS[$kind];
    $spec += [
      'badge' => Lang::get("mail_{$kind}_badge"),
      'eyebrow' => Lang::get("mail_{$kind}_eyebrow"),
      'heading' => Lang::get("mail_{$kind}_heading"),
      'footerNote' => Lang::get("mail_{$kind}_footer"),
      'metaHeading' =>
        $v['metaHeading'] !== null ? Lang::get($v['metaHeading']) : null,
      'msgHeading' => Lang::get($v['msgHeading']),
      'variant' => $v,
    ];
    return new self(
      subject: $spec['subject'],
      html: self::renderHtml($in, $spec),
      text: self::renderText($in, $spec),
    );
  }

  /**
   * @param array<string, string> $in
   * @param array<string, mixed> $spec
   */
  private static function renderHtml(
    #[\SensitiveParameter] array $in,
    #[\SensitiveParameter] array $spec,
  ): string {
    $v = $spec['variant'];
    $lang = self::esc($in['lang']);
    $siteUrl = self::esc($in['siteUrl']);
    $brand = self::esc(self::BRAND);
    $font = self::FONT;
    $t = self::TBL;
    $tw = "{$t} width=\"100%\"";
    $check = $v['badgeCheck']
      ? '<span aria-hidden="true">&#10003;</span> '
      : '';
    $pre = self::esc($spec['preheader']) . str_repeat('&#847;&zwnj;&nbsp;', 28);
    $sections =
      self::renderIntroRow($spec['intro']) .
      self::renderMetaRow($spec['metaHeading'], $spec['rows']) .
      self::renderMessageRow($spec['msgHeading'], $in['message']) .
      self::renderTailRow($spec['reply'], $spec['signOff']);

    $note = self::esc($spec['footerNote']);
    $fBase = 'font-size:12px;line-height:1.5;color:#555960;';
    if ($v['footerLink']) {
      $host = self::esc(self::HOST);
      $fLink =
        "<a class=\"em-footer-link\" href=\"{$siteUrl}\" " .
        'style="display:inline-block;padding:13px 0;color:#555960;' .
        'font-weight:600;line-height:18px;text-decoration:underline;">' .
        "{$host}</a>";
      $footer =
        self::p($fLink, "margin:0;{$fBase}", 'em-muted') .
        self::p($note, "margin:0;{$fBase}", 'em-muted');
    } else {
      $footer = self::p("{$brand} · {$note}", "margin:0;{$fBase}", 'em-muted');
    }

    $subj = self::esc($spec['subject']);
    $badge = self::esc($spec['badge']);
    $eye = self::esc($spec['eyebrow']);
    $head = self::esc($spec['heading']);
    $styles = self::css();
    $msoO =
      "<!--[if mso]><table {$t} width=\"600\" align=\"center\">" .
      '<tr><td><![endif]-->';
    $msoC = '<!--[if mso]></td></tr></table><![endif]-->';
    $sBody =
      'margin:0;padding:0;background:#F3F4F6;color:#111111;' .
      "font-family:{$font};-webkit-text-size-adjust:100%;" .
      '-ms-text-size-adjust:100%;';
    $sCard =
      'width:100%;max-width:600px;margin:0 auto;background:#FFFFFF;' .
      'border:1px solid #E2E5EA;border-top:4px solid #0050FF;' .
      'border-radius:8px;border-collapse:separate;border-spacing:0;' .
      'table-layout:fixed;box-shadow:0 4px 16px rgba(0,0,0,0.06);';
    $sBrand =
      "display:inline-block;padding:10px 0;font-family:{$font};color:#111111;" .
      'font-size:16px;font-weight:700;line-height:24px;text-decoration:none;' .
      'white-space:nowrap;';
    $sBadge =
      'display:inline-block;padding:4px 10px;border-radius:999px;' .
      "font-family:{$font};font-size:11px;font-weight:700;" .
      'letter-spacing:0.04em;text-transform:uppercase;line-height:1.2;' .
      'white-space:nowrap;' .
      $v['badgeStyle'];
    $sMark =
      'background:#0050FF;font-size:1px;line-height:1px;' .
      'mso-line-height-rule:exactly;';
    $sTitle =
      "margin:4px 0 0;font-family:{$font};font-size:22px;font-weight:700;" .
      'line-height:1.3;color:#111111;' .
      self::WRAP;
    $sPre =
      'display:none;max-height:0;max-width:0;opacity:0;overflow:hidden;' .
      'font-size:1px;line-height:1px;mso-hide:all;';
    $sEye =
      "font-family:{$font};font-size:11px;font-weight:700;" .
      'letter-spacing:0.08em;text-transform:uppercase;line-height:1.3;' .
      'color:#0039B8;';

    return <<<HTML
    <!DOCTYPE html>
    <html lang="{$lang}" dir="ltr" xmlns="http://www.w3.org/1999/xhtml">
    <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width,initial-scale=1.0">
    <meta http-equiv="X-UA-Compatible" content="IE=edge">
    <meta name="x-apple-disable-message-reformatting">
    <meta name="format-detection"
      content="telephone=no,date=no,address=no,email=no,url=no">
    <meta name="color-scheme" content="light dark">
    <meta name="supported-color-schemes" content="light dark">
    <title>{$subj}</title>
    <style>
    {$styles}
    </style>
    </head>
    <body class="em-bg" style="{$sBody}">
    <div role="article" aria-roledescription="email" lang="{$lang}" dir="ltr">
    <div aria-hidden="true" style="{$sPre}">{$pre}</div>
    <table {$tw} class="em-bg"
      style="width:100%;background:#F3F4F6;border-collapse:collapse;">
    <tr><td class="em-outer" align="center" style="padding:28px 16px;">
    {$msoO}
    <table {$tw} class="em-card" style="{$sCard}">
    <tr><td class="em-header em-divider"
      style="padding:10px 28px;border-bottom:1px solid #ECEEF2;">
    <table {$tw} style="width:100%;border-collapse:collapse;"><tr>
    <td class="em-hdr-brand" valign="middle">
    <table {$t} style="border-collapse:collapse;"><tr>
    <td valign="middle" style="padding-right:10px;">
    <table {$t} width="14" height="14" style="border-collapse:collapse;">
    <tr><td width="14" height="14" bgcolor="#0050FF" aria-hidden="true"
      style="width:14px;height:14px;{$sMark}">&nbsp;</td></tr>
    </table>
    </td>
    <td valign="middle"><a class="em-brand" href="{$siteUrl}"
      style="{$sBrand}">{$brand}</a></td>
    </tr></table>
    </td>
    <td class="em-hdr-badge" align="right" valign="middle"
      style="padding-left:12px;">
    <span class="{$v['badgeClass']}" style="{$sBadge}">{$check}{$badge}</span>
    </td>
    </tr></table>
    </td></tr>
    <tr><td class="em-body" style="padding:24px 28px 26px;font-family:{$font};">
    <table {$tw}
      style="width:100%;border-collapse:collapse;table-layout:fixed;">
    <tr><td>
    <table {$tw} style="width:100%;border-collapse:collapse;"><tr>
    <td width="4" bgcolor="#0050FF" aria-hidden="true"
      style="width:4px;{$sMark}">&nbsp;</td>
    <td style="padding-left:14px;font-family:{$font};">
    <div class="em-eyebrow" style="{$sEye}">{$eye}</div>
    <h1 class="em-title" style="{$sTitle}">{$head}</h1>
    </td>
    </tr></table>
    </td></tr>
    {$sections}
    </table>
    </td></tr>
    </table>
    <table {$tw} style="width:100%;max-width:600px;margin:0 auto;">
    <tr><td align="center" style="padding:12px 12px 4px;font-family:{$font};">
    {$footer}
    </td></tr></table>
    {$msoC}
    </td></tr>
    </table>
    </div>
    </body>
    </html>
    HTML;
  }

  private static function css(): string {
    return <<<'CSS'
    :root{color-scheme:light dark;supported-color-schemes:light dark;}
    html,body{margin:0;padding:0;width:100%;min-height:100%;background:#F3F4F6;}
    a[x-apple-data-detectors]{color:inherit !important;
      text-decoration:none !important;font:inherit !important;}
    @media only screen and (max-width: 600px){
      .em-outer{padding:16px 12px !important;}
      .em-header{padding:8px 18px !important;}
      .em-body{padding:18px 18px 22px !important;}
      .em-panel-td,.em-msg-td{padding:14px 16px !important;}
      .em-title{font-size:20px !important;}
      .em-brand{font-size:15px !important;}
      .em-meta-tbl,.em-meta-tbl tbody,.em-meta-tbl tr{
        display:block !important;width:100% !important;}
      .em-meta-label,.em-meta-value{display:block !important;
        width:100% !important;box-sizing:border-box !important;}
      .em-meta-label{padding:10px 0 2px !important;border-bottom:0 !important;}
      .em-meta-value{padding:0 0 10px !important;}
      .em-meta-link-cell{padding:0 !important;}
      .em-tap-link{display:inline-block !important;padding:12px 0 !important;}
      .em-meta-first{padding-top:0 !important;}
      .em-meta-last{padding-bottom:0 !important;}
      .em-btn-tbl{width:100% !important;}
      .em-btn{display:block !important;text-align:center !important;}
    }
    @media only screen and (max-width: 360px){
      .em-hdr-brand,.em-hdr-badge{display:block !important;
        width:100% !important;text-align:left !important;
        padding-left:0 !important;}
      .em-hdr-badge{padding-bottom:8px !important;}
    }
    @media (prefers-color-scheme: dark){
      html,body,.em-bg{background:#181818 !important;color:#F5F5F5 !important;}
      .em-card{background:#232323 !important;border-color:#3A3A3A !important;
        border-top-color:#0050FF !important;
        box-shadow:0 4px 16px rgba(0,0,0,0.28) !important;}
      .em-divider{border-color:#353535 !important;}
      .em-panel{background:#2C2C2C !important;border-color:#3E3E3E !important;}
      .em-row-line{border-color:#3B3B3B !important;}
      .em-msg-box{background:#1D1D1D !important;
        border-color:#3A3A3A !important;}
      .em-text,.em-brand,.em-title{color:#F5F5F5 !important;}
      .em-muted,.em-footer-link{color:#B5B9C0 !important;}
      .em-eyebrow,.em-link{color:#94B5FF !important;}
      .em-badge-info{background:#1C2A48 !important;color:#94B5FF !important;
        border-color:#2E4575 !important;}
      .em-badge-ok{background:#173326 !important;color:#8CE0B3 !important;
        border-color:#26543E !important;}
      .em-btn-cell,.em-btn{background:#0050FF !important;
        color:#FFFFFF !important;}
    }
    CSS;
  }

  private static function box(
    string $cls,
    string $bg,
    string $pad,
    #[\SensitiveParameter] string $inner,
  ): string {
    $tw = self::TBL . ' width="100%"';
    return "<table {$tw} style=\"width:100%;border-collapse:separate;" .
      "border-spacing:0;table-layout:fixed;\"><tr><td class=\"{$cls}\" " .
      "style=\"background:{$bg};border:1px solid #E5E7EB;border-radius:6px;" .
      "padding:{$pad};\">{$inner}</td></tr></table>";
  }

  private static function sectionHeading(string $title): string {
    $font = self::FONT;
    $esc = self::esc($title);
    return '<h2 class="em-muted" style="margin:0 0 8px;' .
      "font-family:{$font};font-size:11px;font-weight:700;" .
      'letter-spacing:0.08em;text-transform:uppercase;line-height:1.3;' .
      "color:#555960;\">{$esc}</h2>";
  }

  private static function p(
    #[\SensitiveParameter] string $innerHtml,
    string $style,
    string $cls = 'em-text',
  ): string {
    $font = self::FONT;
    $wrap = self::WRAP;
    return "<p class=\"{$cls}\" style=\"font-family:{$font};{$style}" .
      "{$wrap}\">{$innerHtml}</p>";
  }

  /** @param list<string> $paragraphs */
  private static function renderIntroRow(
    #[\SensitiveParameter] array $paragraphs,
  ): string {
    if ($paragraphs === []) {
      return '';
    }
    $out = '';
    $last = count($paragraphs) - 1;
    foreach ($paragraphs as $i => $line) {
      $m = $i === $last ? '0' : '0 0 10px';
      $out .= self::p(
        self::esc($line),
        "margin:{$m};font-size:15px;line-height:1.6;color:#1A1A1A;",
      );
    }
    $font = self::FONT;
    return "<tr><td style=\"padding-top:18px;font-family:{$font};\">{$out}" .
      '</td></tr>';
  }

  /** @param list<array{0: string, 1: string, 2: string, 3: ?string}> $rows */
  private static function renderMetaRow(
    ?string $heading,
    #[\SensitiveParameter] array $rows,
  ): string {
    $font = self::FONT;
    $wrap = self::WRAP;
    $tw = self::TBL . ' width="100%"';
    $rowsHtml = '';
    $last = count($rows) - 1;

    foreach ($rows as $i => [$key, $value, $kind, $href]) {
      $pad =
        ($i === 0 ? '0' : '10px') . ' 12px ' . ($i === $last ? '0' : '10px');
      $vPad = ($i === 0 ? '0' : '10px') . ' 0 ' . ($i === $last ? '0' : '10px');
      $lineCls = $i === $last ? '' : ' em-row-line';
      $border = $i === $last ? '' : 'border-bottom:1px solid #EAECEF;';
      $firstCls = $i === 0 ? ' em-meta-first' : '';
      $lastCls = $i === $last ? ' em-meta-last' : '';
      $valEsc = self::esc($value);
      $linkCls = '';

      if ($href !== null) {
        $hrefEsc = self::esc($href);
        $valHtml =
          "<a class=\"em-link em-tap-link\" href=\"{$hrefEsc}\" " .
          "style=\"font-family:{$font};color:#0039B8;" .
          "text-decoration:underline;{$wrap}\">{$valEsc}</a>";
        $linkCls = ' em-meta-link-cell';
      } elseif ($kind === 'muted') {
        $valHtml =
          '<span class="em-muted" style="color:#555960;">' . "{$valEsc}</span>";
      } else {
        $w = $kind === 'strong' ? '600' : '400';
        $valHtml =
          "<span class=\"em-text\" style=\"color:#111111;font-weight:{$w};\">" .
          "{$valEsc}</span>";
      }

      $lblEsc = self::esc(Lang::get($key));
      $rowsHtml .=
        "<tr><td class=\"em-meta-label em-muted{$firstCls}{$lineCls}\" " .
        "width=\"104\" valign=\"top\" style=\"width:104px;padding:{$pad} 0;" .
        "{$border}font-family:{$font};font-size:12px;font-weight:600;" .
        "line-height:21px;color:#555960;white-space:nowrap;\">{$lblEsc}</td>" .
        "<td class=\"em-meta-value{$linkCls}{$lastCls}{$lineCls}\" " .
        "valign=\"top\" style=\"padding:{$vPad};{$border}font-family:{$font};" .
        "font-size:14px;line-height:21px;color:#111111;{$wrap}\">{$valHtml}" .
        '</td></tr>';
    }

    $titleHtml = $heading !== null ? self::sectionHeading($heading) : '';
    $inner =
      "<table {$tw} class=\"em-meta-tbl\" style=\"width:100%;" .
      "border-collapse:collapse;table-layout:fixed;\">{$rowsHtml}</table>";
    $panel = self::box('em-panel em-panel-td', '#F7F8FA', '16px 20px', $inner);
    return "<tr><td style=\"padding-top:20px;\">{$titleHtml}{$panel}</td></tr>";
  }

  private static function renderMessageRow(
    string $heading,
    #[\SensitiveParameter] string $message,
  ): string {
    $paragraphs = preg_split('/\n{2,}/', $message) ?: [$message];
    $last = count($paragraphs) - 1;
    $bodyHtml = '';

    foreach ($paragraphs as $i => $para) {
      $m = $i === $last ? '0' : '0 0 12px';
      $lines = implode('<br>', array_map(self::esc(...), explode("\n", $para)));
      $bodyHtml .= self::p(
        $lines,
        "margin:{$m};font-size:15px;line-height:1.65;color:#1A1A1A;",
      );
    }

    $titleHtml = self::sectionHeading($heading);
    $box = self::box('em-msg-box em-msg-td', '#FAFBFC', '18px 20px', $bodyHtml);
    return "<tr><td style=\"padding-top:20px;\">{$titleHtml}{$box}</td></tr>";
  }

  /**
   * @param ?array<string, string> $reply
   * @param ?array<string, string> $signOff
   */
  private static function renderTailRow(
    #[\SensitiveParameter] ?array $reply,
    ?array $signOff,
  ): string {
    $font = self::FONT;
    $wrap = self::WRAP;
    $t = self::TBL;

    if ($reply !== null) {
      $href = self::esc($reply['href']);
      $label = self::esc($reply['label']);
      $hint = self::p(
        self::esc($reply['hint']),
        'margin:12px 0 0;font-size:12.5px;line-height:1.5;color:#555960;',
        'em-muted',
      );
      return "<tr><td style=\"padding-top:22px;font-family:{$font};\">" .
        "<table {$t} class=\"em-btn-tbl\" style=\"border-collapse:separate;" .
        'border-spacing:0;"><tr><td align="center" bgcolor="#0050FF" ' .
        'class="em-btn-cell" style="background:#0050FF;border-radius:6px;' .
        "mso-padding-alt:14px 22px;\"><a class=\"em-btn\" href=\"{$href}\" " .
        "style=\"display:block;padding:14px 22px;font-family:{$font};" .
        'font-size:14px;font-weight:600;line-height:18px;color:#FFFFFF;' .
        "text-decoration:none;border-radius:6px;{$wrap}\">{$label}</a>" .
        "</td></tr></table>{$hint}</td></tr>";
    }

    $closing = self::p(
      self::esc($signOff['closing']),
      'margin:0 0 4px;font-size:14px;line-height:1.5;color:#555960;',
      'em-muted',
    );
    $brand = self::esc(self::BRAND);
    $role = self::esc($signOff['role']);
    $ctaUrl = self::esc($signOff['ctaUrl']);
    $ctaLabel = self::esc($signOff['ctaLabel']);
    return "<tr><td style=\"padding-top:22px;\"><table {$t} width=\"100%\" " .
      'style="width:100%;border-collapse:collapse;"><tr>' .
      '<td class="em-divider" style="padding-top:18px;' .
      "border-top:1px solid #ECEEF2;font-family:{$font};\">{$closing}" .
      '<p style="margin:0;font-size:15px;line-height:1.5;">' .
      "<strong class=\"em-text\" style=\"color:#111111;\">{$brand}</strong>" .
      '<span class="em-muted" style="color:#555960;font-size:13.5px;">' .
      " · {$role}</span></p>" .
      '<p style="margin:4px 0 0;font-size:13.5px;">' .
      "<a class=\"em-link\" href=\"{$ctaUrl}\" style=\"display:inline-block;" .
      "padding:11px 0;font-family:{$font};color:#0039B8;font-weight:600;" .
      'line-height:22px;text-decoration:none;"><span style="' .
      "text-decoration:underline;text-underline-offset:2px;\">{$ctaLabel}" .
      '</span> <span aria-hidden="true">&rarr;</span></a></p>' .
      '</td></tr></table></td></tr>';
  }

  /**
   * @param array<string, string> $in
   * @param array<string, mixed> $spec
   */
  private static function renderText(
    #[\SensitiveParameter] array $in,
    #[\SensitiveParameter] array $spec,
  ): string {
    $rule = str_repeat('-', 48);
    $colon = Lang::get('mail_colon');
    $lines = [self::BRAND . ' — ' . $spec['heading'], str_repeat('=', 48), ''];

    foreach ($spec['intro'] as $paragraph) {
      $lines[] = $paragraph;
      $lines[] = '';
    }
    if ($spec['metaHeading'] !== null) {
      $lines[] = mb_strtoupper($spec['metaHeading'], 'UTF-8');
      $lines[] = $rule;
    }
    foreach ($spec['rows'] as [$key, $value]) {
      $lines[] = Lang::get($key) . $colon . $value;
    }

    $lines[] = '';
    $lines[] = mb_strtoupper($spec['msgHeading'], 'UTF-8');
    $lines[] = $rule;
    $lines[] = $in['message'];
    $lines[] = '';
    $lines[] = $rule;

    if ($spec['reply'] !== null) {
      $lines[] = $spec['reply']['hint'];
      $lines[] = $spec['footerNote'];
      $lines[] = $in['siteUrl'];
    } else {
      $lines[] = $spec['signOff']['closing'];
      $lines[] = self::BRAND . ' — ' . $spec['signOff']['role'];
      $lines[] = $spec['signOff']['ctaUrl'];
      $lines[] = '';
      $lines[] = $spec['footerNote'];
    }

    return implode("\n", $lines);
  }

  private static function singleLine(
    #[\SensitiveParameter] string $value,
  ): string {
    return trim(
      (string) preg_replace('/[\x00-\x1F\x7F\x{2028}\x{2029}]+/u', ' ', $value),
    );
  }

  private static function normalizeBody(
    #[\SensitiveParameter] string $value,
  ): string {
    $normalized = str_replace(["\r\n", "\r"], "\n", $value);
    return trim((string) preg_replace('/\n{3,}/', "\n\n", $normalized));
  }

  private static function truncate(
    #[\SensitiveParameter] string $value,
    int $maxChars,
  ): string {
    $collapsed = trim((string) preg_replace('/\s+/u', ' ', $value));
    if (mb_strlen($collapsed, 'UTF-8') <= $maxChars) {
      return $collapsed;
    }
    return rtrim(mb_substr($collapsed, 0, $maxChars - 1, 'UTF-8')) . '…';
  }

  private static function mailtoUrl(
    #[\SensitiveParameter] string $email,
    #[\SensitiveParameter] ?string $subject = null,
  ): string {
    $clean = self::singleLine($email);
    $at = strrpos($clean, '@');
    $encoded =
      $at === false
        ? rawurlencode($clean)
        : rawurlencode(substr($clean, 0, $at)) .
          '@' .
          rawurlencode(substr($clean, $at + 1));
    $url = 'mailto:' . $encoded;
    if ($subject !== null && $subject !== '') {
      $url .= '?subject=' . rawurlencode(self::singleLine($subject));
    }
    return $url;
  }

  private static function telUrl(#[\SensitiveParameter] string $tel): ?string {
    $dialable = (string) preg_replace('/(?!^\+)[^0-9]/', '', trim($tel));
    return preg_match('/\d/', $dialable) === 1 ? 'tel:' . $dialable : null;
  }

  private static function esc(#[\SensitiveParameter] string $value): string {
    return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
  }
}
