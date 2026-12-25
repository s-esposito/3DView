// Bounded Undo / Redo command stack for reversible scene edits (transforms, lights,
// materials, visibility, renames). Stores plain value snapshots via closures — never
// retains SceneLayer / GPU buffer references for removed items.

export interface HistoryEntry {
  /** Human-readable action name (e.g. "Move Warm Key"). */
  label: string;
  /** Optional merge key: consecutive pushes with the same key within `coalesceMs`
   *  collapse into one entry (keeping the original `undo` and the latest `redo`),
   *  so dragging a slider or spinning a number field produces a single undo step. */
  key?: string;
  /** What `drop` finds it by: any of them. */
  of?: string | string[];
  undo: () => void;
  redo: () => void;
}

interface StoredEntry extends HistoryEntry {
  at: number;
}

export interface HistoryOptions {
  /** Maximum undo steps kept (default 100). */
  maxEntries?: number;
  /** Window in ms during which matching `key` edits merge into one step (default 600). */
  coalesceMs?: number;
  /** Clock function (injectable for deterministic tests). */
  now?: () => number;
}

export class HistoryStack {
  private readonly undoStack: StoredEntry[] = [];
  private readonly redoStack: StoredEntry[] = [];
  private readonly maxEntries: number;
  private readonly coalesceMs: number;
  private readonly now: () => number;
  private replaying = false;
  /** The edits of a `together` under way. */
  private group: HistoryEntry[] | null = null;

  constructor(options: HistoryOptions = {}) {
    this.maxEntries = options.maxEntries ?? 100;
    this.coalesceMs = options.coalesceMs ?? 600;
    this.now = options.now ?? (() => Date.now());
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get isReplaying(): boolean {
    return this.replaying;
  }

  get undoLabel(): string | null {
    return this.undoStack[this.undoStack.length - 1]?.label ?? null;
  }

  get redoLabel(): string | null {
    return this.redoStack[this.redoStack.length - 1]?.label ?? null;
  }

  /** Record a reversible edit. Ignored while an undo/redo replay is running. */
  push(entry: HistoryEntry): void {
    if (this.replaying) return;
    if (this.group) {
      this.group.push(entry);
      return;
    }
    const at = this.now();
    this.redoStack.length = 0;
    const top = this.undoStack[this.undoStack.length - 1];
    if (entry.key && top && top.key === entry.key && at - top.at <= this.coalesceMs) {
      top.redo = entry.redo;
      top.label = entry.label;
      top.at = at;
      return;
    }
    this.undoStack.push({ ...entry, at });
    if (this.undoStack.length > this.maxEntries) {
      this.undoStack.shift();
    }
  }

  /** Record what `edit` pushes as one step. */
  together(label: string, edit: () => void): void {
    const steps: HistoryEntry[] = (this.group = []);
    try {
      edit();
    } finally {
      this.group = null;
    }
    if (steps.length === 0) return;
    this.push({
      label, of: steps.flatMap((s) => s.of ?? []),
      undo: () => [...steps].reverse().forEach((s) => s.undo()),
      redo: () => steps.forEach((s) => s.redo()),
    });
  }

  /** Revert the most recent edit; returns its label, or null if nothing to undo. */
  undo(): string | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.replaying = true;
    try {
      entry.undo();
    } finally {
      this.replaying = false;
    }
    this.redoStack.push(entry);
    return entry.label;
  }

  /** Re-apply the most recently undone edit; returns its label, or null if nothing to redo. */
  redo(): string | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.replaying = true;
    try {
      entry.redo();
    } finally {
      this.replaying = false;
    }
    this.undoStack.push(entry);
    return entry.label;
  }

  /** Forget the edits `of` something that is another now: undoing them would bring the old one back. */
  drop(of: string): void {
    for (const stack of [this.undoStack, this.redoStack]) {
      stack.splice(0, stack.length, ...stack.filter((e) => ![e.of].flat().includes(of)));
    }
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}
