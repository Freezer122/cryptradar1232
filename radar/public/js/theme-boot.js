// Тема оформления — до отрисовки страницы, чтобы не мигала тёмная или светлая (обычный скрипт в <head>).
(function () {
  try {
    var p = localStorage.getItem('radar.theme') || 'dark';
    var t = p === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : p;
    document.documentElement.setAttribute('data-theme', t);
  } catch (e) {}
})();
