// A row of the Scene list dragged by hand (pointer events: touch too, and no clash with what is dropped into the viewer).
// Between two rows it gives the item another place in the list, on a row it attaches it to that item.

/** A row in sight: `parent`: what its item is attached to. */
export interface Row {
  id: string;
  parent: string | null;
  top: number;
  bottom: number;
}

/** Where a dragged row goes: under `parent`, before the item `before` there (null: last). It shows at the row `at`. */
export interface Drop {
  parent: string | null;
  before: string | null;
  at: string;
  how: "before" | "in" | "after" | "end";
}

/** How far under the last row is the end of the whole list, not of the group that this row is in. */
const END = 6;

/** What letting go at height `y` does; null: nothing. `can`: whether what is dragged can be attached to an item, or to none (null). */
export function dropAt(rows: readonly Row[], y: number, can: (parent: string | null) => boolean): Drop | null {
  if (rows.length === 0) return null;
  const i = Math.max(0, rows.filter((r) => r.top <= y).length - 1), row = rows[i], { id: at, parent, top, bottom } = row;
  if (i === rows.length - 1 && y > bottom + END) return can(null) ? { parent: null, before: null, at, how: "end" } : null;
  const share = (y - top) / (bottom - top), into: Drop | null = can(at) ? { parent: at, before: null, at, how: "in" } : null;
  if (into && share > 0.3 && share < 0.7) return into;
  if (share < 0.5) return can(parent) ? { parent, before: at, at, how: "before" } : into;
  const next = rows[i + 1];
  if (next?.parent === at) return can(at) ? { parent: at, before: next.id, at, how: "after" } : null; // the first in it
  return can(parent) ? { parent, before: rows.slice(i + 1).find((r) => r.parent === parent)?.id ?? null, at, how: "after" } : into;
}

/** How far a press moves before it is a drag. */
const SLOP = 5;

interface RowDragOptions {
  /** The rows in sight, by id, in their order, and what each item is attached to. */
  rows: ReadonlyMap<string, HTMLElement>;
  parentOf: (id: string) => string | null;
  /** What goes along with the row `id`. */
  dragged: (id: string) => readonly string[];
  can: (ids: readonly string[], parent: string | null) => boolean;
  /** It is on its way: the list is to stay as it is till `end`, with what was let go of where. */
  start: () => void;
  end: (drop: { ids: readonly string[]; parent: string | null; before: string | null } | null) => void;
}

/** Have the rows in `body`, which scrolls, dragged. */
export function dragRows(body: HTMLElement, { rows, parentOf, dragged, can, start, end }: RowDragOptions): void {
  const press = (id: string, e: PointerEvent) => {
    const target = e.target as HTMLElement;
    if (e.button !== 0 || !e.isPrimary || target.closest("button, input")) return;
    if (e.pointerType === "touch" && !target.closest(".kind")) return; // a finger scrolls the list, but for the icon
    const from = e.clientY, stop = new AbortController(), { signal } = stop;
    let ids: readonly string[] | null = null, drop: Drop | null = null;
    const show = (next: Drop | null) => {
      if (drop) rows.get(drop.at)?.classList.remove(`drop-${drop.how}`);
      drop = next;
      if (drop) rows.get(drop.at)?.classList.add(`drop-${drop.how}`);
    };
    const finish = (take: boolean) => {
      stop.abort();
      if (!ids) return;
      const to = take ? drop : null, its = ids;
      show(null);
      body.classList.remove("dragging");
      its.forEach((i) => rows.get(i)?.classList.remove("dragged"));
      end(to && { ids: its, parent: to.parent, before: to.before });
    };
    window.addEventListener("pointermove", (m) => {
      if (m.pointerId !== e.pointerId) return;
      if (!ids) {
        if (Math.abs(m.clientY - from) < SLOP) return;
        if (!body.isConnected) return stop.abort(); // the list was built again since the press
        ids = dragged(id);
        body.setPointerCapture(e.pointerId); // from here on it is no click on a row
        body.classList.add("dragging");
        ids.forEach((i) => rows.get(i)?.classList.add("dragged"));
        start();
      }
      const box = body.getBoundingClientRect(), its = ids;
      if (m.clientY < box.top + 20) body.scrollTop -= 8;
      else if (m.clientY > box.bottom - 20) body.scrollTop += 8;
      const at = [...rows].map(([row, element]) => {
        const { top, bottom } = element.getBoundingClientRect();
        return { id: row, parent: parentOf(row), top, bottom };
      });
      show(m.clientX < box.left - 40 || m.clientX > box.right + 40 ? null : dropAt(at, m.clientY, (parent) => can(its, parent)));
    }, { signal });
    window.addEventListener("pointerup", (u) => u.pointerId === e.pointerId && finish(true), { signal });
    window.addEventListener("pointercancel", () => finish(false), { signal });
    window.addEventListener("blur", () => finish(false), { signal });
    window.addEventListener("keydown", (k) => {
      if (!ids) return;
      k.stopImmediatePropagation(); // no other key while the hand has it
      k.preventDefault();
      if (k.key === "Escape") finish(false);
    }, { signal, capture: true });
  };
  for (const [id, row] of rows) row.addEventListener("pointerdown", (e) => press(id, e));
}
