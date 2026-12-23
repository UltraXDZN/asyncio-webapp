// Apply preferences before the first paint, including standalone lessons.
(() => {
  const system = matchMedia('(prefers-color-scheme: light)');
  let theme, size;
  function read() {
    try {
      theme = localStorage.getItem('studio.theme');
      size = Number(localStorage.getItem('studio.size'));
    } catch { /* Storage is optional. */ }
    apply();
  }
  function apply() {
    const light = theme === 'light' || (theme === 'system' && system.matches);
    const root = document.documentElement;
    root.dataset.theme = light ? 'light' : 'dark';
    root.style.setProperty('--code-size', `${size >= 12 && size <= 22 ? size : 14}px`);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? '#f4f4f4' : '#000000');
  }
  read();
  document.addEventListener('studio-appearance', event => {
    ({ theme, size } = event.detail);
    apply();
  });
  system.addEventListener('change', apply);
  window.addEventListener('storage', (event) => {
    if (['studio.theme', 'studio.size', null].includes(event.key)) read();
  });
})();
