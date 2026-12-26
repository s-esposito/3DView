// Small, stateless DOM builders shared by the control panel and popup. They only
// produce elements with class names; all styling lives in styles.ts.
import { hexColor } from "../config";

/** Adaptive number formatting for slider readouts, without trailing zeros ("1.5", not "1.50"). */
function fmtNum(v: number): string {
  const a = Math.abs(v);
  const decimals = a < 0.1 ? 4 : a < 10 ? 2 : 1;
  return String(Number(v.toFixed(decimals)));
}

/** True where the primary input is a finger and nothing hovers — a phone or tablet,
 *  where keyboard shortcuts and "hover to…" copy mean nothing. Read at call time, so
 *  a tablet that gains a mouse/keyboard picks the desktop copy on the next render. */
export function isTouchOnly(): boolean {
  return matchMedia("(hover: none) and (pointer: coarse)").matches;
}

/** Give a control its keyboard shortcut: in its tooltip (preserving any existing
 *  description) and for assistive tech; nothing on a touch-only device. */
export function withKey<T extends HTMLElement>(el: T, key: string): T {
  if (!isTouchOnly()) {
    el.title = el.title ? `${el.title} (${key})` : `Shortcut: ${key}`;
    el.setAttribute("aria-keyshortcuts", key);
  }
  return el;
}

const TRANSPORT_SVG = `viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"`;
export const ICON_PLAY = `<svg ${TRANSPORT_SVG}><path d="M8 5v14l11-7z"/></svg>`;
/** A timeline's key: filled where there is one (class `on`). */
export const ICON_KEY = `<svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true"><path d="M7 1.4L12.6 7 7 12.6 1.4 7z" stroke="currentColor" stroke-width="1.4"/></svg>`;
export const ICON_PAUSE = `<svg ${TRANSPORT_SVG}><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>`;

const ICON_INFO = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.25"/><path d="M8 7.2v3.6"/><circle cx="8" cy="4.8" r=".65" fill="currentColor" stroke="none"/></svg>`;

let tooltipEl: HTMLDivElement | null = null;
let tooltipAnchor: HTMLElement | null = null;
let tooltipTimer: number | null = null;
let tooltipPinned = false;

function ensureTooltip(): HTMLDivElement {
  if (!tooltipEl || !tooltipEl.isConnected) {
    tooltipEl = document.createElement("div");
    tooltipEl.className = "viewer-tooltip";
    tooltipEl.setAttribute("role", "tooltip");
    document.body.appendChild(tooltipEl);
  }
  return tooltipEl;
}

