<?php

// Native gap: FastCGI delegates form validation and feedback to PHP.

use SKPortfolio\App;
use SKPortfolio\Forms\Contact;

require_once dirname(__DIR__) . '/core/php/vendor/autoload.php';

$path = (string) parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
new App(explode('/', $path, 3)[1] ?? 'en')->setLanguage();
if (Contact::isSameOriginRequest($_SERVER)) {
  $form = new Contact();
  $form->submit();
  $html = $form->toHTML();
} else {
  http_response_code(403);
  $html = "<div data-value='false'></div>";
}
?>
<!DOCTYPE html>
<link rel="stylesheet" href="/assets/styles/main.css">
<link rel="stylesheet" href="/assets/styles/components/contact-form-submit.css">
<main><?= $html ?></main>
