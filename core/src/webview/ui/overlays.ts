// Transient overlays: the per-camera info popup (point-of-view mode) and the
// modal model chooser (multiple COLMAP models in one drop / picked folder).
import type { CameraView } from "../../shared/messages";
import type { ProjectionMode, StandardView } from "../blenderCamera";
import type { ClickMark } from "../viewer";
import { button, hint, isTouchOnly, keyValue, slider } from "./components";

/** Build the shared popup/modal header (title + ✕ close button); the caller wires
 *  the close click. Returns the header element and its close button. */
function popupHead(
  titleText: string,
  closeTitle: string
): { head: HTMLElement; close: HTMLButtonElement } {
  const head = document.createElement("div");
  head.className = "viewer-popup-head";
  const title = document.createElement("span");
  title.className = "viewer-popup-title";
  title.textContent = titleText;
  const close = document.createElement("button");
  close.className = "viewer-popup-close";
  close.title = closeTitle;
  close.textContent = "✕";
  head.append(title, close);
  return { head, close };
}

/** The timeline's keys, for "?" and for the timeline's own help. */
const TIMELINE_KEYS: Array<[string, string]> = [
  ["Space", "Play / pause"],
  ["← · →", "Playhead back · on by 0.1 s, or the selected keys (Shift: 0.01 s)"],
  ["↑ · ↓", "To the next key · the key before"],
  ["K", "A key at the playhead: on the selected track, or on all of the selected item's"],
  ["Shift+click · drag a box", "Select several keys (Ctrl+A: all)"],
  ["Ctrl+C · X · V", "Copy · cut · paste keys at the playhead"],
  ["Delete · Esc", "Delete the selected keys · select none"],
];

/** What cancels the dialog that is up: there is one at a time, and whoever asked is waiting for its answer. */
let cancelDialog: (() => void) | null = null;

/** A dialog of things explained, in groups: `fill` adds them. Closes on Esc (which then goes no further), a click
 *  outside or ✕. */
function showHelp(title: string, fill: (group: (title: string, rows: HTMLElement[]) => void, list: HTMLElement) => void): void {
  if (document.getElementById("viewer-modal")) {
    return; // another dialog (or this one) is up: it must be answered first
  }
  const backdrop = document.createElement("div");
  backdrop.id = "viewer-modal";
  backdrop.className = "viewer-modal-backdrop";
  const box = document.createElement("div");
  box.className = "viewer-modal";
  const { head, close } = popupHead(title, "Close");
  const list = document.createElement("div");
  list.className = "viewer-modal-list viewer-shortcuts";
  fill((title, rows) => {
    const heading = document.createElement("div");
    heading.className = "viewer-section-title";
    heading.textContent = title;
    list.append(heading, ...rows);
  }, list);
  const dismiss = (cancelDialog = () => {
    cancelDialog = null;
    document.removeEventListener("keydown", onKey);
    backdrop.remove();
  });
  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // the page's own Esc would also act
      dismiss();
    }
  }
  close.addEventListener("click", dismiss);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) {
      dismiss();
    }
  });
  document.addEventListener("keydown", onKey);
  box.append(head, list);
  backdrop.append(box);
  document.body.append(backdrop);
}