function positionTooltip(anchor: HTMLElement, tip: HTMLDivElement): void {
  const pad = 8;
  const gap = 8;
  const ar = anchor.getBoundingClientRect();
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // Prefer opening to the left of the right-docked sidebar (or panel edge) so it never
  // covers adjacent controls; fall back above/below on narrow viewports.
  const panel = anchor.closest<HTMLElement>(".viewer-panel");
  const leftAnchor = panel ? panel.getBoundingClientRect().left : ar.left;
  let left = leftAnchor - tw - gap;
  let top = ar.top + ar.height / 2 - th / 2;
  if (left < pad) {
    left = Math.max(pad, Math.min(vw - tw - pad, ar.left + ar.width / 2 - tw / 2));
    top = ar.top - th - gap;
    if (top < pad) {
      top = Math.min(vh - th - pad, ar.bottom + gap);
    }
  } else {
    top = Math.max(pad, Math.min(vh - th - pad, top));
  }
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

const onOutsideTip = (e: Event) => {
  if (tooltipAnchor && !tooltipAnchor.contains(e.target as Node)) {
    hideTooltip();
  }
};
const onKeyTip = (e: KeyboardEvent) => {
  if (e.key === "Escape") hideTooltip();
};

/** Hide any open info tooltip (called on panel re-render, scroll, or dismissal). */
export function hideTooltip(): void {
  if (tooltipTimer !== null) {
    clearTimeout(tooltipTimer);
    tooltipTimer = null;
  }
  tooltipAnchor = null;
  tooltipPinned = false;
  if (tooltipEl) {
    tooltipEl.classList.remove("open");
  }
  document.removeEventListener("pointerdown", onOutsideTip, true);
  window.removeEventListener("keydown", onKeyTip, true);
}

function showTooltip(anchor: HTMLElement, text: string, pinned = false): void {
  if (tooltipTimer !== null) {
    clearTimeout(tooltipTimer);
    tooltipTimer = null;
  }
  const tip = ensureTooltip();
  tip.textContent = text;
  tooltipAnchor = anchor;
  tooltipPinned = pinned;
  positionTooltip(anchor, tip);
  tip.classList.add("open");
  if (pinned) {
    document.addEventListener("pointerdown", onOutsideTip, true);
    window.addEventListener("keydown", onKeyTip, true);
  }
}

const wholeText = (el: HTMLElement | null) => (el instanceof HTMLInputElement ? el.value : el?.textContent)?.trim();

/** The element at or around ``from`` that shows only part of its text right now: cut by an ellipsis, or a narrow field. */
function cutText(from: EventTarget | null): HTMLElement | null {
  for (let el = from instanceof Element ? from : null, up = 0; el && up < 4; el = el.parentElement, up++) {
    if (!(el instanceof HTMLElement) || el.scrollWidth <= el.clientWidth) continue;
    if (getComputedStyle(el).textOverflow === "ellipsis" || el instanceof HTMLInputElement) return el;
  }
  return null;
}

/** Text that is cut off can always be read: the shared tooltip has all of it on hover, on keyboard focus and
 *  on a tap. Once for the page: it holds for any element whose style cuts its text with an ellipsis. */
export function showCutText(): void {
  const show = (el: HTMLElement | null) => {
    const text = wholeText(el);
    // Where the browser's own tooltip says it, one is enough.
    if (el && text && !(el.closest<HTMLElement>("[title]")?.title ?? "").includes(text)) showTooltip(el, text);
  };
  const leave = () => {
    if (tooltipAnchor && !tooltipPinned && !tooltipAnchor.matches(".viewer-info")) hideTooltip();
  };
  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const el = cutText(e.target);
    if (el !== tooltipAnchor) leave();
    if (el && el !== tooltipAnchor) show(el);
  });
  document.addEventListener("pointerout", (e) => {
    if (e.pointerType !== "touch" && !tooltipAnchor?.contains(e.relatedTarget as Node | null)) leave();
  });
  document.addEventListener("focusin", (e) => {
    if (e.target instanceof HTMLElement && e.target.matches(":focus-visible")) show(cutText(e.target));
  });
  document.addEventListener("focusout", leave);
  document.addEventListener("pointerdown", leave, true);
  document.addEventListener("click", (e) => {
    if ((e as PointerEvent).pointerType !== "touch") return;
    const el = cutText(e.target), text = wholeText(el);
    if (!el || !text) return;
    showTooltip(el, text); // a finger sees no title
    tooltipTimer = window.setTimeout(hideTooltip, 3000);
  }, true);
}

/** A subtle ⓘ icon that opens a floating glassmorphic tooltip on hover, focus, or tap. */
export function infoTip(text: string): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "viewer-info";
  btn.innerHTML = ICON_INFO;
  btn.setAttribute("aria-label", text);
  btn.addEventListener("pointerenter", (e) => {
    if (e.pointerType === "touch") return;
    if (tooltipTimer !== null) clearTimeout(tooltipTimer);
    tooltipTimer = window.setTimeout(() => showTooltip(btn, text, false), 90);
  });
  btn.addEventListener("pointerleave", () => {
    if (tooltipTimer !== null) {
      clearTimeout(tooltipTimer);
      tooltipTimer = null;
    }
    if (!tooltipPinned && tooltipAnchor === btn) hideTooltip();
  });
  btn.addEventListener("focus", () => showTooltip(btn, text, false));
  btn.addEventListener("blur", () => {
    if (!tooltipPinned && tooltipAnchor === btn) hideTooltip();
  });
  btn.addEventListener("click", (e) => {
    // Stop propagation so clicking ⓘ inside a checkbox <label> never toggles it.
    e.preventDefault();
    e.stopPropagation();
    if (tooltipPinned && tooltipAnchor === btn) hideTooltip();
    else showTooltip(btn, text, true);
  });
  return btn;
}

export function section(title: string, children: HTMLElement[], info?: string): HTMLElement {
  const sec = document.createElement("div");
  sec.className = "viewer-section";
  const heading = document.createElement("div");
  heading.className = "viewer-section-title";
  const titleText = document.createElement("span");
  titleText.textContent = title;
  heading.append(titleText);
  if (info) heading.append(infoTip(info));
  sec.append(heading, ...children);
  return sec;
}

