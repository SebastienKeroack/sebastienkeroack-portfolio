import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const scriptUrl = pathToFileURL(
  resolve(
    import.meta.dir,
    '../../public_html/assets/scripts/footer/theme-toggle.ts',
  ),
).href;
let runCount = 0;

interface MockButton extends EventTarget {
  title: string;
  attributes: Map<string, string>;
  setAttribute: (name: string, value: string) => void;
}

interface MockMediaQueryList extends EventTarget {
  matches: boolean;
}

interface ThemeDataset {
  theme: string | undefined;
  themePreference?: string | undefined;
}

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

function createThemeHarness({
  lang = 'en',
  initialTheme = 'light',
  initialPreference,
  prefersDark = false,
  hasButton = true,
}: {
  lang?: string;
  initialTheme?: string | undefined;
  initialPreference?: string | undefined;
  prefersDark?: boolean;
  hasButton?: boolean;
} = {}) {
  let currentTheme: string | undefined = initialTheme;
  let themeWrites = 0;
  const dataset: ThemeDataset = {
    get theme(): string | undefined {
      return currentTheme;
    },
    set theme(next: string | undefined) {
      themeWrites++;
      currentTheme = next;
    },
  };
  if (initialPreference !== undefined) {
    dataset.themePreference = initialPreference;
  }

  const attributes = new Map<string, string>();
  const button: MockButton = Object.assign(new EventTarget(), {
    title: '',
    attributes,
    setAttribute(name: string, value: string) {
      attributes.set(name, value);
    },
  });

  const scheme: MockMediaQueryList = Object.assign(new EventTarget(), {
    matches: prefersDark,
  });
  let matchMediaCalls = 0;
  const store = new Map<string, string>();
  if (initialPreference !== undefined) {
    store.set('theme', initialPreference);
  }
  const win = new EventTarget();

  const globals = {
    document: {
      documentElement: { lang, dataset },
      getElementById: (id: string) =>
        id === 'sun-and-moon' && hasButton ? button : null,
    },
    matchMedia: (query: string) => {
      expect(query).toBe('(prefers-color-scheme: dark)');
      matchMediaCalls++;
      return scheme;
    },
    window: win,
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
  };

  return {
    button,
    dataset,
    getMatchMediaCalls: () => matchMediaCalls,
    getThemeWrites: () => themeWrites,
    globals,
    scheme,
    store,
    window: win,
  };
}

describe('footer/theme-toggle.ts', () => {
  test('caches matchMedia, skips redundant dataset.theme writes, and toggles English labels', async () => {
    const harness = createThemeHarness({
      lang: 'en',
      initialTheme: 'dark',
      prefersDark: true,
    });

    await withGlobals(harness.globals, async () => {
      await import(`${scriptUrl}?run=${++runCount}`);

      expect(harness.getMatchMediaCalls()).toBe(1);
      expect(harness.getThemeWrites()).toBe(0);
      expect(harness.button.title).toBe('Dark');
      expect(harness.button.attributes.get('aria-label')).toBe('Dark');

      harness.button.dispatchEvent(new Event('click'));
      expect(harness.dataset.theme).toBe('light');
      expect(harness.dataset.themePreference).toBe('light');
      expect(harness.getThemeWrites()).toBe(1);
      expect(harness.button.title).toBe('Light');
      expect(harness.button.attributes.get('aria-label')).toBe('Light');
      expect(harness.store.get('theme')).toBe('light');

      // System color-scheme change while user preference is set skips redundant writes.
      harness.scheme.matches = false;
      harness.scheme.dispatchEvent(
        Object.assign(new Event('change'), { matches: false }),
      );
      expect(harness.dataset.theme).toBe('light');
      expect(harness.getThemeWrites()).toBe(1);
      expect(harness.getMatchMediaCalls()).toBe(1);

      harness.button.dispatchEvent(new Event('click'));
      expect(harness.dataset.theme).toBe('dark');
      expect(harness.dataset.themePreference).toBe('dark');
      expect(harness.getThemeWrites()).toBe(2);
      expect(harness.store.get('theme')).toBe('dark');
    });
  });

  test('renders French labels and follows prefers-color-scheme changes when no preference is stored', async () => {
    const harness = createThemeHarness({
      lang: 'fr',
      initialTheme: 'light',
      prefersDark: false,
    });

    await withGlobals(harness.globals, async () => {
      await import(`${scriptUrl}?run=${++runCount}`);

      expect(harness.button.title).toBe('Clair');
      expect(harness.button.attributes.get('aria-label')).toBe('Clair');
      expect(harness.getThemeWrites()).toBe(0);

      harness.scheme.matches = true;
      harness.scheme.dispatchEvent(
        Object.assign(new Event('change'), { matches: true }),
      );
      expect(harness.dataset.theme).toBe('dark');
      expect(harness.getThemeWrites()).toBe(1);
      expect(harness.button.title).toBe('Foncé');
      expect(harness.button.attributes.get('aria-label')).toBe('Foncé');

      harness.scheme.matches = false;
      harness.scheme.dispatchEvent(
        Object.assign(new Event('change'), { matches: false }),
      );
      expect(harness.dataset.theme).toBe('light');
      expect(harness.getThemeWrites()).toBe(2);
      expect(harness.button.title).toBe('Clair');
    });
  });

  test('syncs cross-tab storage changes for theme and full storage clear while ignoring other keys', async () => {
    const harness = createThemeHarness({
      lang: 'en',
      initialTheme: 'light',
      prefersDark: false,
    });

    await withGlobals(harness.globals, async () => {
      await import(`${scriptUrl}?run=${++runCount}`);
      expect(harness.getThemeWrites()).toBe(0);

      // Unrelated storage key does nothing.
      harness.store.set('unrelated', 'dark');
      harness.window.dispatchEvent(
        Object.assign(new Event('storage'), {
          key: 'unrelated',
          newValue: 'dark',
        }),
      );
      expect(harness.dataset.theme).toBe('light');
      expect(harness.getThemeWrites()).toBe(0);

      // Cross-tab update to 'dark'.
      harness.store.set('theme', 'dark');
      harness.window.dispatchEvent(
        Object.assign(new Event('storage'), {
          key: 'theme',
          newValue: 'dark',
        }),
      );
      expect(harness.dataset.theme).toBe('dark');
      expect(harness.dataset.themePreference).toBe('dark');
      expect(harness.button.title).toBe('Dark');
      expect(harness.getThemeWrites()).toBe(1);

      // Duplicate storage notification skips redundant dataset write.
      harness.window.dispatchEvent(
        Object.assign(new Event('storage'), {
          key: 'theme',
          newValue: 'dark',
        }),
      );
      expect(harness.getThemeWrites()).toBe(1);

      // Clearing storage across tabs reverts to cached system preference.
      harness.store.clear();
      harness.window.dispatchEvent(
        Object.assign(new Event('storage'), {
          key: null,
          newValue: null,
        }),
      );
      expect(harness.dataset.theme).toBe('light');
      expect(harness.button.title).toBe('Light');
      expect(harness.getThemeWrites()).toBe(2);
    });
  });

  test('does nothing when #sun-and-moon is absent', async () => {
    const harness = createThemeHarness({ hasButton: false });

    await withGlobals(harness.globals, async () => {
      await expect(
        import(`${scriptUrl}?run=${++runCount}`),
      ).resolves.toBeDefined();
      expect(harness.getThemeWrites()).toBe(0);
    });
  });
});