/** What every key and pointer gesture does: the "?" overlay (the footer's "?" or the key). */
export function showShortcuts(): void {
  showHelp("Shortcuts", (add) => {
    const group = (title: string, rows: Array<[string, string]>) => add(title, rows.map(([k, v]) => keyValue(k, v)));
    group(isTouchOnly() ? "Gestures" : "Mouse", isTouchOnly()
      ? [["One finger", "Orbit"], ["Two fingers", "Zoom and pan"], ["Tap a frustum", "View from that camera"],
        ["Tap an item", "Select it (Select mode)"], ["Tap a piece", "Shoot: hit that spot. Blast: blow it up (buttons in the playback bar)"]]
      : [
        ["MMB / LMB drag", "Orbit (hold Alt to snap to nearest axis)"],
        ["Shift+MMB / RMB drag", "Pan"],
        ["Ctrl+MMB / Wheel", "Zoom"],
        ["Click a frustum", "Look through that photo's camera"],
        ["Click an item", "Select it (Select mode); with Shift, beside what is selected. In the list: Ctrl+click one more, Shift+click up to it"],
        ["Click a piece", "Shoot: hit that spot. Blast: blow it up (buttons in the playback bar)"],
      ]);
    if (!isTouchOnly()) {
      group("Camera (Blender)", [
        ["1 · 3 · 7 (Ctrl: opposite)", "Front/Back · Right/Left · Top/Bottom"],
        ["9", "Flip to opposite side"],
        ["2 · 4 · 6 · 8", "Step-orbit 15° (Shift+4/6 rolls ±15°)"],
        ["5", "Toggle Perspective / Orthographic"],
        ["0", "Look through the selected camera, or the last one, and back"],
        [". · Home", "Frame selected · Fit all"],
        ["+ / −", "Zoom in / out"],
        ["` · Shift+`", "View pie menu · Walk / Fly mode (WASD + Q/E)"],
      ]);
      group("Scene & Display", [
        ["G · R · S", "Move · rotate · scale what is selected (its gizmo)"],
        ["Ctrl+S · Ctrl+O", "Save the scene · open one"],
        ["Ctrl+D · Delete", "Duplicate · remove what is selected, with what is in it"],
        ["Drag a row · Alt+↑ / ↓", "In the Scene list: put it elsewhere, or on another item to attach it · what is selected one up or down"],
        ["Ctrl+Z · Ctrl+Shift+Z", "Undo · redo a change of the scene: items added, removed, moved or edited"],
        ["P · F · I", "Points · frustums · images"], ["B · Shift+G · A", "Box · grid · axes"],
        ["Shift+S · W", "Shaded (meshes & lit splats) · wireframe"], ["E", "Next Gaussian mode"], ["U", "Upright Y-up"],
        ["V", "Split view: off, 2, 3, 4 panes"],
        ["Hold L", "Move the selected light (else the first) to the pointer"],
        ["Esc", "Back to Select; leave a camera's view; cancel a render"], ["?", "This list"],
      ]);
      group("Timeline", TIMELINE_KEYS);
    }
  });
}

/** What the signs on the timeline mean: each as it is there, and in words. */
export function showTimelineHelp(groups: Array<[string, Array<[HTMLElement, string]>]>): void {
  showHelp("Timeline", (add, list) => {
    list.classList.add("viewer-tl-help");
    for (const [title, rows] of groups) {
      add(title, rows.map(([sign, text]) => {
        const row = document.createElement("div");
        row.className = "viewer-tl-sign";
        row.append(sign, text);
        return row;
      }));
    }
    if (!isTouchOnly()) add("Keyboard", TIMELINE_KEYS.map(([k, v]) => keyValue(k, v)));
  });
}

export type PieViewAction = StandardView | "frameSelected" | "toggleProjection";

let activePieDismiss: (() => void) | undefined;

/** Dismiss the radial View Pie Menu if open, removing all its event listeners. */
export function dismissViewPieMenu(): void {
  activePieDismiss?.();
}

/**
 * Blender-style radial View Pie Menu (`~` / Backquote). Centered at `(x, y)` (clamped inside
 * the viewport), offering the 6 cardinal views + Frame Selected + Persp/Ortho toggle.
 */
