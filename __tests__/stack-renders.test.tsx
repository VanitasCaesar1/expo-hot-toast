import { render, act, cleanup, fireEvent, screen } from '@testing-library/react-native';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as Reanimated from 'react-native-reanimated';
import { Toaster } from '../src/components/toaster';
import { ToastBar } from '../src/components/toast-bar';
import { toast } from '../src/core/toast';
import { __resetStore } from '../src/core/store';
import { __resetIdCounter } from '../src/core/ids';

/**
 * Render budget of the built-in bar. A function icon is resolved on every
 * render of the bar it belongs to, so it counts that bar's renders.
 */
let renders: Record<string, number> = {};
const counted = (name: string) => () => {
  renders[name] = (renders[name] ?? 0) + 1;
  return null;
};
const reset = () => {
  renders = {};
};
const show = (message: string, options: Record<string, unknown> = {}) =>
  toast(message, { duration: 60000, icon: counted(message), ...options } as never);

beforeEach(() => {
  __resetStore();
  __resetIdCounter();
  renders = {};
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

describe('bar render budget', () => {
  it('adding a toast to another position renders none of the bars on screen', () => {
    render(<Toaster />);
    act(() => {
      show('top one');
      show('top two');
    });
    reset();

    act(() => {
      show('down below', { position: 'bottom-center' });
    });

    expect(renders['top one'] ?? 0).toBe(0);
    expect(renders['top two'] ?? 0).toBe(0);
    expect(renders['down below']).toBeGreaterThan(0);
  });

  it('adding a toast renders only the new bar', () => {
    render(<Toaster />);
    act(() => {
      show('one');
      show('two');
    });
    reset();

    act(() => {
      show('three');
    });

    // The others read their new place from the Toaster's shared slots.
    expect(renders.one ?? 0).toBe(0);
    expect(renders.two ?? 0).toBe(0);
    expect(renders.three).toBe(1);
  });

  it('dismissing the back toast renders only that one', () => {
    render(<Toaster />);
    let back = '';
    act(() => {
      back = show('back');
      show('middle');
      show('front');
    });
    reset();

    act(() => {
      toast.dismiss(back);
    });

    expect(renders.back).toBeGreaterThan(0);
    expect(renders.middle ?? 0).toBe(0);
    expect(renders.front ?? 0).toBe(0);
  });

  it('dismissing the front toast renders none of the others', () => {
    render(<Toaster />);
    let front = '';
    act(() => {
      show('back');
      show('middle');
      front = show('front');
    });
    reset();

    act(() => {
      toast.dismiss(front);
    });

    expect(renders.back ?? 0).toBe(0);
    expect(renders.middle ?? 0).toBe(0);
  });

  it('pressing to pause renders no bar', () => {
    render(<Toaster />);
    act(() => {
      show('one');
      show('two');
    });
    reset();

    fireEvent(screen.getByText('two'), 'pressIn');
    fireEvent(screen.getByText('two'), 'pressOut');

    expect(renders.one ?? 0).toBe(0);
    expect(renders.two ?? 0).toBe(0);
  });

  it('fanning out renders no bar', () => {
    render(<Toaster />);
    act(() => {
      show('back');
      show('middle');
      show('front');
    });
    reset();

    fireEvent.press(screen.getByText('front'));

    expect(renders.front ?? 0).toBe(0);
    expect(renders.middle ?? 0).toBe(0);
    expect(renders.back ?? 0).toBe(0);
  });
});

describe('animated styles per mounted bar', () => {
  const t = {
    type: 'blank',
    id: 'one',
    message: 'Plain',
    duration: 5000,
    pauseDuration: 0,
    resolvedPosition: 'top-center',
    createdAt: Date.now(),
    visible: true,
    dismissed: false,
  } as never;
  const styles = (stacked: boolean) => {
    const spy = jest.spyOn(Reanimated, 'useAnimatedStyle');
    spy.mockClear();
    render(<ToastBar toast={t} stacked={stacked} />);
    const count = spy.mock.calls.length;
    cleanup();
    return count;
  };

  it('is one for an opaque toast in a list: presence fades the wrapper', () => {
    expect(styles(false)).toBe(1);
  });

  it('is three for an opaque toast in a stack: wrapper, surface layer, content', () => {
    expect(styles(true)).toBe(3);
  });
});

describe('Undo ring', () => {
  it('does not restart when the bar re-renders around the same deadline', () => {
    const timing = jest.spyOn(Reanimated, 'withTiming');
    const t = {
      type: 'blank',
      id: 'undo',
      message: 'Archived',
      duration: 5000,
      pauseDuration: 0,
      resolvedPosition: 'top-center',
      createdAt: Date.now(),
      visible: true,
      dismissed: false,
      action: { label: 'Undo', onPress: () => {}, countdown: true },
    } as never;
    const endsAt = Date.now() + 5000;
    const view = render(<ToastBar toast={t} countdownEndsAt={endsAt} countdownTotal={5000} />);
    const starts = () => timing.mock.calls.filter((call) => (call[1] as { easing?: unknown })?.easing === Reanimated.Easing.linear).length;
    expect(starts()).toBe(1);

    // The same deadline, a few ms later by the clock: the same drain.
    view.rerender(<ToastBar toast={t} countdownEndsAt={endsAt + 30} countdownTotal={5000} paused={false} />);
    expect(starts()).toBe(1);

    // A pause moves the deadline: the ring follows it.
    view.rerender(<ToastBar toast={t} countdownEndsAt={endsAt + 3000} countdownTotal={5000} />);
    expect(starts()).toBe(2);
  });
});
