import * as React from 'react';
import { Platform } from 'react-native';
import {
  Easing,
  cancelAnimation,
  runOnJS,
  runOnUI,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { Gesture } from 'react-native-gesture-handler';
import type { MotionConfig } from '../core/types';
import { scaleFarEdgeShift, stackDirection, stackItemFrom } from '../core/stack-math';
import type { StackAnchor } from '../core/stack-math';

/**
 * Placement, entrance, exit and gestures of one toast, all on the UI thread.
 *
 * Three things move a toast, each with one owner:
 * - the stack puts it at `y`/`scale` from stack-math, springing to a new place
 *   whenever the live order or a measured height changes;
 * - presence (0 off screen, 1 settled) carries its enter and exit;
 * - the finger carries it while it is dragged.
 * They meet in one transform, so nothing fights over it.
 */

/** A short, barely bouncing spring, close to SwiftUI's `.snappy`. */
const SNAP_BACK = { duration: 320, dampingRatio: 0.82 } as const;

/** Below Android's 8dp touch slop, so a toast's drag wins over a scroll view behind it. */
const ANDROID_SLOP = 6;

/** The icon sinks to this scale while the toast is off screen. */
const ICON_REST_SCALE = 0.85;

/** Where a type change pops the icon in from. */
const ICON_POP_FROM = 0.8;

/** Vertical swipes need a shorter distance than sideways ones: a toast is short. */
const VERTICAL_THRESHOLD = 44;

/** The Fabric opacity revert only affects Android; elsewhere the animated value stays. */
const REVERTS_ANIMATED_OPACITY = Platform.OS === 'android';

/** Natural heights of every toast of a Toaster, by id. Written on the UI thread only. */
export type HeightsValue = SharedValue<Record<string, number>>;

type Spring = MotionConfig['stackSpring'];

/** A spring to `target`, or `target` itself when the spring has no duration (reduce motion). */
function springTo(target: number, spring: Spring): number {
  'worklet';
  if (spring.duration <= 0) return target;
  return withSpring(target, { duration: spring.duration, dampingRatio: spring.dampingRatio, overshootClamping: true });
}

/**
 * Exit duration, shortened in proportion to the fling that caused it so the
 * toast keeps up with the gesture instead of drifting. 1800px/s is roughly a
 * deliberate flick and takes the full 25% off; nothing can take more.
 */
export function exitDurationFor(motion: MotionConfig, fling: number): number {
  const speed = Math.min(Math.abs(fling) / 1800, 1);
  return motion.exit * (1 - 0.25 * speed);
}

/**
 * Drag offset for a raw translation on one axis. A drag toward a direction
 * that does not dismiss resists elastically, so it never travels far enough to.
 */
function resistUnless(raw: number, allowPositive: boolean, allowNegative: boolean): number {
  'worklet';
  const allowed = raw >= 0 ? allowPositive : allowNegative;
  return allowed ? raw : raw * 0.35 * (1 / (1 + Math.abs(raw) * 0.02));
}

export interface ToastMotionInput {
  id: string;
  /** On screen and not leaving: drives presence. */
  isVisible: boolean;
  motion: MotionConfig;
  anchor: StackAnchor;
  reverseOrder: boolean;
  reduceMotion: boolean;
  /** Place among the live toasts, front 0; -1 while leaving or displaced. */
  index: number;
  /** Ids of the live toasts in front of this one, front first. Stable per content. */
  aheadIds: readonly string[];
  heights: HeightsValue;
  /** 0 collapsed, 1 fanned out. */
  expand: SharedValue<number>;
  gap: number;
  peek: number;
  /** Whether a screen-reader-visible toast may be tucked: true for a toast behind the front of a collapsed stack. */
  hidden: boolean;
  panThreshold: number;
  dismissible: boolean;
  /** Directions a swipe may dismiss. */
  allowRight: boolean;
  allowLeft: boolean;
  allowEdge: boolean;
  allowAway: boolean;
  /** Toward the anchored edge: -1 for a top toast, 1 for a bottom one. */
  edgeSign: number;
  /** Called, in JS, when a swipe dismisses the toast; receives the release speed in px/s. */
  onSwipe: (speed: number) => void;
  /** Called when a drag crosses the dismiss threshold, either way. Absent: no haptic. */
  onThreshold?: () => void;
}

export function useToastMotion({
  id,
  isVisible,
  motion,
  anchor,
  reverseOrder,
  reduceMotion,
  index,
  aheadIds,
  heights,
  expand,
  gap,
  peek,
  hidden,
  panThreshold,
  dismissible,
  allowRight,
  allowLeft,
  allowEdge,
  allowAway,
  edgeSign,
  onSwipe,
  onThreshold,
}: ToastMotionInput) {
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  // Which axis the current drag locked to: 0 undecided, 1 sideways, 2 vertical.
  const dragAxis = useSharedValue(0);
  // 1 while the drag is past the dismiss threshold, for the haptic tick.
  const crossed = useSharedValue(0);
  // 1 once a swipe has dismissed the toast: it leaves with the drag, so the
  // presence exit only fades.
  const swiped = useSharedValue(0);
  // 0 = off screen, 1 = settled. One clock for travel, scale and the content
  // fade, so enter and exit read as one motion rather than three.
  const presence = useSharedValue(0);
  const press = useSharedValue(1);
  const iconPop = useSharedValue(1);
  // Natural height, for the enter and exit travel.
  const natural = useSharedValue(0);

  // Where the stack puts this toast, collapsed (0) and fanned out (1). Each
  // value springs on its own to a new target; the animated styles mix the two
  // by `expand`, so the fan-out spring and a sibling-shift spring never stack.
  const y0 = useSharedValue(0);
  const y1 = useSharedValue(0);
  const s0 = useSharedValue(1);
  const h0 = useSharedValue(0);
  const h1 = useSharedValue(0);
  // 1 while this toast is behind the front: its content fades when collapsed.
  const tuck = useSharedValue(0);
  const placed = useSharedValue(false);
  const target = useSharedValue<number[]>([]);

  const inward = stackDirection(anchor);
  // Travel always points away from the stack's anchor: a top-anchored toast
  // enters from above, a bottom-anchored one rises from below.
  const direction = (anchor === 'bottom' ? 1 : -1) * (reverseOrder ? -1 : 1);
  // A centred toast is centred by half its own height, on the UI thread.
  const centred = anchor === 'center';
  const spring = motion.stackSpring;
  const springDuration = spring.duration;
  const springRatio = spring.dampingRatio;
  const queueShift = motion.queueShift;

  // Once the enter finishes, React is handed the settled state: on Android
  // (Reanimated on Fabric) a later commit can put the style's first value,
  // opacity 0, back after the animation has finished, leaving a promise toast
  // that loaded for a few seconds as an empty pill. With the animated style
  // detached once settled, React's own props carry the state.
  const [contentSettled, setContentSettled] = React.useState(false);
  // The same hand-back for a tucked toast's hidden content.
  const [tuckSettled, setTuckSettled] = React.useState(false);

  // The latest values the callbacks below read, so they can stay stable.
  const latest = React.useRef({ isVisible, motion });
  latest.current = { isVisible, motion };
  const measured = React.useRef(false);
  const lastHeight = React.useRef(-1);
  const flung = React.useRef(0);

  const enter = React.useCallback(() => {
    const m = latest.current.motion;
    presence.value = withTiming(1, { duration: m.enter, easing: m.enterEasing }, (finished) => {
      if (finished) runOnJS(setContentSettled)(true);
    });
  }, [presence]);

  // Writes this toast's natural height into the Toaster's record, on the UI
  // thread, with `modify` so two layouts in one tick cannot lose a write. The
  // toast stays invisible until its first height has landed, then enters.
  const measure = React.useCallback(
    (height: number) => {
      if (height === lastHeight.current) return;
      lastHeight.current = height;
      runOnUI((toastId: string, value: number) => {
        'worklet';
        natural.value = value;
        heights.modify((record) => {
          'worklet';
          record[toastId] = value;
          return record;
        });
      })(id, height);
      if (!measured.current) {
        measured.current = true;
        if (latest.current.isVisible) enter();
      }
    },
    [id, heights, natural, enter],
  );

  // Drives `presence` from the store's `visible` flag, so the exit plays during
  // the store's exit window while the toast is still mounted. `flung` is read
  // here, in the effect, never during render.
  const wasVisible = React.useRef(isVisible);
  React.useEffect(() => {
    const revived = isVisible && !wasVisible.current;
    wasVisible.current = isVisible;
    if (isVisible) {
      // Brought back by id while it left (a swiped-away loading toast whose
      // promise settled within the exit): the swipe carried it off screen, so
      // it enters from home instead of coming back out there.
      if (revived) {
        cancelAnimation(dragX);
        cancelAnimation(dragY);
        dragX.value = 0;
        dragY.value = 0;
        swiped.value = 0;
        flung.current = 0;
      }
      if (measured.current) enter();
    } else {
      setContentSettled(false);
      presence.value = withTiming(0, {
        duration: exitDurationFor(motion, flung.current),
        easing: motion.exitEasing,
      });
    }
  }, [isVisible, motion, presence, dragX, dragY, swiped, enter]);

  // Placement. Reads the Toaster's heights, so it runs when any toast's height
  // changes, and again when this toast's index or the toasts ahead of it change.
  // A leaving toast (index -1) is not retargeted: it plays its exit where it is.
  useAnimatedReaction(
    () => {
      'worklet';
      if (index < 0) return null;
      const record = heights.value;
      const own = record[id];
      if (own === undefined) return null;
      let ahead = 0;
      for (let i = 0; i < aheadIds.length; i++) ahead += record[aheadIds[i]!] ?? 0;
      const front = index === 0 ? own : (record[aheadIds[0]!] ?? own);
      const collapsed = stackItemFrom(index, front, ahead, own, gap, peek, 0);
      const fanned = stackItemFrom(index, front, ahead, own, gap, peek, 1);
      return [collapsed.y, fanned.y, collapsed.scale, collapsed.height, fanned.height, index > 0 ? 1 : 0];
    },
    (next) => {
      'worklet';
      if (next === null) return;
      const config = { duration: springDuration, dampingRatio: springRatio };
      if (!placed.value) {
        y0.value = next[0]!;
        y1.value = next[1]!;
        s0.value = next[2]!;
        h0.value = next[3]!;
        h1.value = next[4]!;
        tuck.value = next[5]!;
        target.value = next;
        placed.value = true;
        return;
      }
      const last = target.value;
      let same = last.length === next.length;
      for (let i = 0; same && i < next.length; i++) same = last[i] === next[i];
      if (same) return;
      target.value = next;
      y0.value = springTo(next[0]!, config);
      y1.value = springTo(next[1]!, config);
      s0.value = springTo(next[2]!, config);
      h0.value = springTo(next[3]!, config);
      h1.value = springTo(next[4]!, config);
      tuck.value = withTiming(next[5]!, { duration: queueShift });
    },
    [index, aheadIds, id, gap, peek, springDuration, springRatio, queueShift],
  );

  useAnimatedReaction(
    () => {
      'worklet';
      return REVERTS_ANIMATED_OPACITY && tuck.value >= 1 && expand.value <= 0;
    },
    (settled, previous) => {
      'worklet';
      if (settled !== (previous ?? false)) runOnJS(setTuckSettled)(settled);
    },
    [],
  );

  /**
   * TRANSFORM ONLY. No opacity here.
   *
   * This view is an ancestor of the glass material, and a Liquid Glass view
   * stops rendering at all when cumulative opacity on it or an ancestor reaches
   * zero. The fade lives on `contentStyle`, inside the glass.
   */
  const transformStyle = useAnimatedStyle(() => {
    const e = expand.value;
    const y = y0.value + (y1.value - y0.value) * e;
    const stackScale = s0.value + (1 - s0.value) * e;
    const surfaceH = h0.value + (h1.value - h0.value) * e;
    const p = presence.value;
    // A swiped toast is carried off by the drag: presence only fades it.
    const away = swiped.value === 1;
    // Enter and exit travel differently on purpose (see MotionConfig).
    const travel = away ? 0 : isVisible ? motion.enterTranslate : motion.exitTranslate;
    const from = away ? 1 : isVisible ? motion.enterScale : motion.exitScale;
    const place = inward * (y + scaleFarEdgeShift(surfaceH, stackScale));
    const centre = centred ? -natural.value / 2 : 0;

    return {
      transform: [
        { translateX: dragX.value },
        { translateY: place + centre + direction * natural.value * travel * (1 - p) + dragY.value },
        // Scaled about the anchored edge; see `scaleFarEdgeShift`.
        { scale: (from + (1 - from) * p) * stackScale * press.value },
      ],
    };
  });

  // The surface layer's height: the front toast's while tucked, its own when
  // fanned out, on the same spring as the offset.
  const layerStyle = useAnimatedStyle(() => ({
    height: h0.value + (h1.value - h0.value) * expand.value,
  }));

  // Clamped because the enter curve overshoots: content may not exceed full
  // opacity. Tucked content fades with the stack, never the glass.
  const contentStyle = useAnimatedStyle(() => ({
    opacity: Math.min(Math.max(presence.value, 0), 1) * (1 - tuck.value * (1 - Math.min(Math.max(expand.value, 0), 1))),
  }));

  // The icon rides the content's own clock, on transform alone.
  const iconStyle = useAnimatedStyle(() => ({
    transform: [{ scale: (ICON_REST_SCALE + (1 - ICON_REST_SCALE) * Math.min(Math.max(presence.value, 0), 1)) * iconPop.value }],
  }));

  // A type change in place (loading to success) pops the glyph.
  const { iconPop: iconPopMs, iconPopDelay, iconEasing } = motion;
  const popRef = React.useRef({ type: undefined as string | undefined });
  const popIcon = React.useCallback(
    (type: string) => {
      const previous = popRef.current.type;
      popRef.current.type = type;
      if (previous === undefined || previous === type || reduceMotion || !latest.current.isVisible) return;
      iconPop.value = ICON_POP_FROM;
      iconPop.value = withDelay(iconPopDelay, withTiming(1, { duration: iconPopMs, easing: iconEasing }));
    },
    [iconPop, iconPopMs, iconPopDelay, iconEasing, reduceMotion],
  );

  const pressIn = React.useCallback(() => {
    const m = latest.current.motion;
    press.value = withTiming(m.pressScale, { duration: m.pressIn, easing: Easing.out(Easing.quad) });
  }, [press]);
  const pressOut = React.useCallback(() => {
    press.value = springTo(1, latest.current.motion.stackSpring);
  }, [press]);

  const exitMs = motion.exit;
  const exitEasing = motion.exitEasing;
  const hasTick = onThreshold !== undefined;
  // Which way each end of the vertical axis may dismiss.
  //
  // Declared before the gesture chain on purpose. The Reanimated Babel plugin
  // captures each callback's closure at the `.onUpdate()` call site, and
  // block-scoping lowers `const`s to `var`s; read after that point they are
  // `undefined`, every comparison becomes NaN, and the elastic-resistance
  // branch silently never runs.
  const allowDown = edgeSign > 0 ? allowEdge : allowAway;
  const allowUp = edgeSign > 0 ? allowAway : allowEdge;
  const verticalLimit = Math.min(panThreshold, VERTICAL_THRESHOLD);

  const swipeAway = React.useCallback(
    (speed: number) => {
      flung.current = speed;
      onSwipe(speed);
    },
    [onSwipe],
  );

  /**
   * Drag physics.
   *
   * Dragging *against* the toast's dismissal direction resists elastically
   * rather than dismissing: a top-anchored toast dragged upward is pushing it
   * back toward where it came from. The fling velocity is kept so the exit is
   * shortened in proportion: a hard throw should not sit through the full
   * deceleration after the finger has already let go.
   *
   * The gesture must survive re-renders. Touching a toast pauses the queue and
   * the pan activating cancels that press, and each of those re-renders the
   * bar; a fresh `Gesture.Pan()` per render was re-attached mid-drag, which on
   * Android cancelled the drag and snapped the toast back. So it is memoized
   * on stable inputs.
   */
  const pan = React.useMemo(
    () =>
      Gesture.Pan()
        .enabled(panThreshold > 0 && dismissible)
        // On Android a native ScrollView behind the toast also bids for the
        // drag, and it activates at the system touch slop (8dp). A 12dp
        // threshold lost every vertical race there, so a swipe up or down
        // scrolled the screen instead. 6dp claims the drag first; it is still
        // well beyond the jitter of a tap.
        .activeOffsetX(Platform.OS === 'android' ? [-ANDROID_SLOP, ANDROID_SLOP] : [-12, 12])
        .activeOffsetY(Platform.OS === 'android' ? [-ANDROID_SLOP, ANDROID_SLOP] : [-12, 12])
        .onStart(() => {
          dragAxis.value = 0;
          crossed.value = 0;
        })
        .onUpdate((event) => {
          // The drag locks to whichever axis it starts along, so a sideways
          // swipe never drifts vertically and a flick up never slides sideways.
          // It locks only once the finger has moved: on Android the first
          // update can arrive with no movement on either axis, and 0 >= 0
          // locked every drag sideways, so a vertical swipe was judged as a
          // horizontal one of 0 (found with an on-device gesture log).
          if (dragAxis.value === 0) {
            const ax = Math.abs(event.translationX ?? 0);
            const ay = Math.abs(event.translationY ?? 0);
            if (Math.max(ax, ay) < 2) return;
            dragAxis.value = ax >= ay ? 1 : 2;
          }
          let over = false;
          if (dragAxis.value === 1) {
            dragX.value = resistUnless(event.translationX, allowRight, allowLeft);
            over = (event.translationX >= 0 ? allowRight : allowLeft) && Math.abs(event.translationX) > panThreshold;
          } else {
            dragY.value = resistUnless(event.translationY, allowDown, allowUp);
            over = (event.translationY >= 0 ? allowDown : allowUp) && Math.abs(event.translationY) > verticalLimit;
          }
          // A tick as the drag passes the point where letting go dismisses,
          // and again if it comes back under.
          if (hasTick && over !== (crossed.value === 1)) {
            crossed.value = over ? 1 : 0;
            runOnJS(onThreshold!)();
          }
        })
        .onEnd((event) => {
          // A fast flick on Android can activate and end with no update in
          // between, so no axis was ever chosen; a device probe saw a 55dp
          // flick up snap back as a sideways drag of 0. Choose it from the
          // release instead.
          if (dragAxis.value === 0) {
            dragAxis.value = Math.abs(event.translationX ?? 0) >= Math.abs(event.translationY ?? 0) ? 1 : 2;
          }
          crossed.value = 0;
          if (dragAxis.value === 2) {
            // A toast is short, so the vertical distance is shorter too: about
            // two thirds of its own height, or a flick in an allowed direction.
            const travel = resistUnless(event.translationY, allowDown, allowUp);
            dragY.value = travel;
            const sign = Math.sign(travel || event.velocityY);
            const allowed = sign === edgeSign ? allowEdge : allowAway;
            const farEnough = allowed && Math.abs(travel) > verticalLimit;
            const fastEnough = allowed && event.velocityY * sign > 600;
            if (farEnough || fastEnough) {
              const speed = Math.min(Math.abs(event.velocityY) / 1800, 1);
              swiped.value = 1;
              dragY.value = withTiming(travel + sign * (natural.value + 160), {
                duration: exitMs * (1 - 0.25 * speed),
                easing: exitEasing,
              });
              runOnJS(swipeAway)(Math.abs(event.velocityY));
            } else {
              // Back home on a spring that carries the finger's speed, as
              // UIKit settles a dragged view, rather than on a fixed curve.
              dragY.value = withSpring(0, { ...SNAP_BACK, velocity: event.velocityY });
            }
            return;
          }

          // Judged on the release event's own translation, not the last
          // update's. A quick swipe can deliver only a few updates before the
          // finger lifts (on Android, three updates reached 18px of a 135px
          // swipe), and reading `dragX` dismissed nothing and snapped it back.
          const travel = resistUnless(event.translationX, allowRight, allowLeft);
          dragX.value = travel;
          const sign = Math.sign(travel || event.velocityX);
          const allowed = sign > 0 ? allowRight : allowLeft;
          const farEnough = allowed && Math.abs(travel) > panThreshold;
          const fastEnough = allowed && Math.abs(event.velocityX) > 900 && Math.sign(event.velocityX) === sign;

          if (farEnough || fastEnough) {
            // Carry the toast off screen from where the finger left it, on a
            // timing: assigned directly, the 500px jump would happen in a
            // single frame and the toast would teleport instead of leaving.
            const speed = Math.min(Math.abs(event.velocityX) / 1800, 1);
            swiped.value = 1;
            dragX.value = withTiming(travel + (sign || 1) * 500, {
              duration: exitMs * (1 - 0.25 * speed),
              easing: exitEasing,
            });
            // Gesture callbacks run on the UI thread; the dismissal lives in
            // the JS store, so it has to hop threads explicitly.
            runOnJS(swipeAway)(Math.abs(event.velocityX));
          } else {
            dragX.value = withSpring(0, { ...SNAP_BACK, velocity: event.velocityX });
          }
        }),
    [
      panThreshold,
      dismissible,
      allowRight,
      allowLeft,
      allowDown,
      allowUp,
      allowEdge,
      allowAway,
      edgeSign,
      verticalLimit,
      hasTick,
      onThreshold,
      dragX,
      dragY,
      dragAxis,
      crossed,
      swiped,
      natural,
      exitMs,
      exitEasing,
      swipeAway,
    ],
  );

  return {
    pan,
    transformStyle,
    layerStyle,
    contentStyle,
    iconStyle,
    contentSettled,
    tuckSettled: hidden && tuckSettled,
    measure,
    popIcon,
    pressIn,
    pressOut,
    /** How long the exit lasts for the fling that caused it, for the glass. */
    exitMsFor: () => exitDurationFor(motion, flung.current),
  };
}
