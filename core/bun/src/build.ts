// # Native gap: Bun's HTML bundler does not expand SSI or preserve classic script placement.
import { join, resolve } from 'node:path';
import { bundle } from './internal/bundle.ts';

const root = resolve(import.meta.dir, '../../..');
const version = await bundle(
  join(root, 'core/public_html'),
  resolve(root, process.argv[2] || 'build'),
  { recaptchaSiteKey: Bun.env['RECAPTCHA_SITE_KEY'] ?? '' },
);
console.log(`Built portfolio ${version}`);