export function showViewPieMenu(
  x: number,
  y: number,
  projection: ProjectionMode,
  onAction: (action: PieViewAction) => void
): void {
  if (activePieDismiss) {
    activePieDismiss();
    return;
  }
  const backdrop = document.createElement("div");
  backdrop.id = "viewer-pie";
  backdrop.className = "viewer-pie-backdrop";

  const margin = 128;
  const cx = Math.max(margin, Math.min(window.innerWidth - margin, x));
  const cy = Math.max(margin, Math.min(window.innerHeight - margin, y));
  const ring = document.createElement("div");
  ring.className = "viewer-pie";
  ring.style.left = `${cx}px`;
  ring.style.top = `${cy}px`;

  const items: Array<{ action: PieViewAction; label: string; key: string; angleDeg: number }> = [
    { action: "top", label: "Top", key: "7", angleDeg: -90 },
    { action: "front", label: "Front", key: "1", angleDeg: -45 },
    { action: "right", label: "Right", key: "3", angleDeg: 0 },
    {
      action: "toggleProjection",
      label: projection === "perspective" ? "Ortho" : "Persp",
      key: "5",
      angleDeg: 45,
    },
    { action: "bottom", label: "Bottom", key: "^7", angleDeg: 90 },
    { action: "back", label: "Back", key: "^1", angleDeg: 135 },
    { action: "left", label: "Left", key: "^3", angleDeg: 180 },
    { action: "frameSelected", label: "Selected", key: ".", angleDeg: -135 },
  ];

  const dismiss = () => {
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", dismiss);
    backdrop.remove();
    if (activePieDismiss === dismiss) activePieDismiss = undefined;
  };
  activePieDismiss = dismiss;
  const pick = (action: PieViewAction) => {
    dismiss();
    onAction(action);
  };
  const radius = 84;
  for (const item of items) {
    const rad = (item.angleDeg * Math.PI) / 180;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "viewer-pie-item";
    btn.style.left = `${Math.round(Math.cos(rad) * radius)}px`;
    btn.style.top = `${Math.round(Math.sin(rad) * radius)}px`;
    const lbl = document.createElement("span");
    lbl.textContent = item.label;
    const kbd = document.createElement("span");
    kbd.className = "viewer-pie-key";
    kbd.textContent = item.key;
    btn.append(lbl, kbd);
    btn.addEventListener("click", () => pick(item.action));
    ring.append(btn);
  }
  const hub = document.createElement("div");
  hub.className = "viewer-pie-hub";
  ring.append(hub);

  function onKey(e: KeyboardEvent) {
    if (e.code === "Escape" || e.code === "Backquote") {
      e.preventDefault();
      e.stopImmediatePropagation();
      dismiss();
    }
  }
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) dismiss();
  });
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", dismiss);
  backdrop.append(ring);
  document.body.appendChild(backdrop);
}

/** Bottom-left popup describing the photo selected, whose camera the view looks through. */
export class InfoPopup {
  /** How much of the photo is laid over the view, to compare them. */
  private over = 0.5;

  /** `keep`: have a copy of it as a camera item, where the person may add one. */
  show(cam: CameraView, onClose: () => void, keep?: () => void): void {
    this.hide();
    const box = document.createElement("div");
    box.id = "popup";
    box.className = "viewer-popup";

    const { head, close } = popupHead(cam.name || `Image ${cam.imageId}`, "Close");
    close.addEventListener("click", onClose);
    box.appendChild(head);

    if (cam.imageUri) {
      const img = document.createElement("img");
      img.src = cam.imageUri;
      box.appendChild(img);
      document.body.style.setProperty("--shot-photo", `url(${JSON.stringify(cam.imageUri)})`);
    }

    const body = document.createElement("div");
    body.className = "viewer-popup-body";
    const f = (n: number) => n.toFixed(2);
    if (cam.imageUri) {
      const lay = (over: number) => document.body.style.setProperty("--shot-photo-over", String((this.over = over)));
      lay(this.over);
      body.append(slider("Photo opacity", 0, 1, 0.05, this.over, lay, { format: (v) => `${Math.round(v * 100)}%` }));
    } else body.appendChild(keyValue("Image", "not found on disk"));
    body.append(
      keyValue("Image ID", String(cam.imageId)),
      keyValue("Camera ID", `${cam.cameraId} (${cam.model})`),
      keyValue("Resolution", `${cam.width} × ${cam.height}`),
      keyValue("Focal (fx, fy)", `${f(cam.fx)}, ${f(cam.fy)}`),
      keyValue("Principal (cx, cy)", `${f(cam.cx)}, ${f(cam.cy)}`),
      keyValue(
        "Center (x, y, z)",
        `${cam.center[0].toFixed(3)}, ${cam.center[1].toFixed(3)}, ${cam.center[2].toFixed(3)}`
      )
    );
    if (keep) body.append(button("Add as a camera", "A copy of it that you can move, animate and give another lens", keep, true));
    box.appendChild(body);
    document.body.appendChild(box);
  }

