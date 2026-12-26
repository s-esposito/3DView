// Unit tests for the bounded Undo / Redo command stack (webview/history.ts).
import { test } from "node:test";
import assert from "node:assert/strict";

import { HistoryStack } from "../src/webview/history";

test("HistoryStack pushes, undoes, redoes, and truncates redo on a new branch", () => {
  let value = 0;
  const h = new HistoryStack();
  assert.equal(h.canUndo, false);
  assert.equal(h.canRedo, false);

  const set = (next: number, label: string) => {
    const prev = value;
    value = next;
    h.push({
      label,
      undo: () => { value = prev; },
      redo: () => { value = next; },
    });
  };

  set(1, "Step 1");
  set(2, "Step 2");
  assert.equal(value, 2);
  assert.equal(h.undoLabel, "Step 2");

  assert.equal(h.undo(), "Step 2");
  assert.equal(value, 1);
  assert.equal(h.redoLabel, "Step 2");

  assert.equal(h.undo(), "Step 1");
  assert.equal(value, 0);
  assert.equal(h.undo(), null);

  assert.equal(h.redo(), "Step 1");
  assert.equal(value, 1);

  // A new edit after undo clears the redo branch.
  set(9, "Branch");
  assert.equal(h.canRedo, false);
  assert.equal(h.redo(), null);
  assert.equal(h.undo(), "Branch");
  assert.equal(value, 1);
});

test("HistoryStack coalesces matching keys within the window and splits after it", () => {
  let t = 1000;
  let intensity = 1;
  const h = new HistoryStack({ coalesceMs: 500, now: () => t });

  const drag = (next: number) => {
    const prev = intensity;
    intensity = next;
    h.push({
      key: "light:l1",
      label: "Edit Light 1",
      undo: () => { intensity = prev; },
      redo: () => { intensity = next; },
    });
  };

  drag(2);
  t += 100;
  drag(3);
  t += 200;
  drag(4);
  // All three coalesced into one undo step (1 -> 4).
  assert.equal(h.undo(), "Edit Light 1");
  assert.equal(intensity, 1);
  assert.equal(h.canUndo, false);
  assert.equal(h.redo(), "Edit Light 1");
  assert.equal(intensity, 4);

  // After the coalesce window expires, a new drag creates a separate step.
  t += 1000;
  drag(7);
  assert.equal(h.undo(), "Edit Light 1");
  assert.equal(intensity, 4);
  assert.equal(h.undo(), "Edit Light 1");
  assert.equal(intensity, 1);
});

test("HistoryStack ignores re-entrant pushes during replay and enforces maxEntries", () => {
  let state = 0;
  const h = new HistoryStack({ maxEntries: 2 });

  const mutate = (next: number) => {
    const prev = state;
    state = next;
    // Replay invokes mutate() again; HistoryStack must ignore pushes while replaying.
    h.push({
      label: `Set ${next}`,
      undo: () => mutate(prev),
      redo: () => mutate(next),
    });
  };

  mutate(1);
  mutate(2);
  mutate(3); // evicts "Set 1"

  assert.equal(h.undo(), "Set 3");
  assert.equal(state, 2);
  assert.equal(h.undo(), "Set 2");
  assert.equal(state, 1);
  assert.equal(h.undo(), null); // "Set 1" was evicted by maxEntries: 2

  assert.equal(h.redo(), "Set 2");
  assert.equal(h.redo(), "Set 3");
  assert.equal(state, 3);
});

test("HistoryStack: drop forgets the edits of one thing, and leaves the others", () => {
  const h = new HistoryStack();
  const none = () => {};
  h.push({ label: "Move A", undo: none, redo: none });
  h.push({ label: "Add a key", of: "timeline", undo: none, redo: none });
  h.push({ label: "Move B", undo: none, redo: none });
  h.push({ label: "Move a key", of: "timeline", undo: none, redo: none });
  h.undo(); // to the redo stack
  h.drop("timeline");
  assert.equal(h.canRedo, false);
  assert.deepEqual([h.undo(), h.undo(), h.undo()], ["Move B", "Move A", null]);
});

test("edits made together are one step, undone last to first", () => {
  const h = new HistoryStack(), log: string[] = [];
  const entry = (name: string) => ({ label: name, of: "item:a", undo: () => void log.push(`-${name}`), redo: () => void log.push(`+${name}`) });
  h.together("Both", () => {
    h.push(entry("a"));
    h.push(entry("b"));
  });
  h.together("Nothing", () => {});
  assert.equal(h.undo(), "Both");
  assert.equal(h.canUndo, false);
  h.redo();
  assert.deepEqual(log, ["-b", "-a", "+a", "+b"]);
  h.drop("item:a");
  assert.equal(h.canUndo, false);
});

test("what a person did before a step of something else can still be undone after it, whatever that does to its items", () => {
  const h = new HistoryStack(), log: string[] = [];
  h.push({ label: "Move", of: "item:a", undo: () => void log.push("-move"), redo: () => void log.push("+move") });
  h.take({ label: "Remove", of: "item:a", undo: () => void log.push("-remove"), redo: () => { log.push("+remove"); h.drop("item:a"); } });
  assert.deepEqual([h.edits, h.undo(), h.undo(), h.redo(), h.redo()], [1, "Remove", "Move", "Move", "Remove"]);
  assert.deepEqual(log, ["+remove", "-remove", "-move", "+move", "+remove"]);
});

test("a step says when it is over, waits for what it is about, and goes on without one of its things", () => {
  const log: string[] = [], held: (() => void)[] = [];
  let loading = true;
  const h = new HistoryStack({ maxEntries: 2, later: (of, run) => loading && of.includes("item:a") && !!held.push(run) });
  const push = (name: string, of: string[], atOnce = false) => h.push({
    label: name, of, atOnce, undo: () => void log.push(`-${name}`), redo: () => void log.push(`+${name}`), gone: () => void log.push(`${name} gone`),
    without: (what) => of.splice(0, of.length, ...of.filter((o) => o !== what)).length > 0 && of.length > 0,
  });
  push("first", ["item:a"]);
  push("add", ["item:a", "item:b"], true);
  push("move", ["item:a"]);
  assert.deepEqual(log.splice(0), ["first gone"]); // too many
  h.undo();
  h.undo();
  assert.deepEqual(log.splice(0), ["-add"]);
  loading = false;
  held.forEach((run) => run());
  assert.deepEqual(log.splice(0), ["-move"]);
  h.drop("item:a");
  assert.deepEqual([log.splice(0), h.about], [["move gone"], ["item:b"]]);
  push("other", []);
  assert.deepEqual([log, h.canRedo], [["add gone"], false]);
});
