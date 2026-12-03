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

describe('newest-first queue', () => {
  it('shows the 3 newest of a burst of 5, newest at index 0', () => {
    const { result } = renderHook(() => useToaster({ visibleToasts: 3, exitDuration: EXIT }));
    act(() => {
      for (let n = 1; n <= 5; n++) toast(`T${n}`, { duration: 60_000 });
    });
    expect(result.current.toasts.map((t) => t.message)).toEqual(['T5', 'T4', 'T3']);
    expect(result.current.pending.map((t) => t.message)).toEqual(['T2', 'T1']);
  });

  it('brings the newest waiting toast back when the front one is dismissed', () => {
    const { result } = renderHook(() => useToaster({ visibleToasts: 3, exitDuration: EXIT }));
    act(() => {
      for (let n = 1; n <= 5; n++) toast(`T${n}`, { duration: 60_000 });
    });
    act(() => toast.dismiss(result.current.toasts[0]!.id));
    expect(live(result.current.toasts)).toEqual(['T4', 'T3', 'T2']);
    expect(result.current.pending.map((t) => t.message)).toEqual(['T1']);
  });

  it('flags a visible toast pushed out by a newer one as queued, for one exit', () => {
    const { result } = renderHook(() => useToaster({ visibleToasts: 2, exitDuration: EXIT }));
    act(() => {
      toast('A', { duration: 60_000 });
      toast('B', { duration: 60_000 });
    });
    act(() => {
      toast('C', { duration: 60_000 });
    });
    expect(result.current.toasts.map((t) => [t.message, !!t.queued])).toEqual([
      ['C', false],
      ['B', false],
      ['A', true],
    ]);
    act(() => {
      jest.advanceTimersByTime(EXIT + 50);
    });
    expect(result.current.toasts.map((t) => t.message)).toEqual(['C', 'B']);
    expect(result.current.pending.map((t) => t.message)).toEqual(['A']);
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
