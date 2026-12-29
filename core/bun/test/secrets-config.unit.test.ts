import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface ComposeConfig {
  services: {
    backend: {
      build: { target: string };
      env_file?: Array<{ path: string; required: boolean }>;
      environment: Record<string, string>;
    };
    frontend: {
      build: {
        target: string;
        args: Record<string, string>;
      };
      env_file?: unknown;
      environment?: unknown;
    };
  };
}

const root = resolve(import.meta.dir, '../../..');
const read = (path: string): string => readFileSync(join(root, path), 'utf8');

function parseExportSchema(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^export ([A-Z][A-Z0-9_]*)='([^']*)'$/);
    expect(
      match,
      `expected export KEY='value' line, got: ${line}`,
    ).not.toBeNull();
    if (!match?.[1] || match[2] === undefined) {
      throw new Error(`Invalid export line: ${line}`);
    }
    entries.set(match[1], match[2]);
  }
  return entries;
}

// The Docker build omits source-control metadata and local Compose/env schemas.
describe.skipIf(!existsSync(join(root, '.git')))(
  'public config and secret schema contracts',
  () => {
    test('.env.example declares only public config with no secret keys', () => {
      const text = read('.env.example');
      const entries = parseExportSchema(text);

      expect(Object.fromEntries(entries)).toEqual({
        RECAPTCHA_PROJECT_ID: '',
        RECAPTCHA_SITE_KEY: '',
        RECAPTCHA_ALLOWED_HOSTNAMES: 'localhost',
        SMTP_HOST: 'smtp.forwardemail.net',
        SMTP_NAME: 'Sébastien Kéroack',
        SMTP_USERNAME: 'donotreply@sebastienkeroack.com',
        SMTP_CONTACT_RECIPIENT: 'contact@sebastienkeroack.com',
      });
      expect(text).not.toContain('RECAPTCHA_SECRET_KEY');
      expect(text).not.toContain('RECAPTCHA_API_KEY');
      expect(text).not.toContain('SMTP_PASSWORD');
    });

    test('.secret.example declares empty secret placeholders matching estate conventions', () => {
      expect(existsSync(join(root, '.secret.example'))).toBe(true);
      const envKeys = new Set(parseExportSchema(read('.env.example')).keys());
      const secretText = read('.secret.example');
      const secrets = parseExportSchema(secretText);

      expect(Object.fromEntries(secrets)).toEqual({
        RECAPTCHA_API_KEY: '',
        SMTP_PASSWORD: '',
      });
      expect(secretText).not.toContain('RECAPTCHA_SECRET_KEY');
      for (const key of secrets.keys()) expect(envKeys.has(key)).toBe(false);
    });

    test('ci/docker-compose.yaml wires ../.secret only to backend and never frontend', () => {
      const compose = Bun.YAML.parse(
        read('ci/docker-compose.yaml'),
      ) as ComposeConfig;
      const { backend, frontend } = compose.services;

      expect(backend.build.target).toBe('runtime-backend');
      expect(frontend.build.target).toBe('runtime-frontend');
      expect(backend.env_file).toEqual([
        { path: '../.secret', required: false },
      ]);
      expect(Object.keys(backend.environment).sort()).toEqual([
        'RECAPTCHA_ALLOWED_HOSTNAMES',
        'RECAPTCHA_API_KEY_FILE',
        'RECAPTCHA_PROJECT_ID',
        'RECAPTCHA_SITE_KEY',
        'SMTP_CONTACT_RECIPIENT',
        'SMTP_HOST',
        'SMTP_NAME',
        'SMTP_PASSWORD_FILE',
        'SMTP_USERNAME',
      ]);
      expect(backend.environment).not.toHaveProperty('RECAPTCHA_API_KEY');
      expect(backend.environment).not.toHaveProperty('RECAPTCHA_SECRET_KEY');
      expect(backend.environment).not.toHaveProperty(
        'RECAPTCHA_SECRET_KEY_FILE',
      );
      expect(backend.environment).not.toHaveProperty('SMTP_PASSWORD');

      expect(frontend.env_file).toBeUndefined();
      expect(frontend.environment).toBeUndefined();
      expect(Object.keys(frontend.build.args).sort()).toEqual([
        'RECAPTCHA_SITE_KEY',
      ]);
      expect(frontend.build.args).not.toHaveProperty('RECAPTCHA_API_KEY');
      expect(frontend.build.args).not.toHaveProperty('RECAPTCHA_SECRET_KEY');
      expect(frontend.build.args).not.toHaveProperty('SMTP_PASSWORD');
    });

    test('ignore and worktree files keep .secret excluded', () => {
      const gitignoreLines = read('.gitignore')
        .split(/\r?\n/)
        .map((line) => line.trim());
      expect(gitignoreLines).toContain('.secret');
      expect(gitignoreLines).toContain('.env');

      const worktreeLines = read('.worktreeinclude')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'));
      expect(worktreeLines).not.toContain('.secret');

      const dockerignoreLines = read('ci/Dockerfile.dockerignore')
        .split(/\r?\n/)
        .map((line) => line.trim());
      expect(dockerignoreLines).not.toContain('!.secret');
      expect(dockerignoreLines).not.toContain('!.env');

      const prettierignoreLines = read('core/bun/.prettierignore')
        .split(/\r?\n/)
        .map((line) => line.trim());
      expect(prettierignoreLines).toContain('.secret');
      expect(prettierignoreLines).toContain('.secret.example');
    });
  },
);
