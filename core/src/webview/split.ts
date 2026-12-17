// The split view's pure part: which panes an item is in, and where each pane lies.

import { MAX_PANES } from "../shared/messages";

/** A set of panes as bits: bit 0 is pane 1. */
export type PaneSet = number;

/** Where an item is until it is told otherwise. */
export const ALL_PANES: PaneSet = (1 << MAX_PANES) - 1;

/** The panes given by number (1 to 4), any other number left out. */
export function paneSet(numbers: readonly number[]): PaneSet {
  return numbers.reduce((set, n) => (Number.isInteger(n) && n >= 1 && n <= MAX_PANES ? set | (1 << (n - 1)) : set), 0);
}

/** The other way: 1-based, in order. */
export function paneNumbers(set: PaneSet): number[] {
  return Array.from({ length: MAX_PANES }, (_, i) => i + 1).filter((n) => set & (1 << (n - 1)));
}

/** The set once `pane` (0-based) is closed: those after it move up by one. The last place, which that
 *  leaves free, stays as it was: an item in all panes is still in all. */
export function withoutPane(set: PaneSet, pane: number): PaneSet {
  const before = set & ((1 << pane) - 1);
  const after = (set >> (pane + 1)) << pane;
  return before | after | (set & (1 << (MAX_PANES - 1)));
}

/** A pane's rectangle, from the top left. */
export interface PaneRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How `count` panes are laid out, as [columns, rows]: side by side for 2 and 3, or stacked where
 *  the view is not `wide`; 2 x 2 for 4. */
export function gridOf(count: number, wide: boolean): [number, number] {
  if (count === MAX_PANES) return [2, 2];
  return wide ? [count, 1] : [1, count];
}

/** `count` panes of one size in `width` x `height`, `gap` apart, in reading order. */
export function layout(count: number, width: number, height: number, gap = 0, wide = width >= height): PaneRect[] {
  const [columns, rows] = gridOf(count, wide);
  // Whole numbers, so that every pane has the same shape; what is left over widens the gaps.
  const w = Math.max(1, Math.floor((width - gap * (columns - 1)) / columns));
  const h = Math.max(1, Math.floor((height - gap * (rows - 1)) / rows));
  const at = (i: number, n: number, size: number, total: number) => (n > 1 ? Math.round((i * (total - size)) / (n - 1)) : 0);
  return Array.from({ length: count }, (_, i) => ({
    x: at(i % columns, columns, w, width),
    y: at(Math.floor(i / columns), rows, h, height),
    width: w,
    height: h,
  }));
}

/** The least share of the view a slice keeps. */
const MIN_SLICE = 0.05;

/** Where the lines between `count` slices lie, as shares of the view: one for 2, two for 3, and for 4
 *  the upright one and the level one. `given` where it fits, held apart and off the edges; else even. */
export function splitLines(count: number, given?: readonly number[]): number[] {
  const even = count === MAX_PANES ? [0.5, 0.5] : Array.from({ length: count - 1 }, (_, i) => (i + 1) / count);
  if (given?.length !== even.length || !given.every(Number.isFinite)) return even;
  const held = (v: number, from: number, to: number) => Math.min(Math.max(v, from), to);
  if (count !== 3) return given.map((v) => held(v, MIN_SLICE, 1 - MIN_SLICE));
  const first = held(given[0], MIN_SLICE, 1 - 2 * MIN_SLICE);
  return [first, held(given[1], first + MIN_SLICE, 1 - MIN_SLICE)];
}

/** The lines as [upright ones, level ones]: across the grid that `count` panes make. */
export function linesByAxis(count: number, lines: readonly number[], wide: boolean): [number[], number[]] {
  if (count === MAX_PANES) return [[lines[0]], [lines[1]]];
  return wide ? [[...lines], []] : [[], [...lines]];
}

/** As `layout`, but cut at `lines`: the slices of one view. */
export function slices(count: number, lines: readonly number[], width: number, height: number, gap = 0,
  wide = width >= height): PaneRect[] {
  const spans = (cuts: number[], size: number) => {
    const inner = size - gap * cuts.length, ends = [0, ...cuts, 1];
    return ends.slice(1).map((end, i) => {
      const from = Math.round(ends[i] * inner + gap * i);
      return { from, size: Math.max(1, Math.round(end * inner + gap * i) - from) };
    });
  };
  const [columns, rows] = linesByAxis(count, lines, wide);
  return spans(rows, height).flatMap((r) => spans(columns, width)
    .map((c) => ({ x: c.from, y: r.from, width: c.size, height: r.size })));
}

/** The index of the pane under a point; -1 in a gap or outside. */
export function paneAt(panes: readonly PaneRect[], x: number, y: number): number {
  return panes.findIndex((p) => x >= p.x && x < p.x + p.width && y >= p.y && y < p.y + p.height);
}
