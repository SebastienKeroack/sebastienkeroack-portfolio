<?php

declare(strict_types=1);

namespace SKPortfolio\Test;

use SKPortfolio\Secret;

describe('Secret::read', function () {
  beforeEach(function () {
    $this->environment = $_ENV;
    $this->tmpDir =
      sys_get_temp_dir() . '/sk-secret-test-' . bin2hex(random_bytes(8));
    mkdir($this->tmpDir, 0o700, true);
    $this->unreadable = [];
  });

  afterEach(function () {
    $_ENV = $this->environment;
    foreach ($this->unreadable as $path) {
      if (file_exists($path)) {
        chmod($path, 0o600);
      }
    }
    if (is_dir($this->tmpDir)) {
      $items = new \RecursiveIteratorIterator(
        new \RecursiveDirectoryIterator(
          $this->tmpDir,
          \FilesystemIterator::SKIP_DOTS,
        ),
        \RecursiveIteratorIterator::CHILD_FIRST,
      );
      foreach ($items as $item) {
        $target = $item->getPathname();
        if ($item->isLink() || $item->isFile()) {
          unlink($target);
        } elseif ($item->isDir()) {
          rmdir($target);
        }
      }
      rmdir($this->tmpDir);
    }
  });

  it(
    'prefers *_FILE over the environment variable and strips only trailing line breaks',
    function (string $raw, string $expected) {
      $file = $this->tmpDir . '/secret';
      file_put_contents($file, $raw);
      $_ENV = [
        'TEST_SECRET' => 'env-fallback',
        'TEST_SECRET_FILE' => $file,
      ];

      expect(Secret::read('TEST_SECRET'))->toBe($expected);
    },
  )->with([
    'LF ending' => ["file-secret\n", 'file-secret'],
    'CRLF ending' => ["file-secret\r\n", 'file-secret'],
    'multiple trailing line breaks' => ["file-secret\r\n\n\r", 'file-secret'],
    'no trailing newline' => ['file-secret', 'file-secret'],
    'preserves leading, trailing, and internal whitespace' => [
      "  lead\tmid\nnext  \r\n",
      "  lead\tmid\nnext  ",
    ],
  ]);

  it(
    'reads a symlinked secret file (Kubernetes projected secret mount)',
    function () {
      $dataDir = $this->tmpDir . '/..data';
      mkdir($dataDir, 0o700, true);
      $target = $dataDir . '/secret';
      file_put_contents($target, "k8s-mounted-secret\n");
      $link = $this->tmpDir . '/secret';
      symlink($target, $link);

      $_ENV = [
        'TEST_SECRET' => 'env-fallback',
        'TEST_SECRET_FILE' => $link,
      ];

      expect(Secret::read('TEST_SECRET'))->toBe('k8s-mounted-secret');
    },
  );

  it(
    'fails closed without falling back to env when *_FILE is missing, a directory, a broken symlink, or empty',
    function (string $case) {
      $path = match ($case) {
        'missing' => $this->tmpDir . '/does-not-exist',
        'directory' => $this->tmpDir,
        'whitespace-path' => '   ',
        'broken-symlink' => (function (): string {
          $link = $this->tmpDir . '/broken';
          symlink($this->tmpDir . '/absent-target', $link);
          return $link;
        })(),
        'symlink-to-directory' => (function (): string {
          $sub = $this->tmpDir . '/subdir';
          mkdir($sub, 0o700, true);
          $link = $this->tmpDir . '/dir-link';
          symlink($sub, $link);
          return $link;
        })(),
        'empty-file' => (function (): string {
          $file = $this->tmpDir . '/empty';
          file_put_contents($file, '');
          return $file;
        })(),
        'newlines-only' => (function (): string {
          $file = $this->tmpDir . '/newlines';
          file_put_contents($file, "\r\n\n");
          return $file;
        })(),
      };

      $_ENV = [
        'TEST_SECRET' => 'env-fallback',
        'TEST_SECRET_FILE' => $path,
      ];

      expect(Secret::read('TEST_SECRET'))->toBe('');
    },
  )->with([
    'missing',
    'directory',
    'whitespace-path',
    'broken-symlink',
    'symlink-to-directory',
    'empty-file',
    'newlines-only',
  ]);

  it(
    'fails closed without falling back to env when *_FILE is unreadable',
    function () {
      $file = $this->tmpDir . '/unreadable';
      file_put_contents($file, "secret-value\n");
      chmod($file, 0o000);
      $this->unreadable[] = $file;

      if (is_readable($file)) {
        test()->markTestSkipped(
          'Current process ignores chmod 0000 permissions (e.g. root or Windows).',
        );
      }

      $_ENV = [
        'TEST_SECRET' => 'env-fallback',
        'TEST_SECRET_FILE' => $file,
      ];

      expect(Secret::read('TEST_SECRET'))->toBe('');
    },
  );

  it(
    'falls back to the environment variable when *_FILE is unset or empty',
    function (?string $fileEnv) {
      $_ENV = ['TEST_SECRET' => 'env-secret'];
      if ($fileEnv !== null) {
        $_ENV['TEST_SECRET_FILE'] = $fileEnv;
      }

      expect(Secret::read('TEST_SECRET'))->toBe('env-secret');
    },
  )->with([
    'unset' => [null],
    'empty string' => [''],
  ]);

  it('returns empty string when neither *_FILE nor env is set', function () {
    $_ENV = [];
    expect(Secret::read('TEST_SECRET'))->toBe('');
  });
});
