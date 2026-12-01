export type EditorialTheme = 'morning' | 'warm' | 'midnight';

export interface ThemeMeta {
  id: EditorialTheme;
  name: string;
  subtitle: string;
  swatch: [string, string, string];
}

export const EDITORIAL_THEMES: readonly ThemeMeta[] = [
  {
    id: 'morning',
    name: '晨蓝',
    subtitle: 'Iris 默认静谧蓝白，专注温和',
    swatch: ['#fcfbf9', '#f3f1f4', '#58459b'],
  },
  {
    id: 'warm',
    name: '暖纸',
    subtitle: '温润书页米白与陶土红调',
    swatch: ['#faf5ec', '#f1e8da', '#b85d3b'],
  },
  {
    id: 'midnight',
    name: '静夜',
    subtitle: '深邃曜石暗夜与星靛微光',
    swatch: ['#11141c', '#181c27', '#8b9dff'],
  },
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
