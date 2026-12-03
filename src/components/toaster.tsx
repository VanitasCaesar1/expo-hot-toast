import * as React from 'react';
import { Keyboard, Platform, StyleSheet, View, useColorScheme } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { GlassContainer } from 'expo-glass-effect';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type {
  DefaultToastOptions,
  DismissReason,
  GlassConfig,
  Toast,
  ToastBlur,
  ToastHaptic,
  ToastPosition,
  ToastThemeOverride,
  ToastType,
} from '../core/types';
import { animationMotion, materialTheme, resolvePreset } from '../core/presets';
import type { ToastAnimation, ToasterPreset } from '../core/presets';
import { dropProgress } from '../core/progress';
import { useToaster, useToasterCleanup } from '../core/use-toaster';
import { toast } from '../core/toast';
import type { DropPolicy } from '../core/store';
import { useToastTheme, mergeTheme } from '../theme/tokens';
import { useReduceMotion, useReduceTransparency, useScreenReaderEnabled, announce } from '../utils/a11y';
import { DEFAULT_HAPTICS, triggerToastHaptic } from '../utils/haptics';
import { ToastBar, ToastBarContext } from './toast-bar';
import type { StackPlacement, ToastBarContextValue, ToastIcons } from './toast-bar';
import { resolveValue, toastSlot } from '../core/store';
import Animated, {
  Easing,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';

export interface ToasterProps {
  /** Default position for toasts that don't specify one. Default top-center. */
  position?: ToastPosition;
  toastOptions?: DefaultToastOptions;
  /** Newest toast at the far end of the stack. Default false. */
  reverseOrder?: boolean;
  /**
   * Gap between toasts in px. Default 14. Also the GlassContainer spacing.
   *
   * Named `gap` to match both Sonner implementations, which converged on it
   * independently. `gutter` is still accepted as a deprecated alias.
   */
  gap?: number;
  /** @deprecated Renamed to `gap`. */
  gutter?: number;
  /** Inset from the screen edge in px, added to the safe-area inset. Default 16. */
  offset?: number;
  /**
   * Max toasts visible per position. Default 3.
   *
   * A *soft* limit: the overflow stays queued and is promoted into the freed slot
   * on dismissal, with its timer unarmed so it cannot expire unseen.
   */
  visibleToasts?: number;
  /** @deprecated Renamed to `visibleToasts`. */
  toastLimit?: number;
  /** How many over-limit toasts wait before `dropPolicy` applies. Default 10. */
  maxPending?: number;
  /** Which end of the pending buffer to drop when it overflows. */
  dropPolicy?: DropPolicy;
  toasterId?: string;
  /** Token overrides. Merged over the light/dark default. */
  theme?: ToastThemeOverride;
  /**
   * Force light or dark tokens instead of following the system.
   *
   * Needed whenever the app's own surface does not follow the OS setting —
   * a forced-dark UI on a light-mode system would otherwise get dark text on a
   * dark material, which is effectively unreadable.
   */
  colorScheme?: 'light' | 'dark';
  /** Glass configuration, or false to force the opaque surface. */
  glass?: boolean | GlassConfig;
  /** Distance a toast must be dragged before it dismisses. 0 disables. Default 72. */
  panThreshold?: number;
  containerStyle?: StyleProp<ViewStyle>;
  /** Freezes all timers in this region. */
  paused?: boolean;
  /**
   * Haptics: `true` plays each type's default (success, error and warning
   * have one), `false` none, or a map from type to haptic:
   * `{ success: 'medium', info: 'light' }`. A toast's own `haptics` wins.
   */
  haptics?: boolean | Partial<Record<ToastType, ToastHaptic>>;
  /**
   * Announce toasts to screen readers. Default true. `false` makes a quiet
   * Toaster, for a preview or a demo that plays on its own, whose toasts
   * would otherwise be read out over and over.
   */
  announce?: boolean;
  /**
   * The look to start from. `'auto'` (default): a Material 3 snackbar on
   * Android, rising from the bottom; the glass pill elsewhere. `'glass'` or
   * `'material'` picks one everywhere. `theme` is laid over it.
   */
  preset?: ToasterPreset;
  /** How toasts come and go. Default: from the edge, 0.96 to 1. Or `'hot'` (react-hot-toast's exact pop), `'slide'`, `'fade'`, `'pop'`, `'none'`. */
  animation?: ToastAnimation;
  /** Icons for each type, and the close button, in place of the built-in glyphs. */
  icons?: ToastIcons;
  /**
   * A blur view for Android and iOS before 26, where there is no Liquid Glass:
   * `{ component: BlurView, props: { intensity, blurMethod, blurTarget } }`.
   * Without it they draw the opaque surface. See `ToastBlur`.
   */
  blur?: ToastBlur;
  /**
   * Collapse each stack: older toasts tuck behind the newest, showing only
   * their edges, and the stack fans out while it is pressed. Default false.
   *
   * Ignored with `reverseOrder`, and while a screen reader is running, which
   * needs every toast's content. Neighbouring glass toasts do not blend in a
   * stacked Toaster, because tucked toasts overlap.
   */
  stacked?: boolean;
  /**
   * Component to render the Toaster inside, instead of in place.
   *
   * Pass `FullWindowOverlay` from `react-native-screens` on iOS to show toasts
   * above native modals and sheets, which otherwise cover them. The content is
   * wrapped in its own `GestureHandlerRootView`, which gestures need inside a
   * separate window.
   */
  ContainerComponent?: React.ComponentType<{ children?: React.ReactNode }>;
  /** Custom renderer. Falls back to the built-in bar. */
  children?: (props: { toast: Toast; theme: ReturnType<typeof useToastTheme> }) => React.ReactNode;
}

const POSITIONS: ToastPosition[] = [
  'top-left',
  'top-center',
  'top-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
];

/**
 * Where a stack is drawn. The six positions, plus places some shapes take
 * whatever their position: a HUD in the middle of the screen, the island in
 * the status bar, and a banner against the top or bottom edge.
 */
type Bucket = ToastPosition | 'center' | 'island' | 'banner-top' | 'banner-bottom';
const BUCKETS: Bucket[] = [...POSITIONS, 'center', 'island', 'banner-top', 'banner-bottom'];

// The queue's own slot, so a stack holds exactly the toasts queued in it.
const bucketOf = (t: Toast, position: ToastPosition): Bucket => toastSlot(t, position) as Bucket;

/**
 * The island's top: just inside the Dynamic Island on iPhones that have one
 * (about 11pt from the top; their top inset is over 50), and just below the
 * notch or status bar everywhere else. It once sat 34 above the inset, which
 * on Android put it over the status bar.
 */
function islandTop(insetTop: number): number {
  return hasDynamicIsland(insetTop) ? 11 : insetTop + 8;
}

/** iPhones with a Dynamic Island have a top inset over 50pt. */
function hasDynamicIsland(insetTop: number): boolean {
  return Platform.OS === 'ios' && insetTop > 50;
}

/**
 * The camera cutout's height. On a Dynamic Island iPhone the island toast
 * starts inside the island and keeps its content below the cutout, as an
 * expanded Live Activity does: centred in it, the text sat behind the cutout.
 */
const DYNAMIC_ISLAND_HEIGHT = 37;

/** How far each toast behind the front one peeks out of a collapsed stack, in px. */
export const STACK_PEEK = 10;
/** How much smaller each toast behind the front one is drawn. */
const STACK_SCALE_STEP = 0.06;
/** How long a fanned-out stack stays open after the finger lifts, in ms. */
const STACK_COLLAPSE_DELAY = 2500;
/** Used for a toast that has not reported its height yet. */
const ASSUMED_TOAST_HEIGHT = 56;

/**
 * Offsets that collapse a stack laid out normally.
 *
 * Toast 0 is at the anchored edge; toast i sits after the i toasts in front of
 * it, each followed by `gap`. Collapsed, toast i's far edge lands `peek` px
 * past the far edge of the one in front, so each shows only a sliver. The
 * offset is the distance from where layout put that far edge to where it
 * should be: up for a top stack, down for a bottom one.
 */
export function stackShifts(
  heights: number[],
  gap: number,
  atTop: boolean,
  peek: number = STACK_PEEK,
): number[] {
  const front = heights[0] ?? 0;
  let before = 0;
  return heights.map((height, i) => {
    const laidOut = before + height;
    before += height + gap;
    const target = front + i * peek;
    return atTop ? target - laidOut : laidOut - target;
  });
}

/**
 * `stackShifts` for a stack that holds leaving toasts too. `live[i]` is toast
 * i's place among the live toasts, or undefined for one that is leaving; a
 * leaving toast is pinned at the front edge, behind the front.
 */
export function stackShiftsFor(
  heights: number[],
  live: Array<number | undefined>,
  gap: number,
  atTop: boolean,
  peek: number = STACK_PEEK,
): number[] {
  const frontAt = live.findIndex((n) => n === 0);
  const front = frontAt >= 0 ? (heights[frontAt] ?? 0) : 0;
  let before = 0;
  return heights.map((height, i) => {
    const laidOut = before + height;
    before += height + gap;
    const n = live[i];
    const target = n === undefined ? height : front + n * peek;
    return atTop ? target - laidOut : laidOut - target;
  });
}

const isTop = (position: ToastPosition) => position.startsWith('top');
const isCenter = (position: ToastPosition) => position.includes('center');
const isRight = (position: ToastPosition) => position.includes('right');

export function Toaster({
  position: positionProp,
  toastOptions,
  reverseOrder = false,
  gap,
  gutter,
  offset = 16,
  toastLimit,
  toasterId = 'default',
  theme: themeOverride,
  colorScheme,
  visibleToasts,
  maxPending,
  dropPolicy,
  glass,
  panThreshold = 72,
  containerStyle,
  paused,
  haptics = true,
  announce: announceToasts = true,
  stacked = false,
  preset: presetProp = 'auto',
  animation,
  icons,
  blur: blurProp,
  ContainerComponent,
  children,
}: ToasterProps) {
  const resolvedGap = gap ?? gutter ?? 14;
  const preset = resolvePreset(presetProp);
  // A Material snackbar rises from the bottom, unless a position is given.
  const position: ToastPosition = positionProp ?? (preset === 'material' ? 'bottom-center' : 'top-center');

  const insets = useSafeAreaInsets();
  // The preset's tokens and the animation's motion sit under the consumer's
  // own theme, which wins.
  const system = useColorScheme();
  const scheme: 'light' | 'dark' = (colorScheme ?? system) === 'dark' ? 'dark' : 'light';
  const layered = React.useMemo(() => {
    const base = preset === 'material' ? materialTheme(scheme) : undefined;
    const motion = animationMotion(animation);
    if (!base && !motion) return themeOverride;
    return {
      ...base,
      ...themeOverride,
      motion: { ...motion, ...themeOverride?.motion },
    } as ToastThemeOverride;
  }, [preset, scheme, animation, themeOverride]);
  const theme = useToastTheme(layered, colorScheme);
  const blur = useStableBlur(blurProp);
  const reduceMotion = useReduceMotion();
  const screenReader = useScreenReaderEnabled();
  const reduceTransparency = useReduceTransparency();

  const { toasts, pending, startPause, endPause, paused: timersPaused, countdownOf } = useToaster({
    toastOptions,
    toasterId,
    toastLimit,
    visibleToasts,
    maxPending,
    dropPolicy,
    defaultPosition: position,
    paused,
    // The exit still has to finish before the unmount, so the live duration is
    // used rather than a hardcoded default — a consumer who lengthens the exit
    // animation would otherwise have toasts vanish mid-flight.
    exitDuration: theme.motion.exit,
    motion: theme.motion,
  });

  useToasterCleanup({ toasterId });

  // Reduce Motion gets its own motion config rather than a global "skip
  // animations" flag, so a reduced-motion user still gets the queue reflow and
  // the dismissal — just without the flight. Removing animation entirely would
  // also remove the feedback that tells them the toast was dismissed.
  const effectiveTheme = React.useMemo(() => {
    if (!reduceMotion) return theme;
    return {
      ...theme,
      motion: {
        ...theme.motion,
        enterTranslate: 0,
        exitTranslate: 0,
        enterScale: 1,
        exitScale: 1,
        iconPopDelay: 0,
      },
    };
  }, [theme, reduceMotion]);

  /**
   * Per-toast side effects, fired exactly once, keyed on a seen-id set.
   *
   * Both of these need to happen on the transition to visible rather than on
   * render: re-announcing on every theme change would make a screen reader
   * repeat itself, and a haptic on re-render would buzz indefinitely while a
   * toast sits on screen.
   *
   * Keyed on the toast's content as well as its id. Updating a toast in place
   * by id re-creates it under the same id — that is exactly how `toast.promise`
   * turns its loading toast into the outcome. An id-only key treated the outcome
   * as already seen, so the success or error of every promise toast was never
   * announced and never produced its haptic. A re-render keeps all three
   * fields identical, so it still fires nothing.
   */
  const seen = React.useRef(
    new Map<string, Pick<Toast, 'createdAt' | 'type' | 'message'>>(),
  );
  React.useEffect(() => {
    toasts.forEach((t) => {
      if (!t.visible || t.queued) return;
      const last = seen.current.get(t.id);
      if (
        last &&
        last.createdAt === t.createdAt &&
        last.type === t.type &&
        last.message === t.message
      ) {
        return;
      }
      seen.current.set(t.id, { createdAt: t.createdAt, type: t.type, message: t.message });

      // The message, then the description, as one announcement.
      const spoken = [extractLabel(t.message), t.description == null ? undefined : extractLabel(t.description)]
        .filter(Boolean)
        .join('. ');
      const label = t.accessibilityLabel ?? (spoken || undefined);
      if (label && announceToasts) announce(label, t.important ?? t.type === 'error');

      // A loading toast is a placeholder, not an outcome. Buzzing for it would
      // be both premature and, for a long request, unbearable.
      if (t.type !== 'loading') {
        const haptic = hapticFor(t, haptics);
        if (haptic) triggerToastHaptic(t.type, haptic);
      }
    });
  }, [toasts, haptics, announceToasts]);

  // The seen-set is a de-duplication guard, not state. If it is never pruned it
  // grows for the lifetime of the app, one entry per toast ever shown — a slow
  // leak in exactly the component that should be allocating nothing.
  React.useEffect(() => {
    const live = new Set(toasts.map((t) => t.id));
    // One waiting in the queue keeps its progress for when it comes back.
    const stored = new Set(pending.map((t) => t.id));
    seen.current.forEach((_last, id) => {
      if (!live.has(id)) {
        seen.current.delete(id);
        // Its progress, if it had one, is no longer drawn anywhere.
        if (!stored.has(id)) dropProgress(id);
      }
    });
  }, [toasts, pending]);

  /**
   * The collapsed stack. Pressing any toast in it fans the stack out (and
   * pauses the timers, as a press always does); it folds back a moment after
   * the finger lifts, so there is time to reach a toast that has fanned out.
   */
  const collapsible = stacked && !reverseOrder && !screenReader;
  const [expanded, setExpanded] = React.useState(false);
  const collapseTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  React.useEffect(() => () => clearTimeout(collapseTimer.current), []);
  const collapsed = collapsible && !expanded;

  const handlePressIn = React.useCallback(() => {
    startPause();
    if (!collapsible) return;
    clearTimeout(collapseTimer.current);
    setExpanded(true);
  }, [startPause, collapsible]);
  const handlePressOut = React.useCallback(() => {
    endPause();
    if (!collapsible) return;
    clearTimeout(collapseTimer.current);
    collapseTimer.current = setTimeout(() => setExpanded(false), STACK_COLLAPSE_DELAY);
  }, [endPause, collapsible]);

  // Measured toast heights, for tucking each toast exactly behind the ones in
  // front of it. A ref plus a counter: the numbers are bookkeeping, but a new
  // measurement has to re-place the stack.
  const heights = React.useRef(new Map<string, number>());
  const [, setMeasured] = React.useState(0);
  const handleMeasure = React.useCallback((id: string, height: number) => {
    if (heights.current.get(id) === height) return;
    heights.current.set(id, height);
    setMeasured((n) => n + 1);
  }, []);
  React.useEffect(() => {
    const live = new Set(toasts.map((t) => t.id));
    heights.current.forEach((_height, id) => {
      if (!live.has(id)) heights.current.delete(id);
    });
  }, [toasts]);

  // Everything handed to a toast is kept stable, so ToastSlot's memo holds and
  // one toast's update re-renders that toast alone. Per-toast themes are cached
  // by the toast's own override object; the stack placement by its numbers.
  const themeFor = React.useMemo(() => {
    const cache = new WeakMap<ToastThemeOverride, ToastBarContextValue['theme']>();
    return (override: ToastThemeOverride | undefined) => {
      if (!override) return effectiveTheme;
      let merged = cache.get(override);
      if (!merged) {
        merged = mergeTheme(effectiveTheme, override);
        cache.set(override, merged);
      }
      return merged;
    };
  }, [effectiveTheme]);
  const placements = React.useRef(new Map<string, StackPlacement>()).current;
  const placementFor = (depth: number, shift: number, scale: number, hidden: boolean): StackPlacement => {
    const key = `${depth}|${shift}|${scale}|${hidden}`;
    let placement = placements.get(key);
    if (!placement) {
      // Shifts come from measured heights, so every new message size adds a
      // key. Starting over now and then keeps a long session from growing it
      // without end; the cost is one re-render for the toasts on screen.
      if (placements.size >= 256) placements.clear();
      placement = { depth, shift, scale, hidden };
      placements.set(key, placement);
    }
    return placement;
  };
  const handleDismiss = React.useCallback(
    (id: string, reason: DismissReason) => dismiss(id, toasterId, reason),
    [toasterId],
  );

  const grouped = React.useMemo(() => {
    const map = new Map<Bucket, Toast[]>();
    for (const candidate of BUCKETS) map.set(candidate, []);

    toasts.forEach((t) => {
      const bucket = map.get(bucketOf(t, position));
      if (bucket) bucket.push(t);
    });

    return map;
  }, [toasts, position, preset]);

  const keyboard = useKeyboard(insets.bottom, reduceMotion);

  const glassConfig = typeof glass === 'object' && glass !== null ? glass : {};
  // Tucked toasts overlap, and overlapping glass in one container merges into
  // a single blob, so a stacked Toaster keeps each toast's glass separate.
  const containerized = glass !== false && glassConfig.containerize !== false && !stacked;
  const containerSpacing = glassConfig.containerSpacing ?? resolvedGap;

  const content = (
    <View
      // The whole tree is non-interactive except the toasts themselves, so a
      // toast can never swallow a tap meant for the screen behind it. rht does
      // the same with pointer-events: none on the container.
      pointerEvents="box-none"
      style={[StyleSheet.absoluteFill, styles.root, containerStyle]}
    >
      {BUCKETS.map((candidate) => {
        const bucket = grouped.get(candidate) ?? [];
        if (bucket.length === 0) return null;

        const special = !POSITIONS.includes(candidate as ToastPosition);
        const anchoredTop = candidate === 'banner-bottom' ? false : special ? true : isTop(candidate as ToastPosition);
        const keyboardInset = keyboardReach(keyboard.height, insets.bottom);

        // One GlassContainer per stack, not one per toast. UIKit only merges
        // glass views that share a container, so a container holding a single
        // toast merged nothing: the stack drew as separate chips.
        const Stack = containerized ? GlassContainer : View;
        // The collapsed stack counts live toasts only. A leaving or pushed-out
        // toast still takes its place in the layout until it unmounts, but it
        // is not the front: counting it tucked the new front away behind a
        // toast that was fading out. It is pinned at the front edge instead.
        const liveIndex = new Map<string, number>();
        bucket.forEach((t) => {
          if (t.visible && !t.queued) liveIndex.set(t.id, liveIndex.size);
        });
        const shifts = collapsed
          ? stackShiftsFor(
              bucket.map((t) => heights.current.get(t.id) ?? ASSUMED_TOAST_HEIGHT),
              bucket.map((t) => liveIndex.get(t.id)),
              resolvedGap,
              anchoredTop,
            )
          : undefined;

        // A bottom stack sits where it would with no keyboard up, and the
        // keyboard lifts it with a transform that glides alongside it.
        const lift = candidate === 'banner-bottom' ? keyboard.banner : anchoredTop ? undefined : keyboard.stack;

        return (
          <StackFrame
            key={candidate}
            lift={lift}
            // Positions the stack. When the keyboard lifts it, only this view
            // changes: the toasts inside keep their props and do not re-render.
            style={[
              styles.stack,
              candidate === 'banner-top'
                ? { top: 0 }
                : candidate === 'banner-bottom'
                  ? { bottom: 0 }
                  : [
                      {
                        paddingLeft: insets.left + offset,
                        paddingRight: insets.right + offset,
                      },
                      candidate === 'center'
                        ? styles.center
                        : candidate === 'island'
                          ? { top: islandTop(insets.top) }
                          : anchoredTop
                            ? { top: insets.top + offset }
                            : { bottom: insets.bottom + offset },
                    ],
            ]}
          >
          <Stack
            {...(containerized ? { spacing: containerSpacing } : null)}
            pointerEvents="box-none"
            style={[
              {
                gap: resolvedGap,
                alignItems: special || isCenter(candidate as ToastPosition)
                  ? 'center'
                  : isRight(candidate as ToastPosition)
                    ? 'flex-end'
                    : 'flex-start',
                // column-reverse puts array index 0 (the newest toast) nearest
                // the anchored edge, which is the whole reason rht carries a
                // sign flip through its offset arithmetic.
                flexDirection:
                  anchoredTop === !reverseOrder ? 'column' : 'column-reverse',
              },
            ]}
          >
            {bucket.map((t, i) => {
              const live = liveIndex.get(t.id);
              const depth = live ?? 99;
              return (
              <ToastSlot
                key={t.id}
                toast={t}
                atTop={anchoredTop}
                reverseOrder={reverseOrder}
                // Always the resolved scheme: left to itself, small glass on
                // iOS 26 flips light or dark with the content behind it, while
                // the toast's text keeps the scheme's colour.
                colorScheme={scheme}
                glass={mergeGlass(glass, t.glass)}
                reduceTransparency={reduceTransparency}
                reduceMotion={reduceMotion}
                // Per-toast tokens win over the Toaster's. `useToastTheme` has
                // already folded in the light/dark base, so this only has to
                // layer the two override bags.
                theme={themeFor(t.theme)}
                panThreshold={panThreshold}
                onDismiss={handleDismiss}
                onPressIn={handlePressIn}
                onPressOut={handlePressOut}
                stack={
                  stacked
                    ? placementFor(
                        depth,
                        shifts?.[i] ?? 0,
                        collapsed && live !== undefined ? 1 - Math.min(live, 3) * STACK_SCALE_STEP : 1,
                        // A leaving toast hides its content too: behind the
                        // front, it showed through the glass.
                        collapsed && (live === undefined || live > 0),
                      )
                    : undefined
                }
                onMeasure={stacked ? handleMeasure : undefined}
                preset={preset}
                icons={icons}
                blur={blur}
                // Only an Undo countdown needs to know; passing it to every toast
                // would re-render them all whenever one is pressed.
                announce={announceToasts}
                paused={t.action?.countdown ? timersPaused : false}
                countdownEndsAt={t.action?.countdown ? countdownOf(t)?.endsAt : undefined}
                countdownTotal={t.action?.countdown ? countdownOf(t)?.total : undefined}
                edgeInset={
                  candidate === 'banner-top'
                    ? insets.top
                    : candidate === 'banner-bottom' && keyboardInset === 0
                      ? insets.bottom
                      : candidate === 'island' && hasDynamicIsland(insets.top)
                        ? DYNAMIC_ISLAND_HEIGHT
                        : 0
                }
              >
                {children}
              </ToastSlot>
              );
            })}
          </Stack>
          </StackFrame>
        );
      })}
    </View>
  );

  if (!ContainerComponent) return content;

  return (
    <ContainerComponent>
      <GestureHandlerRootView pointerEvents="box-none" style={StyleSheet.absoluteFill}>
        {content}
      </GestureHandlerRootView>
    </ContainerComponent>
  );
}

interface ToastSlotProps extends ToastBarContextValue {
  toast: Toast;
  /** The Toaster-level `glass` setting, already merged with the toast's own. */
  glass: boolean | GlassConfig;
  children?: (props: { toast: Toast; theme: ToastSlotProps['theme'] }) => React.ReactNode;
}

/** Picks the renderer for one toast: custom element, render prop, or the bar. */
const ToastSlot = React.memo(function ToastSlot({ toast, glass: toasterGlass, children, ...bar }: ToastSlotProps) {
  // Merged per render would be a new object whenever both levels set one, which
  // would hand the bar a new toast every time and defeat its memo.
  const glass = React.useMemo(() => toasterGlass, [glassKey(toasterGlass)]);
  const resolved = React.useMemo(
    () => (glass === toast.glass ? toast : { ...toast, glass }),
    [toast, glass],
  );
  const context = React.useMemo(() => bar, Object.values(bar));
  // `toast.custom` renders the caller's element as-is, with no bar, icon or
  // material — the react-hot-toast contract. It previously went through the
  // default bar like any other type, so a custom element was drawn inside a
  // glass pill next to a stray glyph.
  if (toast.type === 'custom') {
    return <CustomToast toast={toast} motion={bar.theme.motion} />;
  }

  // The Toaster-level `glass` setting is folded into the toast here (`resolved`
  // above). The bar reads `toast.glass`, so without this `<Toaster glass={false} />`
  // changed nothing at all: every toast still rendered on glass.
  //
  // `bar` is the one source of truth for what the Toaster resolves per toast.
  // The built-in bar takes it as props; a `<ToastBar>` rendered from the render
  // prop reads the same object from context, so it matches without being told.
  return children ? (
    <ToastBarContext.Provider value={context}>
      {children({ toast: resolved, theme: bar.theme })}
    </ToastBarContext.Provider>
  ) : (
    <ToastBar toast={resolved} {...bar} />
  );
});

/**
 * The blur setting, kept as the same object while its component and props are
 * unchanged, so an inline `blur={{ … }}` does not re-render every toast. Props
 * compare shallowly: a `blurTarget` ref is the same object from render to render.
 */
function useStableBlur(blur: ToastBlur | undefined): ToastBlur | undefined {
  const ref = React.useRef(blur);
  const prev = ref.current;
  const same =
    prev === blur ||
    (prev !== undefined &&
      blur !== undefined &&
      prev.component === blur.component &&
      shallowSame(prev.props, blur.props));
  if (!same) ref.current = blur;
  return ref.current;
}

function shallowSame(a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.is(a[k], b[k]));
}

