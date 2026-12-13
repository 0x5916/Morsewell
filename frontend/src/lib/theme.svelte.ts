import { UI_STORAGE_KEYS } from '#lib/storageKeys.ts';

export type Theme = 'auto' | 'light' | 'dark';

export const themePreference = $state<{ value: Theme; temperature: number }>({
  value: 'auto',
  temperature: 0
});

function readPreference(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storePreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // The choice still applies to this page when storage is unavailable.
  }
}

export function readStoredTheme(): Theme {
  const value = readPreference(UI_STORAGE_KEYS.theme);
  return value === 'light' || value === 'dark' ? value : 'auto';
}

// Keep the pre-paint reader in app.html in sync with this legacy mapping.
export function readStoredTemperature(): number {
  const value = readPreference(UI_STORAGE_KEYS.palette);
  if (value === 'cool') return -100;
  if (value === 'warm') return 100;
  const temperature = Number(value);
  return Math.abs(temperature) <= 100 && temperature % 5 === 0 ? temperature : 0;
}

function applyTheme(theme: Theme): void {
  themePreference.value = theme;
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function previewTemperature(temperature: number): void {
  if (typeof document === 'undefined') return;
  themePreference.temperature = temperature;
  const root = document.documentElement;
  root.dataset.palette = temperature > 0 ? 'warm' : temperature < 0 ? 'cool' : 'neutral';
  root.style.setProperty('--temperature-amount', Math.abs(temperature) + '%');
}

export function restoreAppearance(): void {
  if (typeof document === 'undefined') return;
  applyTheme(readStoredTheme());
  previewTemperature(readStoredTemperature());
}

export function setTheme(theme: Theme): void {
  if (typeof window === 'undefined') return;
  storePreference(UI_STORAGE_KEYS.theme, theme);
  applyTheme(theme);
}

export function setTemperature(temperature: number): void {
  if (typeof window === 'undefined') return;
  previewTemperature(temperature);
  storePreference(UI_STORAGE_KEYS.palette, String(temperature));
}
