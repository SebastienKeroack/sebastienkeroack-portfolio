import { describe, expect, test } from 'bun:test';
import {
  clearDrafts,
  draftKeys,
  read,
  remove,
  write,
} from '../../public_html/assets/scripts/storage.ts';

function withStorage(descriptor: PropertyDescriptor, run: () => void): void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    ...descriptor,
  });
  try {
    run();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
}

function createMemoryStorage(
  initial: ReadonlyArray<readonly [string, string]> = [],
): {
  map: Map<string, string>;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
} {
  const map = new Map<string, string>(initial);
  return {
    map,
    storage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
    },
  };
}

describe('browser storage helper', () => {
  test('exposes the legacy contact draft keys', () => {
    expect(draftKeys).toEqual({
      subject: 'undefined-store-subject',
      message: 'undefined-store-message',
    });
  });

  test('reads, writes, removes specific keys, and clears only contact drafts', () => {
    const { map, storage } = createMemoryStorage([
      ['theme', 'dark'],
      ['privacy-choices-v1', '{"allowed":["drafts"],"until":9999}'],
    ]);

    withStorage({ value: storage }, () => {
      expect(read('missing')).toBeNull();
      expect(read('theme')).toBe('dark');

      expect(write(draftKeys.subject, 'Hello')).toBe(true);
      expect(write(draftKeys.message, 'World')).toBe(true);
      expect(write('ephemeral', '1')).toBe(true);
      expect(read(draftKeys.subject)).toBe('Hello');
      expect(read(draftKeys.message)).toBe('World');

      remove('ephemeral', 'missing');
      expect(map.has('ephemeral')).toBe(false);
      expect(read('theme')).toBe('dark');

      clearDrafts();
      expect(read(draftKeys.subject)).toBeNull();
      expect(read(draftKeys.message)).toBeNull();
      expect(read('theme')).toBe('dark');
      expect(read('privacy-choices-v1')).toBe(
        '{"allowed":["drafts"],"until":9999}',
      );
    });
  });

  test('falls back safely when accessing localStorage throws SecurityError', () => {
    withStorage(
      {
        get() {
          throw new DOMException('Storage disabled', 'SecurityError');
        },
      },
      () => {
        expect(read('theme')).toBeNull();
        expect(write('theme', 'dark')).toBe(false);
        expect(() => remove('theme', draftKeys.subject)).not.toThrow();
        expect(() => clearDrafts()).not.toThrow();
      },
    );
  });

  test('falls back safely when individual localStorage methods throw', () => {
    const failingStorage = {
      getItem() {
        throw new DOMException('Read blocked', 'SecurityError');
      },
      setItem() {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
      removeItem() {
        throw new DOMException('Remove blocked', 'SecurityError');
      },
    };

    withStorage({ value: failingStorage }, () => {
      expect(read('theme')).toBeNull();
      expect(write('theme', 'light')).toBe(false);
      expect(() => remove('theme')).not.toThrow();
      expect(() => clearDrafts()).not.toThrow();
    });
  });
});
