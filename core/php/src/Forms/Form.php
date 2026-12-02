<?php

/**
 * Abstract class for handling form submissions, including input validation,
 * error management, and result conversion to HTML.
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

use SKPortfolio\Lang;

abstract class Form {
  /**
   * Abstract method to submit the form.
   */
  abstract public function submit(): void;

  /**
   * @var array Holds the form inputs.
   */
  protected $inputs = [];

  /**
   * @var array Holds the form errors.
   */
  protected $errors = [];

  /**
   * @var string|null Holds the result of the form submission.
   */
  protected $result = null;

  /** @param callable(string): ?string $parse */
  protected function add(
    string $key,
    string $error,
    callable $parse,
    ?string $default = null,
  ): void {
    $value = array_key_exists($key, $_POST) ? $_POST[$key] : $default;
    if (
      !is_string($value) ||
      !mb_check_encoding($value, 'UTF-8') ||
      ($value = $parse($value)) === null
    ) {
      $this->errors[] = Lang::get($error);
      return;
    }

    $this->inputs[$key] = $value;
  }

  /**
   * Checks if there are any errors in the form.
   *
   * @return bool True if there are errors, false otherwise.
   */
  public function anyError(): bool {
    return !empty($this->errors);
  }

  /**
   * Converts the form result or errors to HTML.
   *
   * @return string The HTML representation of the form result or errors.
   */
  public function toHTML(): string {
    if ($this->errors) {
      $errors = '<li>' . implode('</li><li>', $this->errors) . '</li>';
      return "<div data-value='false'><ul>$errors</ul></div>";
    }

    assert(isset($this->result));
    return "<div data-value='true'>{$this->result}</div>";
  }
}