/** A value-based key for a glass setting, so an equal object counts as unchanged. */
function glassKey(glass: boolean | GlassConfig): string {
  return typeof glass === 'object' ? JSON.stringify(glass) : String(glass);
}

/**
 * Placement and motion for a `toast.custom` element, and nothing else.
 *
 * Fades with the toast's `visible` flag rather than through an `exiting`
 * builder, so the fade runs during the store's exit window instead of after it.
 * A function message receives the toast, so a custom element can read
 * `visible` and run its own animation instead.
 */
function CustomToast({ toast: t, motion }: { toast: Toast; motion: ToastSlotProps['theme']['motion'] }) {
  // A toast pushed out by newer ones leaves like a dismissed one.
  const isVisible = t.visible && !t.queued;
  // Starts at 0 and is driven from an effect, so the first frame fades in
  // rather than appearing at full opacity.
  const opacity = useSharedValue(0);
  React.useEffect(() => {
    opacity.value = withTiming(isVisible ? 1 : 0, {
      duration: isVisible ? motion.enter : motion.exit,
      easing: isVisible ? motion.enterEasing : motion.exitEasing,
    });
  }, [isVisible, motion, opacity]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));

  return (
    <Animated.View
      layout={LinearTransition.duration(motion.queueShift).easing(motion.enterEasing)}
      pointerEvents="box-none"
      style={[styles.custom, t.style, style]}
    >
      {resolveValue(t.message, t)}
    </Animated.View>
  );
}

