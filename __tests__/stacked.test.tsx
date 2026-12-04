import { render, renderHook, screen, act, fireEvent, cleanup } from '@testing-library/react-native';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { AccessibilityInfo, Platform, Pressable, StyleSheet } from 'react-native';
import * as Reanimated from 'react-native-reanimated';
import { stub } from './reanimated-stub';
import { Toaster } from '../src/components/toaster';
import { toast } from '../src/core/toast';
import { getState, __resetStore } from '../src/core/store';
import { __resetIdCounter } from '../src/core/ids';
import { __resetAccessibilityCache, useScreenReaderEnabled } from '../src/utils/a11y';

const mock = stub;

beforeEach(() => {
  mock.__setLiveStyles(true);
  __resetStore();
  __resetIdCounter();
  __resetAccessibilityCache();
  jest.clearAllMocks();
});

afterEach(() => {
  cleanup();
  mock.__setLiveStyles(false);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

type Host = { props: Record<string, any>; parent: Host | null };

/** The transform wrapper of the toast showing `text`. */
function wrapperOf(text: string): Host {
  let node = screen.getByText(text, { includeHiddenElements: true }).parent as Host | null;
  while (node) {
    const style = StyleSheet.flatten(node.props.style) as { transform?: Array<Record<string, number>> } | undefined;
    if (style?.transform?.some((step) => 'translateY' in step)) return node;
    node = node.parent;
  }
  throw new Error(`no transform wrapper around "${text}"`);
}

const place = (text: string) => {
  const style = StyleSheet.flatten(wrapperOf(text).props.style) as { zIndex?: number; transform: Array<Record<string, number>> };
  return {
    y: style.transform.find((step) => 'translateY' in step)!.translateY!,
    scale: style.transform.find((step) => 'scale' in step)!.scale!,
    zIndex: style.zIndex,
  };
};

/** Reports every mounted toast's first layout, which is what lets it enter and be placed. */
function measureAll(height = 56) {
  const bars = (screen as unknown as { UNSAFE_getAllByType: (type: unknown) => Array<{ props: Record<string, any> }> }).UNSAFE_getAllByType(Pressable);
  act(() => {
    bars.forEach((bar) => bar.props.onLayout?.({ nativeEvent: { layout: { height } } }));
    // The reactions that place the toasts run on the UI thread when heights land.
    mock.__react();
  });
}

/** True when the toast showing `text` sits tucked behind the front of a collapsed stack. */
function tucked(text: string): boolean {
  measureAll();
  return place(text).scale < 1;
}

function three() {
  act(() => {
    toast('first');
    toast('second');
    toast('third');
  });
}

describe('<Toaster> stacks by default', () => {
  it('shows the newest toast in front and tucks every older one behind it', () => {
    render(<Toaster />);
    three();

    expect(tucked('third')).toBe(false);
    expect(tucked('second')).toBe(true);
    expect(tucked('first')).toBe(true);
  });

  it('lays toasts out as a list with stacked={false}', () => {
    render(<Toaster stacked={false} />);
    three();
    expect(tucked('second')).toBe(false);
    expect(tucked('first')).toBe(false);
  });

  const treeOrder = () =>
    screen.getAllByText(/first|second|third/, { includeHiddenElements: true }).map((node) => node.props.children);

  it('draws back to front with no z-index, so the front lands on top', () => {
    render(<Toaster />);
    three();

    expect(treeOrder()).toEqual(['first', 'second', 'third']);
    expect(place('third').zIndex).toBeUndefined();
  });

  it('renders a list front first, so a screen reader meets the toasts in screen order', () => {
    render(<Toaster stacked={false} />);
    three();

    expect(treeOrder()).toEqual(['third', 'second', 'first']);
  });

  it('puts the oldest toast in front with reverseOrder', () => {
    const treeOrder = () =>
      screen.getAllByText(/first|second|third/, { includeHiddenElements: true }).map((node) => node.props.children);
    render(<Toaster reverseOrder />);
    three();

    expect(tucked('first')).toBe(false);
    expect(tucked('second')).toBe(true);
    expect(tucked('third')).toBe(true);
    expect(treeOrder()).toEqual(['third', 'second', 'first']);
  });

  it('is a list while a screen reader is running, which needs every toast\'s content', async () => {
    jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
    render(<Toaster />);
    await act(async () => {
      await Promise.resolve();
    });
    three();

    expect(tucked('second')).toBe(false);
    expect(tucked('first')).toBe(false);
    // Nothing to fan out, so a tap does not become a stack tap.
    const press = screen.UNSAFE_getAllByType(Pressable)[0]!;
    expect(press.props.onPress).toBeUndefined();
  });
});

describe('<Toaster> tap to fan out', () => {
  it('fans a collapsed stack out on a tap, without firing onPress or dismissing', () => {
    const onPress = jest.fn();
    render(<Toaster />);
    act(() => {
      toast('behind');
      toast('front', { onPress, dismissOnTap: true });
    });

    fireEvent.press(screen.getByText('front'));

    expect(tucked('behind')).toBe(false);
    expect(onPress).not.toHaveBeenCalled();
    expect(getState().toasts.every((t) => !t.dismissed)).toBe(true);

    // Fanned out, a tap acts on the toast tapped, as usual.
    fireEvent.press(screen.getByText('front'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('does not fan out on press-in, which only pauses the timers', () => {
    render(<Toaster />);
    three();

    fireEvent(screen.getByText('third'), 'pressIn');
    expect(tucked('second')).toBe(true);

    fireEvent(screen.getByText('third'), 'pressOut');
    expect(tucked('second')).toBe(true);
  });

  it('sets the expand value on the tap itself, so the spring starts on that frame', () => {
    const springs = jest.spyOn(Reanimated, 'withSpring');
    render(<Toaster />);
    three();
    springs.mockClear();

    fireEvent.press(screen.getByText('third'));

    expect(springs.mock.calls.some((call) => call[0] === 1)).toBe(true);
  });

  it('acts as before on a lone toast', () => {
    render(<Toaster />);
    act(() => {
      toast('alone', { dismissOnTap: true });
    });

    fireEvent.press(screen.getByText('alone'));

    expect(getState().toasts[0]).toMatchObject({ dismissed: true, dismissReason: 'tap' });
  });

  it('folds back after a while without interaction, and a touch holds it open', () => {
    jest.useFakeTimers();
    render(<Toaster />);
    three();
    fireEvent.press(screen.getByText('third'));
    expect(tucked('second')).toBe(false);

    act(() => {
      jest.advanceTimersByTime(2000);
    });
    fireEvent(screen.getByText('third'), 'pressIn');
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(tucked('second')).toBe(false);

    fireEvent(screen.getByText('third'), 'pressOut');
    act(() => {
      jest.advanceTimersByTime(2600);
    });
    expect(tucked('second')).toBe(true);
  });

  it('holds the timers while fanned out, and lets them run once it folds', () => {
    jest.useFakeTimers();
    render(<Toaster />);
    act(() => {
      toast('older', { duration: 3000 });
      toast('newer', { duration: 3000 });
    });
    fireEvent.press(screen.getByText('newer'));

    act(() => {
      jest.advanceTimersByTime(2400);
    });
    expect(getState().toasts.every((t) => !t.dismissed)).toBe(true);

    // Folds at 2.5 s; the timers then have what time was left.
    act(() => {
      jest.advanceTimersByTime(8000);
    });
    expect(getState().toasts.every((t) => t.dismissed)).toBe(true);
  });

  it('folds when fewer than two toasts are left', () => {
    jest.useFakeTimers();
    render(<Toaster />);
    let front = '';
    act(() => {
      toast('old');
      front = toast('new');
    });
    fireEvent.press(screen.getByText('new'));
    act(() => {
      toast.dismiss(front);
    });
    act(() => {
      toast('newest');
    });

    // The stack is collapsed again for the next arrival.
    expect(tucked('old')).toBe(true);
  });
});

describe('<Toaster> placement', () => {
  it('brings the next toast to the front the moment the front one is dismissed', () => {
    jest.useFakeTimers();
    render(<Toaster />);
    let front = '';
    act(() => {
      toast('first');
      toast('second');
      front = toast('third');
    });
    act(() => {
      toast.dismiss(front);
    });
    // 'third' is leaving; 'second' is the front now, not tucked behind it.
    expect(tucked('second')).toBe(false);
    expect(tucked('first')).toBe(true);
  });

  it('keeps a leaving toast where it was while its siblings move up', () => {
    mock.__setLiveStyles(true);
    jest.useFakeTimers();
    render(<Toaster />);
    let middle = '';
    act(() => {
      toast('oldest');
      middle = toast('middle');
      toast('newest');
    });
    measureAll(56);

    // Collapsed: toast i is tucked i * 10 px, scaled about its near edge and
    // pulled back by 56 * (1 - scale) so its far edge is what shows.
    const before = { middle: place('middle').y, oldest: place('oldest').y };
    expect(before.middle).toBeCloseTo(10 + 56 * 0.05);
    expect(before.oldest).toBeCloseTo(20 + 56 * 0.1);

    act(() => {
      toast.dismiss(middle);
    });

    // The oldest moves up into the middle's place on the same commit...
    expect(place('oldest').y).toBeCloseTo(before.middle);
    // ...and the leaving toast is not retargeted: its offset is its old one plus
    // the exit's own travel (a quarter of its height, toward its edge).
    expect(place('middle').y).toBeCloseTo(before.middle - 56 * 0.25);
  });

  it('fans out to a list: heights ahead plus a gap each, at full size', () => {
    mock.__setLiveStyles(true);
    render(<Toaster gap={14} />);
    three();
    measureAll(56);

    fireEvent.press(screen.getByText('third'));

    expect(place('third')).toMatchObject({ y: 0, scale: 1 });
    expect(place('second')).toMatchObject({ y: 56 + 14, scale: 1 });
    expect(place('first')).toMatchObject({ y: 2 * (56 + 14), scale: 1 });
  });

  it('waits for a toast\'s first measurement before it enters', () => {
    const enters = () =>
      (Reanimated.withTiming as unknown as jest.Mock).mock.calls.filter((call) => call[0] === 1 && typeof call[2] === 'function');
    const timing = jest.spyOn(Reanimated, 'withTiming');
    render(<Toaster />);
    act(() => {
      toast('measured late');
    });
    expect(timing.mock.calls.filter((call) => call[0] === 1 && typeof call[2] === 'function')).toHaveLength(0);

    measureAll(56);
    expect(enters()).toHaveLength(1);
  });
});

describe('<Toaster> leaving and tapping', () => {
  it('draws a leaving front toast above the toast that takes its place', () => {
    render(<Toaster />);
    let front = '';
    act(() => {
      toast('first');
      toast('second');
      front = toast('third');
    });
    act(() => {
      toast.dismiss(front);
    });

    // Later in the tree draws on top: the leaving front keeps its place there.
    const order = screen.getAllByText(/first|second|third/, { includeHiddenElements: true }).map((node) => node.props.children);
    expect(order).toEqual(['first', 'second', 'third']);
  });

  it('keeps a leaving toast behind the front one it was tucked behind', () => {
    render(<Toaster />);
    let middle = '';
    act(() => {
      toast('oldest');
      middle = toast('middle');
      toast('newest');
    });
    act(() => {
      toast.dismiss(middle);
    });

    const order = screen.getAllByText(/oldest|middle|newest/, { includeHiddenElements: true }).map((node) => node.props.children);
    expect(order).toEqual(['oldest', 'middle', 'newest']);
  });

  it('does not catch touches on a toast that is leaving', () => {
    render(<Toaster toastOptions={{ duration: 60000 }} />);
    let id = '';
    act(() => {
      id = toast('ghost');
    });
    expect(wrapperOf('ghost').props.pointerEvents).toBeUndefined();
    act(() => {
      toast.dismiss(id);
    });

    expect(wrapperOf('ghost').props.pointerEvents).toBe('none');
  });

  it('on Android, the tap that fans a stack out does not also dismiss the toast', () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    render(<Toaster visibleToasts={3} toastOptions={{ duration: 60000 }} />);
    let front = '';
    act(() => {
      toast('first');
      front = toast('second');
    });

    const target = screen.getByText('second');
    fireEvent(target, 'pressIn');
    fireEvent(target, 'pressOut');
    fireEvent.press(target);

    expect(getState().toasts.find((t) => t.id === front)?.dismissed).toBeFalsy();
    expect(tucked('first')).toBe(false);
  });

  it('scales a left toast about its own left edge, not the middle of the screen', () => {
    render(<Toaster position="top-left" />);
    act(() => {
      toast('left');
    });

    const style = StyleSheet.flatten(wrapperOf('left').props.style) as { transformOrigin?: string };
    expect(style.transformOrigin).toBe('left top');
  });

  it('scales a bottom-right toast about its bottom right corner', () => {
    render(<Toaster position="bottom-right" />);
    act(() => {
      toast('right');
    });

    const style = StyleSheet.flatten(wrapperOf('right').props.style) as { transformOrigin?: string };
    expect(style.transformOrigin).toBe('right bottom');
  });
});

describe('<Toaster> with no layout animations', () => {
  it('passes no `layout` or `entering`/`exiting` prop to any view', () => {
    render(<Toaster />);
    three();
    const offenders = screen.UNSAFE_root.findAll(
      (node) =>
        typeof node.type === 'string' &&
        (node.props.layout !== undefined || node.props.entering !== undefined || node.props.exiting !== undefined),
    );
    expect(offenders).toHaveLength(0);
  });
});

describe('useScreenReaderEnabled', () => {
  async function read(os: string, reported: boolean): Promise<boolean> {
    const platform = Platform as { OS: string };
    const original = platform.OS;
    platform.OS = os;
    __resetAccessibilityCache();
    jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(reported);
    try {
      const { result } = renderHook(() => useScreenReaderEnabled());
      await act(async () => {
        await Promise.resolve();
      });
      return result.current;
    } finally {
      platform.OS = original;
    }
  }

  it('reports a running screen reader on iOS and Android', async () => {
    expect(await read('ios', true)).toBe(true);
    expect(await read('android', true)).toBe(true);
  });

  it('ignores react-native-web, which reports one unconditionally', async () => {
    expect(await read('web', true)).toBe(false);
  });
});
