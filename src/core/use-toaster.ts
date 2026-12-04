import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { AppStateStatus } from 'react-native';
import {
  ActionType,
  DEFAULT_TOASTER_ID,
  destroyToaster,
  dispatch,
  getState,
  onScreen,
  isShortLived,
  retainToaster,
  setSettings,
  toastSlot,
  useToasterStore,
} from './store';
import type { DropPolicy, ToastOverflow, ToasterSettings } from './store';
import { toast } from './toast';
import { defaultMotion } from './defaults';
import type {
  DefaultToastOptions,
  MotionConfig,
  Toast,
  ToastPosition,
  ToastType,
} from './types';

export interface UseToasterOptions {
  toastOptions?: DefaultToastOptions;
  toasterId?: string;
  /** Deprecated alias for `visibleToasts`. */
  toastLimit?: number;
  visibleToasts?: number;
  maxPending?: number;
  dropPolicy?: DropPolicy;
  /** What happens to a toast pushed off screen. Default `'dismiss'`. */
  overflow?: ToastOverflow;
  /** Where an unstacked toast anchors, needed to resolve depth per position. */
  defaultPosition?: ToastPosition;
  /**
   * Pause every timer in this region. Used by the Toaster for press-and-hold
   * and by consumers who need to freeze the queue (e.g. a modal opening).
   */
  paused?: boolean;
  /**
   * How long a dismissed toast stays mounted so its exit animation can finish,
   * in ms.
   *
   * This is load-bearing. Reanimated's `exiting` only plays when React unmounts
   * the component — it cannot remove anything from the store itself. Without a
   * scheduled removal, a dismissed toast stays in the array forever: it plays its
   * exit, then sits there at the exit transform, dead but still occupying the
   * screen and a toastLimit slot forever. react-hot-toast has the same concept as
   * `removeDelay`, which overrides this per toast (see `ToastOptions.removeDelay`).
   */
  exitDuration?: number;
  /**
   * The motion values the timers depend on. The Toaster passes its theme's, so
   * a retuned `enter` or `stagger` moves the deadlines with the animation.
   * Defaults to `defaultMotion`.
   */
  motion?: Partial<Pick<MotionConfig, 'enter' | 'stagger' | 'staggerMax'>>;
}

export interface UseToasterResult {
  /** Within the visible cap, nearest the anchored edge first. */
  toasts: Toast[];
  /** Over the cap. Still stored, timer not armed, promoted on dismissal. */
  pending: Toast[];
  startPause: () => void;
  endPause: () => void;
  /**
   * The same two functions, grouped the way react-hot-toast returns them, so
   * `const { toasts, handlers } = useToaster()` compiles unchanged.
   */
  handlers: { startPause: () => void; endPause: () => void };
  /** True while the timers are paused: by a press, or the `paused` option. */
  paused: boolean;
  /**
   * When a showing toast will time out, as its timer measures it, and the
   * whole time it was given: what an Undo countdown drains over. Undefined
   * for a toast that never times out.
   */
  countdownOf: (t: Toast) => { endsAt: number; total: number } | undefined;
}

const TOAST_TYPES: ToastType[] = ['blank', 'success', 'error', 'loading', 'info', 'warning', 'custom'];

/** The durations a Toaster's `toastOptions` set, overall and per type. */
function durationsOf(options: DefaultToastOptions): NonNullable<ToasterSettings['durations']> {
  const out: NonNullable<ToasterSettings['durations']> = {};
  if (options.duration !== undefined) out.all = options.duration;
  for (const type of TOAST_TYPES) {
    const value = options[type]?.duration;
    if (value !== undefined) out[type] = value;
  }
  return out;
}

const durationsKey = (d: ToasterSettings['durations']): string =>
  d ? Object.entries(d).map(([k, v]) => `${k}=${String(v)}`).join(',') : '';

