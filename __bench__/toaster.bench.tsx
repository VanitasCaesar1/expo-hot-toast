/**
 * Performance benchmark for the native Toaster.
 *
 * Run with `npm run bench`. It is not part of `npm test`: it repeats every
 * scenario several times and writes numbers, it does not assert.
 *
 * What it measures, per scenario:
 * - wallMs: wall-clock time for the whole scenario on the JS thread, median.
 * - jsMs: React render time (Profiler actualDuration, summed), median of runs.
 * - commits: React commits.
 * - hookRenders: animated-hook evaluations (useAnimatedStyle/useAnimatedProps
 *   calls). Each one is a component render that also re-registers UI-thread work.
 * - animations: animations started (withTiming/withSpring/withDelay/...).
 * - hostViews: host views mounted per visible toast (bursts: once settled).
 * - glassViews: glass material views mounted.
 * - layoutAnims: host views carrying a Reanimated layout animation.
 * - layoutRuns: times a toast with a layout animation moved among its siblings,
 *   so the animation ran natively (the counterpart of `animations` for the old engine).
 * - sharedValues: shared values created (useSharedValue, makeMutable). Each is
 *   an object both threads hold.
 * - mappers: UI-thread mappers registered (animated styles, animated props,
 *   reactions, derived values). Each re-runs on the UI thread on every frame
 *   one of its inputs moves.
 *
 * Animations finish at the end of each step of 200 ms or more (the stub's
 * `__flush`), so the renders their completion callbacks cause are counted.
 *
 * Reanimated is mocked under Jest, so UI-thread frame time is not measured
 * here. The counters above are the work that frame time is made of.
 */
import React, { Profiler } from 'react';
import { act, render } from '@testing-library/react-native';
import { afterAll, beforeEach, describe, it, jest } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import { Toaster } from '../src/components/toaster';
import { toast } from '../src/core/toast';
import { __resetStore } from '../src/core/store';
import { __resetIdCounter } from '../src/core/ids';

