export type ThemePref = 'system' | 'light' | 'dark';

const KEY = 'warren.theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');

export function themePref(): ThemePref {
  const v = localStorage.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}

export function applyTheme(pref = themePref()) {
  const dark = pref === 'dark' || (pref === 'system' && media.matches);
  document.documentElement.dataset.mode = dark ? 'dark' : 'light';
  document.documentElement.dataset.theme = 'kumo';
}

export function setThemePref(pref: ThemePref) {
  if (pref === 'system') localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, pref);
  applyTheme(pref);
}

media.addEventListener('change', () => applyTheme());
