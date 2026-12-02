// Native gap: Bun's HTML bundler does not expand SSI or preserve classic script placement.
import { bundle } from './internal/bundle.mjs';

const version = await bundle(globalThis.path.srcDir, globalThis.path.outDir, {
  profile: process.argv[2],
  recaptchaSiteKey: Bun.env.RECAPTCHA_SITE_KEY || undefined,
});
console.log(`Built portfolio ${version}`);
