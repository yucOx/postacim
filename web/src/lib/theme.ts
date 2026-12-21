export const themes = ['night', 'ocean', 'amoled'] as const;
type Theme = typeof themes[number];

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = { night: '#0b0e13', ocean: '#07151e', amoled: '#000000' }[theme];
}

export function initTheme() {
  let stored: string | null = null;
  try { stored = localStorage.getItem('pgv_theme'); } catch { /* Storage can be disabled. */ }
  applyTheme(themes.find(name => name === stored) ?? 'ocean');
}
