// # Native gap: The theme button overrides the system color scheme on request.

import { write } from '../storage.mjs';

const root = document.documentElement;
const button = document.getElementById('sun-and-moon');
const labels =
  root.lang === 'fr' ?
    { dark: 'Foncé', light: 'Clair' }
  : { dark: 'Dark', light: 'Light' };

function reflect(theme) {
  root.dataset.theme = theme;
  button.title = labels[theme];
  button.setAttribute('aria-label', labels[theme]);
}

reflect(root.dataset.theme);
matchMedia('(prefers-color-scheme: dark)').addEventListener(
  'change',
  ({ matches }) => {
    reflect(root.dataset.themePreference || (matches ? 'dark' : 'light'));
  },
);
button.addEventListener('click', () => {
  const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  root.dataset.themePreference = theme;
  reflect(theme);
  write('theme', theme);
});
