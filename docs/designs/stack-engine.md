# Stack engine v2

Status: approved for implementation by the founder's overnight go-ahead (4 Dec 2026); needs
the founder's review in the PR. Owner: overhaul/stack-engine.

## Problem

Several toasts at once glitch, the stack doesn't read as a stack, it lags on phones, and the
motion looks cheap. An audit (`.egm/toast-audit-2026-12-04.md`, verified with failing repro
tests) traced it to five causes:

1. **Three systems move one toast.** Flex column + `gap` places it, two Reanimated
   `LinearTransition`s glide it when siblings change (`toast-bar.tsx:1068`, `:1122`), and the
   collapsed stack adds a `stackY`/`stackS` transform started from a JS effect a frame after
   commit (`toast-bar.tsx:388`), from heights that `onLayout` feeds back as React state
   (`toaster.tsx:424`). They run on different clocks, so toasts jiggle and overshoot.
2. **A dismissed toast leaves a hole.** It keeps its flex slot for the full 400 ms exit; only on
   REMOVE do the others glide, for 230 ms more (`use-toaster.ts:351`). Sonner drops the
   leaving toast from the offsets at once (`sonner/src/index.tsx:194-200`).
3. **Bursts show the oldest toasts** and each promoted toast inserts at the anchored edge,
   shoving the whole stack (`store.ts:155`).
4. **Re-render churn.** Every ToastBar render rebuilds two layout-animation builders and ships
   them over JSI; every press release gives every toast a new object (`store.ts:251`); `depth`
   is stamped onto toast objects on every add/remove (`use-toaster.ts:306`) though ToastBar
   never reads it; each toast re-renders 4–5 times through `contentSettled`/`iconSettled`.
5. **Motion copied from react-hot-toast's web CSS onto glass:** scale from 0.6 with an
   overshooting curve, exit (400 ms) longer than enter (350 ms), icon hidden then popped late,
   glass dematerializing on a different clock from its content.

## Goals

- One positioning system per toast, on the UI thread. No layout animations.
- Siblings move the moment a toast is dismissed; the leaving toast exits from where it was.
- A collapsed stack by default that reads like iOS notifications / sonner: newest in front,
  older ones tucked behind at the front toast's size, tap to fan out.
- ≥ 50 % less work per scenario on the bench (`npm run bench`, `__bench__/`), and no dropped
  frames in a 5-toast burst on device.
- Motion that follows `feel`: arrive on a spring from the edge (scale 0.96 → 1), leave in ~70 %
  of the enter time on an accelerating curve, stack shifts on a spring that keeps velocity.

Non-goals: new variants or presets; a native Android glass module; changing the public
`toast.*` API (only defaults change).

## Design

### Layout: absolute, derived on the UI thread

Each region (a `StackFrame` per bucket) is a box anchored at its edge. Every toast wrapper in it
is `position: 'absolute'` at the anchor (`top: 0` for top regions, `bottom: 0` for bottom), full
width, aligned by `alignItems`. The region's own height is not needed for layout; it is
`pointerEvents="box-none"`.

Per region, the Toaster owns three shared values, created once:

- `heights: SharedValue<Record<string, number>>` — natural height per toast id, written from
  each toast's `onLayout` straight into the shared value (no React state).
- `order: SharedValue<string[]>` — the **live** toast ids front-first (visible, not dismissed,
  not queued). Written in a `useLayoutEffect` whenever the bucket's ids change.
- `expand: SharedValue<number>` — 0 collapsed, 1 fanned out (stacked mode only; list mode pins 1).

Each ToastBar receives `{ heights, order, expand, gap, peek, atTop, stacked }` once (stable
object, does not change per render) and derives its own placement in one worklet in
`src/core/stack-math.ts`:

```
index = order.indexOf(id)            // -1 when leaving or queued
expandedY = sum(heights of order[0..index-1]) + index * gap
collapsedY = index * peek            // tucked behind, measured from the anchor edge
y = mix(collapsedY, expandedY, expand)
scale = mix(1 - min(index, 2) * 0.05, 1, expand)
```

`y` is signed by the anchor (down from a top edge, up from a bottom edge). A
`useAnimatedReaction` on the derived target springs `offsetY`/`stackScale` toward it
(`motion.stackSpring`: critically damped, `overshootClamping`), so a retarget mid-flight keeps
its velocity. When `index === -1` (leaving, or pushed to the queue) the reaction **does not
retarget**: the toast stays where it last was and plays its exit there (sonner's
`offsetBeforeRemove`). Siblings retarget on the same commit, so the gap closes during the exit.

