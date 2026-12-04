import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import Animated, {
  Easing,
  useAnimatedProps,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { lightAccents } from '../core/defaults';
import type { IconTheme, ToastTheme } from '../core/types';

export type ToastIconKind = 'success' | 'error' | 'loading' | 'info' | 'warning' | 'blank';

export interface ToastIconProps {
  kind: ToastIconKind;
  size: number;
  theme: ToastTheme;
  /** Overrides the glyph's stroke (and the spinner's colour) with `primary`. */
  iconTheme?: IconTheme;
  /**
   * Draw the finished glyph with no draw-in. The wrapper's pop lives in the bar;
   * this covers the strokes themselves.
   */
  reduceMotion?: boolean;
  /** Placed on the glyph's own view, so the bar needs no wrapper around it. */
  style?: StyleProp<ViewStyle>;
}

/** Short leg first, then the long one: the draw-in runs from the path's start. */
const CHECK_PATH = 'M4 12l5 5L20 6';
/** Length of CHECK_PATH; the draw-in's dash offset starts at exactly this. */
export const CHECK_PATH_LENGTH = Math.hypot(5, 5) + Math.hypot(11, 11);

/** The check draws in over 200ms, 200ms after the icon mounts. */
const CHECK_DRAW_DELAY = 200;
const CHECK_DRAW_DURATION = 200;
/** The error mark lands this long after the circle starts its pop. */
const ERROR_MARK_LAG = 150;
const ERROR_MARK_DURATION = 200;
// CSS `ease-out`, which Reanimated's Easing has no named export for.
const DRAW_EASING = Easing.bezier(0, 0, 0.58, 1);

const AnimatedPath = Animated.createAnimatedComponent(Path);

/** The default glyph colours, for light surfaces. A theme's `accents` override them. */
export const TOAST_ICON_ACCENTS = lightAccents;

export function ToastIcon({
  kind,
  size,
  theme,
  iconTheme,
  reduceMotion = false,
  style,
}: ToastIconProps) {
  // Only these kinds have a glyph; any other (blank, custom) draws nothing.
  if (kind !== 'success' && kind !== 'error' && kind !== 'loading' && kind !== 'info' && kind !== 'warning') return null;

  if (kind === 'loading') {
    return (
      <View style={[{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }, style]}>
        <ActivityIndicator size="small" color={iconTheme?.primary ?? theme.color} />
      </View>
    );
  }

  const accent = iconTheme?.primary ?? theme.accents[kind];

  // One component per glyph, so a type change in place mounts a fresh one.
  if (kind === 'success') return <SuccessGlyph size={size} color={accent} reduceMotion={reduceMotion} style={style} />;
  const markDelay = theme.motion.iconPopDelay + ERROR_MARK_LAG;
  if (kind === 'info') return <InfoGlyph size={size} color={accent} reduceMotion={reduceMotion} style={style} markDelay={markDelay} />;
  if (kind === 'warning') return <WarningGlyph size={size} color={accent} reduceMotion={reduceMotion} style={style} markDelay={markDelay} />;
  return <ErrorGlyph size={size} color={accent} reduceMotion={reduceMotion} style={style} markDelay={markDelay} />;
}

/** The mark inside a glyph fades in after the outline. */
function useMark(reduceMotion: boolean, markDelay: number) {
  const mark = useSharedValue(reduceMotion ? 1 : 0);
  React.useEffect(() => {
    if (reduceMotion) {
      mark.value = 1;
      return;
    }
    mark.value = 0;
    mark.value = withDelay(markDelay, withTiming(1, { duration: ERROR_MARK_DURATION, easing: DRAW_EASING }));
  }, [reduceMotion, markDelay, mark]);
  return useAnimatedProps(() => ({ opacity: mark.value }));
}

/** A circle with an i: the dot above the stem, the reverse of the error mark. */
function InfoGlyph({ size, color, reduceMotion, markDelay, style }: GlyphProps & { markDelay: number }) {
  const animatedProps = useMark(reduceMotion, markDelay);
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={style}>
      <Circle cx="12" cy="12" r="9.2" stroke={color} strokeWidth={2.2} fill="none" />
      <AnimatedPath d="M12 11.2v5.2M12 7.9h.01" stroke={color} strokeWidth={2.4} strokeLinecap="round" animatedProps={animatedProps} />
    </Svg>
  );
}

