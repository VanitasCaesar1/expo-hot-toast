import { useMemo, useRef } from 'react';
import { useColorScheme } from 'react-native';
import type { ColorSchemeName } from 'react-native';
import { darkAccents, defaultTheme, mergeTheme } from '../core/defaults';
import type { ToastTheme, ToastThemeOverride } from '../core/types';

export {
  defaultTheme,
  defaultMotion,
  defaultTimeouts,
  mergeTheme,
} from '../core/defaults';

/** Dark variant: the web and fallback surface. iOS 26 glass adapts by itself. */
export const darkTheme: ToastTheme = {
  ...defaultTheme,
  background: 'rgba(28,28,30,0.72)',
  // iOS's elevated grouped background: lifts off a black page.
  fallbackBackground: '#2C2C2E',
  border: 'rgba(255,255,255,0.14)',
  color: '#f2f2f7',
  closeButtonBackground: 'rgba(255,255,255,0.18)',
  frostHighlight: 'rgba(255,255,255,0.3)',
  shadowOpacity: 0.3,
  descriptionColor: 'rgba(235,235,245,0.68)',
  // systemBlue in dark mode.
  actionColor: '#0A84FF',
  accents: darkAccents,
  rich: {
    success: { background: '#032313', border: '#0B4425', color: '#5FE39A', tint: 'rgba(48,209,88,0.26)' },
    error: { background: '#2E0809', border: '#561317', color: '#FF8F92', tint: 'rgba(255,69,58,0.26)' },
    info: { background: '#06203D', border: '#0E3A6B', color: '#7DB9FF', tint: 'rgba(10,132,255,0.26)' },
    warning: { background: '#2B1B02', border: '#4D3205', color: '#FFC56B', tint: 'rgba(255,159,10,0.28)' },
  },
};

export interface ResolveThemeOptions {
  theme?: ToastThemeOverride;
  colorScheme?: ColorSchemeName;
}

/** The resolved theme, usable outside a component. Pass `colorScheme` for dark. */
export function resolveTheme({
  theme,
  colorScheme,
}: ResolveThemeOptions = {}): ToastTheme {
  const base = colorScheme === 'dark' ? darkTheme : defaultTheme;
  return mergeTheme(base, theme);
}

/** The theme for the system scheme, or for `colorScheme` when an app forces its own appearance. */
export function useToastTheme(
  theme?: ToastThemeOverride,
  colorScheme?: ColorSchemeName,
): ToastTheme {
  const system = useColorScheme();
  const scheme = colorScheme ?? system;
  // An inline `theme` object counts as unchanged while its contents are.
  const override = useStableOverride(theme);
  return useMemo(() => mergeTheme(scheme === 'dark' ? darkTheme : defaultTheme, override), [scheme, override]);
}

/** Keeps the previous override object while its contents (and nested bags) are equal. */
function useStableOverride(theme: ToastThemeOverride | undefined): ToastThemeOverride | undefined {
  const last = useRef(theme);
  if (last.current !== theme && !sameOverride(last.current, theme)) last.current = theme;
  return last.current;
}

function sameOverride(a: ToastThemeOverride | undefined, b: ToastThemeOverride | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a) as (keyof ToastThemeOverride)[];
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((key) => {
    const va = a[key];
    const vb = b[key];
    if (va === vb) return true;
    if (typeof va === 'object' && typeof vb === 'object' && va && vb) {
      return JSON.stringify(va) === JSON.stringify(vb);
    }
    return false;
  });
}