Collapsed toasts behind the front take the **front toast's height**: the surface wrapper gets an
animated `height` = `heights[order[0]]` while tucked (`expand < 1 && index > 0`), back to its
natural height when fanned out or promoted to the front. Their content fades (`tuck` opacity on
the content, never on the glass) instead of snapping. Toasts beyond index 2 sit exactly behind
index 2 (no further peek). Natural height is measured on the inner content view, which is never
clamped, so clamping does not feed back into `heights`.

Z-order: `zIndex = 100 - index`; a leaving toast keeps the z it had when it started leaving.

### Order and queue: newest in front

`onScreen` becomes newest-first: the newest `cap` live toasts per slot are shown; queue-jumpers
(`important`, errors) still take a place first. Older overflow waits in the queue with its timer
paused, exactly as pending toasts do today, and comes back at the back of the stack when room
frees. In a collapsed stack this is a deck: the new toast lands in front, everything behind
moves back one step, the one pushed past the cap fades out at the back.

Default `visibleToasts` stays 3; under the Material preset it is 1 (one snackbar at a time).

### Expand / collapse

Stacked becomes the default (`stacked` defaults to `true`; `stacked={false}` gives the list).
A **tap** on the collapsed stack fans it out (`expand` springs to 1) and pauses timers; press-in
alone only pauses. It collapses after `STACK_COLLAPSE_DELAY` (2.5 s) without interaction, or when
fewer than two live toasts remain. While fanned out, a tap acts on the tapped toast as usual
(onPress / tap-to-dismiss). The `expanded` boolean leaves React state; the press/collapse logic
writes the shared value.

### Motion tokens (`src/core/defaults.ts`)

| token | value |
|---|---|
| enter | spring, `{ duration: 380, dampingRatio: 0.86 }` perceptually ~260 ms; translate from the edge by 40 % of the height; scale 0.96 → 1; content fades with it |
| exit | 190 ms, `cubic-bezier(0.4, 0, 1, 1)`, to scale 0.96, back toward the edge; glass dematerializes on the **same** duration (fling-shortened too) |
| stackSpring | `{ duration: 320, dampingRatio: 1, overshootClamping: true }` |
| press | scale 0.97, down 100 ms ease-out, up on `stackSpring` |
| icon | no separate hidden phase; the icon scales 0.85 → 1 with the content's own clock; a type change crossfades the glyph |
| reduce motion | fades only: enter 200 ms gentle ease-out, exit 140 ms, no scale/travel, no fan-out spring (instant) |

The react-hot-toast numbers stay available as `animation="hot"` (`presets.ts`). Success toasts
default to 4000 ms (feel: at least 4 s).

### Swipe owns its exit

When a toast leaves by swipe, the drag value carries it off; presence then only fades content
and glass, with no scale-down and no edge travel. A selection haptic ticks once when the drag
crosses the dismiss threshold (and again if it comes back under), respecting `haptics`.

### Re-render budget

- `subscribe`/`getSnapshot` passed to `useSyncExternalStore` are stable per toaster.
- Pause/resume state lives outside the toast objects (a per-toaster pause record), so
  START/END_PAUSE do not create new toast objects.
- No `depth` stamping on toast objects.
- Timers are diffed per toast: arm new ones, clear removed ones, re-arm only on pause/resume
  or a changed duration.
- One settle state per toast at most (`contentSettled`, kept for the Android Fabric
  opacity-revert bug); `iconSettled` goes.
- No layout-animation builders anywhere in the native toaster.
- Target, measured by `__bench__/toaster.bench.tsx` against `__bench__/results/baseline-main.json`:
  every scenario ≥ 50 % lower on `hookRenders` + `animations` + `layoutAnims` combined, and lower
  `commits` and `jsMs`.

### Glass

- List mode: one `GlassContainer` per region with `spacing` = `gap / 2`, so neighbours never sit
  at the merge threshold.
- Stacked mode: no container (tucked toasts overlap); each toast is its own `GlassView`.
- Exit dematerializes on the content's exit duration.

### Web

`src/web/toaster.tsx` keeps its DOM implementation but takes the same stack math from
`src/core/stack-math.ts` (plain functions, worklet-safe on native), the same newest-first queue
(shared store), the same defaults (`stacked` true, motion numbers), and the same front-height
clamp and content fade for tucked toasts.

## Review resolutions (Goldfish design review, 4 Dec 2026)

