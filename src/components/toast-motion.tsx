import * as React from 'react';
import { Platform } from 'react-native';
import {
  Easing,
  cancelAnimation,
  makeMutable,
  runOnJS,
  runOnUI,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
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

/** Vertical swipes need a shorter distance than sideways ones: a toast is short. */
const VERTICAL_THRESHOLD = 44;

/** The Fabric opacity revert only affects Android; elsewhere the animated value stays. */
const REVERTS_ANIMATED_OPACITY = Platform.OS === 'android';

/**
 * Bits of a toast's `flags`, one shared value for the state only the UI thread
 * writes: the drag's axis (0 undecided, 1 sideways, 2 vertical), whether the
 * drag is past the dismiss threshold, whether a swipe dismissed it, and
 * whether it has been placed. Four shared values per toast were four objects
 * both threads hold, for state that changes a few times in a toast's life.
 */
const AXIS = 3;
const CROSSED = 4;
const SWIPED = 8;
const PLACED = 16;

/** Natural heights of every toast of a Toaster, by id. Written on the UI thread only. */
export type HeightsValue = SharedValue<Record<string, number>>;

/** Where a live toast stands in its stack. */
export interface StackSlot {
  /** Among the live toasts, front 0; -1 while it leaves. */
  index: number;
  /** Ids of the live toasts in front of it, front first. */
  ahead: string[];
}

/**
 * The slot of every toast of a Toaster, by id. The Toaster writes it once per
 * commit, so a toast being added or removed re-renders no other toast: each
 * reads its own entry on the UI thread.
 */
export type SlotsValue = SharedValue<Record<string, StackSlot>>;

/** The stack of a toast placed on its own. */
export interface OwnStack {
  heights: HeightsValue;
  slots: SlotsValue;
  expand: SharedValue<number>;
}

/**
 * A stack of one, for a toast with no Toaster around it: it keeps its own
 * heights and stays fanned out. Created only when `needed`, so a toast inside
 * a Toaster (nearly all of them) holds three fewer shared values.
 */
export function useOwnStack(id: string, needed: boolean): OwnStack | null {
  const ref = React.useRef<OwnStack | null>(null);
  if (needed && ref.current === null) {
    ref.current = {
      heights: makeMutable<Record<string, number>>({}),
      slots: makeMutable<Record<string, StackSlot>>({ [id]: { index: 0, ahead: [] } }),
      expand: makeMutable(1),
    };
  }
  return ref.current;
}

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

// Positions in a placement vector.
const Y_COLLAPSED = 0;
const Y_FANNED = 1;
const SCALE = 2;
const HEIGHT_COLLAPSED = 3;
const HEIGHT_FANNED = 4;
const TUCK = 5;
const PLACE_NONE = [0, 0, 1, 0, 0, 0];

/** One entry of a placement, `k` of the way from `from` to `to`. */
function placedAt(from: number[], to: number[], k: number, at: number): number {
  'worklet';
  const a = from[at]!;
  return a + (to[at]! - a) * k;
}

/** The surface layer's height, collapsed and fanned mixed by `expand`. */
function surfaceHeight(from: number[], to: number[], k: number, expand: number): number {
  'worklet';
  const collapsed = placedAt(from, to, k, HEIGHT_COLLAPSED);
  return collapsed + (placedAt(from, to, k, HEIGHT_FANNED) - collapsed) * expand;
}

/** Content opacity: the enter and exit clock, less the fade of a toast tucked behind the front. */
function contentOpacity(presence: number, tuck: number, expand: number): number {
  'worklet';
  return Math.min(Math.max(presence, 0), 1) * (1 - tuck * (1 - Math.min(Math.max(expand, 0), 1)));
}

export interface ToastMotionInput {
  id: string;
  /** On screen and not leaving: drives presence. */
  isVisible: boolean;
  motion: MotionConfig;
  anchor: StackAnchor;
  reverseOrder: boolean;
  slots: SlotsValue;
  heights: HeightsValue;
  /** 0 collapsed, 1 fanned out. */
  expand: SharedValue<number>;
  gap: number;
  peek: number;
  /**
   * Which animated styles this toast carries, fixed for the life of the
   * instance (a change remounts it):
   * - `liquid`: the surface is Liquid Glass, which must never sit under an
   *   opacity, so presence fades the content alone. Otherwise presence fades
   *   the whole toast on the transform wrapper and the content has none.
   * - `stacked`: the toast may be tucked, so it has a surface layer that is
   *   clamped to the front's height, and content that fades when tucked.
   */
  liquid: boolean;
  stacked: boolean;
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
  slots,
  heights,
  expand,
  gap,
  peek,
  liquid,
  stacked,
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
  // AXIS, CROSSED, SWIPED and PLACED (see above). Written on the UI thread
  // only, so no read-modify-write can race. A swiped toast leaves with the
  // drag, so the presence exit only fades it.
  const flags = useSharedValue(0);
  // 0 = off screen, 1 = settled. One clock for travel, scale and the content
  // fade, so enter and exit read as one motion rather than three.
  const presence = useSharedValue(0);
  const press = useSharedValue(1);
  // `isVisible`, for the UI thread: the placement reaction starts the enter,
  // and the transform picks its enter or exit travel from it.
  const live = useSharedValue(isVisible);
  // Its natural height, for the enter and exit travel, is its entry in
  // `heights`: the record keeps it until the toast unmounts.

  // Where the stack puts this toast: `to` is the target and `from` where it
  // was when the target last changed, both holding [y collapsed, y fanned,
  // scale, height collapsed, height fanned, tucked]. One spring (`settle`)
  // carries a retarget from one to the other, from wherever it had got to; the
  // animated styles mix collapsed and fanned by `expand`, so the fan-out spring
  // and a sibling-shift spring never stack.
  const from = useSharedValue<number[]>(PLACE_NONE);
  const to = useSharedValue<number[]>(PLACE_NONE);
  // 0 at `from`, 1 at `to`: the one spring a retarget starts.
  const settle = useSharedValue(1);

  const inward = stackDirection(anchor);
  // Travel always points away from the stack's anchor: a top-anchored toast
  // enters from above, a bottom-anchored one rises from below.
  const direction = (anchor === 'bottom' ? 1 : -1) * (reverseOrder ? -1 : 1);
  // A centred toast is centred by half its own height, on the UI thread.
  const centred = anchor === 'center';
  const spring = motion.stackSpring;
  const springDuration = spring.duration;
  const springRatio = spring.dampingRatio;
  const { enter: enterMs, enterEasing, enterTranslate, exitTranslate, enterScale, exitScale } = motion;

  // Once the enter finishes, React is handed the settled state: on Android
  // (Reanimated on Fabric) a later commit can put the style's first value,
  // opacity 0, back after the animation has finished, leaving a promise toast
  // that loaded for a few seconds as an empty pill. With the animated style
  // detached once settled, React's own props carry the state.
  const [contentSettled, setContentSettled] = React.useState(false);
  // The same hand-back for a tucked toast's hidden content.
  const [tuckSettled, setTuckSettled] = React.useState(false);
  // Whether handing the settled state to React changes anything. On Liquid
  // Glass in a stack on iOS it does not (the wrapper never fades and the
  // content style stays attached), and the render it cost was one per toast.
  const settleMatters = !liquid || REVERTS_ANIMATED_OPACITY || !stacked;

  // The latest values the callbacks below read, so they can stay stable.
  const latest = React.useRef({ isVisible, motion });
  latest.current = { isVisible, motion };
  const measured = React.useRef(false);
  const lastHeight = React.useRef(-1);
  const flung = React.useRef(0);

  // The first enter starts on the UI thread, in the placement reaction, once
  // the toast has both a slot and a height. This one brings back a toast that
  // was leaving.
  const enter = React.useCallback(() => {
    const m = latest.current.motion;
    presence.value = withTiming(1, { duration: m.enter, easing: m.enterEasing }, (finished) => {
      if (finished && settleMatters) runOnJS(setContentSettled)(true);
    });
  }, [presence, settleMatters]);

  // Writes this toast's natural height into the Toaster's record, on the UI
  // thread, with `modify` so two layouts in one tick cannot lose a write. The
  // toast stays invisible until the placement reaction has this height and a slot.
  const measure = React.useCallback(
    (height: number) => {
      if (height === lastHeight.current) return;
      lastHeight.current = height;
      runOnUI((toastId: string, value: number) => {
        'worklet';
        heights.modify((record) => {
          'worklet';
          record[toastId] = value;
          return record;
        });
      })(id, height);
      measured.current = true;
    },
    [id, heights],
  );

  // Drives `presence` from the store's `visible` flag, so the exit plays during
  // the store's exit window while the toast is still mounted. `flung` is read
  // here, in the effect, never during render.
  const wasVisible = React.useRef(isVisible);
  React.useEffect(() => {
    live.value = isVisible;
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
        runOnUI(() => {
          'worklet';
          flags.value = flags.value & ~SWIPED;
        })();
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
  }, [isVisible, motion, presence, live, dragX, dragY, flags, enter]);

  // Placement. Reads this toast's slot and the Toaster's heights, so it runs
  // when either changes and no render is involved. A leaving toast (index -1)
  // is not retargeted: it plays its exit where it is. The first placement also
  // starts the enter, so nothing draws before both the slot and the height
  // have landed.
  useAnimatedReaction(
    () => {
      'worklet';
      const slot = slots.value[id];
      if (slot === undefined || slot.index < 0) return null;
      const record = heights.value;
      const own = record[id];
      if (own === undefined) return null;
      if ((flags.value & PLACED) === 0 && !live.value) return null;
      const index = slot.index;
      const ahead = slot.ahead;
      let aheadHeight = 0;
      for (let i = 0; i < ahead.length; i++) aheadHeight += record[ahead[i]!] ?? 0;
      const front = index === 0 ? own : (record[ahead[0]!] ?? own);
      const collapsed = stackItemFrom(index, front, aheadHeight, own, gap, peek, 0);
      const fanned = stackItemFrom(index, front, aheadHeight, own, gap, peek, 1);
      return [collapsed.y, fanned.y, collapsed.scale, collapsed.height, fanned.height, index > 0 ? 1 : 0];
    },
    (next) => {
      'worklet';
      if (next === null) return;
      if ((flags.value & PLACED) === 0) {
        from.value = next;
        to.value = next;
        settle.value = 1;
        flags.value = flags.value | PLACED;
        presence.value = withTiming(1, { duration: enterMs, easing: enterEasing }, (finished) => {
          if (finished && settleMatters) runOnJS(setContentSettled)(true);
        });
        return;
      }
      const last = to.value;
      let same = last.length === next.length;
      for (let i = 0; same && i < next.length; i++) same = last[i] === next[i];
      if (same) return;
      // Start from where the toast is now, so a retarget mid-spring carries on
      // from the frame the eye last saw.
      const now = from.value.slice();
      const t = settle.value;
      for (let i = 0; i < now.length; i++) now[i] = now[i]! + (last[i]! - now[i]!) * t;
      from.value = now;
      to.value = next;
      settle.value = 0;
      settle.value = springTo(1, { duration: springDuration, dampingRatio: springRatio });
    },
    [id, gap, peek, springDuration, springRatio, enterMs, enterEasing, settleMatters],
  );

  // Only where Fabric reverts an animated opacity (Android), and only in a
  // stack: elsewhere this mapper re-ran on every frame of every stack spring
  // to compute `false`. Both conditions are fixed for the instance.
  if (REVERTS_ANIMATED_OPACITY && stacked) {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useAnimatedReaction(
      () => {
        'worklet';
        return placedAt(from.value, to.value, settle.value, TUCK) >= 1 && expand.value <= 0;
      },
      (settled, previous) => {
        'worklet';
        if (settled !== (previous ?? false)) runOnJS(setTuckSettled)(settled);
      },
      [],
    );
  }

  // Presence fades the whole toast here, except on Liquid Glass: this view is
  // an ancestor of the material, and a Liquid Glass view stops rendering at all
  // when cumulative opacity on it or an ancestor reaches zero. There the fade
  // lives on `contentStyle`, inside the glass. Once the enter has settled the
  // opacity is handed back to React (see `contentSettled`).
  const wrapperFades = !liquid && !contentSettled;
  const transformStyle = useAnimatedStyle(() => {
    const e = expand.value;
    const f = from.value;
    const g = to.value;
    const k = settle.value;
    const y0 = placedAt(f, g, k, Y_COLLAPSED);
    const y = y0 + (placedAt(f, g, k, Y_FANNED) - y0) * e;
    const s0 = placedAt(f, g, k, SCALE);
    const stackScale = s0 + (1 - s0) * e;
    const surfaceH = surfaceHeight(f, g, k, e);
    const p = presence.value;
    // A swiped toast is carried off by the drag: presence only fades it.
    const away = (flags.value & SWIPED) !== 0;
    // Enter and exit travel differently on purpose (see MotionConfig).
    const entering = live.value;
    const travel = away ? 0 : entering ? enterTranslate : exitTranslate;
    const scaleFrom = away ? 1 : entering ? enterScale : exitScale;
    const place = inward * (y + scaleFarEdgeShift(surfaceH, stackScale));
    const natural = heights.value[id] ?? 0;
    const centre = centred ? -natural / 2 : 0;

    const transform = [
      { translateX: dragX.value },
      { translateY: place + centre + direction * natural * travel * (1 - p) + dragY.value },
      // Scaled about the anchored edge; see `scaleFarEdgeShift`.
      { scale: (scaleFrom + (1 - scaleFrom) * p) * stackScale * press.value },
    ];
    if (!wrapperFades) return { transform };
    return { transform, opacity: Math.min(Math.max(p, 0), 1) };
  });

  // The hooks below are called or skipped by `stacked` and `liquid`, which are
  // fixed for the life of the instance (the Toaster and the bar remount a toast
  // when either changes), so the order of hooks never changes between renders.

  // The surface layer's height: the front toast's while tucked, its own when
  // fanned out, on the same spring as the offset. A list never clamps, so it
  // has no layer style: the layer just fills.
  /* eslint-disable react-hooks/rules-of-hooks */
  const layerStyle = stacked
    ? useAnimatedStyle(() => ({ height: surfaceHeight(from.value, to.value, settle.value, expand.value) }))
    : undefined;

  // Clamped because the enter curve overshoots: content may not exceed full
  // opacity. Tucked content fades with the stack, never the surface. On Liquid
  // Glass the content also carries presence; elsewhere the wrapper does, and a
  // list has no content style at all.
  const contentStyle =
    liquid || stacked
      ? useAnimatedStyle(() => ({
          opacity: contentOpacity(liquid ? presence.value : 1, stacked ? placedAt(from.value, to.value, settle.value, TUCK) : 0, expand.value),
        }))
      : undefined;
  /* eslint-enable react-hooks/rules-of-hooks */
  // Handed back to React once the enter settles, always on Android (a later
  // commit can restore the style's first value there); elsewhere only where
  // nothing animates the opacity afterwards, which a stacked toast does.
  const contentDetached = contentSettled && (REVERTS_ANIMATED_OPACITY || !stacked);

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
          flags.value = flags.value & ~(AXIS | CROSSED);
        })
        .onUpdate((event) => {
          // The drag locks to whichever axis it starts along, so a sideways
          // swipe never drifts vertically and a flick up never slides sideways.
          // It locks only once the finger has moved: on Android the first
          // update can arrive with no movement on either axis, and 0 >= 0
          // locked every drag sideways, so a vertical swipe was judged as a
          // horizontal one of 0 (found with an on-device gesture log).
          let axis = flags.value & AXIS;
          if (axis === 0) {
            const ax = Math.abs(event.translationX ?? 0);
            const ay = Math.abs(event.translationY ?? 0);
            if (Math.max(ax, ay) < 2) return;
            axis = ax >= ay ? 1 : 2;
            flags.value = (flags.value & ~AXIS) | axis;
          }
          let over = false;
          if (axis === 1) {
            dragX.value = resistUnless(event.translationX, allowRight, allowLeft);
            over = (event.translationX >= 0 ? allowRight : allowLeft) && Math.abs(event.translationX) > panThreshold;
          } else {
            dragY.value = resistUnless(event.translationY, allowDown, allowUp);
            over = (event.translationY >= 0 ? allowDown : allowUp) && Math.abs(event.translationY) > verticalLimit;
          }
          // A tick as the drag passes the point where letting go dismisses,
          // and again if it comes back under.
          if (hasTick && over !== ((flags.value & CROSSED) !== 0)) {
            flags.value = over ? flags.value | CROSSED : flags.value & ~CROSSED;
            runOnJS(onThreshold!)();
          }
        })
        .onEnd((event) => {
          // A fast flick on Android can activate and end with no update in
          // between, so no axis was ever chosen; a device probe saw a 55dp
          // flick up snap back as a sideways drag of 0. Choose it from the
          // release instead.
          let axis = flags.value & AXIS;
          if (axis === 0) {
            axis = Math.abs(event.translationX ?? 0) >= Math.abs(event.translationY ?? 0) ? 1 : 2;
          }
          flags.value = (flags.value & ~(AXIS | CROSSED)) | axis;
          if (axis === 2) {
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
              flags.value = flags.value | SWIPED;
              dragY.value = withTiming(travel + sign * ((heights.value[id] ?? 0) + 160), {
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
            flags.value = flags.value | SWIPED;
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
      flags,
      heights,
      id,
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
    presence,
    contentDetached,
    tuckSettled,
    measure,
    pressIn,
    pressOut,
    /** How long the exit lasts for the fling that caused it, for the glass. */
    exitMsFor: () => exitDurationFor(motion, flung.current),
  };
}
