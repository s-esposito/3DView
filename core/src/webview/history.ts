// Bounded Undo / Redo command stack for reversible scene edits (transforms, lights,
// materials, visibility, renames, items added and removed). Stores plain value snapshots via closures — never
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
  /** Not to wait for what it is about (`HistoryOptions.later`): it adds or removes that itself. */
  atOnce?: boolean;
  /** One of the things it is about is another now: whether it still has something to undo without that. */
  without?(of: string): boolean;
  /** It can be neither undone nor redone any more. */
  gone?(): void;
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
  /** Takes `run` for when what `of` names is there, if it is not yet; false: now. */
  later?: (of: string[], run: () => void) => boolean;
}

const namesOf = ({ of }: HistoryEntry): string[] => (of === undefined ? [] : [of].flat());

export class HistoryStack {
  private readonly undoStack: StoredEntry[] = [];
  private readonly redoStack: StoredEntry[] = [];
  private readonly maxEntries: number;
  private readonly coalesceMs: number;
  private readonly now: () => number;
  private readonly later: NonNullable<HistoryOptions["later"]>;
  private replaying = false;
  /** How many times a person changed something, by an edit, undo or redo. */
  edits = 0;
  /** The edits of a `together` under way. */
  private group: HistoryEntry[] | null = null;

  constructor(options: HistoryOptions = {}) {
    this.maxEntries = options.maxEntries ?? 100;
    this.coalesceMs = options.coalesceMs ?? 600;
    this.now = options.now ?? (() => Date.now());
    this.later = options.later ?? (() => false);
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
    this.edits++;
    const at = this.now();
    this.redoStack.splice(0).forEach((e) => e.gone?.());
    const top = this.undoStack[this.undoStack.length - 1];
    if (entry.key && top && top.key === entry.key && at - top.at <= this.coalesceMs) {
      top.redo = entry.redo;
      top.label = entry.label;
      top.at = at;
      return;
    }
    this.stack(entry, at);
  }

  private stack(entry: HistoryEntry, at = this.now()): void {
    this.undoStack.push(Object.assign(entry, { at }));
    if (this.undoStack.length > this.maxEntries) this.undoStack.shift()!.gone?.();
  }

  /** Do what no person did, but a person can undo, and with it all they did before. */
  take(entry: HistoryEntry): void {
    this.redoStack.splice(0).forEach((e) => e.gone?.());
    this.replay(entry, "redo");
    this.stack(entry);
  }

  /** Record what `edit` pushes as one step: that of the outermost, if one is within another. */
  together(label: string, edit: () => void): void {
    if (this.group) return edit();
    const steps: HistoryEntry[] = (this.group = []);
    try {
      edit();
    } finally {
      this.group = null;
    }
    if (steps.length === 0) return;
    this.push({
      label, of: steps.flatMap(namesOf),
      undo: () => [...steps].reverse().forEach((s) => s.undo()),
      redo: () => steps.forEach((s) => s.redo()),
      atOnce: steps.some((s) => s.atOnce),
      gone: () => steps.forEach((s) => s.gone?.()),
    });
  }

  /** Revert the most recent edit; returns its label, or null if nothing to undo. */
  undo(): string | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.edits++;
    this.replay(entry, "undo");
    this.redoStack.push(entry);
    return entry.label;
  }

  /** Re-apply the most recently undone edit; returns its label, or null if nothing to redo. */
  redo(): string | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.edits++;
    this.replay(entry, "redo");
    this.undoStack.push(entry);
    return entry.label;
  }

  private replay(entry: HistoryEntry, way: "undo" | "redo"): void {
    const run = () => {
      if (!entry.atOnce && this.later(namesOf(entry), run)) return;
      this.replaying = true;
      try {
        entry[way]();
      } finally {
        this.replaying = false;
      }
    };
    run();
  }

  /** All that some edit can be undone or redone of. */
  get about(): string[] {
    return [...this.undoStack, ...this.redoStack].flatMap(namesOf);
  }

  /** Forget the edits `of` something that is another now: undoing them would bring the old one back. Not while replaying:
   *  what a step does to it is undone before they are. */
  drop(of: string): void {
    if (this.replaying) return;
    const gone: StoredEntry[] = [];
    for (const stack of [this.undoStack, this.redoStack]) {
      stack.splice(0, stack.length, ...stack.filter((e) => {
        const stays = !namesOf(e).includes(of) || e.without?.(of);
        if (!stays) gone.push(e);
        return stays;
      }));
    }
    gone.forEach((e) => e.gone?.());
  }

  clear(): void {
    [...this.undoStack.splice(0), ...this.redoStack.splice(0)].forEach((e) => e.gone?.());
  }
}
