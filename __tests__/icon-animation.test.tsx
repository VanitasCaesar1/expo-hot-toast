import { act, render, screen, cleanup } from '@testing-library/react-native';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Pressable } from 'react-native';
import * as Reanimated from 'react-native-reanimated';
import { stub } from './reanimated-stub';
import { ToastIcon, CHECK_PATH_LENGTH } from '../src/components/icons';
import { ToastBar } from '../src/components/toast-bar';
import type { ToastBarProps } from '../src/components/toast-bar';
import { defaultTheme, mergeTheme } from '../src/core/defaults';
import type { Toast } from '../src/core/types';

/*
 * The Reanimated stub in jest.setup.js collapses `withTiming` and `withDelay`
 * to their target value, which throws the configured timings away. They are
 * spied on instead (same approach as gesture-physics.test.tsx) and the timings
 * are read back from the recorded calls. `useAnimatedProps` and
 * `useAnimatedStyle` are evaluated once at render, so the host node shows the
 * first frame.
 */

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

type HostNode = { props: Record<string, any> };

function hosts(name: string): HostNode[] {
  return (
    screen as unknown as { UNSAFE_queryAllByType: (type: string) => HostNode[] }
  ).UNSAFE_queryAllByType(name);
}

function spyTimings() {
  return {
    delay: jest.spyOn(Reanimated, 'withDelay'),
    timing: jest.spyOn(Reanimated, 'withTiming'),
  };
}

const makeToast = (overrides: Partial<Toast> = {}): Toast => ({
  type: 'success',
  id: 'toast-1',
  message: 'hello',
  pauseDuration: 0,
  resolvedPosition: 'top-center',
  createdAt: 0,
  visible: true,
  dismissed: false,
  ...overrides,
});

/** Only what these tests vary; the rest is inert. */
const Bar = (props: Pick<ToastBarProps, 'toast' | 'theme' | 'reduceMotion'>) => (
  <ToastBar
    atTop
    reverseOrder={false}
    onDismiss={jest.fn()}
    onPressIn={jest.fn()}
    onPressOut={jest.fn()}
    panThreshold={0}
    {...props}
  />
);

const delaysOf = (spy: jest.SpiedFunction<typeof Reanimated.withDelay>) =>
  spy.mock.calls.map((call) => call[0]);

describe('success checkmark draw-in', () => {
  it('measures the path from its two segments', () => {
    expect(CHECK_PATH_LENGTH).toBeCloseTo(Math.hypot(11, 11) + Math.hypot(5, 5), 10);
    expect(CHECK_PATH_LENGTH).toBeCloseTo(22.627, 3);
  });

  it('starts undrawn: dash offset equals the path length', () => {
    render(<ToastIcon kind="success" size={22} theme={defaultTheme} />);

    const path = hosts('Path')[0]!;
    expect(path.props.animatedProps.strokeDashoffset).toBeCloseTo(CHECK_PATH_LENGTH, 10);
    // One dash exactly as long as the path, and a gap too wide to repeat in it.
    expect(path.props.strokeDasharray[0]).toBeCloseTo(CHECK_PATH_LENGTH, 10);
    expect(path.props.strokeDasharray[1]).toBeGreaterThan(CHECK_PATH_LENGTH);
  });

  it('draws over 200ms, ease-out, after a 200ms delay', () => {
    const spies = spyTimings();
    render(<ToastIcon kind="success" size={22} theme={defaultTheme} />);

    expect(delaysOf(spies.delay)).toEqual([200]);
    expect(spies.timing).toHaveBeenCalledTimes(1);
    const [target, config] = spies.timing.mock.calls[0]!;
    expect(target).toBe(1);
    expect(config).toMatchObject({ duration: 200 });
    expect(typeof (config as { easing: unknown }).easing).toBe('function');
    // The pop's overshoot curve would make the tick bounce.
    expect((config as { easing: unknown }).easing).not.toBe(defaultTheme.motion.iconEasing);
  });

  it('does not replay on a re-render', () => {
    const spies = spyTimings();
    const { rerender } = render(<ToastIcon kind="success" size={22} theme={defaultTheme} />);
    rerender(<ToastIcon kind="success" size={24} theme={defaultTheme} />);

    expect(spies.delay).toHaveBeenCalledTimes(1);
  });

  it('renders the finished check, with no animation, under Reduce Motion', () => {
    const spies = spyTimings();
    render(<ToastIcon kind="success" size={22} theme={defaultTheme} reduceMotion />);

    expect(hosts('Path')[0]!.props.animatedProps.strokeDashoffset).toBe(0);
    expect(spies.delay).not.toHaveBeenCalled();
    expect(spies.timing).not.toHaveBeenCalled();
  });
});