/** A rounded triangle with an exclamation mark. */
function WarningGlyph({ size, color, reduceMotion, markDelay, style }: GlyphProps & { markDelay: number }) {
  const animatedProps = useMark(reduceMotion, markDelay);
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={style}>
      <Path
        d="M10.3 4.3a2 2 0 0 1 3.4 0l7.6 13.2a2 2 0 0 1-1.7 3H4.4a2 2 0 0 1-1.7-3Z"
        stroke={color}
        strokeWidth={2.1}
        strokeLinejoin="round"
        fill="none"
      />
      <AnimatedPath d="M12 9.4v4.4M12 16.9h.01" stroke={color} strokeWidth={2.4} strokeLinecap="round" animatedProps={animatedProps} />
    </Svg>
  );
}

interface GlyphProps {
  size: number;
  color: string;
  reduceMotion: boolean;
  style?: StyleProp<ViewStyle>;
}

function SuccessGlyph({ size, color, reduceMotion, style }: GlyphProps) {
  // 0 = undrawn, 1 = drawn; starts drawn under Reduce Motion.
  const draw = useSharedValue(reduceMotion ? 1 : 0);

  React.useEffect(() => {
    if (reduceMotion) {
      draw.value = 1;
      return;
    }
    draw.value = 0;
    draw.value = withDelay(
      CHECK_DRAW_DELAY,
      withTiming(1, { duration: CHECK_DRAW_DURATION, easing: DRAW_EASING }),
    );
  }, [reduceMotion, draw]);

  const animatedProps = useAnimatedProps(() => ({
    strokeDashoffset: CHECK_PATH_LENGTH * (1 - draw.value),
  }));

  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={style}>
      <AnimatedPath
        d={CHECK_PATH}
        stroke={color}
        strokeWidth={2.4}
        strokeLinecap="round"
        strokeLinejoin="round"
        // The gap is wider than the path, so a round cap cannot paint a dot at its end.
        strokeDasharray={[CHECK_PATH_LENGTH, CHECK_PATH_LENGTH * 2]}
        animatedProps={animatedProps}
      />
    </Svg>
  );
}

function ErrorGlyph({ size, color, reduceMotion, markDelay, style }: GlyphProps & { markDelay: number }) {
  const mark = useSharedValue(reduceMotion ? 1 : 0);

  React.useEffect(() => {
    if (reduceMotion) {
      mark.value = 1;
      return;
    }
    mark.value = 0;
    mark.value = withDelay(
      markDelay,
      withTiming(1, { duration: ERROR_MARK_DURATION, easing: DRAW_EASING }),
    );
  }, [reduceMotion, markDelay, mark]);

  // The mark fades in: a dash offset restarts per subpath.
  const animatedProps = useAnimatedProps(() => ({ opacity: mark.value }));

  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={style}>
      <Circle cx="12" cy="12" r="9.2" stroke={color} strokeWidth={2.2} fill="none" />
      <AnimatedPath
        d="M12 7.6v5.2M12 16.1h.01"
        stroke={color}
        strokeWidth={2.4}
        strokeLinecap="round"
        animatedProps={animatedProps}
      />
    </Svg>
  );
}

/** Close glyph, drawn so it does not depend on font metrics. */
export function CloseIcon({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M6 6L18 18M18 6L6 18"
        stroke={color}
        strokeWidth={2.2}
        strokeLinecap="round"
      />
    </Svg>
  );
}