/**
 * A sub-menu: a section whose title (a button with a chevron) folds its rows away.
 * The open state is the caller's to keep across panel re-renders; a click flips it
 * in place and reports the new state, so no re-render is needed.
 */
export function subsection(
  title: string,
  open: boolean,
  onToggle: (open: boolean) => void,
  children: HTMLElement[]
): HTMLElement {
  const sec = document.createElement("div");
  sec.className = open ? "viewer-section viewer-subsection" : "viewer-section viewer-subsection collapsed";
  const heading = document.createElement("button");
  heading.type = "button";
  heading.className = "viewer-section-title viewer-subsection-title";
  heading.title = `Fold or unfold ${title}`;
  heading.setAttribute("aria-expanded", String(open));
  const chevron = document.createElement("span");
  chevron.className = "viewer-chevron";
  chevron.textContent = "▾";
  chevron.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.textContent = title;
  heading.append(chevron, label);
  const body = document.createElement("div");
  body.className = "viewer-subsection-body";
  body.append(...children);
  heading.addEventListener("click", () => {
    const nowOpen = !sec.classList.toggle("collapsed");
    heading.setAttribute("aria-expanded", String(nowOpen));
    onToggle(nowOpen);
  });
  sec.append(heading, body);
  return sec;
}

export function hint(text: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "viewer-hint";
  el.textContent = text;
  return el;
}

export function checkbox(
  label: string,
  checked: boolean,
  onChange: (checked: boolean) => void,
  info?: string
): HTMLElement {
  const wrap = document.createElement("label");
  wrap.className = "viewer-row";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  const span = document.createElement("span");
  span.className = "viewer-row-label";
  span.textContent = label;
  wrap.append(input, span);
  if (info) wrap.append(infoTip(info));
  return wrap;
}

/** Whether keys pressed here are typed, or choose in a list: the shortcuts' they are not. A slider or a checkbox that was
 *  just used takes none of them away. */
export function isTyping(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return !["range", "checkbox", "color", "file"].includes(target.type);
  return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}

/** A row that can be told to show another value, without reporting it. */
export type Showing<T> = HTMLElement & { show(value: T): void };

/** A slider's readout and editing: ``format`` writes the readout (default: the number, a
 *  whole-number step as an integer); ``parse`` reads a typed one back into slider units
 *  (default: its leading number, so "9.8 m/s²" reads 9.8); ``reset`` is the value a
 *  double-click on the label restores. */
export interface SliderOptions {
  format?: (v: number) => string;
  parse?: (text: string) => number;
  reset?: number;
  disabled?: boolean;
  info?: string;
}

/**
 * One row: caption · track · readout. Double-click the readout to type a value (Enter or
 * leaving the field takes it, clamped to the range; Esc keeps the old one); double-click the
 * caption to restore ``reset``.
 */
