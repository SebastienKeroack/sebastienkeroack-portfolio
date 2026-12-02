// Native gap: Bun's HTML bundler does not expand SSI or preserve classic script placement.
import { bundle } from './internal/bundle.mjs';

await bundle(globalThis.path.srcDir, globalThis.path.outDir);
