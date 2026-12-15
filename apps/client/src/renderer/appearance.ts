import { useLayoutEffect, useSyncExternalStore } from 'react';
import { accentColours, appearanceOf, DEFAULT_APPEARANCE, MONO_FONTS, resolveTheme, THEMES, UI_FONTS, type Appearance, type Theme } from '../shared/appearance';
import { useTopic } from './api';

const DARK_QUERY = '(prefers-color-scheme: dark)';

export function systemDark(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches;
}

function subscribeToSystem(changed: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia(DARK_QUERY);
  query.addEventListener('change', changed);
  return () => query.removeEventListener('change', changed);
}

export function useSystemDark(): boolean {
  return useSyncExternalStore(subscribeToSystem, systemDark);
}

export function applyAppearance(appearance: Appearance, dark: boolean = systemDark()): void {
  const theme = resolveTheme(appearance, dark);
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.density = appearance.density;
  root.style.colorScheme = THEMES[theme].scheme;
  root.style.setProperty('--font', UI_FONTS[appearance.uiFont]);
  root.style.setProperty('--mono', MONO_FONTS[appearance.monoFont]);
  const accent = accentColours(appearance.accent, theme);
  if (accent) {
    root.style.setProperty('--accent', accent.accent);
    root.style.setProperty('--accent-text', accent.accentText);
  } else {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-text');
  }
}

export function useTheme(): Theme {
  return resolveTheme(useTopic('settings') ?? DEFAULT_APPEARANCE, useSystemDark());
}

export function useAppearance(): void {
  const settings = useTopic('settings');
  const dark = useSystemDark();
  const look = settings && JSON.stringify(appearanceOf(settings));
  useLayoutEffect(() => {
    if (look) applyAppearance(JSON.parse(look) as Appearance, dark);
  }, [look, dark]);
}
