// # Native gap: The About greeting animates once when it first enters the viewport.
const greeting = document.querySelector<HTMLElement>('.try-fade-in');
if (
  greeting &&
  'IntersectionObserver' in window &&
  !matchMedia('(prefers-reduced-motion: reduce)').matches
) {
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      greeting.classList.replace('fade-in-item', 'fade-in');
      observer.disconnect();
    }
  });
  greeting.classList.replace('try-fade-in', 'fade-in-item');
  observer.observe(greeting);
}