describe('error mark', () => {
  it('leaves the circle to the pop and starts the mark hidden', () => {
    render(<ToastIcon kind="error" size={22} theme={defaultTheme} />);

    expect(hosts('Circle')[0]!.props.animatedProps).toBeUndefined();
    expect(hosts('Path')[0]!.props.animatedProps.opacity).toBe(0);
  });

  it('fades the mark in 150ms after the pop starts, over 200ms', () => {
    const spies = spyTimings();
    render(<ToastIcon kind="error" size={22} theme={defaultTheme} />);

    expect(delaysOf(spies.delay)).toEqual([defaultTheme.motion.iconPopDelay + 150]);
    expect(spies.timing.mock.calls[0]![1]).toMatchObject({ duration: 200 });
  });

  it('follows a retuned iconPopDelay', () => {
    const spies = spyTimings();
    const theme = mergeTheme(defaultTheme, { motion: { iconPopDelay: 40 } });
    render(<ToastIcon kind="error" size={22} theme={theme} />);

    expect(delaysOf(spies.delay)).toEqual([190]);
  });

  it('shows the mark at once under Reduce Motion', () => {
    const spies = spyTimings();
    render(<ToastIcon kind="error" size={22} theme={defaultTheme} reduceMotion />);

    expect(hosts('Path')[0]!.props.animatedProps.opacity).toBe(1);
    expect(spies.delay).not.toHaveBeenCalled();
  });
});

/** Reports the bar's first layout, which is what lets a toast enter. */
function layout(height = 56) {
  const bars = (screen as unknown as { UNSAFE_getAllByType: (type: unknown) => Array<{ props: Record<string, any> }> })
    .UNSAFE_getAllByType(Pressable);
  act(() => {
    bars[0]!.props.onLayout({ nativeEvent: { layout: { height } } });
  });
}

describe('ToastBar icon', () => {
  const popTheme = mergeTheme(defaultTheme, {
    motion: { iconPop: 777, iconPopDelay: 333, iconEasing: ((t: number) => t * t) as never },
  });

  /** A type change's pop is the only animation delayed by `iconPopDelay` (333 here). */
  const popStarts = (spies: ReturnType<typeof spyTimings>) =>
    spies.delay.mock.calls.filter((call) => call[0] === 333);
  const iconWrapper = () => hosts('View').find((node) => flattened(node.props.style).marginRight === 7)!;

  it('starts at 0.85 and rides the content: no opacity of its own, no delayed pop', () => {
    const spies = spyTimings();
    render(<Bar toast={makeToast({ iconStyle: { marginRight: 7 } })} theme={popTheme} />);

    const style = flattened(iconWrapper().props.style);
    expect(style.opacity).toBeUndefined();
    expect(style.transform).toEqual([{ scale: 0.85 }]);
    expect(popStarts(spies)).toHaveLength(0);
  });

  it('pops when the type changes in place, as in toast.promise', () => {
    const spies = spyTimings();
    const { rerender } = render(<Bar toast={makeToast({ type: 'loading' })} theme={popTheme} />);
    layout();
    expect(popStarts(spies)).toHaveLength(0);

    rerender(<Bar toast={makeToast({ type: 'success' })} theme={popTheme} />);
    expect(popStarts(spies)).toHaveLength(1);
    const pop = spies.timing.mock.calls.find((call) => (call[1] as any)?.duration === 777)!;
    expect(pop[0]).toBe(1);
    expect((pop[1] as any).easing).toBe(popTheme.motion.iconEasing);
  });

  it('does not pop for a re-render that changes nothing about the icon', () => {
    const spies = spyTimings();
    const { rerender } = render(<Bar toast={makeToast()} theme={popTheme} />);
    rerender(<Bar toast={makeToast({ message: 'new words' })} theme={{ ...popTheme }} />);

    expect(popStarts(spies)).toHaveLength(0);
  });

  it('does not pop on the way out, or when the toast is revived', () => {
    const spies = spyTimings();
    const { rerender } = render(<Bar toast={makeToast()} theme={popTheme} />);
    rerender(<Bar toast={makeToast({ visible: false, dismissed: true })} theme={popTheme} />);
    rerender(<Bar toast={makeToast()} theme={popTheme} />);

    expect(popStarts(spies)).toHaveLength(0);
  });

  it('does not pop a type change that happens while the toast is leaving', () => {
    const spies = spyTimings();
    const { rerender } = render(<Bar toast={makeToast({ type: 'loading' })} theme={popTheme} />);
    rerender(<Bar toast={makeToast({ type: 'success', visible: false, dismissed: true })} theme={popTheme} />);

    expect(popStarts(spies)).toHaveLength(0);
  });

  it('does not pop a type change under Reduce Motion', () => {
    const spies = spyTimings();
    const { rerender } = render(<Bar toast={makeToast({ type: 'loading' })} theme={popTheme} reduceMotion />);
    rerender(<Bar toast={makeToast({ type: 'success' })} theme={popTheme} reduceMotion />);

    expect(popStarts(spies)).toHaveLength(0);
    // And the glyph inside draws no animation either.
    expect(hosts('Path')[0]!.props.animatedProps.strokeDashoffset).toBe(0);
    expect(spies.delay).not.toHaveBeenCalled();
  });
});

