// # Native gap: The language switcher keeps the current page across locales.
const languages = document.querySelector('select[name="userlang"]');
languages.value = document.documentElement.lang;
languages.addEventListener('change', () => {
  location.href = `/${languages.value}${location.pathname.slice(3)}`;
});
