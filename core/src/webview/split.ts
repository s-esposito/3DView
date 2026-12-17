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

/** The index of the pane under a point; -1 in a gap or outside. */
export function paneAt(panes: readonly PaneRect[], x: number, y: number): number {
  return panes.findIndex((p) => x >= p.x && x < p.x + p.width && y >= p.y && y < p.y + p.height);
}
