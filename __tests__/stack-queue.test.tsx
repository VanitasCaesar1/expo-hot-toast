import React from 'react';
import { act, cleanup, renderHook } from '@testing-library/react-native';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { defaultMotion } from '../src/core/defaults';
import { __resetIdCounter } from '../src/core/ids';
import { __resetStore, getState, onScreen } from '../src/core/store';
import { toast } from '../src/core/toast';
import type { Toast } from '../src/core/types';
import { useToaster } from '../src/core/use-toaster';

const EXIT = 400;
const live = (list: Toast[]) => list.filter((t) => !t.dismissed && !t.queued).map((t) => t.message);

beforeEach(() => {
  jest.useFakeTimers();
  __resetStore();
  __resetIdCounter();
});

afterEach(() => {
  cleanup();
  __resetStore();
  jest.useRealTimers();
});

const reasons = () => Object.fromEntries(getState().toasts.filter((t) => t.dismissed).map((t) => [t.message, t.dismissReason]));

describe('newest-first queue', () => {
  it('a toast without its own duration is short-lived by the Toaster defaults, and overflows', () => {
    const { result } = renderHook(() =>
      useToaster({ visibleToasts: 3, exitDuration: EXIT, toastOptions: { duration: 60_000 } }),
    );
    act(() => {
      for (let n = 1; n <= 5; n++) toast(`T${n}`);
    });
    expect(result.current.toasts.map((t) => t.message)).toEqual(['T5', 'T4', 'T3']);
    expect(reasons()).toEqual({ T1: 'overflow', T2: 'overflow' });
    act(() => {
      result.current.toasts.forEach((t) => toast.dismiss(t.id));
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(live(result.current.toasts)).toEqual([]);
  });

  it('a Toaster that never times toasts out makes overflow wait instead', () => {
    const { result } = renderHook(() =>
      useToaster({ visibleToasts: 3, exitDuration: EXIT, toastOptions: { duration: Infinity } }),
    );
    act(() => {
      for (let n = 1; n <= 5; n++) toast(`T${n}`);
    });
    expect(reasons()).toEqual({});
    expect(result.current.pending.map((t) => t.message)).toEqual(['T2', 'T1']);
  });

  it('a per-type default counts too: success never times out, so it waits', () => {
    const { result } = renderHook(() =>
      useToaster({ visibleToasts: 1, exitDuration: EXIT, toastOptions: { success: { duration: 'infinite' } } }),
    );
    act(() => {
      toast.success('S1');
      toast('B1');
      toast('B2');
    });
    expect(reasons()).toEqual({ B1: 'overflow' });
    expect(result.current.pending.map((t) => t.message)).toEqual(['S1']);
  });

  it('shows the 3 newest of a burst of 5; the 2 older are dismissed as overflow and never return', () => {
    const onDismiss = jest.fn();
    const { result } = renderHook(() => useToaster({ visibleToasts: 3, exitDuration: EXIT }));
    act(() => {
      for (let n = 1; n <= 5; n++) toast(`T${n}`, { duration: 60_000, onDismiss });
    });
    expect(result.current.toasts.map((t) => t.message)).toEqual(['T5', 'T4', 'T3']);
    expect(result.current.pending).toEqual([]);
    expect(reasons()).toEqual({ T1: 'overflow', T2: 'overflow' });
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(onDismiss).toHaveBeenCalledTimes(2);
    expect(onDismiss.mock.calls.map((c) => c[1])).toEqual(['overflow', 'overflow']);
    // Room frees: the older two do not come back.
    act(() => toast.dismiss(result.current.toasts[0]!.id));
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(live(result.current.toasts)).toEqual(['T4', 'T3']);
    expect(result.current.pending).toEqual([]);
  });

  it('plays the exit of a visible toast pushed out by a newer one, as a dismissed toast', () => {
    const { result } = renderHook(() => useToaster({ visibleToasts: 2, exitDuration: EXIT }));
    act(() => {
      toast('A', { duration: 60_000 });
      toast('B', { duration: 60_000 });
    });
    act(() => {
      toast('C', { duration: 60_000 });
    });
    expect(result.current.toasts.map((t) => [t.message, !!t.dismissed, !!t.queued])).toEqual([
      ['C', false, false],
      ['B', false, false],
      ['A', true, false],
    ]);
    expect(reasons()).toEqual({ A: 'overflow' });
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(result.current.toasts.map((t) => t.message)).toEqual(['C', 'B']);
    expect(result.current.pending).toEqual([]);
  });

  it('sends a loading toast pushed out back to the queue; it returns when room frees', () => {
    const onDismiss = jest.fn();
    const { result } = renderHook(() => useToaster({ visibleToasts: 2, exitDuration: EXIT }));
    act(() => {
      toast.loading('Uploading', { onDismiss });
      toast('B', { duration: 60_000 });
    });
    act(() => {
      toast('C', { duration: 60_000 });
    });
    expect(result.current.toasts.map((t) => [t.message, !!t.queued])).toEqual([
      ['C', false],
      ['B', false],
      ['Uploading', true],
    ]);
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(result.current.toasts.map((t) => t.message)).toEqual(['C', 'B']);
    expect(result.current.pending.map((t) => t.message)).toEqual(['Uploading']);
    act(() => toast.dismiss(result.current.toasts[0]!.id));
    expect(live(result.current.toasts)).toEqual(['B', 'Uploading']);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('sends a toast with an action, or one that never times out, back to the queue', () => {
    const { result } = renderHook(() => useToaster({ visibleToasts: 1, exitDuration: EXIT }));
    act(() => {
      toast('Undo?', { duration: 60_000, action: { label: 'Undo', onPress: () => {} } });
    });
    act(() => {
      toast('Forever', { duration: Infinity });
    });
    act(() => {
      toast('Newest', { duration: 60_000 });
    });
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(live(result.current.toasts)).toEqual(['Newest']);
    expect(result.current.pending.map((t) => t.message)).toEqual(['Forever', 'Undo?']);
    expect(reasons()).toEqual({});
  });

  it('cap 1: a new snackbar replaces the shown one, which is dismissed as overflow', () => {
    const { result } = renderHook(() => useToaster({ visibleToasts: 1, exitDuration: EXIT }));
    act(() => {
      toast('One', { duration: 60_000 });
    });
    act(() => {
      toast('Two', { duration: 60_000 });
    });
    expect(reasons()).toEqual({ One: 'overflow' });
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(result.current.toasts.map((t) => t.message)).toEqual(['Two']);
    act(() => toast.dismiss(result.current.toasts[0]!.id));
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(result.current.toasts).toEqual([]);
    expect(result.current.pending).toEqual([]);
  });

  it('cap 1: a persistent snackbar replaced by a new one comes back after it', () => {
    const { result } = renderHook(() => useToaster({ visibleToasts: 1, exitDuration: EXIT }));
    act(() => {
      toast('Sync paused', { duration: Infinity });
    });
    act(() => {
      toast('Saved', { duration: 60_000 });
    });
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(live(result.current.toasts)).toEqual(['Saved']);
    act(() => toast.dismiss(result.current.toasts[0]!.id));
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(live(result.current.toasts)).toEqual(['Sync paused']);
  });

  it('dismisses a short-lived pending toast that outwaited its duration, instead of showing it stale', () => {
    const onDismiss = jest.fn();
    const { result } = renderHook(() => useToaster({ visibleToasts: 1, exitDuration: EXIT }));
    act(() => {
      toast.error('E1', { duration: Infinity });
    });
    act(() => {
      // Not a jumper, so it waits behind the error; the newer toast would take
      // the place if it could, but errors hold it.
      toast('Stale', { duration: 2000, onDismiss });
    });
    expect(result.current.pending.map((t) => t.message)).toEqual(['Stale']);
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    act(() => toast.dismiss(result.current.toasts[0]!.id));
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(result.current.toasts).toEqual([]);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onDismiss.mock.calls[0]![1]).toBe('overflow');
  });

  it('brings a persistent pending toast back however long it waited', () => {
    const { result } = renderHook(() => useToaster({ visibleToasts: 1, exitDuration: EXIT }));
    act(() => {
      toast.error('E1', { duration: Infinity });
    });
    act(() => {
      toast.loading('Working');
    });
    act(() => {
      jest.advanceTimersByTime(60_000);
    });
    act(() => toast.dismiss(result.current.toasts[0]!.id));
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(live(result.current.toasts)).toEqual(['Working']);
  });

  it("overflow 'queue': a burst of 5 shows the newest 3; the older 2 wait, then show with their full time", () => {
    const { result } = renderHook(() =>
      useToaster({ visibleToasts: 3, exitDuration: EXIT, overflow: 'queue', toastOptions: { duration: 4000 } }),
    );
    act(() => {
      for (let n = 1; n <= 5; n++) toast(`T${n}`);
    });
    expect(live(result.current.toasts)).toEqual(['T5', 'T4', 'T3']);
    expect(result.current.pending.map((t) => t.message)).toEqual(['T2', 'T1']);
    expect(reasons()).toEqual({});
    // Long past their own 4 s: they still come back, not retired as stale.
    act(() => {
      ['T3', 'T4', 'T5'].forEach((m) => toast.dismiss(getState().toasts.find((t) => t.message === m)!.id));
    });
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(live(result.current.toasts)).toEqual(['T2', 'T1']);
    expect(reasons()).toEqual({ T3: undefined, T4: undefined, T5: undefined });
    // Each gets its own 4 s from when it showed (plus the stagger between them).
    act(() => {
      jest.advanceTimersByTime(3000);
    });
    expect(live(result.current.toasts)).toEqual(['T2', 'T1']);
    act(() => {
      jest.advanceTimersByTime(4000);
    });
    expect(live(result.current.toasts)).toEqual([]);
    expect(reasons().T1).toBe('timeout');
    expect(reasons().T2).toBe('timeout');
  });

  it("overflow 'queue': a short-lived toast that waited past its duration still shows", () => {
    const onDismiss = jest.fn();
    const { result } = renderHook(() => useToaster({ visibleToasts: 1, exitDuration: EXIT, overflow: 'queue' }));
    act(() => {
      toast.error('E1', { duration: Infinity });
    });
    act(() => {
      toast('Waited', { duration: 2000, onDismiss });
    });
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    act(() => toast.dismiss(result.current.toasts[0]!.id));
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(live(result.current.toasts)).toEqual(['Waited']);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("overflow 'queue' on a shown toast pushed back: it returns instead of leaving", () => {
    const { result } = renderHook(() =>
      useToaster({ visibleToasts: 1, exitDuration: EXIT, overflow: 'queue', toastOptions: { duration: 4000 } }),
    );
    act(() => {
      toast('First');
    });
    act(() => {
      toast('Second');
    });
    expect(live(result.current.toasts)).toEqual(['Second']);
    expect(reasons()).toEqual({});
    act(() => {
      jest.advanceTimersByTime(4000 + EXIT + 50);
    });
    expect(live(result.current.toasts)).toEqual(['First']);
  });

  it("drop policy 'oldest' drops the oldest pending toast, never one on screen", () => {
    renderHook(() => useToaster({ visibleToasts: 1, maxPending: 2, dropPolicy: 'oldest', exitDuration: EXIT }));
    act(() => {
      toast.error('Err', { duration: Infinity });
      for (const m of ['P1', 'P2', 'P3']) toast.loading(m);
    });
    // The error holds the place; P1 is the oldest waiting.
    expect(reasons()).toEqual({ P1: 'overflow' });
  });

  it("drop policy 'newest' drops the newest arrival", () => {
    renderHook(() => useToaster({ visibleToasts: 1, maxPending: 1, dropPolicy: 'newest', exitDuration: EXIT }));
    act(() => {
      toast.loading('L1');
      toast.loading('L2');
      toast.loading('L3');
    });
    expect(reasons()).toEqual({ L3: 'overflow' });
  });

  it('lets a queue-jumper take a place, newest jumper first', () => {
    const { result } = renderHook(() => useToaster({ visibleToasts: 2, exitDuration: EXIT }));
    act(() => {
      toast.error('E1', { duration: 60_000 });
      toast('N1', { duration: 60_000 });
      toast('N2', { duration: 60_000 });
      toast.error('E2', { duration: 60_000 });
    });
    expect(live(result.current.toasts)).toEqual(['E2', 'E1']);
  });

  it('onScreen: jumpers first (newest first), then the newest of the rest', () => {
    const mk = (id: string, important = false) => ({ id, type: 'blank', important }) as unknown as Toast;
    const shown = onScreen([mk('d'), mk('c', true), mk('b'), mk('a')], 2);
    expect([...shown].sort()).toEqual(['c', 'd']);
  });
});

describe('pause bookkeeping', () => {
  it('keeps toast object identity through a pause and resume', () => {
    const { result } = renderHook(() => useToaster({ visibleToasts: 3, exitDuration: EXIT }));
    act(() => {
      toast('A', { duration: 60_000 });
      toast('B', { duration: 60_000 });
    });
    const before = result.current.toasts;
    act(() => result.current.startPause());
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    act(() => result.current.endPause());
    expect(result.current.toasts[0]).toBe(before[0]);
    expect(result.current.toasts[1]).toBe(before[1]);
    expect(getState().pauseCredit[before[0]!.id]).toBe(1000);
  });
});

describe('diffed timers', () => {
  it('arms a timer only for a new toast, leaving others untouched', () => {
    const { result } = renderHook(() => useToaster({ visibleToasts: 3, exitDuration: EXIT }));
    act(() => {
      toast('A', { duration: 60_000 });
    });
    const spy = jest.spyOn(global, 'setTimeout');
    act(() => {
      toast('B', { duration: 60_000 });
    });
    // B's countdown; A's is not re-armed.
    const armed = spy.mock.calls.filter(([, ms]) => typeof ms === 'number' && (ms as number) > 10_000);
    expect(armed).toHaveLength(1);
    expect(result.current.toasts).toHaveLength(2);
    spy.mockRestore();
  });

  it('keeps counting through a pause, and expires on the resumed budget', () => {
    const { result } = renderHook(() => useToaster({ exitDuration: EXIT }));
    act(() => {
      toast('A', { duration: 2000 });
    });
    act(() => {
      jest.advanceTimersByTime(500);
    });
    act(() => result.current.startPause());
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(live(result.current.toasts)).toEqual(['A']);
    act(() => result.current.endPause());
    act(() => {
      jest.advanceTimersByTime(2000 - defaultMotion.enter - 500 + 5);
    });
    expect(result.current.toasts[0]!.dismissed).toBe(true);
  });
});

describe('removal delay', () => {
  it("uses the toast's own motion exit when it has one", () => {
    renderHook(() => useToaster({ exitDuration: 1000 }));
    let id = '';
    act(() => {
      id = toast('A', { duration: 60_000, theme: { motion: { exit: 100 } } });
    });
    act(() => toast.dismiss(id));
    act(() => {
      jest.advanceTimersByTime(150);
    });
    expect(getState().toasts.find((t) => t.id === id)).toBeUndefined();
  });
});

describe('StrictMode', () => {
  it('does not double-write the render-phase bookkeeping', () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => <React.StrictMode>{children}</React.StrictMode>;
    const { result } = renderHook(() => useToaster({ visibleToasts: 1, exitDuration: EXIT }), { wrapper });
    act(() => {
      toast('A', { duration: 2000 });
    });
    act(() => {
      toast('B', { duration: 2000 });
    });
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(result.current.toasts.map((t) => t.message)).toEqual(['B']);
    // B's whole window is still ahead of it.
    act(() => {
      jest.advanceTimersByTime(2000 - defaultMotion.enter - EXIT - 100);
    });
    expect(result.current.toasts[0]!.dismissed).toBe(false);
    act(() => {
      jest.advanceTimersByTime(200);
    });
    expect(result.current.toasts[0]!.dismissed).toBe(true);
  });
});
