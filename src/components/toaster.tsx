import * as React from 'react';
import { Keyboard, Platform, StyleSheet, View, useColorScheme } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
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
import { animationMotion, materialTheme, presetVisibleToasts, resolvePreset } from '../core/presets';
import type { ToastAnimation, ToasterPreset } from '../core/presets';
import { dropProgress } from '../core/progress';
import { useToaster, useToasterCleanup } from '../core/use-toaster';
import { toast } from '../core/toast';
import type { DropPolicy } from '../core/store';
import { useToastTheme, mergeTheme } from '../theme/tokens';
import { useReduceMotion, useReduceTransparency, useScreenReaderEnabled, announce } from '../utils/a11y';
import { DEFAULT_HAPTICS, triggerToastHaptic } from '../utils/haptics';
import { ToastBar, ToastBarContext } from './toast-bar';
import type { ToastBarContextValue, ToastIcons } from './toast-bar';
import { useToastMotion } from './toast-motion';
import type { HeightsValue } from './toast-motion';
import { STACK_PEEK, stackDirection } from '../core/stack-math';
import type { StackAnchor } from '../core/stack-math';
import { reducedMotion } from '../core/defaults';
import { resolveValue, toastSlot } from '../core/store';
import Animated, {
  Easing,
  runOnUI,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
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
   * Gap between toasts in px. Default 14.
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
   * their edges. A tap fans the stack out; it folds back after a moment.
   * Default true; `false` lays the toasts out as a list.
   *
   * A list while a screen reader is running, which needs every toast's content.
   * With `reverseOrder` the oldest toast is the front of the stack.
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

/** How long a fanned-out stack stays open without interaction, in ms. */
const STACK_COLLAPSE_DELAY = 2500;

const NO_AHEAD: readonly string[] = [];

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
  stacked = true,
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

  // Reduce Motion gets its own motion config rather than a global "skip
  // animations" flag, so a reduced-motion user still gets the reflow and the
  // dismissal, just without the flight: the dismissal is the feedback.
  const effectiveTheme = React.useMemo(
    () => (reduceMotion ? { ...theme, motion: reducedMotion(theme.motion) } : theme),
    [theme, reduceMotion],
  );

  const { toasts, pending, startPause, endPause, paused: timersPaused, countdownOf } = useToaster({
    toastOptions,
    toasterId,
    toastLimit,
    visibleToasts: visibleToasts ?? presetVisibleToasts(preset),
    maxPending,
    dropPolicy,
    defaultPosition: position,
    paused,
    // The exit has to finish before the unmount, so the live duration is used.
    exitDuration: effectiveTheme.motion.exit,
    motion: effectiveTheme.motion,
  });

  useToasterCleanup({ toasterId });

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

  const motionRef = React.useRef(effectiveTheme.motion);
  motionRef.current = effectiveTheme.motion;

  // Per bucket: toasts front first, each with its place, the live toasts ahead
  // of it and the z it draws at. React owns the order; the UI thread owns the
  // geometry (see toast-motion.tsx).
  const grouped = React.useMemo(() => {
    const map = new Map<Bucket, Toast[]>();
    for (const candidate of BUCKETS) map.set(candidate, []);

    toasts.forEach((t) => {
      const bucket = map.get(bucketOf(t, position));
      if (bucket) bucket.push(t);
    });

    return map;
  }, [toasts, position, preset]);

  // Arrays of ids keep their identity while their content is the same, so a
  // toast whose neighbours are unchanged gets the same prop and does not render.
  const aheadCache = React.useRef(new Map<string, readonly string[]>()).current;
  // The z a toast had while it was live; a leaving toast keeps it.
  const zOf = React.useRef(new Map<string, number>()).current;
  const stackLayout = React.useMemo(() => {
    const layout = new Map<Bucket, { items: StackItem[]; live: number }>();
    for (const candidate of BUCKETS) {
      const list = grouped.get(candidate) ?? [];
      if (list.length === 0) continue;
      // The front of the stack is the newest toast, or the oldest with `reverseOrder`.
      const ordered = reverseOrder ? [...list].reverse() : list;
      const liveIds: string[] = [];
      ordered.forEach((t) => {
        if (isLive(t)) liveIds.push(t.id);
      });
      const items = ordered.map((t): StackItem => {
        const index = liveIds.indexOf(t.id);
        if (index < 0) return { toast: t, index: -1, ahead: NO_AHEAD, z: zOf.get(t.id) ?? 0 };
        const key = liveIds.slice(0, index).join('|');
        let ahead = aheadCache.get(key);
        if (!ahead) {
          if (aheadCache.size >= 128) aheadCache.clear();
          ahead = liveIds.slice(0, index);
          aheadCache.set(key, ahead);
        }
        const z = 100 - index;
        zOf.set(t.id, z);
        return { toast: t, index, ahead, z };
      });
      layout.set(candidate, { items, live: liveIds.length });
    }
    return layout;
  }, [grouped, reverseOrder, aheadCache, zOf]);

  const mostLive = React.useMemo(() => {
    let most = 0;
    stackLayout.forEach(({ live }) => {
      most = Math.max(most, live);
    });
    return most;
  }, [stackLayout]);

  // The collapsed stack. A tap fans it out and holds the timers; it folds back
  // a moment after the last touch, or when fewer than two toasts are left.
  // Press-in alone only pauses the timers.
  const listMode = !stacked || screenReader;
  const [expanded, setExpanded] = React.useState(false);
  const expand = useSharedValue(listMode ? 1 : 0);
  const expandedRef = React.useRef(false);
  const listModeRef = React.useRef(listMode);
  listModeRef.current = listMode;
  const liveRef = React.useRef(new Map<Bucket, number>());
  liveRef.current = React.useMemo(() => {
    const live = new Map<Bucket, number>();
    stackLayout.forEach((value, key) => live.set(key, value.live));
    return live;
  }, [stackLayout]);
  const collapseTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const holding = React.useRef(false);
  const expandTarget = React.useRef(expand.value);

  const springExpand = React.useCallback(
    (to: number) => {
      if (expandTarget.current === to) return;
      expandTarget.current = to;
      const spring = motionRef.current.stackSpring;
      expand.value =
        spring.duration > 0
          ? withSpring(to, { duration: spring.duration, dampingRatio: spring.dampingRatio, overshootClamping: true })
          : to;
    },
    [expand],
  );
  const release = React.useCallback(() => {
    if (!holding.current) return;
    holding.current = false;
    endPause();
  }, [endPause]);
  const collapse = React.useCallback(() => {
    clearTimeout(collapseTimer.current);
    expandedRef.current = false;
    setExpanded(false);
    springExpand(0);
    release();
  }, [springExpand, release]);
  const scheduleCollapse = React.useCallback(() => {
    clearTimeout(collapseTimer.current);
    collapseTimer.current = setTimeout(collapse, STACK_COLLAPSE_DELAY);
  }, [collapse]);
  React.useEffect(() => () => clearTimeout(collapseTimer.current), []);

  // Fanned out whenever it is a list; otherwise as the tap left it. The shared
  // value is set directly in the tap handler too, so it starts on the same frame.
  const fanned = listMode || expanded;
  React.useEffect(() => {
    springExpand(fanned ? 1 : 0);
  }, [fanned, springExpand]);

  // Fewer than two live toasts is nothing to fan out.
  React.useEffect(() => {
    if (expanded && mostLive < 2) collapse();
  }, [expanded, mostLive, collapse]);
  React.useEffect(() => {
    if (listMode && expandedRef.current) collapse();
  }, [listMode, collapse]);

  const stackPresses = React.useRef(new Map<Bucket, () => boolean>()).current;
  const stackPressFor = (candidate: Bucket): (() => boolean) => {
    let press = stackPresses.get(candidate);
    if (!press) {
      press = () => {
        if (listModeRef.current || expandedRef.current || (liveRef.current.get(candidate) ?? 0) < 2) return false;
        expandedRef.current = true;
        springExpand(1);
        setExpanded(true);
        if (!holding.current) {
          holding.current = true;
          startPause();
        }
        scheduleCollapse();
        return true;
      };
      stackPresses.set(candidate, press);
    }
    return press;
  };

  const handlePressIn = React.useCallback(() => {
    startPause();
    clearTimeout(collapseTimer.current);
  }, [startPause]);
  const handlePressOut = React.useCallback(() => {
    endPause();
    if (expandedRef.current) scheduleCollapse();
  }, [endPause, scheduleCollapse]);

  // Heights are written by each toast on the UI thread; this drops the ones
  // that have left.
  const heights: HeightsValue = useSharedValue<Record<string, number>>({});
  const idsKey = toasts.map((t) => t.id).join('|');
  React.useEffect(() => {
    const keep = idsKey === '' ? [] : idsKey.split('|');
    runOnUI((ids: string[]) => {
      'worklet';
      heights.modify((record) => {
        'worklet';
        for (const id in record) {
          if (ids.indexOf(id) < 0) delete record[id];
        }
        return record;
      });
    })(keep);
  }, [idsKey, heights]);

  // Everything handed to a toast is kept stable, so ToastSlot's memo holds and
  // one toast's update re-renders that toast alone. Per-toast themes are cached
  // by the toast's own override object.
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
  const handleDismiss = React.useCallback(
    (id: string, reason: DismissReason) => dismiss(id, toasterId, reason),
    [toasterId],
  );

  // Where each bucket's toasts hang: absolute, at the anchor inset.
  const frames = React.useMemo(() => {
    const sides = { position: 'absolute', left: insets.left + offset, right: insets.right + offset } as const;
    return new Map<Bucket, ViewStyle>(
      BUCKETS.map((candidate) => {
        const frame: ViewStyle =
          candidate === 'banner-top'
            ? { position: 'absolute', left: 0, right: 0, top: 0 }
            : candidate === 'banner-bottom'
              ? { position: 'absolute', left: 0, right: 0, bottom: 0 }
              : candidate === 'center'
                ? { ...sides, top: '50%' }
                : candidate === 'island'
                  ? { ...sides, top: islandTop(insets.top) }
                  : isTop(candidate as ToastPosition)
                    ? { ...sides, top: insets.top + offset }
                    : { ...sides, bottom: insets.bottom + offset };
        return [candidate, frame];
      }),
    );
  }, [insets.left, insets.right, insets.top, insets.bottom, offset]);

  const keyboard = useKeyboard(insets.bottom, reduceMotion);
  const selectionHaptics = haptics !== false;

  const content = (
    <View
      // The whole tree is non-interactive except the toasts themselves, so a
      // toast can never swallow a tap meant for the screen behind it. rht does
      // the same with pointer-events: none on the container.
      pointerEvents="box-none"
      style={[StyleSheet.absoluteFill, styles.root, containerStyle]}
    >
      {BUCKETS.map((candidate) => {
        const placed = stackLayout.get(candidate);
        if (!placed) return null;

        const special = !POSITIONS.includes(candidate as ToastPosition);
        const anchor: StackAnchor =
          candidate === 'center' ? 'center' : candidate === 'banner-bottom' ? 'bottom' : special ? 'top' : isTop(candidate as ToastPosition) ? 'top' : 'bottom';
        const anchoredTop = stackDirection(anchor) > 0;
        const keyboardInset = keyboardReach(keyboard.height, insets.bottom);

        // A bottom stack sits where it would with no keyboard up, and the
        // keyboard lifts it with a transform that glides alongside it.
        const lift = candidate === 'banner-bottom' ? keyboard.banner : anchoredTop ? undefined : keyboard.stack;

        return (
          // Full-screen and untouchable itself, so touches stay inside the
          // parent's bounds on Android; the keyboard lifts this one view and
          // the toasts inside keep their props.
          <StackFrame key={candidate} lift={lift} style={StyleSheet.absoluteFill}>
            {placed.items.map(({ toast: t, index, ahead, z }) => (
              <ToastSlot
                key={t.id}
                toast={t}
                atTop={anchoredTop}
                anchor={anchor}
                index={index}
                aheadIds={ahead}
                // Only a toast behind the front reads it, so the front never
                // re-renders when the stack opens or folds.
                expanded={index <= 0 || fanned}
                heights={heights}
                expand={expand}
                gap={resolvedGap}
                peek={STACK_PEEK}
                frame={frames.get(candidate)}
                zIndex={z}
                onStackPress={listMode ? undefined : stackPressFor(candidate)}
                selectionHaptics={selectionHaptics}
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
            ))}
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

/** A toast's place in its bucket's stack. */
interface StackItem {
  toast: Toast;
  /** Among the live toasts, front 0; -1 while it leaves. */
  index: number;
  ahead: readonly string[];
  z: number;
}

/** Live: on screen and not on its way out. */
const isLive = (t: Toast): boolean => t.visible && !t.dismissed && !t.queued;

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
    return (
      <PlacedToast toast={toast} bar={bar}>
        {resolveValue(toast.message, toast)}
      </PlacedToast>
    );
  }

  // The Toaster-level `glass` setting is folded into the toast here (`resolved`
  // above). The bar reads `toast.glass`, so without this `<Toaster glass={false} />`
  // changed nothing at all: every toast still rendered on glass.
  //
  // `bar` is the one source of truth for what the Toaster resolves per toast.
  // The built-in bar takes it as props; a `<ToastBar>` rendered from the render
  // prop reads the same object from context, so it matches without being told.
  if (children) {
    const rendered = children({ toast: resolved, theme: bar.theme });
    // A bar places itself. Anything else the render prop returns is placed
    // here, in the toast's frame, like a custom toast.
    const isBar = React.isValidElement(rendered) && rendered.type === ToastBar;
    return (
      <ToastBarContext.Provider value={context}>
        {isBar ? rendered : <PlacedToast toast={toast} bar={bar}>{rendered}</PlacedToast>}
      </ToastBarContext.Provider>
    );
  }
  return (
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
 * Placement and motion for an element that draws its own surface (a
 * `toast.custom`, or a render prop's own element), and nothing else: it stacks,
 * enters and leaves like any toast. A function message receives the toast, so
 * a custom element can read `visible` and run its own animation as well.
 */
function PlacedToast({ toast: t, bar, children }: { toast: Toast; bar: ToastBarContextValue; children?: React.ReactNode }) {
  const { theme, anchor = 'top', index = 0, aheadIds = NO_AHEAD, heights, expand, frame, zIndex } = bar;
  const own = useSharedValue<Record<string, number>>({});
  const ownExpand = useSharedValue(1);
  const hidden = index > 0 && bar.expanded === false;
  const { transformStyle, contentStyle, measure } = useToastMotion({
    id: t.id,
    // A toast pushed out by newer ones leaves like a dismissed one.
    isVisible: t.visible && !t.queued,
    motion: theme.motion,
    anchor,
    reverseOrder: bar.reverseOrder,
    reduceMotion: bar.reduceMotion,
    index,
    aheadIds,
    heights: heights ?? own,
    expand: expand ?? ownExpand,
    gap: bar.gap ?? 14,
    peek: bar.peek ?? STACK_PEEK,
    hidden,
    panThreshold: 0,
    dismissible: false,
    allowRight: false,
    allowLeft: false,
    allowEdge: false,
    allowAway: false,
    edgeSign: anchor === 'bottom' ? 1 : -1,
    onSwipe: noopSwipe,
  });
  const origin = anchor === 'bottom' ? 'center bottom' : 'center top';

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[frame ?? styles.custom, { alignItems: 'center', transformOrigin: origin }, zIndex === undefined ? null : { zIndex }, transformStyle]}
    >
      <Animated.View
        pointerEvents="box-none"
        onLayout={(event) => measure(event.nativeEvent.layout.height)}
        importantForAccessibility={hidden ? 'no-hide-descendants' : undefined}
        accessibilityElementsHidden={hidden}
        style={[styles.custom, t.style, contentStyle]}
      >
        {children}
      </Animated.View>
    </Animated.View>
  );
}

const noopSwipe = () => {};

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
});