export function useToaster({
  toastOptions = {},
  toasterId = DEFAULT_TOASTER_ID,
  toastLimit,
  visibleToasts,
  maxPending,
  dropPolicy,
  overflow,
  defaultPosition = 'top-center',
  paused,
  exitDuration = 400,
  motion: motionOverride,
}: UseToasterOptions = {}): UseToasterResult {
  const state = useToasterStore(toastOptions, toasterId);

  /**
   * When each toast first became visible.
   *
   * A toast's timer must run from the moment it is *seen*, not from when it was
   * created. Without this a toast that sat pending longer than its own duration
   * is retired on the very tick it is promoted, so it appears and vanishes before
   * it can be read. Kept in a ref because it is bookkeeping, not render state —
   * mutating it must not schedule a render.
   */
  const visibleSince = useRef(new Map<string, number>()).current;
  /**
   * What each toast was when it was shown: its `createdAt`, so a replacement
   * by id since can be told apart; the pause credit it already held, since a
   * toast that waited behind others through a pause was not on screen for it
   * and that credit must not lengthen its time once it is; and the stagger it
   * was given (see below).
   */
  const shownAs = useRef(new Map<string, ShownAs>()).current;

  // Timing facts the store needs, kept out of the theme object so the core does
  // not depend on the theme layer just to read three numbers.
  const motion = useToasterMotion(motionOverride);

  // Resolve each toast's position once, here, because the visible/pending split
  // is computed per position and `depth` is meaningless without it.
  //
  // A toast that names no position belongs to the Toaster's default, not to
  // `createToast`'s 'top-center' placeholder. Without this a bottom-anchored
  // Toaster counted its toasts against the top-center bucket, so the visible cap
  // and the stagger depth were computed for a stack that is not on screen.
  // Copies are cached by source toast, for the same reason as in the store:
  // an untouched toast must keep its identity.
  const placed = useRef({ position: defaultPosition, map: new WeakMap<Toast, Toast>() }).current;
  if (placed.position !== defaultPosition) {
    placed.position = defaultPosition;
    placed.map = new WeakMap();
  }
  const toasts = useMemo(
    () =>
      state.toasts.map((t) => {
        const resolved = t.position ?? defaultPosition;
        if (t.resolvedPosition === resolved) return t;
        let out = placed.map.get(t);
        if (!out) {
          out = { ...t, resolvedPosition: resolved };
          placed.map.set(t, out);
        }
        return out;
      }),
    [state.toasts, defaultPosition, placed],
  );
  // The `queued` copy of a toast, cached so its identity is stable.
  const queuedCopies = useRef(new WeakMap<Toast, Toast>()).current;

  const { pausedAt } = state;
  // Read by the timer maths, which runs outside render.
  const creditRef = useRef(state.pauseCredit);
  creditRef.current = state.pauseCredit;

  useEffect(() => {
    const patch: Record<string, unknown> = {};
    // `toastLimit` is honoured but deprecated: `visibleToasts` says what the
    // number means, where `toastLimit` reads as a hard cap.
    if (toastLimit !== undefined) patch.visibleToasts = toastLimit;
    // The current name wins when both are given.
    if (visibleToasts !== undefined) patch.visibleToasts = visibleToasts;
    if (maxPending !== undefined) patch.maxPending = maxPending;
    if (dropPolicy !== undefined) patch.dropPolicy = dropPolicy;
    if (overflow !== undefined) patch.overflow = overflow;
    // The drop policy counts per slot, and a toast with no position takes
    // this Toaster's.
    if (getState(toasterId).settings.defaultPosition !== defaultPosition) patch.defaultPosition = defaultPosition;
    // The queue decides whether a pushed-out toast is dismissed or waits by
    // whether it times out, which for most toasts these options decide.
    const durations = durationsOf(toastOptions);
    if (durationsKey(getState(toasterId).settings.durations) !== durationsKey(durations)) patch.durations = durations;

    if (Object.keys(patch).length > 0) setSettings(patch, toasterId);
    // `toastOptions` is usually inline, so its durations are compared by value.
  }, [visibleToasts, toastLimit, maxPending, dropPolicy, overflow, toasterId, defaultPosition, durationsKey(durationsOf(toastOptions))]);

  // Read through a ref, so `endPause` keeps its identity while a press pauses
  // the queue. Depending on `pausedAt` made it a new function on every pause,
  // which re-rendered every toast the moment one was touched.
  const pausedAtRef = useRef(pausedAt);
  pausedAtRef.current = pausedAt;
  const resume = useCallback(() => {
    // Explicit `!== undefined` rather than a truthiness check, so a pause
    // recorded at timestamp 0 still dispatches END_PAUSE and the paused span
    // is banked into pauseDuration.
    if (getState(toasterId).pausedAt !== undefined) {
      dispatch({ type: ActionType.END_PAUSE, time: Date.now() }, toasterId);
    }
  }, [toasterId]);

  /**
   * Pauses are counted. Several things can hold the queue at once (an
   * expanded toast, a press, the pointer over a toast, the `paused` option),
   * and it resumes when the last lets go. One flag meant a press ending on one
   * toast resumed the timers under another that was still expanded, or under
   * a modal that had asked for `paused`.
   */
  const holds = useRef(0);
  const pausedOption = useRef(paused);
  pausedOption.current = paused;
  const startPause = useCallback(() => {
    holds.current += 1;
    dispatch({ type: ActionType.START_PAUSE, time: Date.now() }, toasterId);
  }, [toasterId]);
  const endPause = useCallback(() => {
    if (holds.current === 0) return;
    holds.current -= 1;
    if (holds.current === 0 && !pausedOption.current) resume();
  }, [resume]);

  // The `paused` option holds the queue for as long as it is set.
  useEffect(() => {
    if (paused === undefined) return;
    if (paused) dispatch({ type: ActionType.START_PAUSE, time: Date.now() }, toasterId);
    else if (holds.current === 0) resume();
  }, [paused, toasterId, resume]);

  /**
   * Schedule the unmount that lets the exit animation finish.
   *
   * Keyed by toast id so a toast dismissed twice schedules once, and so a toast
   * revived before its delay elapses (the `toast.promise` loading -> success
   * swap does exactly this) has its pending removal cancelled rather than
   * yanking a live toast off screen.
   *
   * The timer map lives in a ref but is cleared on unmount. react-hot-toast
   * never clears its equivalent, so its pending removals fire into `memoryState`
   * long after the Toaster is gone.
   */
  const removalTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>()).current;

  useEffect(() => {
    const live = new Set<string>();

    for (const t of toasts) {
      if (t.dismissed) {
        live.add(t.id);
        if (!removalTimers.has(t.id)) {
          const timer = setTimeout(() => {
            removalTimers.delete(t.id);
            // Brought back since, in the frame before this effect could
            // cancel the timer: `toast.promise`'s outcome landing as its
            // dismissed loading toast's removal fires. It stays.
            const now = getState(toasterId).toasts.find((x) => x.id === t.id);
            if (now && !now.dismissed) return;
            // Scoped to this region. Dispatching without a toasterId would
            // remove the id from the default region only, leaving it stranded
            // here — which is precisely the upstream bug this replaces.
            toast.remove(t.id, toasterId);
            // Fired here rather than at dismiss time: the toast is genuinely
            // gone from the screen at this point, and by construction this runs
            // once per dismissal, so consumers do not have to de-duplicate.
            t.onDismiss?.(t.id, t.dismissReason ?? 'programmatic');
          }, t.removeDelay ?? t.theme?.motion?.exit ?? exitDuration);
          removalTimers.set(t.id, timer);
        }
      } else {
        // Revived: cancel any removal that was already queued.
        const pending = removalTimers.get(t.id);
        if (pending) {
          clearTimeout(pending);
          removalTimers.delete(t.id);
        }
      }
    }

    // Forget timers for toasts that are no longer in the store at all.
    removalTimers.forEach((timer, id) => {
      if (!live.has(id) && !toasts.some((t) => t.id === id)) {
        clearTimeout(timer);
        removalTimers.delete(id);
      }
    });
  }, [toasts, exitDuration, toasterId, removalTimers]);

  useEffect(
    () => () => {
      removalTimers.forEach((timer) => clearTimeout(timer));
      removalTimers.clear();
    },
    [removalTimers],
  );

  /**
   * Split visible from pending, per position.
   *
   * Promotion is deliberately implicit. The split is recomputed from the live
   * list on every render, so removing a dismissed toast automatically brings
   * the newest waiting one back into the freed place. `visible` keeps the
   * store's order: index 0 is the newest, the front of the stack.
   */
  /**
   * When each toast was pushed back out of the visible slots (by a toast that
   * jumps the queue, or a lower `visibleToasts`). For
   * one exit's length it is still rendered, flagged `queued`, so it leaves
   * like a dismissed toast instead of vanishing on the spot.
   */
  const displacedAt = useRef(new Map<string, number>()).current;
  /** Toasts that have sat in the pending list, the only ones that can go stale. */
  const waited = useRef(new Set<string>()).current;
  /** Short-lived toasts found to have outwaited their duration on the last split. */
  const staleRef = useRef<string[]>([]);
  // Bumped when a displaced toast's exit is over, to drop it from the render.
  const [exitTick, setExitTick] = useState(0);

  const { visible, pending } = useMemo(() => {
    const cap = state.settings.visibleToasts;
    const now = Date.now();
    const vis: Toast[] = [];
    const pen: Toast[] = [];

    const asQueued = (toast: Toast): Toast => {
      if (toast.queued) return toast;
      let out = queuedCopies.get(toast);
      if (!out) {
        out = { ...toast, queued: true };
        queuedCopies.set(toast, out);
      }
      return out;
    };

    // Shapes drawn elsewhere (a HUD, the island, a banner) queue on their own.
    const slotOf = (toast: Toast) => toastSlot(toast, toast.resolvedPosition);
    const exiting = (id: string) => {
      const since = displacedAt.get(id);
      return since !== undefined && now - since < exitDuration;
    };

    // Which live toasts hold a place, slot by slot: the newest, jumpers first.
    // A short-lived toast that waited past its own duration is not shown
    // stale: it is retired as `overflow` (see the effect below) and holds no
    // place meanwhile. With `overflow: 'queue'` it waits for its full time.
    const retireStale = state.settings.overflow !== 'queue';
    const bySlot = new Map<string, Toast[]>();
    const stale: string[] = [];
    for (const toast of toasts) {
      if (toast.dismissed) continue;
      if (retireStale && waited.has(toast.id) && !visibleSince.has(toast.id) && isShortLived(toast, state.settings)) {
        const age = now - toast.createdAt - (creditRef.current[toast.id] ?? 0);
        if (age >= (toast.duration ?? 0)) {
          stale.push(toast.id);
          continue;
        }
      }
      const pos = slotOf(toast);
      const list = bySlot.get(pos);
      if (list) list.push(toast);
      else bySlot.set(pos, [toast]);
    }
    staleRef.current = stale;
    const shown = new Set<string>();
    bySlot.forEach((list) => onScreen(list, cap).forEach((id) => shown.add(id)));
    // Shown on this render, to be given their stagger oldest first below.
    const arrived: Toast[] = [];

    for (const toast of toasts) {
      if (stale.includes(toast.id)) continue;
      // A dismissed toast is leaving: it no longer holds a slot, so the next
      // toast moves up at once instead of waiting for the exit to finish. It
      // is still rendered, in place, if it was on screen. One pushed back
      // earlier has already played its exit and stays off screen.
      if (toast.dismissed) {
        if (visibleSince.has(toast.id) || exiting(toast.id)) {
          vis.push(toast);
        }
        continue;
      }

      if (!shown.has(toast.id)) {
        // Waiting its turn. One that was showing (pushed back by a toast that
        // jumps the queue) forgets when it was first shown, or its clock keeps
        // running while it waits and it is retired on the tick it returns; and
        // it leaves with an exit rather than vanishing.
        if (visibleSince.delete(toast.id)) displacedAt.set(toast.id, now);
        if (exiting(toast.id)) vis.push(asQueued(toast));
        waited.add(toast.id);
        pen.push(toast);
        continue;
      }

      displacedAt.delete(toast.id);
      if (!visibleSince.has(toast.id)) {
        visibleSince.set(toast.id, now);
        // Shown during a pause: the part of it already over was not seen.
        const pausedAt = pausedAtRef.current;
        const running = pausedAt === undefined ? 0 : now - Math.max(pausedAt, toast.createdAt);
        shownAs.set(toast.id, { createdAt: toast.createdAt, credit: (creditRef.current[toast.id] ?? 0) + Math.max(running, 0), stagger: 0 });
        arrived.push(toast);
      }
      vis.push(toast);
    }

    // Toasts that would retire within a stagger of one another are spread
    // out, so a stack clears one toast at a time rather than all on one
    // frame. Fixed when a toast appears, oldest first, so the first shown
    // leaves first and its place goes to the next in line.
    const unstaggered = new Set(arrived.map((t) => t.id));
    for (const toast of arrived.reverse()) {
      unstaggered.delete(toast.id);
      if (toast.duration === undefined || !Number.isFinite(toast.duration)) continue;
      // Deadlines as the timers will see them: pauses, a replacement by id and
      // earlier staggers all move them.
      const own = now + remaining(toast, visibleSince, shownAs, creditRef.current, motion, now);
      const others = vis
        .filter((t) => !unstaggered.has(t.id) && t.id !== toast.id && !t.dismissed && !t.queued && slotOf(t) === slotOf(toast))
        .map((t) => (t.duration === undefined ? Infinity : now + remaining(t, visibleSince, shownAs, creditRef.current, motion, now)))
        .filter(Number.isFinite)
        .sort((a, b) => a - b);
      let extra = 0;
      for (const deadline of others) {
        if (Math.abs(own + extra - deadline) < motion.stagger) extra = deadline + motion.stagger - own;
      }
      const entry = shownAs.get(toast.id);
      if (entry) entry.stagger = Math.min(Math.max(extra, 0), motion.staggerMax);
    }

    // Prune ids that have left the store, or these grow forever.
    if (visibleSince.size + displacedAt.size + waited.size > toasts.length) {
      const live = new Set(toasts.map((t) => t.id));
      waited.forEach((id) => {
        if (!live.has(id)) waited.delete(id);
      });
      visibleSince.forEach((_at, id) => {
        if (!live.has(id)) visibleSince.delete(id);
      });
      shownAs.forEach((_at, id) => {
        if (!live.has(id)) shownAs.delete(id);
      });
      displacedAt.forEach((_at, id) => {
        if (!live.has(id)) displacedAt.delete(id);
      });
    }

    return { visible: vis, pending: pen };
    // `exitTick` re-runs this once a displaced toast's exit is over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toasts, state.settings.visibleToasts, state.settings.overflow, visibleSince, queuedCopies, displacedAt, waited, exitDuration, exitTick, motion, shownAs]);

  // The stale ones found by the split are dismissed as `overflow`: never shown.
  useEffect(() => {
    for (const id of staleRef.current) toast.dismiss(id, toasterId, 'overflow');
    staleRef.current = [];
  }, [visible, toasterId]);

  // Once the earliest displaced toast's exit is over, re-render to drop it.
  useEffect(() => {
    if (!visible.some((t) => t.queued)) return undefined;
    const now = Date.now();
    let next = Infinity;
    // Exits already over are skipped: counting them re-rendered every frame.
    displacedAt.forEach((at) => {
      if (at + exitDuration > now) next = Math.min(next, at + exitDuration - now);
    });
    if (!Number.isFinite(next)) return undefined;
    const timer = setTimeout(() => setExitTick((n) => n + 1), Math.max(next, 0) + 16);
    return () => clearTimeout(timer);
  }, [visible, displacedAt, exitDuration]);

  /**
   * Leaving the app pauses the timers, so a toast fired just before the user
   * switched away (a "Saved" as they lock the phone) is still there, with its
   * time left, when they come back. Away for longer than `STALE_AFTER`, what
   * it said is old news: toasts whose time ran out while away are dropped on
   * the way back, as if the clock had kept running.
   *
   * A suspended app freezes JavaScript timers but not the wall clock, and
   * React Native renders nothing on resume, so this runs on the AppState
   * change itself.
   */
  const away = useRef<{ since: number; wasPaused: boolean } | undefined>(undefined);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next === 'inactive' || next === 'background') {
        if (away.current) return;
        away.current = { since: Date.now(), wasPaused: getState(toasterId).pausedAt !== undefined };
        startPause();
        return;
      }
      if (next !== 'active' || !away.current) return;
      const { since, wasPaused } = away.current;
      away.current = undefined;
      // A region already paused had no deadlines running, and the time away
      // is only credited when the pause ends: checking would expire it all.
      if (!wasPaused && Date.now() - since > STALE_AFTER) {
        const now = Date.now();
        // Visible toasts only, with the same budget as the timers below. A
        // pending toast has not been seen yet, so it cannot have expired.
        visibleRef.current.forEach((t) => {
          if (!t.visible || t.queued || t.duration === Infinity) return;
          if (remaining(t, visibleSince, shownAs, creditRef.current, motion, now) <= 0) {
            toast.dismiss(t.id, toasterId, 'timeout');
          }
        });
      }
      endPause();
    });
    return () => subscription.remove();
  }, [toasterId, motion, visibleSince, shownAs, startPause, endPause]);

  /**
   * Timers, armed for visible toasts only.
   *
   * Three corrections over a plain `setTimeout(duration)`:
   *
   *  - The enter animation is charged to the animation, not to the reader. A
   *    2000ms success toast is on screen for 2000ms but was only readable for
   *    1650ms, because the 350ms entrance came out of the same budget.
   *  - Deadlines are staggered, so three toasts shown together retire at
   *    2000 / 2320 / 2640, first shown first, rather than all on one frame.
   *  - Pending toasts arm nothing. A toast that is merely queued should not
   *    expire before it is ever seen.
   */

  // Armed timers by toast id, with the instant each fires. A run arms only
  // toasts that are new or whose deadline moved, and clears only those that
  // left; a pause clears all, and the resume arms them again.
  const armed = useRef(new Map<string, { handle: ReturnType<typeof setTimeout>; deadline: number }>()).current;

  useEffect(() => {
    if (pausedAt !== undefined) {
      armed.forEach((entry) => clearTimeout(entry.handle));
      armed.clear();
      return;
    }

    const now = Date.now();
    const wanted = new Set<string>();
    for (const t of visible) {
      if (!t.visible || t.queued || t.duration === Infinity) continue;
      const budget = remaining(t, visibleSince, shownAs, creditRef.current, motion, now);
      const entry = armed.get(t.id);

      if (budget <= 0) {
        if (entry) clearTimeout(entry.handle);
        armed.delete(t.id);
        toast.dismiss(t.id, toasterId, 'timeout');
        continue;
      }

      wanted.add(t.id);
      const deadline = now + budget;
      if (entry && entry.deadline === deadline) continue;
      if (entry) clearTimeout(entry.handle);
      const handle = setTimeout(() => {
        armed.delete(t.id);
        toast.dismiss(t.id, toasterId, 'timeout');
      }, budget);
      armed.set(t.id, { handle, deadline });
    }

    armed.forEach((entry, id) => {
      if (wanted.has(id)) return;
      clearTimeout(entry.handle);
      armed.delete(id);
    });
  }, [visible, pausedAt, toasterId, motion, visibleSince, shownAs, armed]);

  useEffect(
    () => () => {
      armed.forEach((entry) => clearTimeout(entry.handle));
      armed.clear();
    },
    [armed],
  );

  // Memoized so `handlers` is as stable as the functions it wraps.
  const handlers = useMemo(() => ({ startPause, endPause }), [startPause, endPause]);

  const countdownOf = useCallback(
    (t: Toast) => {
      if (t.duration === undefined || !Number.isFinite(t.duration)) return undefined;
      const now = Date.now();
      const { left, budget } = timing(t, visibleSince, shownAs, creditRef.current, motion, now);
      return { endsAt: now + left, total: budget };
    },
    [visibleSince, shownAs, motion],
  );

  return { toasts: visible, pending, startPause, endPause, handlers, paused: pausedAt !== undefined, countdownOf };
}