export function slider(
  label: string,
  min: number,
  max: number,
  step: number,
  value: number,
  onInput: (v: number) => void,
  { format, parse = parseFloat, reset, disabled = false, info }: SliderOptions = {}
): Showing<number> {
  const fmt = format ?? (Number.isInteger(step) ? (v: number) => String(Math.round(v)) : fmtNum);
  const wrap = document.createElement("div");
  wrap.className = disabled ? "viewer-slider disabled" : "viewer-slider";
  const caption = document.createElement("span");
  caption.className = "viewer-slider-label";
  const captionText = document.createElement("span");
  captionText.className = "viewer-slider-label-text";
  captionText.textContent = label;
  captionText.title = disabled || reset === undefined ? label : `${label} — double-click for ${fmt(reset)}`;
  caption.append(captionText);
  if (info) caption.append(infoTip(info));
  const val = document.createElement("span");
  val.className = "viewer-slider-val";
  val.textContent = fmt(value);
  if (!disabled) val.title = "Double-click to type a value";
  const input = document.createElement("input");
  input.type = "range";
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  input.disabled = disabled;
  input.setAttribute("aria-label", label);
  /** Move to ``v`` (the range input clamps and snaps it) and report it. */
  const set = (v: number) => {
    input.value = String(v);
    const now = Number(input.value);
    val.textContent = fmt(now);
    onInput(now);
  };
  input.addEventListener("input", () => {
    const v = Number(input.value);
    val.textContent = fmt(v);
    onInput(v);
  });
  val.addEventListener("dblclick", () => {
    if (disabled) return;
    const edit = document.createElement("input");
    edit.type = "text";
    edit.className = "viewer-slider-edit";
    const had = (edit.value = val.textContent ?? "");
    edit.setAttribute("aria-label", label);
    let done = false;
    const finish = (take: boolean) => {
      if (done) {
        return;
      }
      done = true;
      document.removeEventListener("pointerdown", outside, true);
      const v = parse(edit.value);
      edit.replaceWith(val);
      if (take && edit.value !== had && Number.isFinite(v)) {
        set(v);
      }
    };
    edit.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === "Escape") {
        e.preventDefault();
        finish(e.key === "Enter");
      }
    });
    edit.addEventListener("blur", () => finish(true));
    // Before what is pressed does its own: the timeline's ruler would take the value to another time.
    const outside = (e: Event) => e.target !== edit && finish(true);
    document.addEventListener("pointerdown", outside, true);
    val.replaceWith(edit);
    edit.focus();
    edit.select();
  });
  if (reset !== undefined && !disabled) {
    caption.addEventListener("dblclick", () => set(reset));
  }
  wrap.append(caption, input, val);
  return Object.assign(wrap, {
    show(v: number) {
      input.value = String(v);
      val.textContent = fmt(v);
    },
  });
}

/**
 * A label + native color swatch. Works in numbers (0xRRGGBB) so the Viewer's
 * contract stays numeric; the hex-string conversion the `<input type=color>`
 * needs is encapsulated here. Fires live while the user drags the picker.
 */
export function colorRow(
  label: string,
  value: number,
  onInput: (value: number) => void
): Showing<number> {
  const wrap = document.createElement("label");
  wrap.className = "viewer-colorrow";
  const caption = document.createElement("span");
  caption.textContent = label;
  const input = document.createElement("input");
  input.type = "color";
  input.className = "viewer-color";
  input.value = hexColor(value);
  input.setAttribute("aria-label", label);
  input.addEventListener("input", () => onInput(hexToNum(input.value)));
  wrap.append(caption, input);
  return Object.assign(wrap, { show: (v: number) => void (input.value = hexColor(v)) });
}

/** "#rrggbb" → 0xRRGGBB. */
export function hexToNum(s: string): number {
  return parseInt(s.replace(/^#/, ""), 16) || 0;
}

/** A full-width button; `quiet` drops the accent fill, for secondary actions. */
/** A hidden file input: put it in the panel, open it with `click()` (from a button); `onFiles` gets
 *  what was picked, if anything. */
export function filePicker(accept: string, onFiles: (files: File[]) => void, multiple = false): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.multiple = multiple;
  input.style.display = "none";
  input.addEventListener("change", () => {
    const files = Array.from(input.files ?? []);
    if (files.length > 0) onFiles(files);
  });
  return input;
}

/** `title`: what it does, on hover. */
export function button(label: string, title: string, onClick: () => void, quiet = false): HTMLButtonElement {
  const el = document.createElement("button");
  el.className = quiet ? "viewer-btn quiet" : "viewer-btn";
  el.textContent = label;
  el.title = title;
  el.addEventListener("click", onClick);
  return el;
}

/**
 * A row of mutually exclusive text options (a small radio group). Updates its own
 * pressed state in place — like the theme switcher — so picking one doesn't need a
 * panel re-render.
 */
export function choiceRow<T extends string>(
  options: Array<{ label: string; value: T; title?: string }>,
  value: T,
  onChange: (value: T) => void
): HTMLElement {
  const row = document.createElement("div");
  row.className = "viewer-scale-row";
  row.setAttribute("role", "radiogroup");
  const buttons: HTMLButtonElement[] = [];
  for (const opt of options) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = opt.value === value ? "viewer-scale-btn selected" : "viewer-scale-btn";
    btn.textContent = opt.label;
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", String(opt.value === value));
    if (opt.title) {
      btn.title = opt.title;
    }
    btn.addEventListener("click", () => {
      if (btn.classList.contains("selected")) {
        return;
      }
      for (const other of buttons) {
        other.classList.toggle("selected", other === btn);
        other.setAttribute("aria-checked", String(other === btn));
      }
      onChange(opt.value);
    });
    buttons.push(btn);
    row.append(btn);
  }
  return row;
}

