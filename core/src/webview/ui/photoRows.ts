// The photos of a reconstruction as rows under its own in the Scene list. There may be thousands: only those in sight
// of the panel's scroller are built, in a list as high as them all.

/** As high as `.viewer-photo` is (styles.ts). */
const ROW = 22;
/** Rows built beyond what is in sight, so that Tab finds the next one. */
const SPARE = 4;

export function photoRows(names: readonly string[], current: string | null, onPick: (name: string) => void): HTMLElement {
  const list = document.createElement("div");
  list.className = "viewer-photos";
  list.style.height = `${names.length * ROW}px`;
  const rows = new Map<number, HTMLElement>();

  const fill = () => {
    const seen = list.closest(".viewer-body")!.getBoundingClientRect(), { top } = list.getBoundingClientRect();
    const first = Math.max(0, Math.floor((seen.top - top) / ROW) - SPARE);
    const last = Math.min(names.length - 1, Math.ceil((seen.bottom - top) / ROW) + SPARE);
    for (const [i, row] of rows) {
      if (i >= first && i <= last) continue;
      row.remove();
      rows.delete(i);
    }
    for (let i = first; i <= last; i++) {
      if (rows.has(i)) continue;
      const row = build(names[i], names[i] === current, onPick);
      row.style.top = `${i * ROW}px`;
      rows.set(i, row);
      const after = [...rows.keys()].filter((j) => j > i).sort((a, b) => a - b)[0]; // Tab goes by the order in the page
      list.insertBefore(row, rows.get(after) ?? null);
    }
  };
  // Tells the first size too, once the list is in the page.
  new ResizeObserver(() => {
    if (!list.isConnected) return;
    const body = list.closest<HTMLElement>(".viewer-body")!;
    body.removeEventListener("scroll", fill);
    body.addEventListener("scroll", fill, { passive: true });
    fill();
  }).observe(list);
  return list;
}

function build(name: string, current: boolean, onPick: (name: string) => void): HTMLElement {
  const row = document.createElement("button");
  row.className = "viewer-photo";
  row.textContent = name;
  row.title = current ? `${name}: back from it` : `${name}: look through it`;
  row.setAttribute("aria-pressed", String(current));
  row.addEventListener("click", () => onPick(name));
  return row;
}