function mergeGlass(
  toasterGlass: ToasterProps['glass'],
  toastGlass: Toast['glass'],
): boolean | GlassConfig {
  if (toastGlass === false) return false;
  if (typeof toasterGlass === 'object' && typeof toastGlass === 'object') {
    return { ...toasterGlass, ...toastGlass };
  }
  return toastGlass ?? toasterGlass ?? true;
}

/**
 * The haptic a toast plays: its own choice, else the Toaster's map or switch,
 * else its type's default. `false` at the toast, or at the Toaster when the
 * toast has not asked, plays nothing.
 */
function hapticFor(t: Toast, toaster: ToasterProps['haptics']): ToastHaptic | undefined {
  if (t.haptics === false) return undefined;
  if (typeof t.haptics === 'string') return t.haptics;
  if (t.haptics !== true && toaster === false) return undefined;
  const map = typeof toaster === 'object' ? toaster : undefined;
  return map && t.type in map ? map[t.type] : DEFAULT_HAPTICS[t.type];
}

function dismiss(id: string, toasterId: string, reason: DismissReason): void {
  toast.dismiss(id, toasterId, reason);
}

function extractLabel(node: Toast['message']): string | undefined {
  if (typeof node === 'function') return undefined;
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) {
    const parts = node
      .map((child) =>
        typeof child === 'string' || typeof child === 'number' ? String(child) : undefined,
      )
      .filter(Boolean);
    return parts.length > 0 ? parts.join(' ') : undefined;
  }
  return undefined;
}