/** A compact icon/symbol button (e.g. "+" or "✕"). */
export function iconButton(
  symbol: string,
  title: string,
  onClick: () => void
): HTMLButtonElement {
  const el = document.createElement("button");
  el.className = "viewer-iconbtn";
  el.textContent = symbol;
  el.title = title;
  el.addEventListener("click", onClick);
  return el;
}

/** A caption (with optional ⓘ tooltip) + the buttons it names, aligned with slider labels. */
export function actionRow(label: string, buttons: HTMLElement, info?: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "viewer-action";
  const caption = document.createElement("span");
  caption.className = "viewer-action-label";
  const text = document.createElement("span");
  text.className = "viewer-slider-label-text";
  text.textContent = label;
  caption.append(text);
  if (info) caption.append(infoTip(info));
  row.append(caption, buttons);
  return row;
}

/** One of `options`, by its place among them: what they stand for may have any name. */
export function selectBox(label: string, options: readonly string[], index: number, onPick: (index: number) => void): HTMLSelectElement {
  const box = document.createElement("select");
  box.className = "viewer-select";
  box.setAttribute("aria-label", label);
  box.append(...options.map((o) => new Option(o)));
  box.selectedIndex = index;
  box.addEventListener("change", () => onPick(box.selectedIndex));
  return box;
}

export interface MenuEntry {
  label: string;
  title: string;
  /** The keys that do the same, shown beside it. */
  key?: string;
  onClick: () => void;
}

/** An icon button that opens a small popup menu; closes on outside click. `entries`: made when it opens, if they change. */
export function menuButton(symbol: string, title: string, entries: MenuEntry[] | (() => MenuEntry[])): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "viewer-menuwrap";
  const menu = document.createElement("div");
  menu.className = "viewer-menu";
  menu.style.display = "none";

  // Closed by a press anywhere outside it. `pointerdown`, not `click`: mobile Safari
  // fires no click for a tap on something non-interactive (the 3D canvas), so a
  // click-closed menu would stay open over the scene on a phone.
  const outside = (e: Event) => {
    if (!wrap.contains(e.target as Node)) {
      close();
    }
  };
  const close = () => {
    menu.style.display = "none";
    document.removeEventListener("pointerdown", outside, true);
  };
  const entryButton = (entry: MenuEntry) => {
    const item = document.createElement("button");
    item.className = "viewer-menu-item";
    item.textContent = entry.label;
    item.title = entry.title;
    if (entry.key && !isTouchOnly()) {
      const key = document.createElement("span");
      key.className = "viewer-menu-key";
      key.textContent = entry.key;
      item.append(key);
    }
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      close();
      entry.onClick();
    });
    return item;
  };

  const trigger = iconButton(symbol, title, () => {});
  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    const opening = menu.style.display === "none";
    menu.style.display = opening ? "block" : "none";
    if (opening) {
      menu.replaceChildren(...(typeof entries === "function" ? entries() : entries).map(entryButton));
      menu.scrollIntoView({ block: "nearest" }); // one that is in a list goes on under its end
      document.addEventListener("pointerdown", outside, true);
    } else {
      close();
    }
  });

  wrap.append(trigger, menu);
  return wrap;
}

/**
 * A labelled X/Y/Z number row (the Blender transform-field layout). Reports the
 * whole triple on every edit, and never re-renders itself — the caller keeps the
 * inputs so typing is never interrupted.
 */
export function vectorRow(
  label: string,
  values: [number, number, number],
  step: number,
  onInput: (values: [number, number, number]) => void
): Showing<[number, number, number]> {
  const row = document.createElement("div");
  row.className = "viewer-xform-row";
  const caption = document.createElement("span");
  caption.className = "viewer-xform-label";
  caption.textContent = label;
  row.append(caption);

  const current: [number, number, number] = [...values], inputs: HTMLInputElement[] = [];
  let typing = -1; // "0" on the way to "0.6" stays, whatever is made of it
  (["X", "Y", "Z"] as const).forEach((axis, i) => {
    const input = document.createElement("input");
    input.type = "number";
    input.className = "viewer-xform-num";
    input.step = String(step);
    input.value = fmtField(values[i]);
    input.title = `${label} ${axis}`;
    input.setAttribute("aria-label", `${label} ${axis}`);
    input.addEventListener("input", () => {
      const v = input.valueAsNumber;
      if (!Number.isFinite(v)) {
        return; // mid-edit ("", "-", "1e") — wait for a complete number
      }
      current[i] = v;
      typing = i;
      onInput([...current]);
      typing = -1;
    });
    inputs.push(input);
    row.append(withStepper(input));
  });
  return Object.assign(row, {
    show(to: [number, number, number]) {
      to.forEach((v, i) => {
        if (v === current[i]) return; // what is being typed stays as it is ("1.")
        current[i] = v;
        if (i !== typing) inputs[i].value = fmtField(v);
      });
    },
  });
}

