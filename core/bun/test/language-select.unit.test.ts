import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const scriptUrl = pathToFileURL(
  resolve(
    import.meta.dir,
    '../../public_html/assets/scripts/footer/language-select.ts',
  ),
).href;
let runCount = 0;

async function withGlobals(
  overrides: Record<string, unknown>,
  run: () => Promise<void>,
): Promise<void> {
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }
  try {
    await run();
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

describe('footer/language-select.ts', () => {
  test.each([
    ['en', '/en/projects/', 'fr', '/fr/projects/'],
    ['fr', '/fr/about', 'en', '/en/about'],
  ])(
    'syncs initial %s locale and navigates %s -> %s (%s) on change',
    async (lang, pathname, nextLang, expectedHref) => {
      const select = Object.assign(new EventTarget(), { value: '' });
      const location = { pathname, href: pathname };

      await withGlobals(
        {
          document: {
            documentElement: { lang },
            querySelector: (selector: string) =>
              selector === 'select[name="userlang"]' ? select : null,
          },
          location,
        },
        async () => {
          await import(`${scriptUrl}?run=${++runCount}`);
          expect(select.value).toBe(lang);

          select.value = nextLang;
          select.dispatchEvent(new Event('change'));
          expect(location.href).toBe(expectedHref);
        },
      );
    },
  );

  test('does nothing when select[name="userlang"] is absent', async () => {
    const location = { pathname: '/en/about', href: '/en/about' };

    await withGlobals(
      {
        document: {
          documentElement: { lang: 'en' },
          querySelector: () => null,
        },
        location,
      },
      async () => {
        await expect(
          import(`${scriptUrl}?run=${++runCount}`),
        ).resolves.toBeDefined();
        expect(location.href).toBe('/en/about');
      },
    );
  });
});