  hide(): void {
    document.getElementById("popup")?.remove();
    document.body.style.removeProperty("--shot-photo");
  }
}

/** One model offered in the chooser: a display label + optional source path.
 *  `ColmapModelRef` (what callers actually pass) is structurally compatible. */
interface ChooserModel {
  label: string;
  source?: string;
}

/**
 * Modal chooser for when a host finds several COLMAP models. Lists them with
 * checkboxes (all selected by default) and a Load button; the user can pick one,
 * some, or all. `onConfirm` gets the selected indices (always ≥1); `onCancel`
 * fires on ✕ / Esc / backdrop click (so the host can free unused blob: URLs).
 * Only one chooser exists at a time.
 */
export function showColmapChooser(
  models: ChooserModel[],
  onConfirm: (selected: number[]) => void,
  onCancel: () => void
): void {
  cancelDialog?.();
  const selected = models.map(() => true);

  const backdrop = document.createElement("div");
  backdrop.id = "viewer-modal";
  backdrop.className = "viewer-modal-backdrop";
  const box = document.createElement("div");
  box.className = "viewer-modal";

  const n = models.length;
  const { head, close } = popupHead(`${n} reconstruction${n > 1 ? "s" : ""} found`, "Cancel");

  const list = document.createElement("div");
  list.className = "viewer-modal-list";

  const footer = document.createElement("div");
  footer.className = "viewer-modal-foot";
  const load = document.createElement("button");
  load.className = "viewer-btn";
  load.title = "Open the ticked models";
  const refreshLoad = () => {
    const n = selected.filter(Boolean).length;
    load.textContent = n === models.length ? "Load all" : `Load ${n}`;
    load.disabled = n === 0;
  };

  models.forEach((m, i) => {
    const row = document.createElement("label");
    row.className = "viewer-modal-row";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = true;
    input.addEventListener("change", () => {
      selected[i] = input.checked;
      refreshLoad();
    });
    const text = document.createElement("div");
    text.className = "viewer-modal-rowtext";
    const name = document.createElement("span");
    name.className = "viewer-modal-name";
    name.textContent = m.label;
    text.append(name);
    if (m.source && m.source !== m.label) {
      const sub = document.createElement("span");
      sub.className = "viewer-modal-sub";
      sub.textContent = m.source;
      text.append(sub);
    }
    row.append(input, text);
    list.append(row);
  });

  const dismiss = (run: (() => void) | null) => {
    cancelDialog = null;
    document.removeEventListener("keydown", onKey);
    backdrop.remove();
    run?.();
  };
  cancelDialog = () => dismiss(onCancel);
  const confirm = () => {
    const indices = selected.flatMap((on, i) => (on ? [i] : []));
    if (indices.length > 0) {
      dismiss(() => onConfirm(indices));
    }
  };
  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      dismiss(onCancel);
    } else if (e.key === "Enter") {
      e.preventDefault();
      confirm();
    }
  }

  close.addEventListener("click", () => dismiss(onCancel));
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) {
      dismiss(onCancel);
    }
  });
  load.addEventListener("click", confirm);
  document.addEventListener("keydown", onKey);

  footer.append(load);
  box.append(head, list, footer);
  backdrop.append(box);
  document.body.append(backdrop);
  refreshLoad();
}

