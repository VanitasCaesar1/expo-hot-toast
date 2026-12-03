import { useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFrameCallback, useSharedValue } from 'react-native-reanimated';
import { toast } from 'expo-hot-toast';

/**
 * Device-level frame meter and the scenarios that drive it. Shown only in
 * builds made with EXPO_PUBLIC_PERF=1 (see App.tsx), so the normal example and
 * its smoke flows are untouched. Run by .maestro/perf.yaml and
 * .maestro/stack-stress.yaml through scripts/ios-perf.sh.
 *
 * Two clocks, measured separately:
 *  - UI thread: Reanimated's useFrameCallback, one call per displayed frame.
 *    This is the clock that matters for toast animation, which runs on the UI
 *    thread. A "dropped" frame is a gap over 1.5 display intervals.
 *  - JS thread: requestAnimationFrame, which only fires when the JS thread is
 *    free. It shows what a scenario costs the JS thread (renders, store work).
 *
 * The display interval is the median UI delta, so 60 and 120 Hz screens are
 * both measured against their own frame budget.
 */

export type ClockStats = {
  frames: number;
  dropped: number;
  worstMs: number;
  p95Ms: number;
};

export type PerfResult = {
  scenario: string;
  windowMs: number;
  hz: number;
  intervalMs: number;
  ui: ClockStats;
  js: ClockStats;
};

const round = (n: number, digits = 1) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