/** Away from the app this long, toasts whose time ran out are dropped on return. */
const STALE_AFTER = 30_000;

interface ShownAs {
  createdAt: number;
  credit: number;
  stagger: number;
}

/**
 * Milliseconds left before a visible toast times out.
 *
 * Measured from when the toast became visible, falling back to creation for the
 * rare render where the map has not been written yet. The enter animation is
 * charged to the animation, and the stagger it was given when it appeared is
 * added.
 */
function remaining(
  t: Toast,
  visibleSince: Map<string, number>,
  shownAs: Map<string, ShownAs>,
  credits: Readonly<Record<string, number>>,
  motion: { enter: number },
  now: number,
): number {
  return timing(t, visibleSince, shownAs, credits, motion, now).left;
}

/** The time a showing toast was given (`budget`), and how much of it is left. */
function timing(
  t: Toast,
  visibleSince: Map<string, number>,
  shownAs: Map<string, ShownAs>,
  credits: Readonly<Record<string, number>>,
  motion: { enter: number },
  now: number,
): { left: number; budget: number } {
  // Only pauses since it was shown count. A toast replaced by id since then
  // starts its credit afresh with its new `createdAt`, and its own time with
  // no stagger.
  const shown = shownAs.get(t.id);
  const replaced = shown === undefined || shown.createdAt !== t.createdAt;
  // Started over by a repeat since it was shown: it counts from then, with
  // the pauses before it spent.
  const since = visibleSince.get(t.id);
  const restarted = t.restartedAt !== undefined && since !== undefined && t.restartedAt > since && t.restartedAt > t.createdAt;
  const before = restarted ? (t.pauseAtRestart ?? 0) : replaced ? 0 : shown.credit;
  const stagger = restarted || replaced ? 0 : shown.stagger;
  const budget = (t.duration ?? 0) + stagger - motion.enter;
  return { budget, left: budget + (credits[t.id] ?? 0) - before - (now - shownAt(visibleSince, t)) };
}