/*
 * A toast waits, invisible, for its first height before it enters; once the
 * enter finishes the bar stops passing its animated style, so the view's own
 * props carry the settled state. On Android (Reanimated 4.5, Fabric) a later
 * commit could otherwise restore the style's first value, opacity 0: a promise
 * toast that loaded for a few seconds resolved to an empty pill.
 */
describe('entering and settling', () => {
  /** The enter is the one `withTiming(1)` that reports back when it finishes. */
  const entersOf = (spy: jest.SpiedFunction<typeof Reanimated.withTiming>) =>
    spy.mock.calls.filter((call) => call[0] === 1 && typeof call[2] === 'function');

  const popTheme = mergeTheme(defaultTheme, { motion: { iconPop: 777, iconPopDelay: 333 } });
  const contentView = () =>
    hosts('View').find((node) => {
      const style = flattened(node.props.style);
      return style.flexShrink === 1 && style.flexDirection === 'row' && style.gap === undefined && style.paddingVertical === undefined;
    })!;

  it('waits for the first height before it enters', () => {
    const timing = jest.spyOn(Reanimated, 'withTiming');
    render(<Bar toast={makeToast()} theme={popTheme} />);
    expect(entersOf(timing)).toHaveLength(0);

    layout();
    expect(entersOf(timing)).toHaveLength(1);
  });

  it('does not enter twice for a second measurement', () => {
    const timing = jest.spyOn(Reanimated, 'withTiming');
    render(<Bar toast={makeToast()} theme={popTheme} />);
    layout(56);
    layout(72);
    expect(entersOf(timing)).toHaveLength(1);
  });

  it('drops the content fade once the enter finishes', () => {
    render(<Bar toast={makeToast()} theme={popTheme} />);
    layout();
    expect(flattened(contentView().props.style).opacity).toBe(0);

    act(() => stub.__flush());
    expect(flattened(contentView().props.style).opacity).toBeUndefined();
  });

  it('puts the fade back for the exit', () => {
    const { rerender } = render(<Bar toast={makeToast()} theme={popTheme} />);
    layout();
    act(() => stub.__flush());

    rerender(<Bar toast={makeToast({ visible: false, dismissed: true })} theme={popTheme} />);
    expect(flattened(contentView().props.style).opacity).toBeDefined();
  });

  it('keeps the content settled through a type change', () => {
    const { rerender } = render(<Bar toast={makeToast({ type: 'loading' })} theme={popTheme} />);
    layout();
    act(() => stub.__flush());

    rerender(<Bar toast={makeToast({ type: 'success' })} theme={popTheme} />);
    expect(flattened(contentView().props.style).opacity).toBeUndefined();
  });
});

function flattened(style: unknown): Record<string, any> {
  if (!style) return {};
  if (!Array.isArray(style)) return style as Record<string, any>;
  return style
    .filter(Boolean)
    .reduce<Record<string, any>>((acc, entry) => Object.assign(acc, flattened(entry)), {});
}