/**
 * How far the keyboard reaches up from the bottom of the screen, or 0 when it
 * leaves the safe-area inset in place.
 *
 * On iOS its height is measured from the screen's bottom edge, home indicator
 * included, so the stack sits `offset` above it. Taking the safe-area inset off
 * as well, as this once did, left a bottom toast 18pt under the keyboard. A
 * keyboard shorter than the inset (a floating or hardware one) leaves the inset
 * in place.
 *
 * On Android the height React Native reports is the IME inset less the system
 * bars' (`ReactRootView.checkForKeyboardEvents`), so the navigation bar is not
 * in it: the keyboard's top edge is that height plus the bar's inset. This once
 * took the inset off here and again in the lift, which left a bottom snackbar
 * twice the navigation bar's height under the keyboard.
 */
function keyboardReach(height: number, insetBottom: number): number {
  if (Platform.OS === 'ios') return height > insetBottom ? height : 0;
  return height > 0 ? height + insetBottom : 0;
}

/** Close to the curve UIKit moves the keyboard on. */
const KEYBOARD_EASING = Easing.bezier(0.2, 0.9, 0.3, 1);
/** Android's events arrive once the keyboard has moved, with no duration. */
const ANDROID_LIFT_MS = 200;

type KeyboardState = {
  /** The keyboard's height, for the layout that depends on it. */
  height: number;
  /** How far a bottom stack is lifted above where it sits with no keyboard. */
  stack: SharedValue<number>;
  /** How far a bottom banner is lifted. */
  banner: SharedValue<number>;
};

