/**
 * Where each toast of a stack sits. Pure arithmetic, safe to run as a worklet
 * on the UI thread or on the JS thread (the web toaster uses it too).
 *
 * A stack is described front-first: index 0 is the front toast, the one nearest
 * the anchored edge. Offsets are distances measured inward from that edge, so
 * they are always zero or positive; `stackDirection` gives the sign to apply on
 * screen.
 *
 * - Fanned out (`expand` 1): a list. Toast i sits after the i toasts in front
 *   of it, each followed by `gap`, at its natural height and full scale.
 * - Collapsed (`expand` 0): a deck. Toast i is drawn at the front toast's height,
 *   its far edge `min(i, 2) * peek` beyond the front's far edge, and a step
 *   smaller per place. Toasts past the second sit exactly behind it.
 * - In between, every number blends linearly.
 *
 * A leaving toast has no index: it keeps its last place and is not computed.
 */

/** How far each tucked toast shows beyond the one in front of it, in px. */
export const STACK_PEEK = 10;
/** How much smaller each tucked toast is drawn, per place behind the front. */
export const STACK_SCALE_STEP = 0.05;
/** Places behind the front that still differ; the rest sit behind the last. */
export const STACK_TUCK_LIMIT = 2;

export type StackAnchor = 'top' | 'bottom' | 'center';

export interface StackItem {
  /** Distance inward from the anchored edge, in px. */
  y: number;
  /** Stack scale, 1 for the front toast and for a fanned-out stack. */
  scale: number;
  /** Height of the surface: the front toast's while tucked, its own when fanned out. */
  height: number;
}

/** Sign that turns an inward offset into a screen-space translateY. */
export function stackDirection(anchor: StackAnchor): 1 | -1 {
  'worklet';
  return anchor === 'bottom' ? -1 : 1;
}

/** Places a toast is tucked behind the front. */
export function tuckSteps(index: number): number {
  'worklet';
  return Math.min(Math.max(index, 0), STACK_TUCK_LIMIT);
}

/**
 * One toast from scalars, so a per-frame caller allocates nothing.
 * `front` is the front toast's height, `ahead` the heights of the toasts in
 * front of this one (not counting gaps), `own` this toast's natural height.
 */
export function stackItemFrom(
  index: number,
  front: number,
  ahead: number,
  own: number,
  gap: number,
  peek: number,
  expand: number,
): StackItem {
  'worklet';
  const tuck = tuckSteps(index);
  const collapsedY = tuck * peek;
  const expandedY = ahead + index * gap;
  return {
    y: collapsedY + (expandedY - collapsedY) * expand,
    scale: 1 - tuck * STACK_SCALE_STEP * (1 - expand),
    height: front + (own - front) * expand,
  };
}

/**
 * One toast of a stack, from the natural heights of the live toasts front-first.
 * `index` must be a live toast's place; a leaving toast is not placed.
 */
export function stackItem(
  index: number,
  heights: readonly number[],
  gap: number,
  peek: number,
  expand: number,
): StackItem {
  'worklet';
  let ahead = 0;
  for (let i = 0; i < index; i++) ahead += heights[i] ?? 0;
  const front = heights[0] ?? 0;
  return stackItemFrom(index, front, ahead, heights[index] ?? front, gap, peek, expand);
}

/** The whole stack at once, for the web toaster and for tests. */
export function stackItems(heights: readonly number[], gap: number, peek: number, expand: number): StackItem[] {
  'worklet';
  return heights.map((_h, index) => stackItem(index, heights, gap, peek, expand));
}

/**
 * Compensation for scaling about the near edge. A toast scaled by `scale` about
 * its anchored edge pulls its far edge in by `height * (1 - scale)`; adding this
 * to the offset leaves the far edge where the stack put it, which is the edge
 * that shows.
 */
export function scaleFarEdgeShift(height: number, scale: number): number {
  'worklet';
  return height * (1 - scale);
}
