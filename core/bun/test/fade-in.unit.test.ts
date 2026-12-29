import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const scriptUrl = pathToFileURL(
  resolve(
    import.meta.dir,
    '../../public_html/assets/scripts/utilities/fade-in.ts',
  ),
).href;
let runCount = 0;

interface IntersectionEntry {
  isIntersecting: boolean;
}

interface MockGreeting {
  classList: {
    replace: (from: string, to: string) => boolean;
    remove: (...tokens: string[]) => void;
  };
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

function createGreeting(): { classes: Set<string>; element: MockGreeting } {
  const classes = new Set(['try-fade-in']);
  return {
    classes,
    element: {
      classList: {
        replace(from: string, to: string): boolean {
          if (!classes.has(from)) return false;
          classes.delete(from);
          classes.add(to);
          return true;
        },
        remove(...tokens: string[]): void {
          for (const token of tokens) classes.delete(token);
        },
      },
    },
  };
}

describe('utilities/fade-in.ts', () => {
  test('observes the greeting and transitions try-fade-in -> fade-in-item -> fade-in once', async () => {
    const { classes, element } = createGreeting();
    let callback: ((entries: IntersectionEntry[]) => void) | undefined;
    let observed: unknown = null;
    let disconnected = false;
    const queries: string[] = [];

    class MockObserver {
      constructor(cb: (entries: IntersectionEntry[]) => void) {
        callback = cb;
      }

      observe(target: unknown): void {
        observed = target;
      }

      disconnect(): void {
        disconnected = true;
      }
    }

    await withGlobals(
      {
        document: {
          querySelector: (selector: string) =>
            selector === '.try-fade-in' ? element : null,
        },
        window: { IntersectionObserver: MockObserver },
        IntersectionObserver: MockObserver,
        matchMedia: (query: string) => {
          queries.push(query);
          return { matches: false };
        },
      },
      async () => {
        await import(`${scriptUrl}?run=${++runCount}`);
        expect(queries).toEqual(['(prefers-reduced-motion: reduce)']);
        expect(observed).toBe(element);
        expect([...classes]).toEqual(['fade-in-item']);

        callback?.([{ isIntersecting: false }]);
        expect([...classes]).toEqual(['fade-in-item']);
        expect(disconnected).toBe(false);

        callback?.([{ isIntersecting: false }, { isIntersecting: true }]);
        expect([...classes]).toEqual(['fade-in']);
        expect(disconnected).toBe(true);
      },
    );
  });

  test('skips hiding and IntersectionObserver when prefers-reduced-motion: reduce matches', async () => {
    const { classes, element } = createGreeting();
    let observerConstructed = false;

    class MockObserver {
      constructor() {
        observerConstructed = true;
      }

      observe(): void {}
      disconnect(): void {}
    }

    await withGlobals(
      {
        document: {
          querySelector: (selector: string) =>
            selector === '.try-fade-in' ? element : null,
        },
        window: { IntersectionObserver: MockObserver },
        IntersectionObserver: MockObserver,
        matchMedia: () => ({ matches: true }),
      },
      async () => {
        await import(`${scriptUrl}?run=${++runCount}`);
        expect(observerConstructed).toBe(false);
        expect(classes.has('fade-in-item')).toBe(false);
        expect(classes.has('fade-in')).toBe(false);
      },
    );
  });

  test('does nothing when IntersectionObserver is unavailable or .try-fade-in is absent', async () => {
    const { classes, element } = createGreeting();

    await withGlobals(
      {
        document: {
          querySelector: (selector: string) =>
            selector === '.try-fade-in' ? element : null,
        },
        window: {},
        matchMedia: () => ({ matches: false }),
      },
      async () => {
        await import(`${scriptUrl}?run=${++runCount}`);
        expect([...classes]).toEqual(['try-fade-in']);
      },
    );

    let observerConstructed = false;
    class MockObserver {
      constructor() {
        observerConstructed = true;
      }

      observe(): void {}
      disconnect(): void {}
    }

    await withGlobals(
      {
        document: { querySelector: () => null },
        window: { IntersectionObserver: MockObserver },
        IntersectionObserver: MockObserver,
        matchMedia: () => ({ matches: false }),
      },
      async () => {
        await import(`${scriptUrl}?run=${++runCount}`);
        expect(observerConstructed).toBe(false);
      },
    );
  });
});
