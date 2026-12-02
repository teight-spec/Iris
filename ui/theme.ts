export type EditorialTheme = 'morning' | 'warm' | 'midnight';

export interface ThemeMeta {
  id: EditorialTheme;
  name: string;
}

export const EDITORIAL_THEMES: readonly ThemeMeta[] = [
  {id: 'morning', name: '晨蓝'},
  {id: 'warm', name: '暖纸'},
  {id: 'midnight', name: '静夜'},
] as const;

const STORAGE_KEY = 'iris:editorial-theme';

export function isEditorialTheme(value: unknown): value is EditorialTheme {
  return value === 'morning' || value === 'warm' || value === 'midnight';
}

export function loadSavedTheme(): EditorialTheme {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return isEditorialTheme(raw) ? raw : 'morning';
  } catch {
    return 'morning';
  }
}

export function applyEditorialTheme(theme: EditorialTheme): void {
  if (typeof document === 'undefined') return;
  if (theme === 'morning') {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme', theme);
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Ignore restricted storage environments.
  }
}