/** A label and one number to type or step, with its `unit`; reports complete numbers, held in its range.
 *  `onInput` may give back another that it took instead. */
export function numberRow(
  label: string, value: number, onInput: (value: number) => number | void,
  { step, min = -Infinity, max = Infinity, unit }: { step: number; min?: number; max?: number; unit?: string }
): Showing<number> {
  const row = document.createElement("label");
  row.className = "viewer-number";
  const held = (v: number) => Math.min(max, Math.max(min, v));
  const caption = document.createElement("span");
  caption.textContent = unit ? `${label} (${unit})` : label;
  const input = document.createElement("input");
  input.type = "number";
  input.className = "viewer-xform-num";
  input.step = String(step);
  if (Number.isFinite(min)) input.min = String(min);
  if (Number.isFinite(max)) input.max = String(max);
  let taken = value;
  input.value = fmtField(value);
  input.title = label;
  input.addEventListener("input", () => {
    if (!Number.isFinite(input.valueAsNumber)) return;
    const to = held(input.valueAsNumber);
    taken = onInput(to) ?? to;
  });
  input.addEventListener("change", () => (input.value = fmtField(taken))); // once typed, or left empty
  row.append(caption, withStepper(input));
  return Object.assign(row, {
    show: (to: number) => {
      taken = to;
      if (document.activeElement !== input) input.value = fmtField(to);
    },
  });
}

const STEP_DELAY_MS = 400;
const STEP_REPEAT_MS = 60;

/** A number input with themed up/down arrows over its right end, in place of the browser's own
 *  (hidden in styles.ts). A press steps once, held it repeats; the keyboard's arrows still work,
 *  so these stay out of the tab order. */
function withStepper(input: HTMLInputElement): HTMLElement {
  const field = document.createElement("span");
  field.className = "viewer-xform-field";
  const arrows = document.createElement("span");
  arrows.className = "viewer-xform-step";
  arrows.setAttribute("aria-hidden", "true");
  for (const up of [true, false]) {
    const arrow = document.createElement("button");
    arrow.type = "button";
    arrow.tabIndex = -1;
    arrow.title = `${up ? "Raise" : "Lower"} ${input.title} (hold to repeat)`;
    arrow.innerHTML = `<svg viewBox="0 0 10 6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${up ? "M2 4.5l3-3 3 3" : "M2 1.5l3 3 3-3"}"/></svg>`;
    let timer = 0;
    const step = (wait: number): void => {
      if (!input.isConnected) return; // the panel was rebuilt while held
      if (up) input.stepUp();
      else input.stepDown();
      input.dispatchEvent(new Event("input", { bubbles: true }));
      timer = window.setTimeout(() => step(STEP_REPEAT_MS), wait);
    };
    const stop = (): void => window.clearTimeout(timer);
    arrow.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      input.focus();
      stop();
      step(STEP_DELAY_MS);
    });
    for (const type of ["pointerup", "pointerleave", "pointercancel"]) arrow.addEventListener(type, stop);
    arrow.addEventListener("pointerup", () => input.blur()); // the shortcuts' keyboard again (undo)
    arrows.append(arrow);
  }
  field.append(input, arrows);
  return field;
}

/** Editable-field formatting: enough precision to round-trip what the user typed
 *  (unlike `fmtNum`, which rounds hard for read-only readouts), no trailing zeros. */
function fmtField(v: number): string {
  return String(Number(v.toFixed(4)));
}

/** A label/value row used by the info popup. */
export function keyValue(label: string, value: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "viewer-kv";
  const k = document.createElement("span");
  k.className = "k";
  k.textContent = label;
  const v = document.createElement("span");
  v.className = "v";
  v.textContent = value;
  el.append(k, v);
  return el;
}
