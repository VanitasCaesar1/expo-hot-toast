import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toaster, toast } from '../../src/web';
import { __resetStore, getState } from '../../src/core/store';
import { __resetProgress, progressValue } from '../../src/core/progress';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() {
      return (this as HTMLElement).classList.contains('eht-content') ? 40 : 0;
    },
  });
  __resetStore();
  __resetProgress();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  if (offsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeight);
});

const mount = (props: Parameters<typeof Toaster>[0] = {}) => act(() => root.render(<Toaster {...props} />));
const show = (fire: () => unknown) => act(() => void fire());
const toasts = () => [...container.querySelectorAll<HTMLElement>('.eht-toast')];
const byText = (text: string) => toasts().find((t) => t.textContent?.includes(text));
const items = () => [...container.querySelectorAll<HTMLElement>('.eht-item')];
const item = (text: string) => items().find((i) => i.textContent?.includes(text))!;

// jsdom has no layout: every toast's content is 40px tall.
const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');

function pointer(el: Element, type: string, x: number, y: number, timeStamp?: number) {
  const event = new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'touch', button: 0 });
  if (timeStamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  act(() => void el.dispatchEvent(event));
}

describe('expo-hot-toast/web', () => {
  it('queues overflow by default: older toasts in a burst wait instead of leaving', () => {
    mount();
    show(() => {
      for (let n = 1; n <= 5; n++) toast(`T${n}`);
    });
    expect(getState().toasts.filter((t) => t.dismissed)).toEqual([]);
    expect(getState().settings.overflow).toBe('queue');
  });

  it("overflow='dismiss' lets older plain toasts leave", () => {
    mount({ overflow: 'dismiss' });
    show(() => {
      for (let n = 1; n <= 5; n++) toast(`T${n}`);
    });
    expect(getState().toasts.filter((t) => t.dismissed).map((t) => [t.message, t.dismissReason])).toEqual([
      ['T2', 'overflow'],
      ['T1', 'overflow'],
    ]);
  });

  it('renders a toast with its message and description, inside a live region there from the start', () => {
    mount();
    // The region exists before any toast, so the first one is read out too.
    const region = document.querySelector('[data-expo-hot-toast]')!;
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.getAttribute('role')).toBe('region');
    show(() => toast.success('Changes saved', { description: 'All good' }));
    const el = byText('Changes saved')!;
    expect(el).toBeTruthy();
    expect(el.textContent).toContain('All good');
    expect(region.contains(el)).toBe(true);
    // Not a second region of its own, which would read it twice.
    expect(el.getAttribute('aria-live')).toBeNull();
  });

  it('announces errors assertively', () => {
    mount();
    show(() => toast.error('Payment failed'));
    expect(byText('Payment failed')!.getAttribute('role')).toBe('alert');
  });

  it('dismisses with its exit, then removes the toast', () => {
    vi.useFakeTimers();
    mount();
    let id = '';
    show(() => (id = toast('Bye')));
    show(() => toast.dismiss(id));
    expect(container.querySelector('.eht-item')?.getAttribute('data-state')).toBe('leaving');
    for (let i = 0; i < 10; i++) act(() => void vi.advanceTimersByTime(200));
    expect(byText('Bye')).toBeUndefined();
  });

  it('runs an action and then dismisses', () => {
    const onPress = vi.fn();
    mount();
    show(() => toast('Archived', { action: { label: 'Undo', onPress } }));
    const button = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!;
    act(() => button.click());
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.eht-item')?.getAttribute('data-state')).toBe('leaving');
  });

  it('writes progress straight to the bar, without re-rendering the toast', () => {
    mount();
    let job!: ReturnType<typeof toast.progress>;
    show(() => (job = toast.progress('Uploading')));
    const fill = container.querySelector<HTMLElement>('.eht-fill')!;
    const before = byText('Uploading')!;
    job.set(0.4);
    expect(fill.style.transform).toBe('scaleX(0.4)');
    expect(container.querySelector('.eht-percent')!.textContent).toBe('40%');
    job.set('indeterminate');
    expect(container.querySelector('.eht-bar')!.hasAttribute('data-indeterminate')).toBe(true);
    // The same element: setting progress did not replace the toast.
    expect(byText('Uploading')).toBe(before);
    show(() => job.success('Uploaded'));
    expect(byText('Uploaded')).toBeTruthy();
    expect(container.querySelector('.eht-bar')).toBeNull();
  });

  it('opens expandable details', () => {
    mount();
    show(() => toast.error('3 failed', { expandable: { content: 'a.jpg, b.jpg' } }));
    expect(container.textContent).not.toContain('a.jpg, b.jpg');
    const toggle = container.querySelector<HTMLButtonElement>('[aria-label="Show details"]')!;
    act(() => toggle.click());
    expect(container.textContent).toContain('a.jpg, b.jpg');
    expect(container.querySelector('[aria-label="Hide details"]')!.getAttribute('aria-expanded')).toBe('true');
  });

  it('dismisses a toast swiped right past the threshold', () => {
    const onDismiss = vi.fn();
    mount();
    show(() => toast('Swipe me', { onDismiss }));
    const el = byText('Swipe me')!;
    pointer(el, 'pointerdown', 100, 50, 1000);
    pointer(el, 'pointermove', 130, 50, 1050);
    pointer(el, 'pointermove', 200, 50, 1300);
    pointer(el, 'pointerup', 200, 50, 1320);
    expect(container.querySelector('.eht-item')?.getAttribute('data-state')).toBe('leaving');
  });

  it('dismisses a bottom pill flicked down', () => {
    mount({ position: 'bottom-center' });
    show(() => toast('Down'));
    const el = byText('Down')!;
    pointer(el, 'pointerdown', 100, 50, 1000);
    pointer(el, 'pointermove', 100, 70, 1030);
    pointer(el, 'pointermove', 100, 110, 1060);
    pointer(el, 'pointerup', 100, 110, 1070);
    expect(container.querySelector('.eht-item')?.getAttribute('data-state')).toBe('leaving');
  });

  it('dismisses a flick with no move events before the release', () => {
    mount();
    show(() => toast('Flick'));
    const el = byText('Flick')!;
    pointer(el, 'pointerdown', 100, 50, 1000);
    pointer(el, 'pointerup', 220, 50, 1040);
    expect(container.querySelector('.eht-item')?.getAttribute('data-state')).toBe('leaving');
  });

  it('springs back from a short drag', () => {
    mount();
    show(() => toast('Stay'));
    const el = byText('Stay')!;
    pointer(el, 'pointerdown', 100, 50, 1000);
    pointer(el, 'pointermove', 115, 50, 1200);
    pointer(el, 'pointermove', 130, 50, 1400);
    pointer(el, 'pointerup', 130, 50, 1800);
    expect(container.querySelector('.eht-item')?.getAttribute('data-state')).not.toBe('leaving');
  });

  it('swipes a Material snackbar sideways, not down', () => {
    mount({ preset: 'material' });
    show(() => toast('Snack'));
    const el = byText('Snack')!;
    expect(el.getAttribute('data-variant')).toBe('snackbar');
    pointer(el, 'pointerdown', 100, 50, 1000);
    pointer(el, 'pointermove', 100, 80, 1050);
    pointer(el, 'pointermove', 100, 140, 1300);
    pointer(el, 'pointerup', 100, 140, 1320);
    expect(container.querySelector('.eht-item')?.getAttribute('data-state')).not.toBe('leaving');
  });

  it('places the Material snackbar at the bottom, full width', () => {
    mount({ preset: 'material' });
    show(() => toast('Snack'));
    expect(container.querySelector('.eht-stack')!.getAttribute('data-position')).toBe('bottom-center');
    expect(byText('Snack')!.style.width).toBe('100%');
  });

  it('flattens React Native style arrays from merged options', () => {
    mount({ toastOptions: { style: { borderRadius: 4 } } });
    show(() => toast('Styled', { style: { color: 'red' } }));
    const el = byText('Styled')!;
    expect(el.style.borderRadius).toBe('4px');
    expect(el.style.color).toBe('red');
  });

  it('applies classNames to each part', () => {
    mount();
    show(() => toast('Classy', { classNames: { toast: 'my-toast', title: 'my-title' } }));
    expect(container.querySelector('.my-toast')).toBeTruthy();
    expect(container.querySelector('.my-title')!.textContent).toBe('Classy');
  });

  it('lets classes style a part in place of its tokens', () => {
    mount();
    show(() => toast('Classy', { unstyled: true, classNames: { toast: 'card', title: 'big' } }));
    const title = container.querySelector<HTMLElement>('.big')!;
    expect(title.style.fontSize).toBe('');
    const content = container.querySelector<HTMLElement>('.eht-content')!;
    expect(content.style.paddingTop).toBe('');
  });

  it('counts deduplicated repeats', () => {
    mount();
    show(() => toast.error('Offline', { dedupeKey: 'offline' }));
    show(() => toast.error('Offline', { dedupeKey: 'offline' }));
    show(() => toast.error('Offline', { dedupeKey: 'offline' }));
    expect(toasts()).toHaveLength(1);
    expect(container.querySelector('.eht-badge')!.textContent).toBe('×3');
  });

  it('pauses while the mouse is over a toast', () => {
    vi.useFakeTimers();
    mount();
    show(() => toast('Hover', { duration: 1000 }));
    const el = byText('Hover')!;
    act(() => void el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
    act(() => void el.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' })));
    for (let i = 0; i < 10; i++) act(() => void vi.advanceTimersByTime(300));
    expect(container.querySelector('.eht-item')?.getAttribute('data-state')).not.toBe('leaving');
  });

  it('collapses a stack by default, newest in front, and fans it out under the pointer', () => {
    vi.useFakeTimers();
    mount();
    show(() => toast('One'));
    show(() => toast('Two'));
    show(() => toast('Three'));
    // The newest is first in the tree and at the edge; the two behind are tucked.
    expect(items().map((i) => i.textContent)).toEqual(['Three', 'Two', 'One']);
    expect(items().map((i) => i.hasAttribute('data-tucked'))).toEqual([false, true, true]);
    expect(items().map((i) => i.style.transform)).toEqual(['translateY(0px) scale(1)', 'translateY(10px) scale(0.95)', 'translateY(20px) scale(0.9)']);
    // Tucked toasts take the front toast's height; the front keeps its own.
    expect(toasts().map((t) => t.style.height)).toEqual(['', '40px', '40px']);
    act(() => void items()[0]!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
    expect(items().some((i) => i.hasAttribute('data-tucked'))).toBe(false);
    expect(items().map((i) => i.style.transform)).toEqual(['translateY(0px) scale(1)', 'translateY(54px) scale(1)', 'translateY(108px) scale(1)']);
    act(() => void items()[0]!.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' })));
    act(() => void vi.advanceTimersByTime(2600));
    expect(items()[1]!.hasAttribute('data-tucked')).toBe(true);
  });

  it('lists every toast with a gap when not stacked, from the bottom edge up', () => {
    mount({ stacked: false, position: 'bottom-center' });
    show(() => toast('One'));
    show(() => toast('Two'));
    expect(items().map((i) => i.style.transform)).toEqual(['translateY(0px) scale(1)', 'translateY(-54px) scale(1)']);
    expect(items().map((i) => i.style.bottom)).toEqual(['0px', '0px']);
  });

  it('puts the oldest in front with reverseOrder', () => {
    mount({ reverseOrder: true });
    show(() => toast('One'));
    show(() => toast('Two'));
    expect(items().map((i) => i.textContent)).toEqual(['One', 'Two']);
    expect(items().map((i) => i.hasAttribute('data-tucked'))).toEqual([false, true]);
  });

  it('brings the next toast to the front of a stack the moment the front one leaves', () => {
    mount();
    let front = '';
    show(() => toast('one'));
    show(() => toast('two'));
    show(() => (front = toast('three')));
    show(() => toast.dismiss(front));
    expect(item('three').getAttribute('data-state')).toBe('leaving');
    expect(item('two').hasAttribute('data-tucked')).toBe(false);
    expect(item('one').hasAttribute('data-tucked')).toBe(true);
    expect(item('two').style.transform).toBe('translateY(0px) scale(1)');
  });

  it('keeps a leaving toast where it was while its siblings close the gap', () => {
    mount({ stacked: false });
    let middle = '';
    show(() => toast('one'));
    show(() => (middle = toast('two')));
    show(() => toast('three'));
    // Newest first: three 0, two 54, one 108.
    expect(item('one').style.transform).toBe('translateY(108px) scale(1)');
    show(() => toast.dismiss(middle));
    expect(item('two').getAttribute('data-state')).toBe('leaving');
    expect(item('two').style.transform).toBe('translateY(54px) scale(1)');
    expect(item('one').style.transform).toBe('translateY(54px) scale(1)');
    expect(item('three').style.transform).toBe('translateY(0px) scale(1)');
    // It stays above its replacement.
    expect(Number(item('two').style.zIndex)).toBeGreaterThan(Number(item('one').style.zIndex));
  });

  it('hides tucked toasts from assistive tech', () => {
    mount();
    show(() => toast('One'));
    show(() => toast('Two'));
    expect(item('Two').getAttribute('aria-hidden')).toBeNull();
    expect(item('One').getAttribute('aria-hidden')).toBe('true');
    // The live region is still the Toaster's root.
    expect(container.querySelector('[data-expo-hot-toast]')!.getAttribute('aria-live')).toBe('polite');
  });

  it('fans a collapsed stack out on a tap without pressing the toast', () => {
    const onPress = vi.fn();
    mount();
    show(() => toast('One'));
    show(() => toast('Two', { onPress }));
    act(() => byText('Two')!.click());
    expect(onPress).not.toHaveBeenCalled();
    expect(items().some((i) => i.hasAttribute('data-tucked'))).toBe(false);
    expect(item('Two').getAttribute('data-state')).not.toBe('leaving');
    // Fanned out, a tap acts on the toast.
    act(() => byText('Two')!.click());
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('holds the timers while a tap keeps the stack open, and folds it back later', () => {
    vi.useFakeTimers();
    mount();
    show(() => toast('One', { duration: 1000 }));
    show(() => toast('Two', { duration: 1000 }));
    act(() => byText('Two')!.click());
    expect(getState().pausedAt).not.toBeUndefined();
    act(() => void vi.advanceTimersByTime(2600));
    expect(getState().pausedAt).toBeUndefined();
    expect(item('One').hasAttribute('data-tucked')).toBe(true);
  });

  it('acts on a tap straight away with a single toast', () => {
    const onPress = vi.fn();
    mount();
    show(() => toast('Alone', { onPress }));
    act(() => byText('Alone')!.click());
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('only fades under Reduce Motion', () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...original(query), matches: query.includes('prefers-reduced-motion') })) as typeof window.matchMedia;
    try {
      mount();
      show(() => toast('Quiet'));
      const style = item('Quiet').style;
      expect(style.getPropertyValue('--eht-from-y')).toBe('0%');
      expect(style.getPropertyValue('--eht-from-scale')).toBe('1');
      expect(style.getPropertyValue('--eht-stack-dur')).toBe('0ms');
      expect(Number.parseFloat(style.getPropertyValue('--eht-enter'))).toBeLessThanOrEqual(200);
      expect(byText('Quiet')!.style.getPropertyValue('--eht-press-scale')).toBe('1');
    } finally {
      window.matchMedia = original;
    }
  });

  it('arrives from the edge on the default motion', () => {
    mount();
    show(() => toast('Hi'));
    const style = item('Hi').style;
    expect(style.getPropertyValue('--eht-enter')).toBe('320ms');
    expect(style.getPropertyValue('--eht-exit')).toBe('210ms');
    expect(style.getPropertyValue('--eht-from-scale')).toBe('0.96');
    expect(style.getPropertyValue('--eht-from-y')).toBe('-40%');
  });

  it('shrinks a toast while it is pressed', () => {
    mount();
    show(() => toast('Press'));
    const el = byText('Press')!;
    pointer(el, 'pointerdown', 10, 10);
    expect(el.hasAttribute('data-pressed')).toBe(true);
    expect(el.style.getPropertyValue('--eht-press-scale')).toBe('0.97');
    pointer(el, 'pointerup', 10, 10);
    expect(el.hasAttribute('data-pressed')).toBe(false);
  });

  it('shows no status glyph under the Material preset, but keeps a spinner and own icons', () => {
    mount({ preset: 'material', stacked: false });
    show(() => toast.success('Plain'));
    show(() => toast.loading('Working'));
    show(() => toast.success('Own', { icon: '★' }));
    expect(byText('Plain')!.querySelector('svg')).toBeNull();
    expect(byText('Working')!.querySelector('.eht-spinner')).toBeTruthy();
    expect(byText('Own')!.querySelector('.eht-icon')!.textContent).toBe('★');
  });

  it('shows only one snackbar at a time under the Material preset', () => {
    mount({ preset: 'material' });
    show(() => toast('First'));
    show(() => toast('Second'));
    expect(items().filter((i) => i.getAttribute('data-state') !== 'leaving').map((i) => i.textContent)).toEqual(['Second']);
  });

  it('lets go of the pause when a toast leaves from under the mouse', () => {
    vi.useFakeTimers();
    mount();
    let hovered = '';
    show(() => (hovered = toast('Under the mouse', { duration: 60_000 })));
    show(() => toast('Behind', { duration: 1000 }));
    const el = byText('Under the mouse')!;
    act(() => void el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
    expect(getState().pausedAt).not.toBeUndefined();
    // Closed under the pointer: it unmounts, and no pointerleave comes.
    show(() => toast.dismiss(hovered));
    for (let i = 0; i < 5; i++) act(() => void vi.advanceTimersByTime(200));
    expect(byText('Under the mouse')).toBeUndefined();
    expect(getState().pausedAt).toBeUndefined();
    for (let i = 0; i < 10; i++) act(() => void vi.advanceTimersByTime(200));
    // The timers run again, so the toast behind times out.
    expect(getState().toasts.some((t) => t.message === 'Behind' && !t.dismissed)).toBe(false);
  });

  it('keeps the bar of a progress toast while it waits in the queue', () => {
    vi.useFakeTimers();
    mount({ visibleToasts: 1 });
    let upload!: ReturnType<typeof toast.progress>;
    let other = '';
    show(() => (upload = toast.progress('Uploading')));
    upload.set(0.6);
    show(() => (other = toast.error('Something else', { duration: 60_000 })));
    for (let i = 0; i < 5; i++) act(() => void vi.advanceTimersByTime(200));
    expect(byText('Uploading')).toBeUndefined();
    show(() => toast.dismiss(other));
    for (let i = 0; i < 5; i++) act(() => void vi.advanceTimersByTime(200));
    expect(byText('Uploading')).toBeTruthy();
    expect(progressValue(upload.id).value).toBeCloseTo(0.6);
  });

  it('marks no live region in a quiet Toaster', () => {
    mount({ announce: false });
    show(() => toast.error('Demo failure'));
    const el = byText('Demo failure')!.closest('.eht-toast')!;
    expect(el.getAttribute('role')).toBeNull();
    expect(el.getAttribute('aria-live')).toBe('off');
  });

  it('renders on the server without a window', () => {
    toast('Server');
    expect(() => renderToString(<Toaster />)).not.toThrow();
  });
});
