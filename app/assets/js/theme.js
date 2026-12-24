// Aplica el tema guardado antes de pintar, para evitar el parpadeo claro/oscuro. (Va en un archivo, y
// no dentro de index.html, porque la CSP de tauri.conf.json no deja ejecutar código escrito en la página.)
try {
  var ui = JSON.parse(localStorage.getItem('creabel.ui') || '{}');
  var theme = ui.theme || 'system';
  if (theme === 'system') theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
} catch (e) { /* sin tema guardado: el claro */ }