function median(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

function clockStats(deltas: number[], intervalMs: number): ClockStats {
  const sorted = [...deltas].sort((a, b) => a - b);
  return {
    frames: deltas.length,
    dropped: deltas.filter((d) => d > intervalMs * 1.5).length,
    worstMs: round(sorted[sorted.length - 1] ?? 0),
    p95Ms: round(percentile(sorted, 0.95)),
  };
}

export function summarize(
  scenario: string,
  windowMs: number,
  uiDeltas: number[],
  jsDeltas: number[],
): PerfResult {
  const uiSorted = [...uiDeltas].sort((a, b) => a - b);
  // The UI median is the display interval; fall back to the JS median when the
  // UI callback never ran. Clamp to a sane range (a stuck clock must not turn
  // every frame into "not dropped").
  const raw = median(uiSorted) || median([...jsDeltas].sort((a, b) => a - b)) || 16.7;
  const hz = raw < 12.5 ? 120 : 60;
  const intervalMs = 1000 / hz;
  return {
    scenario,
    windowMs,
    hz,
    intervalMs: round(intervalMs, 2),
    ui: clockStats(uiDeltas, intervalMs),
    js: clockStats(jsDeltas, intervalMs),
  };
}

/** `ui 148f drop 0 worst 9.1ms p95 8.4ms | js 150f drop 2 worst 34ms` */
export function formatResult(r: PerfResult): string {
  return (
    `ui ${r.ui.frames}f drop ${r.ui.dropped} worst ${r.ui.worstMs}ms p95 ${r.ui.p95Ms}ms` +
    ` | js ${r.js.frames}f drop ${r.js.dropped} worst ${r.js.worstMs}ms`
  );
}

type Scenario = {
  id: string;
  title: string;
  windowMs: number;
  /** Starts the scenario's toasts. Returns nothing; timers are fire-and-forget. */
  run: () => void;
};

const after = (ms: number, fn: () => void) => setTimeout(fn, ms);

/** Explicit durations: they beat the Toaster's, so E2E and normal builds match. */
const HOLD = 20000;

function settle(ms: number, fail = false): Promise<void> {
  return new Promise((resolve, reject) =>
    setTimeout(() => (fail ? reject(new Error('offline')) : resolve()), ms),
  );
}

function burst(n: number, gapMs: number) {
  for (let i = 1; i <= n; i += 1) {
    after((i - 1) * gapMs, () => toast(`Item ${i} added to cart`, { duration: HOLD }));
  }
}

export const scenarios: Scenario[] = [
  {
    id: 'burst-5',
    title: 'Burst of 5',
    windowMs: 2500,
    run: () => burst(5, 40),
  },
  {
    // Maestro taps the stack (fan out), taps again and swipes the front toast
    // while this window is open, so it is longer than the others.
    id: 'burst-fan-swipe',
    title: 'Burst + fan out + swipe',
    windowMs: 9000,
    run: () => burst(5, 40),
  },
  {
    id: 'promise-3',
    title: 'Promise x3',
    windowMs: 2500,
    run: () => {
      [500, 1000, 1600].forEach((ms, i) => {
        after(i * 150, () => {
          void toast
            .promise(
              settle(ms, i === 1),
              {
                loading: `Request ${i + 1}…`,
                success: `Request ${i + 1} done`,
                error: `Request ${i + 1} failed`,
              },
              { success: { duration: HOLD }, error: { duration: HOLD } },
            )
            .catch(() => undefined);
        });
      });
    },
  },
  {
    id: 'progress',
    title: 'Progress 16 ms',
    windowMs: 2500,
    run: () => {
      const upload = toast.progress('Uploading 4 photos', { description: 'Trip to Lisbon' });
      const started = Date.now();
      const tick = setInterval(() => {
        const done = Math.min((Date.now() - started) / 2000, 1);
        upload.set(done);
        if (done >= 1) {
          clearInterval(tick);
          upload.success('4 photos uploaded', { duration: HOLD });
        }
      }, 16);
    },
  },
  {
    // A scenario both engines run the same way, so before/after builds compare
    // like for like: three toasts (no queue involved), the middle one
    // dismissed, then the front one, then one more arrives. Every step moves
    // the others.
    id: 'reflow',
    title: 'Reflow',
    windowMs: 3000,
    run: () => {
      const ids: string[] = [];
      for (let i = 1; i <= 3; i += 1) {
        after((i - 1) * 40, () => ids.push(toast(`Item ${i} added to cart`, { duration: HOLD })));
      }
      after(700, () => toast.dismiss(ids[1]));
      after(1300, () => toast.dismiss(ids[2]));
      after(1900, () => toast('Item 4 added to cart', { duration: HOLD }));
    },
  },
  {
    // The toast enters on the UI thread; blocking JS 120 ms later must not
    // stall it. JS frames show the 500 ms hole, UI frames must not.
    id: 'block-js',
    title: 'Block JS 500 ms',
    windowMs: 2500,
    run: () => {
      toast('Blocking the JS thread', { duration: HOLD });
      after(120, () => {
        const end = Date.now() + 500;
        while (Date.now() < end) {
          // busy loop
        }
      });
    },
  },
];

export function usePerfMeter() {
  const uiDeltas = useSharedValue<number[]>([]);
  const frame = useFrameCallback((info) => {
    'worklet';
    const dt = info.timeSincePreviousFrame;
    if (dt === null || dt === undefined) return;
    uiDeltas.modify((arr) => {
      'worklet';
      arr.push(dt);
      return arr;
    });
  }, false);

  const [label, setLabel] = useState('perf idle');
  const [line, setLine] = useState('');
  const busy = useRef(false);

  const measure = useCallback(
    (scenario: Scenario) => {
      // A scenario tapped while a window is open (the stress flow starts a
      // promise mid-burst) joins that window instead of starting its own.
      if (busy.current) {
        scenario.run();
        return;
      }
      busy.current = true;
      setLabel(`${scenario.id}: running`);
      setLine('');

      const jsDeltas: number[] = [];
      let last = 0;
      let raf = 0;
      let stopped = false;
      const loop = (now: number) => {
        if (stopped) return;
        if (last) jsDeltas.push(now - last);
        last = now;
        raf = requestAnimationFrame(loop);
      };

      uiDeltas.value = [];
      frame.setActive(true);
      raf = requestAnimationFrame(loop);
      // Start the scenario after the meters are running so no frame is missed.
      requestAnimationFrame(() => scenario.run());

      setTimeout(() => {
        stopped = true;
        cancelAnimationFrame(raf);
        frame.setActive(false);
        const result = summarize(scenario.id, scenario.windowMs, uiDeltas.value, jsDeltas);
        const text = formatResult(result);
        // One JSON line for log scraping, one short line for screenshots.
        console.log(`[perf] ${JSON.stringify(result)}`);
        setLine(text);
        setLabel(`${scenario.id}: done`);
        busy.current = false;
      }, scenario.windowMs);
    },
    [frame, uiDeltas],
  );

  return { label, line, measure };
}

/**
 * Fixed panel at the bottom of the screen: toasts come in from the top, so the
 * buttons and the result stay tappable and readable while a scenario runs.
 */
export function PerfPanel({
  bottomInset,
  stacked,
  onToggleStacked,
}: {
  bottomInset: number;
  stacked: boolean;
  onToggleStacked: () => void;
}) {
  const { label, line, measure } = usePerfMeter();
  return (
    <View style={[styles.panel, { paddingBottom: bottomInset + 6 }]} pointerEvents="box-none">
      <View style={styles.chips}>
        {scenarios.map((s) => (
          <Pressable
            key={s.id}
            testID={`perf-${s.id}`}
            accessibilityRole="button"
            onPress={() => measure(s)}
            style={styles.chip}
          >
            <Text style={styles.chipText}>{s.title}</Text>
          </Pressable>
        ))}
        <Pressable
          testID="perf-clear"
          accessibilityRole="button"
          onPress={() => toast.dismiss()}
          style={styles.chip}
        >
          <Text style={styles.chipText}>Clear</Text>
        </Pressable>
        <Pressable
          testID="perf-mode"
          accessibilityRole="button"
          onPress={() => {
            toast.dismiss();
            onToggleStacked();
          }}
          style={styles.chip}
        >
          <Text style={styles.chipText}>{stacked ? 'mode: stacked' : 'mode: list'}</Text>
        </Pressable>
      </View>
      <Text testID="perf-label" style={styles.label}>
        {label}
      </Text>
      <Text testID="perf-result" style={styles.result} numberOfLines={1} adjustsFontSizeToFit>
        {line || ' '}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 10,
    paddingTop: 8,
    backgroundColor: 'rgba(0,0,0,0.88)',
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#0A84FF',
  },
  chipText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  label: { color: '#98989D', fontSize: 12, marginTop: 8 },
  result: {
    color: '#FFFFFF',
    fontSize: 12,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
});
