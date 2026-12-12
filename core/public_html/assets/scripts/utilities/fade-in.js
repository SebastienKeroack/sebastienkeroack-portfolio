// # Native gap: The About greeting animates once when it first enters the viewport.
const greeting = document.querySelector('.try-fade-in');
if (greeting && 'IntersectionObserver' in window) {
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      greeting.classList.replace('fade-in-item', 'fade-in');
      observer.disconnect();
    }
  });
  greeting.classList.replace('try-fade-in', 'fade-in-item');
  observer.observe(greeting);
}
