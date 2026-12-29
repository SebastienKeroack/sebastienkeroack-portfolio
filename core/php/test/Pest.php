<?php

/*
|--------------------------------------------------------------------------
| Test Case
|--------------------------------------------------------------------------
|
| The closure you provide to your test functions is always bound to a specific PHPUnit test
| case class. By default, that class is "PHPUnit\Framework\TestCase". Of course, you may
| need to change it using the "pest()" function to bind a different classes or traits.
|

pest()->extend(Tests\TestCase::class)->in('Feature');
*/

/*
|--------------------------------------------------------------------------
| Expectations
|--------------------------------------------------------------------------
|
| When you're writing tests, you often need to check that values meet certain conditions. The
| "expect()" function gives you access to a set of "expectations" methods that you can use
| to assert different things. Of course, you may extend the Expectation API at any time.
|

expect()->extend('toBeOne', function () {
    return $this->toBe(1);
});
*/

/*
|--------------------------------------------------------------------------
| Functions
|--------------------------------------------------------------------------
|
| While Pest is very powerful out-of-the-box, you may have some testing code specific to your
| project that you don't want to repeat in every file. Here you can also expose helpers as
| global functions to help you to reduce the number of lines of code in your test files.
|
*/

/**
 * Runs a callable with PHP exception argument capture enabled and returns the
 * thrown Throwable, its application stack frames, and getTraceAsString() rendered
 * while zend.exception_string_param_max_len is expanded (so unredacted strings
 * would appear verbatim regardless of host php.ini).
 *
 * @return array{exception: \Throwable, trace: list<array<string, mixed>>, traceAsString: string}
 */
function captureExceptionTrace(#[\SensitiveParameter] callable $fn): array {
  $previousIgnore = ini_set('zend.exception_ignore_args', '0');
  $previousMaxLen = ini_set('zend.exception_string_param_max_len', '100');
  try {
    $fn();
  } catch (\Throwable $thrown) {
    $frames = [];
    foreach ($thrown->getTrace() as $frame) {
      if (($frame['function'] ?? null) === __FUNCTION__) {
        break;
      }
      $frames[] = $frame;
    }
    return [
      'exception' => $thrown,
      'trace' => $frames,
      'traceAsString' => $thrown->getTraceAsString(),
    ];
  } finally {
    if ($previousIgnore !== false) {
      ini_set('zend.exception_ignore_args', $previousIgnore);
    }
    if ($previousMaxLen !== false) {
      ini_set('zend.exception_string_param_max_len', $previousMaxLen);
    }
  }
  throw new \RuntimeException('Expected callable to throw a Throwable.');
}
