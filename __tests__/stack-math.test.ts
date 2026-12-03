import { describe, expect, it } from 'vitest';
import {
  STACK_PEEK,
  STACK_SCALE_STEP,
  scaleFarEdgeShift,
  stackDirection,
  stackItem,
  stackItemFrom,
  stackItems,
  tuckSteps,
} from '../src/core/stack-math';

const GAP = 14;

describe('stackItem, collapsed', () => {
  const heights = [56, 80, 40, 56];

  it('leaves the front toast at the edge, at full size', () => {
    expect(stackItem(0, heights, GAP, STACK_PEEK, 0)).toEqual({ y: 0, scale: 1, height: 56 });
  });

  it('tucks each toast a peek past the front\'s far edge, at the front\'s height', () => {
    const second = stackItem(1, heights, GAP, STACK_PEEK, 0);
    expect(second.height).toBe(56);
    // Far edge = y + height = front's far edge (56) + one peek.
    expect(second.y + second.height).toBe(56 + STACK_PEEK);
    expect(second.scale).toBeCloseTo(1 - STACK_SCALE_STEP);

    const third = stackItem(2, heights, GAP, STACK_PEEK, 0);
    expect(third.y + third.height).toBe(56 + 2 * STACK_PEEK);
    expect(third.scale).toBeCloseTo(1 - 2 * STACK_SCALE_STEP);
  });

  it('puts every toast past the second exactly behind the second', () => {
    const third = stackItem(2, heights, GAP, STACK_PEEK, 0);
    const fourth = stackItem(3, heights, GAP, STACK_PEEK, 0);
    expect(fourth).toEqual(third);
  });

  it('does not depend on the natural height of the tucked toasts', () => {
    // A taller toast behind the front is clamped, a shorter one stretched.
    expect(stackItem(1, heights, GAP, STACK_PEEK, 0).height).toBe(56);
    expect(stackItem(2, heights, GAP, STACK_PEEK, 0).height).toBe(56);
  });
});

describe('stackItem, fanned out', () => {
  const heights = [56, 80, 40];

  it('is a list: heights ahead plus a gap each, full size, natural height', () => {
    expect(stackItem(0, heights, GAP, STACK_PEEK, 1)).toEqual({ y: 0, scale: 1, height: 56 });
    expect(stackItem(1, heights, GAP, STACK_PEEK, 1)).toEqual({ y: 56 + GAP, scale: 1, height: 80 });
    expect(stackItem(2, heights, GAP, STACK_PEEK, 1)).toEqual({ y: 56 + 80 + 2 * GAP, scale: 1, height: 40 });
  });

  it('has no gap or tuck when there is one toast', () => {
    expect(stackItem(0, [64], GAP, STACK_PEEK, 0)).toEqual({ y: 0, scale: 1, height: 64 });
    expect(stackItem(0, [64], GAP, STACK_PEEK, 1)).toEqual({ y: 0, scale: 1, height: 64 });
  });
});

describe('stackItem, in between', () => {
  const heights = [56, 80];

  it('mixes position, scale and height linearly', () => {
    const half = stackItem(1, heights, GAP, STACK_PEEK, 0.5);
    const collapsed = stackItem(1, heights, GAP, STACK_PEEK, 0);
    const expanded = stackItem(1, heights, GAP, STACK_PEEK, 1);
    expect(half.y).toBeCloseTo((collapsed.y + expanded.y) / 2);
    expect(half.scale).toBeCloseTo((collapsed.scale + expanded.scale) / 2);
    expect(half.height).toBeCloseTo((collapsed.height + expanded.height) / 2);
  });

  it('keeps the far edge of a tucked toast clear of the toast behind it while fanning out', () => {
    // The near edge of toast 1 never comes closer to the front's far edge than
    // the gap, once it has left the tuck: no overlap mid fan-out for equal heights.
    const equal = [56, 56];
    for (let e = 0.5; e <= 1; e += 0.1) {
      const item = stackItem(1, equal, GAP, STACK_PEEK, e);
      expect(item.y + item.height).toBeGreaterThanOrEqual(56 + STACK_PEEK - 1e-9);
    }
  });

  it('follows an expand value past 1 without breaking (spring overshoot)', () => {
    const over = stackItem(1, heights, GAP, STACK_PEEK, 1.05);
    expect(Number.isFinite(over.y)).toBe(true);
    expect(over.y).toBeGreaterThan(56 + GAP);
  });
});

describe('stackItems and stackItemFrom', () => {
  it('stackItems is stackItem for every index', () => {
    const heights = [50, 60, 70];
    expect(stackItems(heights, GAP, STACK_PEEK, 0.3)).toEqual(
      heights.map((_h, i) => stackItem(i, heights, GAP, STACK_PEEK, 0.3)),
    );
  });

  it('stackItemFrom takes the same numbers as scalars', () => {
    expect(stackItemFrom(2, 56, 56 + 80, 40, GAP, STACK_PEEK, 0.25)).toEqual(
      stackItem(2, [56, 80, 40], GAP, STACK_PEEK, 0.25),
    );
  });

  it('copes with a missing height by treating it as the front\'s', () => {
    expect(stackItem(1, [56], GAP, STACK_PEEK, 1).height).toBe(56);
  });
});

describe('helpers', () => {
  it('stackDirection is down from the top and the middle, up from the bottom', () => {
    expect(stackDirection('top')).toBe(1);
    expect(stackDirection('center')).toBe(1);
    expect(stackDirection('bottom')).toBe(-1);
  });

  it('tuckSteps clamps at the limit and at zero', () => {
    expect([-1, 0, 1, 2, 3, 9].map(tuckSteps)).toEqual([0, 0, 1, 2, 2, 2]);
  });

  it('scaleFarEdgeShift restores the far edge of a toast scaled about its near edge', () => {
    const height = 60;
    const scale = 0.95;
    // Scaled about the near edge the far edge sits at height * scale; the shift
    // puts it back at `height`.
    expect(height * scale + scaleFarEdgeShift(height, scale)).toBeCloseTo(height);
  });
});