/**
 * When the toast's current content became visible.
 *
 * Usually the moment it entered the visible slice. But a toast updated in place
 * by id — `toast.promise` turning its loading toast into the success or error
 * one is the common case — is re-created with a fresh `createdAt` under the same
 * id. Measuring that toast from when the *loading* toast appeared would charge
 * the whole wait to the outcome: a 1.5s request left a 2000ms success toast on
 * screen for roughly 150ms. The later of the two timestamps is the one the
 * reader actually saw.
 */
function shownAt(visibleSince: Map<string, number>, t: Toast): number {
  const since = visibleSince.get(t.id);
  if (since === undefined) return t.createdAt;
  return Math.max(since, t.createdAt, t.restartedAt ?? -Infinity);
}

/**
 * Motion settings for timer maths.
 *
 * Kept out of the theme object deliberately: stagger and enter are timing facts
 * the store needs, and threading a whole resolved theme through the hook purely
 * to read three numbers would couple the core to the theme layer.
 */
function useToasterMotion(override: UseToasterOptions['motion']) {
  const enter = override?.enter ?? defaultMotion.enter;
  const stagger = override?.stagger ?? defaultMotion.stagger;
  const staggerMax = override?.staggerMax ?? defaultMotion.staggerMax;
  return useMemo(() => ({ enter, stagger, staggerMax }), [enter, stagger, staggerMax]);
}

export interface UseToasterCleanupOptions {
  toasterId?: string;
  /** Drop this region's stored state on unmount. Default true. */
  destroyOnUnmount?: boolean;
}

/**
 * Call from a Toaster's unmount. Clears the region's state so a detached
 * Toaster stops accumulating toasts and no timers survive to dispatch into it.
 *
 * react-hot-toast leaks exactly here: its `toastTimeouts` map is a
 * `useRef().current` that is never cleared, so pending removals fire into
 * `memoryState` after the component is gone.
 */
export function useToasterCleanup({
  toasterId = DEFAULT_TOASTER_ID,
  destroyOnUnmount = true,
}: UseToasterCleanupOptions = {}): void {
  useEffect(() => {
    const release = retainToaster(toasterId);
    return () => {
      // Another Toaster still drawing this region keeps its state.
      if (release() === 0 && destroyOnUnmount) destroyToaster(toasterId);
    };
  }, [toasterId, destroyOnUnmount]);
}

export type { ToastType };