/**
 * Keyboard height, for lifting bottom-anchored stacks clear of it.
 *
 * The lift was once a change of `bottom`, which jumped the stack to its new
 * place while the keyboard was still sliding. It is now a transform, animated
 * on iOS over the keyboard's own duration from the will-events, so it moves
 * with the keyboard; Android only says once the keyboard has moved, so it
 * follows quickly after. The lift itself is animated, not the height, so the
 * stack never passes through the jump where the inset gives way to the
 * keyboard. Reduce Motion lands it at once.
 */
function useKeyboard(insetBottom: number, reduceMotion: boolean): KeyboardState {
  const [height, setHeight] = React.useState(0);
  const stack = useSharedValue(0);
  const banner = useSharedValue(0);
  const latest = React.useRef({ insetBottom, reduceMotion });
  latest.current = { insetBottom, reduceMotion };

  const lift = React.useCallback(
    (to: number, duration: number) => {
      const { insetBottom: inset, reduceMotion: still } = latest.current;
      const reach = keyboardReach(to, inset);
      const move = (target: number) =>
        duration > 0 && !still ? withTiming(target, { duration, easing: KEYBOARD_EASING }) : target;
      stack.value = move(reach > 0 ? reach - inset : 0);
      banner.value = move(reach);
    },
    [stack, banner],
  );

  React.useEffect(() => {
    const isIOS = Platform.OS === 'ios';
    const showEvent = isIOS ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = isIOS ? 'keyboardWillHide' : 'keyboardDidHide';
    const durationOf = (event: { duration?: number } | undefined) =>
      isIOS ? (event?.duration ?? 250) : ANDROID_LIFT_MS;

    const show = Keyboard.addListener(showEvent, (event) => {
      lift(event.endCoordinates.height, durationOf(event));
      setHeight(event.endCoordinates.height);
    });
    const hide = Keyboard.addListener(hideEvent, (event) => {
      lift(0, durationOf(event));
      setHeight(0);
    });

    return () => {
      show.remove();
      hide.remove();
    };
  }, [lift]);

  // A new inset (the device turned) moves the lift at once.
  const heightRef = React.useRef(height);
  heightRef.current = height;
  React.useEffect(() => {
    lift(heightRef.current, 0);
  }, [insetBottom, lift]);

  return { height, stack, banner };
}

/** A stack's positioning view, lifted clear of the keyboard when given a lift. */
function StackFrame({
  lift,
  style,
  children,
}: {
  lift: SharedValue<number> | undefined;
  style: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  return lift ? (
    <LiftedFrame lift={lift} style={style}>
      {children}
    </LiftedFrame>
  ) : (
    <View pointerEvents="box-none" style={style}>
      {children}
    </View>
  );
}

function LiftedFrame({
  lift,
  style,
  children,
}: {
  lift: SharedValue<number>;
  style: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const lifted = useAnimatedStyle(() => ({ transform: [{ translateY: -lift.value }] }));
  return (
    <Animated.View pointerEvents="box-none" style={[style, lifted]}>
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {
    // Above everything, matching rht's z-index 9999 without needing one.
    zIndex: 9999,
    elevation: 9999,
  },
  custom: {
    alignItems: 'center',
  },
  // A HUD's stack fills the screen and centres it.
  center: {
    top: 0,
    bottom: 0,
    justifyContent: 'center',
  },
  stack: {
    position: 'absolute',
    left: 0,
    right: 0,
    // Set per stack from `offset`, so an edge-anchored toast keeps the same
    // inset from the side as from the top or bottom.
  },
});