// The flagship path: iOS 26 with Liquid Glass. The shared mock reports no glass.
jest.mock('expo-glass-effect', () => ({
  __esModule: true,
  GlassView: 'GlassView',
  GlassContainer: 'GlassContainer',
  isLiquidGlassAvailable: () => true,
  isGlassEffectAPIAvailable: () => true,
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const Reanimated = require('react-native-reanimated');

const counters = { hookRenders: 0, animations: 0, jsHops: 0, sharedValues: 0, mappers: 0 };
const wrap = (name: string, counter: keyof typeof counters) => {
  const original = Reanimated[name];
  if (typeof original !== 'function') return;
  Reanimated[name] = (...args: unknown[]) => {
    counters[counter] += 1;
    return original(...args);
  };
};
wrap('useAnimatedStyle', 'hookRenders');
wrap('useAnimatedProps', 'hookRenders');
// Counted once per component instance: on its first render.
const once = (name: string, counter: keyof typeof counters) => {
  const original = Reanimated[name];
  if (typeof original !== 'function') return;
  Reanimated[name] = (...args: unknown[]) => {
    const first = React.useRef(true);
    if (first.current) {
      first.current = false;
      counters[counter] += 1;
    }
    return original(...args);
  };
};
once('useSharedValue', 'sharedValues');
for (const fn of ['useAnimatedStyle', 'useAnimatedProps', 'useAnimatedReaction', 'useDerivedValue']) once(fn, 'mappers');
{
  const original = Reanimated.makeMutable;
  Reanimated.makeMutable = (...args: unknown[]) => {
    counters.sharedValues += 1;
    return original(...args);
  };
}
for (const fn of ['withTiming', 'withSpring', 'withDelay', 'withSequence', 'withRepeat', 'withDecay']) {
  wrap(fn, 'animations');
}
const originalRunOnJS = Reanimated.runOnJS;
Reanimated.runOnJS = (fn: (...a: unknown[]) => unknown) => {
  const bound = originalRunOnJS(fn);
  return (...args: unknown[]) => {
    counters.jsHops += 1;
    return bound(...args);
  };
};
if (typeof Reanimated.scheduleOnRN === 'function') {
  const original = Reanimated.scheduleOnRN;
  Reanimated.scheduleOnRN = (...args: unknown[]) => {
    counters.jsHops += 1;
    return original(...args);
  };
}

type Tree = { type: string; props: Record<string, unknown>; children: Tree[] | null } | string;
function walk(node: Tree | Tree[] | null, visit: (n: Exclude<Tree, string>) => void) {
  if (!node || typeof node === 'string') return;
  if (Array.isArray(node)) return node.forEach((n) => walk(n, visit));
  visit(node);
  node.children?.forEach((c) => walk(c, visit));
}

interface Sample {
  wallMs: number;
  jsMs: number;
  commits: number;
  hookRenders: number;
  animations: number;
  hostViews: number;
  layoutAnims: number;
  layoutRuns: number;
  glassViews: number;
  sharedValues: number;
  mappers: number;
}

type Scenario = {
  name: string;
  props?: Record<string, unknown>;
  run: (step: (ms: number) => void, count: () => void) => void;
  /** Toasts expected on screen when views are counted. */
  visibleAtCount?: number;
};

type Instance = { type: unknown; props: Record<string, unknown>; children: unknown[] };
type Root = { findAll: (pred: (n: Instance) => boolean) => Instance[] };

/**
 * Fires each host view's onLayout once, as the native side would after mount,
 * so toasts that wait for a measurement actually enter. A view whose subtree
 * holds a long text reports a taller height.
 */
function textOf(node: Instance): string {
  let out = '';
  for (const c of node.children ?? []) out += typeof c === 'string' ? c : textOf(c as Instance);
  return out;
}
let currentRoot: Root | undefined;
let laidOut = new WeakSet<object>();
function fireLayouts() {
  if (!currentRoot) return;
  const nodes = currentRoot.findAll((n) => typeof n.type === 'string' && typeof n.props.onLayout === 'function');
  for (const n of nodes) {
    if (laidOut.has(n.props.onLayout as object)) continue;
    laidOut.add(n.props.onLayout as object);
    const height = textOf(n).length > 40 ? 76 : 52;
    (n.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { x: 0, y: 0, width: 360, height } } });
  }
}

/**
 * Layout-animation runs: a view with a Reanimated `layout` prop animates natively
 * whenever its toast moves among its siblings. Counted once per toast per move,
 * by the position of the nearest keyed ancestor (the toast's own slot).
 */
type Fiber = { key: string | null; index: number; return: Fiber | null; child: Fiber | null; sibling: Fiber | null };
let slotSig = new Map<string, string>();
let layoutRuns = 0;
function countLayoutRuns() {
  if (!currentRoot) return;
  const seen = new Set<string>();
  const nodes = currentRoot.findAll((n) => typeof n.type === 'string' && Boolean(n.props.layout));
  for (const n of nodes) {
    let f = (n as unknown as { _fiber?: Fiber })._fiber ?? null;
    while (f && f.key == null) f = f.return;
    if (!f || !f.return || seen.has(f.key!)) continue;
    seen.add(f.key!);
    let count = 0;
    for (let c = f.return.child; c; c = c.sibling) count += 1;
    const sig = `${f.index}/${count}`;
    const before = slotSig.get(f.key!);
    if (before !== undefined && before !== sig) layoutRuns += 1;
    slotSig.set(f.key!, sig);
  }
}

const advance = (ms: number) => {
  act(() => {
    jest.advanceTimersByTime(Math.min(ms, 16));
  });
  act(() => {
    fireLayouts();
  });
  countLayoutRuns();
  if (ms > 16) {
    act(() => {
      jest.advanceTimersByTime(ms - 16);
    });
  }
  // Long enough for the enter, exit and stack springs to finish.
  if (ms >= 200) {
    act(() => {
      Reanimated.__flush();
    });
  }
};

const SCENARIOS: Scenario[] = [
  {
    name: 'burst of 5',
    visibleAtCount: 3,
    run: (step, count) => {
      for (let i = 0; i < 5; i++) {
        act(() => {
          toast.success(`Saved item ${i}`, { duration: 60000 });
        });
        step(40);
      }
      step(800);
      count();
    },
  },
  {
    name: 'burst of 5, stacked',
    props: { stacked: true },
    visibleAtCount: 3,
    run: (step, count) => {
      for (let i = 0; i < 5; i++) {
        act(() => {
          toast.success(`Saved item ${i}`, { duration: 60000 });
        });
        step(40);
      }
      step(800);
      count();
    },
  },
  {
    name: 'mixed heights',
    visibleAtCount: 3,
    run: (step, count) => {
      act(() => {
        toast('One line', { duration: 60000 });
      });
      step(100);
      act(() => {
        toast.error('Payment failed', { duration: 60000, description: 'Your card was declined. Try another card.' } as never);
      });
      step(100);
      act(() => {
        toast('Archived', { duration: 60000, action: { label: 'Undo', onPress: () => {} } } as never);
      });
      step(800);
      count();
    },
  },
  {
    name: 'promise with 2 on screen',
    run: (step, count) => {
      act(() => {
        toast('First', { duration: 60000 });
        toast('Second', { duration: 60000 });
      });
      step(400);
      let resolve: (v: string) => void = () => {};
      const p = new Promise<string>((r) => {
        resolve = r;
      });
      act(() => {
        toast.promise(p, { loading: 'Saving', success: 'Saved', error: 'Failed' });
      });
      step(500);
      act(() => {
        resolve('ok');
      });
      step(1500);
    },
  },
  {
    name: 'dismiss middle of 3',
    run: (step, count) => {
      let middle = '';
      act(() => {
        toast('Top', { duration: 60000 });
        middle = toast('Middle', { duration: 60000 });
        toast('Bottom', { duration: 60000 });
      });
      step(600);
      act(() => {
        toast.dismiss(middle);
      });
      step(1500);
    },
  },
  {
    name: 'progress, 40 updates',
    run: (step, count) => {
      act(() => {
        toast('Other', { duration: 60000 });
      });
      let upload: ReturnType<typeof toast.progress> | undefined;
      act(() => {
        upload = toast.progress('Uploading');
      });
      for (let i = 1; i <= 40; i++) {
        act(() => {
          upload!.set(i / 40);
        });
        step(50);
      }
      step(500);
    },
  },
  {
    name: 'queue of 12 drains',
    run: (step, count) => {
      for (let i = 0; i < 12; i++) {
        act(() => {
          toast(`Message ${i}`, { duration: 2000 });
        });
        step(30);
      }
      step(20000);
    },
  },
];

const RUNS = Number(process.env.BENCH_RUNS ?? 7);
const results: Record<string, Sample> = {};

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function measure(scenario: Scenario): Sample {
  __resetStore();
  __resetIdCounter();
  counters.hookRenders = 0;
  counters.animations = 0;
  counters.jsHops = 0;
  counters.sharedValues = 0;
  counters.mappers = 0;
  let jsMs = 0;
  let commits = 0;
  const onRender = (_id: string, _phase: string, actual: number) => {
    jsMs += actual;
    commits += 1;
  };
  const errs: string[] = [];
  const realError = console.error;
  console.error = (...a: unknown[]) => { errs.push(String(a[0]).slice(0, 400)); };
  let utils: ReturnType<typeof render>;
  try {
  utils = render(
    <Profiler id="toaster" onRender={onRender}>
      <Toaster {...(scenario.props as object)} />
    </Profiler>,
  );
  } catch (e) { console.error = realError; throw new Error(String((e as Error).message) + '\n' + errs.join('\n')); }
  console.error = realError;
  currentRoot = (utils as unknown as { UNSAFE_root: Root }).UNSAFE_root;
  laidOut = new WeakSet();
  slotSig = new Map();
  layoutRuns = 0;
  // Mount and the async accessibility probes are not part of the scenario.
  advance(50);
  jsMs = 0;
  commits = 0;
  counters.hookRenders = 0;
  counters.animations = 0;
  counters.jsHops = 0;
  counters.sharedValues = 0;
  counters.mappers = 0;

  let hostViews = 0;
  let layoutAnims = 0;
  let glassViews = 0;
  let counted = false;
  const count = () => {
    hostViews = 0;
    layoutAnims = 0;
    glassViews = 0;
    walk(utils.toJSON() as Tree, (n) => {
      hostViews += 1;
      if (n.props && n.props.layout) layoutAnims += 1;
      if (/Glass/.test(String(n.type))) glassViews += 1;
    });
    counted = true;
  };
  layoutRuns = 0;
  const t0 = process.hrtime.bigint();
  scenario.run((ms) => advance(ms), count);
  const wallMs = Number(process.hrtime.bigint() - t0) / 1e6;
  if (!counted) count();
  const visible = scenario.visibleAtCount ?? 1;
  const sample: Sample = {
    wallMs,
    jsMs,
    commits,
    hookRenders: counters.hookRenders,
    animations: counters.animations,
    hostViews: Math.round(hostViews / visible),
    layoutAnims,
    layoutRuns,
    glassViews,
    sharedValues: counters.sharedValues,
    mappers: counters.mappers,
  };
  act(() => {
    utils.unmount();
  });
  return sample;
}

beforeEach(() => {
  // Profiler durations read performance.now(), which must stay real.
  jest.useFakeTimers({ doNotFake: ['performance', 'hrtime'] });
});

describe('toaster bench', () => {
  for (const scenario of SCENARIOS) {
    it(scenario.name, () => {
      // One warm-up run, so module init and JIT do not land on the first sample.
      measure(scenario);
      const samples: Sample[] = [];
      for (let r = 0; r < RUNS; r++) samples.push(measure(scenario));
      const pick = (k: keyof Sample) => median(samples.map((s) => s[k]));
      results[scenario.name] = {
        wallMs: Math.round(pick('wallMs') * 10) / 10,
        jsMs: Math.round(pick('jsMs') * 100) / 100,
        commits: pick('commits'),
        hookRenders: pick('hookRenders'),
        animations: pick('animations'),
        hostViews: pick('hostViews'),
        layoutAnims: pick('layoutAnims'),
        layoutRuns: pick('layoutRuns'),
        glassViews: pick('glassViews'),
        sharedValues: pick('sharedValues'),
        mappers: pick('mappers'),
      };
    });
  }
});

afterAll(() => {
  const out = process.env.BENCH_OUT ?? path.join(__dirname, 'results', 'latest.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(results, null, 2));
  // eslint-disable-next-line no-console
  console.log(`\nbench -> ${out}\n` + JSON.stringify(results, null, 2));
});