/**
 * Ask whether several items that arrived together are one temporal item (a
 * capture's timesteps) or that many separate scene items. The single place this
 * question is asked, for every host — see CLAUDE.md.
 *
 * Resolves "cancel" on ✕ / Esc / backdrop click, so the caller can free the blob:
 * URLs of content it will now never load. Promise-based, unlike the callback-style
 * chooser above, because callers chain it between a pick and an awaited load.
 */
export function askTemporalGrouping(count: number, label: string): Promise<"temporal" | "separate" | "cancel"> {
  return ask(`${count} items — ${label}`, "They arrived together. Load them as frames of one item you can scrub through, or as separate items?", [
    { value: "temporal", label: "One temporal item", title: "The files are frames of one sequence, with a timeline" },
    { value: "separate", label: `${count} separate items`, title: "Each file is an item of its own, all shown at once" },
  ]);
}

/** Ask what to do of a few things, the first of them on Enter. */
export function ask<T extends string>(title: string, text: string, answers: { value: T; label: string; title: string }[]): Promise<T | "cancel"> {
  return new Promise((resolve) => {
    cancelDialog?.();

    const backdrop = document.createElement("div");
    backdrop.id = "viewer-modal";
    backdrop.className = "viewer-modal-backdrop";
    const box = document.createElement("div");
    box.className = "viewer-modal";

    const { head, close } = popupHead(title, "Cancel");

    const body = document.createElement("div");
    body.className = "viewer-modal-list";
    body.append(hint(text));

    const foot = document.createElement("div");
    foot.className = "viewer-modal-foot";
    foot.append(...answers.map((a) => button(a.label, a.title, () => dismiss(a.value))));

    const dismiss = (answer: T | "cancel") => {
      cancelDialog = null;
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve(answer);
    };
    cancelDialog = () => dismiss("cancel");
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        dismiss("cancel");
      } else if (e.key === "Enter") {
        e.preventDefault();
        dismiss(answers[0].value);
      }
    }

    close.addEventListener("click", () => dismiss("cancel"));
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        dismiss("cancel");
      }
    });
    document.addEventListener("keydown", onKey);

    box.append(head, body, foot);
    backdrop.append(box);
    document.body.append(backdrop);
  });
}

/** Cover the view while the graphics start, in its own background; returns what takes the cover away. The host's page
 *  may have one already (`#viewer-starting`), there before this script was. */
export function showStarting(background?: string | null): () => void {
  document.getElementById("viewer-starting")?.remove();
  const el = document.createElement("div");
  el.className = "viewer-starting";
  el.setAttribute("role", "status");
  if (background) el.style.background = background;
  const spinner = document.createElement("span");
  spinner.className = "viewer-spinner";
  el.append(spinner, "Starting 3D graphics…");
  document.body.append(el);
  return () => {
    el.classList.add("done");
    el.addEventListener("transitionend", () => el.remove());
  };
}

/** Show for a moment what a click in the view did. */
export function showClickMark(mark: ClickMark): void {
  const el = document.createElement("div");
  el.className = `viewer-click-mark ${mark.mode}`;
  const { x, y, width, height } = mark.mode === "select" ? mark.box
    : { x: mark.x - mark.radius, y: mark.y - mark.radius, width: 2 * mark.radius, height: 2 * mark.radius };
  Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
  if (mark.mode === "select") {
    const name = document.createElement("span");
    name.textContent = mark.label;
    if (y < 30) Object.assign(name.style, { bottom: "auto", top: "4px", left: "4px" }); // no room above it
    el.append(name);
  }
  el.addEventListener("animationend", () => el.remove());
  document.querySelectorAll(".viewer-click-mark").forEach((old) => old.remove());
  document.body.append(el);
}