These override the sections above where they differ.

1. **Shared placement: the Toaster writes slots, each toast reads its own.** The Toaster writes
   one shared value `slots: Record<id, { index, ahead[] }>` per commit (`useLayoutEffect`,
   `runOnUI`, only when the order or ids change; index `-1` while leaving or displaced), and
   each toast writes its measured height into a second record with `.modify()`. A toast's
   placement reaction reads its own slot and the heights, so a toast coming or going re-renders
   no other bar; this replaced per-bar `index`/`aheadIds`/`zIndex` props, which re-rendered the
   whole stack on every change (the bench cost). A new toast stays at presence 0 until the
   reaction has both its slot and its height, then starts its enter there.
2. **Liveness is keyed on `visible && !dismissed && !queued`**, not on ids, so a dismissal
   reorders on the dismiss commit.
3. **Regions are full-screen `box-none` frames** (absoluteFill), and toasts are absolute inside
   them at the anchor inset, so touches stay inside the parent bounds on Android. Each bucket
   has an anchor: `top` (top inset + offset), `bottom` (bottom inset + offset), `center`
   (`top: 50%`, shifted up by half the toast's own height), banners and island as today.
4. **Tucked toasts align far edges** (sonner-native): a tucked toast's far edge sits
   `index * peek` beyond the front's far edge. Its surface height blends
   `mix(frontH, naturalH, expand)` on the same spring as `y`, so nothing overlaps mid fan-out.
   Natural height is measured from the unclamped content plus known padding, never from the
   clamped wrapper. If animated height proves costly on glass, fall back to clamping only toasts
   taller than the front.
5. **`expanded` stays React state in the Toaster** (it owns the timers); the shared `expand`
   value is its animated copy, and no bar reads it as a prop. Once a tuck settles, the tucked
   opacity is applied as a static style (the Android Fabric revert). A screen reader forces list
   mode (as today). Draw order is tree order, with no z-index: a stack renders back to front
   (oldest live first), so the front draws on top and a leaving toast keeps its place; a list
   renders front first, so screen-reader order matches screen order. Each bar picks its animated
   styles at mount by mode: list on an opaque surface carries one (presence on the wrapper),
   Liquid Glass adds a content style (no opacity above the glass), and a stack adds the surface
   layer's height clamp and the content's tuck fade.
6. **Overflow is dismissed, not replayed.** A toast pushed past the cap by a newer one is
   dismissed with reason `'overflow'` if it is short-lived; persistent (`duration: Infinity`),
   loading, and action toasts go back to the queue. Under Material (cap 1) a new snackbar
   replaces the old one. Drop policy `'oldest'` drops the oldest pending toast. Tucked toasts'
   timers run (they are visible as the deck) and stay staggered.
7. **No GlassContainer.** Each toast is its own GlassView in both modes; merging glass with a
   leaving neighbour made blobs. (Loses the merge effect on drag-near; acceptable.)
8. **Web** (`src/web/toaster.tsx`): absolute items with offsets from the same `stack-math`
   functions, a ref-held offset for leaving toasts, open on hover or tap, `aria-hidden` on
   tucked toasts, same defaults.
9. Timers diff on the computed deadline (done in the store/queue change).
10. `reverseOrder` reverses `index` (the oldest live toast is in front). A tap on a collapsed
    stack of two or more expands it without firing `onPress`/tap-to-dismiss; with one toast, a
    tap acts as before.

## Verification

- Unit: `stack-math` (vitest, no mocks): offsets, collapsed/expanded mix, leaving toasts, clamps.
- Component (jest): leaving toast keeps its offset while siblings retarget; newest in front;
  tap fans out, press-in does not; commit-count budgets per scenario (Profiler).
- Bench: `npm run bench` vs baseline, numbers in the PR.
- Device: iOS 26 simulator, release build of `example/`: Maestro `stack-stress.yaml` (burst of 5,
  tap to fan out, swipe front, promise resolves), recorded; a frame counter in the example's perf
  row reports dropped UI frames during the burst, before and after.
- Web: Playwright WebKit run of the example-web page.

## Risks

- Animated `height` on tucked surfaces is a layout prop on the UI thread; bounded to ≤ 2 views
  and only while collapsing/expanding.
- Absolute toasts mean the region has no intrinsic height; anything that relied on the stack's
  frame (the keyboard lift, banners) must keep working; covered by existing keyboard tests.
- Android Fabric opacity revert (see `contentSettled`): kept as-is; not device-tested tonight.
