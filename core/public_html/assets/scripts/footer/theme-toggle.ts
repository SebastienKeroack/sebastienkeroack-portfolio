// # Native gap: The theme button overrides the system color scheme on request.

import { read, write } from '../storage.ts';

type Theme = 'dark' | 'light';

const button = document.getElementById('sun-and-moon');

function parseTheme(value: string | null | undefined): Theme | null {
  return value === 'dark' || value === 'light' ? value : null;
}

if (button) {
  const root = document.documentElement;
  const data = root.dataset;
  const labels: Readonly<Record<Theme, string>> =
    root.lang === 'fr' ?
      { dark: 'Foncé', light: 'Clair' }
    : { dark: 'Dark', light: 'Light' };
  const scheme = matchMedia('(prefers-color-scheme: dark)');

  const reflect = (
    value: string | null | undefined,
    dark = scheme.matches,
  ): void => {
    const theme = parseTheme(value) ?? (dark ? 'dark' : 'light');
    if (data.theme !== theme) data.theme = theme;
    button.title = labels[theme];
    button.setAttribute('aria-label', labels[theme]);
  };

  const setPreference = (next: Theme | null): void => {
    delete data.themePreference;
    if (next) data.themePreference = next;
    reflect(next);
  };

  reflect(data.theme);
  scheme.addEventListener('change', ({ matches }) => {
    reflect(data.themePreference, matches);
  });
  window.addEventListener('storage', (event) => {
    if (event.key && event.key !== 'theme') return;
    setPreference(parseTheme(read('theme')));
  });
  button.addEventListener('click', () => {
    const theme: Theme = data.theme === 'dark' ? 'light' : 'dark';
    setPreference(theme);
    write('theme', theme);
  });
}
