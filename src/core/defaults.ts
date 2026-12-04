import { PixelRatio } from 'react-native';
import { Easing } from 'react-native-reanimated';
import type {
  DurationPreset,
  IconAccents,
  MotionConfig,
  ToastTheme,
  ToastThemeOverride,
  ToastType,
} from './types';

/** Symbolic durations, named as in react-native-snackbar. */
export const durationPresets: Record<DurationPreset, number> = {
  short: 2000,
  long: 4500,
  infinite: Infinity,
};

export function resolveDuration(
  value: number | DurationPreset | undefined,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  if (typeof value === 'number') return value;
  return durationPresets[value];
}

export const defaultTimeouts: Record<ToastType, number> = {
  blank: 4000,
  error: 4000,
  success: 4000,
  loading: Infinity,
  info: 4000,
  warning: 4000,
  custom: 4000,
};

/**
 * Motion: toasts arrive from their edge with a small scale (0.96 to 1) on an
 * ease-out, and leave in about 70% of that time on an accelerating curve.
 * Stack shifts use a spring, so a shift that is retargeted keeps its speed.
 * react-hot-toast's own numbers are `animation="hot"` (see presets.ts).
 */
export const defaultMotion: MotionConfig = {
  queueShift: 320,
  enter: 320,
  exit: 210,
  iconPop: 260,
  iconPopDelay: 0,
  stagger: 320,
  staggerMax: 900,
  enterEasing: Easing.bezier(0.22, 1, 0.36, 1),
  exitEasing: Easing.bezier(0.4, 0, 1, 1),
  iconEasing: Easing.bezier(0.22, 1, 0.36, 1),
  enterTranslate: 0.4,
  exitTranslate: 0.25,
  enterScale: 0.96,
  exitScale: 0.96,
  stackSpring: { duration: 320, dampingRatio: 1 },
  pressScale: 0.97,
  pressIn: 100,
};

/**
 * Reduce Motion: fades in place, no travel or scale, and the stack moves
 * without a spring. Feedback stays; only the flight goes.
 */
export function reducedMotion(motion: MotionConfig): MotionConfig {
  return {
    ...motion,
    enter: Math.min(motion.enter, 200),
    exit: Math.min(motion.exit, 140),
    enterEasing: Easing.bezier(0, 0, 0.58, 1),
    exitEasing: Easing.bezier(0, 0, 0.58, 1),
    enterTranslate: 0,
    exitTranslate: 0,
    enterScale: 1,
    exitScale: 1,
    iconPopDelay: 0,
    iconPop: 0,
    queueShift: 0,
    stackSpring: { duration: 0, dampingRatio: 1 },
    pressScale: 1,
  };
}

/**
 * Glyph colours, each at least 3:1 on its surface. `lightAccents` is for light
 * surfaces (white, the Material dark snackbar); `darkAccents` for dark ones
 * (#2C2C2E, the Material light snackbar).
 */
export const lightAccents: IconAccents = {
  success: '#1E8E3E',
  error: '#D70015',
  info: '#0066CC',
  warning: '#B25E00',
};

export const darkAccents: IconAccents = {
  success: '#30D158',
  error: '#FF6961',
  info: '#64A8FF',
  warning: '#FFB340',
};

export const defaultTheme: ToastTheme = {
  // Real glass ignores the surface colours on iOS 26+; they are the web and
  // fallback surface.
  background: 'rgba(255,255,255,0.72)',
  // Opaque, so text behind the toast cannot show through.
  fallbackBackground: '#FFFFFF',
  border: 'rgba(255,255,255,0.6)',
  color: '#1c1c1e',
  // One line is 44pt tall (20pt text, 12pt above and below), so 22 is a true
  // capsule. Taller toasts keep 22, which is also the radius of an iOS 26
  // notification platter.
  radius: 22,
  paddingVertical: 12,
  paddingHorizontal: 16,
  maxWidth: 340,
  frostBlur: 18,
  frostSaturation: 180,
  frostHighlight: 'rgba(255,255,255,0.9)',
  shadowColor: '#000000',
  shadowOpacity: 0.12,
  shadowRadius: 16,
  shadowOffsetY: 6,
  elevation: 8,
  borderWidth: PixelRatio.get() >= 3 ? 0 : 1,
  fontSize: 15,
  lineHeight: 20,
  fontWeight: '500',
  maxLines: 3,
  descriptionMaxLines: 3,
  fill: false,
  descriptionColor: 'rgba(60,60,67,0.78)',
  descriptionFontSize: 13,
  descriptionLineHeight: 18,
  maxFontSizeMultiplier: 2,
  closeButtonBackground: 'rgba(0,0,0,0.07)',
  gap: 10,
  iconSize: 20,
  statusGlyphs: true,
  accents: lightAccents,
  // systemBlue (light); its dark value is in darkTheme.
  actionColor: '#007AFF',
  actionPaddingHorizontal: 12,
  rich: {
    success: { background: '#ECFDF3', border: '#BFF5D6', color: '#00702A', tint: 'rgba(52,199,89,0.22)' },
    error: { background: '#FFF0F0', border: '#FFD9DA', color: '#C8000F', tint: 'rgba(255,59,48,0.22)' },
    info: { background: '#EEF6FF', border: '#C9E2FF', color: '#0058C4', tint: 'rgba(10,132,255,0.2)' },
    warning: { background: '#FFF8EB', border: '#FFE2B0', color: '#9A5B00', tint: 'rgba(255,159,10,0.24)' },
  },
  motion: defaultMotion,
};

/** Merges `motion`, `accents` and `rich` one level deep, so a partial override keeps the rest. */
export function mergeTheme(
  base: ToastTheme,
  ...overrides: (ToastThemeOverride | undefined)[]
): ToastTheme {
  let result: ToastTheme = {
    ...base,
    motion: { ...base.motion },
    accents: { ...base.accents },
    rich: copyRich(base.rich),
  };

  for (const override of overrides) {
    if (!override) continue;
    const { motion, rich, accents, ...rest } = override;
    result = { ...result, ...rest } as ToastTheme;
    if (motion) result.motion = { ...result.motion, ...motion };
    if (accents) result.accents = { ...result.accents, ...accents };
    if (rich) {
      result.rich = {
        success: { ...result.rich.success, ...rich.success },
        error: { ...result.rich.error, ...rich.error },
        info: { ...result.rich.info, ...rich.info },
        warning: { ...result.rich.warning, ...rich.warning },
      };
    }
  }

  return result;
}

function copyRich(rich: ToastTheme['rich']): ToastTheme['rich'] {
  return {
    success: { ...rich.success },
    error: { ...rich.error },
    info: { ...rich.info },
    warning: { ...rich.warning },
  };
}