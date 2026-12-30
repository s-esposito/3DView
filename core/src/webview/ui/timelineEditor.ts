// The timeline's bar unfolded: a row per track, grouped by the items they animate, with keys to drag, and at the
// side what is selected: a key, a track, or the timeline itself. A thin view over timeline/edit.ts (each edit
// gives another timeline) and the Viewer, which shows it and can undo it.
import { TIMELINE_EASES, TIMELINE_PATTERNS, type PhysicsEvent, type SceneTimeline, type TimelineEase, type TimelineKey, type TimelinePattern, type TimelineProperty, type TimelineTrack } from "../../shared/messages";
import { hexColor } from "../config";
import {
  addKey, animate, blockKeys, blockOf, camerasOf, changeKey, changeTrack, copyKeys, deleteKeys, keyAt, keyValue, moveKey, moveKeys, pasteKeys, removeTrack, retime,
  sameKey, sameTrack, setDuration, sorted, TICK, timeOf, trackOf, valueAt,
  type Block, type KeyRef, type KeyValue,
} from "../timeline/edit";
import { compileTrack, DEFAULT_PATTERN } from "../timeline/player";
import { entryOf } from "../timeline/properties";
import { curveOf, patterned, valueOfKeys } from "../timeline/sources";
import type { SceneItem, Viewer, ViewerState } from "../viewer";
import { actionRow, button, checkbox, choiceRow, colorRow, hexToNum, hint, ICON_KEY, ICON_PAUSE, ICON_PLAY, iconButton, isTouchOnly, isTyping, menuButton, numberRow, selectBox, vectorRow } from "./components";
import { showTimelineHelp } from "./overlays";

/** What a new timeline is, in seconds. */
const NEW_DURATION = 10;
/** What dragged keys keep to, in seconds; finer with Shift. */
const SNAP = 0.1;
/** How near a dragged key is put on what else there is (other keys, the playhead, the ends), in pixels. */
const REACH = 6;
/** What an own curve's handles span, up and down: it may go beyond the two keys. */
const CURVE = { low: -0.5, high: 1.5 };
/** The groups of the scene's own properties. */
const CAMERA = "camera:", SCENE = "scene:";
const ofScene = (group: string) => group === CAMERA || group === SCENE;

const PROPERTIES: Record<TimelineProperty, { label: string; step: number; unit?: string; min?: number; max?: number }> = {
  position: { label: "Position", step: 0.1 },
  rotation: { label: "Rotation", step: 1, unit: "°" },
  scale: { label: "Scale", step: 0.1 },
  orbit: { label: "Orbit", step: 5, unit: "°" },
  intensity: { label: "Intensity", step: 0.1, min: 0 },
  color: { label: "Color", step: 1 },
  reveal: { label: "Lit", step: 0.05, min: 0, max: 1 },
  shift: { label: "Shift", step: 1 },
  progress: { label: "Animation", step: 0.05, min: 0, max: 1 },
  physics: { label: "Physics", step: 1 },
  visible: { label: "Visible", step: 1 },
  lookAt: { label: "Look at", step: 0.1 },
  focus: { label: "Focus distance", step: 0.1, min: 0 },
  fov: { label: "Field of view", step: 1, unit: "°", min: 1, max: 150 },
  blur: { label: "Blur", step: 0.005, min: 0, max: 0.2 },
  ambient: { label: "Ambient light", step: 0.05, min: 0 },
  camera: { label: "Shots", step: 1 },
  cameraPosition: { label: "Camera position", step: 0.1 },
  cameraTarget: { label: "Camera target", step: 0.1 },
  cameraOrbit: { label: "Camera orbit", step: 5, unit: "°" },
};

/** What a physics key does, for people. */
export const EVENTS: Array<{ value: PhysicsEvent; label: string; title: string }> = [
  { value: "release", label: "Release", title: "Held in place, or moved by its keys, until now; then it falls, at the speed it has" },
  { value: "explode", label: "Explode", title: "A blast in its middle" },
  { value: "crumble", label: "Crumble", title: "Its glue is gone (a breakable item's)" },
];
const eventOf = (value: unknown) => EVENTS.find((e) => e.value === value)!;

/** Whether its value never eases, but jumps at each key. */
const holds = (property: TimelineProperty) => ["switch", "camera", "event"].includes(entryOf(property).type);

type NamedEase = (typeof TIMELINE_EASES)[number];
const EASES: Record<NamedEase, { title: string; path: string }> = {
  linear: { title: "Even: at one speed", path: "M3 17L21 3" },
  smooth: { title: "Smooth: gently away and gently in", path: "M3 17C12 17 12 3 21 3" },
  in: { title: "Ease in: gently away", path: "M3 17C12 17 18 11 21 3" },
  out: { title: "Ease out: gently in", path: "M3 17C6 9 12 3 21 3" },
  hold: { title: "Hold: stay, then jump at the next key", path: "M3 17H21V3" },
  through: { title: "Smooth path: one curve through the keys, without a stop", path: "M3 15C6 3 10 3 12 10S18 17 21 5" },
};

const PATTERNS: Record<TimelinePattern["kind"], { label: string; title: string }> = {
  pulse: { label: "Pulse", title: "Swell and fade, gently" },
  blink: { label: "Blink", title: "On and off" },
  flicker: { label: "Flicker", title: "Unsteady, as a candle" },
};

const SVG = "http://www.w3.org/2000/svg";
const ICON = `viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"`;
const DIAMOND = "M7 5l7 7-7 7-7-7z";
const curved = (path: string) =>
  `<svg viewBox="0 0 24 20" width="22" height="18" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="${path}"/></svg>`;
const ICONS = {
  before: `<svg ${ICON}><path d="M5 12l6-5v10z"/><path transform="translate(11)" d="${DIAMOND}"/></svg>`,
  after: `<svg ${ICON}><path d="${DIAMOND}"/><path d="M20 12l-5-5v10z"/></svg>`,
  view: `<svg ${ICON}><path d="M4 7h10v10H4zM15 11l5-3.5v9L15 13z"/></svg>`,
  unfold: `<svg ${ICON}><path d="M6 15l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2"/></svg>`,
  settings: `<svg ${ICON}><path d="M4 8h10M18 8h2M4 16h2M10 16h10" stroke="currentColor" stroke-width="2"/><circle cx="16" cy="8" r="2.2"/><circle cx="8" cy="16" r="2.2"/></svg>`,
  curve: curved("M3 17C16 17 8 3 21 3M3 17h7M21 3h-7"),
  fold: `<svg ${ICON}><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2"/></svg>`,
};

const div = (className: string, ...children: (Node | string)[]) => {
  const el = document.createElement("div");
  el.className = className;
  el.append(...children);
  return el;
};
const pictured = (icon: string, title: string, press: () => void) => {
  const el = iconButton("", title, press);
  el.innerHTML = icon;
  el.setAttribute("aria-label", title);
  return el;
};
const isSlider = (target: EventTarget | null) => target instanceof HTMLInputElement && target.type === "range";
const seconds = (t: number) => `${Number(t.toFixed(2))} s`;

/** The help: the rows' signs and the icons, each as it is there. */
function help(): void {
  const sample = (...children: Node[]) => div("viewer-tl-sample", ...children);
  const key = (...kinds: string[]) => sample(...kinds.map((kind) => div(`viewer-tl-key ${kind}`)));
  const icon = (html: string) => {
    const el = sample();
    el.innerHTML = html;
    return el;
  };
  const lane = (inner: string) => icon(`<div class="viewer-tl-in" style="inset:0">${inner}</div>`);
  const plot = (...lines: string[]) => lane(`<svg viewBox="0 0 56 24">${lines.join("")}</svg>`);
  const span = (kind: string) => lane(`<div class="viewer-tl-spans"><div class="${kind}" style="left:0;right:0"></div></div>`);
  const here = (on: string) => icon(`<span class="viewer-tl-here ${on}">${ICON_KEY}</span>`);
  const swell = "2,18 8,16 14,11 20,6 26,4 32,6 38,11 44,16 54,18";
  const ease = (name: NamedEase): [HTMLElement, string] => [icon(curved(EASES[name].path)), EASES[name].title];
  const strip = sample(div("viewer-tl-strip"));
  (strip.firstElementChild as HTMLElement).style.background = "linear-gradient(90deg,#ff4a4a,#ffb02e,#4a8cff)";
  const block = div("viewer-tl-block", div("viewer-tl-seam"));
  (block.firstElementChild as HTMLElement).style.left = "50%";
  showTimelineHelp([
    ["Keys", [
      [key(""), "A key: the value at that moment, which eases on to the next key"],
      [key("hold"), "Stays as it is, then jumps at the next key"],
      [key("through"), "On a smooth path, which passes it without a stop"],
      [key("from", "to hold"), "Two keys at one moment: a jump from one value to another"],
      [key("selected"), "Selected: its value and ease are at the side"],
      [sample(div("viewer-tl-dot")), "On an item's own row: all its keys at that moment, to select and drag together"],
      [here(""), "Beside a track: adds a key at the playhead"],
      [here("on"), "There is a key at the playhead: press to delete it"],
    ]],
    ["Tracks", [
      [plot(`<polyline points="${swell}"/>`), "A number, up and down"],
      [plot(`<polyline class="keys" points="2,8 54,8"/>`, `<polyline class="pattern" points="${swell}"/>`), "Orange: a pattern (pulse, blink, flicker) over what the keys say, dashed"],
      [span("moves"), "On the move from key to key"],
      [span("holds"), "Staying where it is until the next key"],
      [span("on"), "Shown for this long"],
      [lane('<div class="viewer-tl-spans"><div class="event" style="left:0;right:0">Release</div></div>'), "What happens to an item in the physics, from that key on"],
      [lane(`<div class="viewer-tl-spans"><div class="shot" style="left:0;right:50%">A</div><div class="shot" style="left:50%;right:0">B</div></div>`),
        "Shots: the camera that the view goes with. Drag the key between two to move the cut; click a shot to choose its camera"],
      [strip, "The color at each moment"],
      [sample(block), "The item's own animation: drag it, or an end to make it slower or faster. A line across: it starts again"],
    ]],
    ["To the next key", [...TIMELINE_EASES.map(ease), [icon(ICONS.curve), "Your own curve"]]],
    ["Buttons", [
      [icon(ICONS.before), "To the key before"], [icon(ICONS.after), "To the next key"],
      [icon(ICONS.view), "Back to the timeline's camera, after you turned the view"],
      ...(window.innerWidth <= 600 ? [[icon(ICONS.settings), "The timeline's length and loop"] as [HTMLElement, string]] : []),
      [icon(ICONS.unfold), "Unfold the tracks"], [icon(ICONS.fold), "Fold them away"],
    ]],
  ]);
}

export class TimelineEditor {
  open = false;
  private timeline: SceneTimeline = { duration: NEW_DURATION, tracks: [] };
  private time = 0;
  /** A track, and the key of it, if one is. */
  private selected: { track: number; key?: number } | null = null;
  /** The other keys selected with it. */
  private more: KeyRef[] = [];
  /** Copied keys (copyKeys). */
  private copied: TimelineTrack[] = [];
  /** On a phone the side is a sheet under the rows, there for what is selected: or, when this is on, for the timeline. */
  private settings = false;
  private stretch = false;
  /** The timeline before the drag under way. */
  private dragged: SceneTimeline | null = null;
  /** The groups folded away, by the items they are of. */
  private readonly folded = new Set<string>();
  private labels = new Map<string, string>();
  private items: SceneItem[] = [];
  private fps = 1;
  private item: string | null = null;
  private scrollTop = 0;
  /** Give the selected key the keyboard again once it is drawn. */
  private refocus = false;
  // What is on the page, filled in again by the draw methods.
  private rows = div("");
  private side = div("");
  private guide = div("");
  private clock = div("");
  private play = document.createElement("button");
  private playing = false;
  private root = div("");

  /** `render`: rebuild the panel, and with it this. */
  constructor(private readonly viewer: Viewer, private readonly render: () => void) {}

  /** The bar's button on the rail was pressed. Without a timeline it begins one; an empty one goes as it is hidden. */
  toggled(timeline: SceneTimeline | null, shown: boolean): void {
    if (!timeline) {
      this.open = true;
      this.choose([]);
      this.viewer.editTimeline({ duration: NEW_DURATION, tracks: [] }, "New timeline");
    } else if (shown && timeline.tracks.length === 0) this.viewer.editTimeline(null, "Remove the timeline");
  }

  get shown(): boolean {
    return this.root.isConnected;
  }

  /** The ruler has as many labels as there is room for. */
  resized(): void {
    if (this.shown) this.rows.firstElementChild?.replaceWith(this.buildRuler());
  }

  foldButton(): HTMLButtonElement {
    return pictured(this.open ? ICONS.fold : ICONS.unfold, this.open ? "Fold the timeline's tracks away" : "Edit the timeline: its tracks and keys", () => {
      this.open = !this.open;
      this.render();
    });
  }

  /** The way back to the timeline's camera, while the view has been turned away from it. */
  viewButton(s: ViewerState): HTMLElement[] {
    if (s.timeline?.view !== "free" || s.look) return []; // a camera item's frame has its own
    const back = button("Back to camera", "See with the timeline's camera again (Play does too)", () => this.viewer.backToCamera());
    back.classList.add("viewer-tl-back");
    back.insertAdjacentHTML("afterbegin", ICONS.view);
    return [back];
  }

  private keyView(): void {
    this.viewer.keyView();
    const camera = this.viewer.liveCamera;
    const track = this.viewer.tracksCamera || camera === undefined ? trackOf(this.timeline, "cameraPosition", null) : trackOf(this.timeline, "position", camera);
    const key = track < 0 ? -1 : keyAt(this.timeline.tracks[track], this.time);
    if (key >= 0) this.select({ track, key });
  }

  build(s: ViewerState): HTMLElement {
    const { spec, time, playing } = s.timeline!;
    this.take(spec);
    this.time = time;
    const picked = s.selected !== null && s.selected !== this.item; // in the view or the list: its tracks come into sight
    this.item = s.selected;
    this.items = s.items;
    this.labels = new Map(s.items.map((i) => [i.id, i.label]));
    this.fps = s.playbackFps;

    this.playing = playing;
    this.play = pictured("", "", () => this.viewer.playTimeline(!this.playing));
    this.paintPlay();
    this.clock = div("viewer-tl-clock");
    this.rows = div("viewer-tl-rows");
    this.side = div("viewer-tl-side");
    const scroller = div("viewer-tl-scroll", this.rows);
    scroller.addEventListener("scroll", () => (this.scrollTop = scroller.scrollTop), { passive: true });
    const spacer = div("viewer-tl-spacer");
    const settings = pictured(ICONS.settings, "The timeline's length and loop", () => {
      this.settings = !this.settings;
      this.select(null);
    });
    settings.classList.add("viewer-tl-settings");
    const top = div("viewer-tl-top",
      this.play,
      this.clock,
      pictured(ICONS.before, "To the key before", () => this.toKey(-1)),
      pictured(ICONS.after, "To the next key", () => this.toKey(1)),
      this.buildAnimateMenu(),
      button("Key this view", "A key at the playhead for the camera: what the view shows now", () => this.keyView(), true),
      ...this.buildCutMenu(),
      spacer, ...this.viewButton(s), settings,
      iconButton("?", "What the signs on the timeline mean", help), this.foldButton());
    this.root = div("viewer-editor", top, div("viewer-tl-main", scroller, this.side));
    this.root.setAttribute("role", "region");
    this.root.setAttribute("aria-label", "Timeline editor");
    this.root.tabIndex = -1; // the keyboard's, wherever in it was pressed
    this.root.addEventListener("keydown", (e) => {
      if (!this.onKey(e)) return;
      e.preventDefault();
      e.stopPropagation(); // not the viewer's shortcuts too
    });
    this.rows.addEventListener("pointerdown", (e) => this.band(e));
    requestAnimationFrame(() => { // once it has its height
      scroller.scrollTop = this.scrollTop;
      const first = picked ? this.timeline.tracks.findIndex((t) => t.items?.includes(this.item!)) : -1;
      this.rows.querySelector(`.viewer-tl-row[data-track="${first}"]`)?.scrollIntoView({ block: "center" });
    });
    this.drawRows();
    this.drawSide();
    return this.root;
  }

  /** The playhead is elsewhere (it plays, or was sent there). */
  move(time: number, playing = this.playing): void {
    this.time = time;
    if (playing !== this.playing) {
      this.playing = playing;
      this.paintPlay();
    }
    this.root.style.setProperty("--at", String(time / this.timeline.duration));
    this.clock.replaceChildren(`${time.toFixed(2)} `, Object.assign(document.createElement("span"), { textContent: `/ ${seconds(this.timeline.duration)}` }));
    this.rows.querySelectorAll<HTMLElement>(".viewer-tl-here").forEach((b) => this.paintHere(b));
  }

  private paintPlay(): void {
    this.play.innerHTML = this.playing ? ICON_PAUSE : ICON_PLAY;
    this.play.title = this.playing ? "Pause" : "Play";
    this.play.setAttribute("aria-label", this.play.title);
  }

  /** Its keys were written elsewhere (the Inspector's fields), without the panel being built anew. */
  refresh(): void {
    if (!this.root.isConnected) return;
    this.take(this.viewer.sceneTimeline!);
    this.drawRows();
    this.drawSide();
  }

  /** Take over the Viewer's timeline, which undo or a page may have changed: what was selected stays so, where
   *  it is now. */
  private take(spec: SceneTimeline): void {
    const was = this.timeline;
    this.timeline = sorted(spec);
    const { tracks } = this.timeline;
    const now = (of: { track: number; key?: number } | null) => {
      const track = of && was.tracks[of.track], key = track?.keys?.[of!.key!];
      if (!track) return null;
      const find = (is: (t: TimelineTrack) => boolean) => (tracks[of!.track] && is(tracks[of!.track]) ? of!.track : tracks.findIndex(is));
      const its = key ? find((t) => !!t.keys?.includes(key)) : -1; // of two tracks alike, the one it is on
      const at = its >= 0 ? its : find((t) => sameTrack(t, track));
      if (at < 0) return null;
      const keys = tracks[at].keys ?? [];
      // The same key, or the same place among as many at the same times: a key only at its time is another.
      const alike = keys.length === track.keys?.length && keys.every((k, i) => k.t === track.keys![i].t);
      const there = !key ? -1 : alike ? of!.key! : keys.indexOf(key);
      return { track: at, ...(there >= 0 && { key: there }) };
    };
    const first = now(this.selected);
    // Keys that make a block by now are not shown.
    const keys = [first, ...this.more.map(now)].filter((r): r is KeyRef => r?.key !== undefined && !blockOf(tracks[r.track]));
    if (keys.length > 0) this.choose(keys); // the first may be gone, and others not
    else {
      this.selected = first;
      this.more = [];
    }
  }

  /** The panel is built anew while a key is dragged: the key goes back, unless the timeline is another by now. */
  dropDrag(): void {
    const before = this.dragged;
    this.dragged = null;
    if (before && this.viewer.sceneTimeline === this.timeline) this.viewer.previewTimeline(before);
  }

  // --- Edits ---------------------------------------------------------------------------------

  /** Take an edit. `key`: one of many in a row (typing in a field), which leaves the side as it is. */
  private edit(timeline: SceneTimeline, label: string, more: { key?: string; before?: SceneTimeline } = {}): void {
    this.timeline = timeline;
    this.viewer.editTimeline(timeline, label, more);
    if (more.key) this.drawRows();
  }

  /** The selected key; none of a block's, which are not shown. */
  private get ref(): KeyRef | null {
    const { selected } = this;
    return selected?.key === undefined || blockOf(this.timeline.tracks[selected.track]) ? null : (selected as KeyRef);
  }

  /** Every selected key, the one the side is of first. */
  private get refs(): KeyRef[] {
    return this.ref ? [this.ref, ...this.more] : [];
  }

  private isSelected(track: number, key?: number): boolean {
    if (key === undefined) return this.selected?.track === track || this.more.some((r) => r.track === track);
    return [this.selected, ...this.more].some((r) => r?.track === track && r.key === key);
  }

  /** Select a key or a track, and other keys with it, in place: what is being dragged stays on the page. */
  private select(to: { track: number; key?: number } | null, more: KeyRef[] = []): void {
    this.selected = to;
    this.more = more;
    this.rows.querySelectorAll<HTMLElement>("[data-track]").forEach((el) => {
      const { track, key } = el.dataset;
      el.classList.toggle("selected", this.isSelected(Number(track), key === undefined ? undefined : Number(key)));
    });
    this.drawSide();
  }

  private selectKeys(refs: readonly KeyRef[]): void {
    this.select(refs[0] ?? null, refs.slice(1));
  }

  /** The same, before the rows are drawn anew. */
  private choose(refs: readonly KeyRef[]): void {
    this.selected = refs[0] ?? null;
    this.more = refs.slice(1);
  }

  /** The diamond of a track's row: a key at the playhead, or none any more. */
  private toggleHere(track: number): void {
    this.time = this.viewer.pauseForKey();
    const key = keyAt(this.timeline.tracks[track], this.time);
    if (key >= 0) this.remove([{ track, key }]);
    else this.add(track, this.time);
  }

  private add(track: number, t: number): void {
    const { property, items, keys } = this.timeline.tracks[track];
    // On a pattern alone, the first key is what the item has.
    const value = keys?.length ? undefined : (items ?? [null]).map((id) => this.valueSet(property, id)).find((v) => v !== undefined);
    if (!keys?.length && value === undefined) return; // none of its items is there
    const { timeline, ref } = addKey(this.timeline, track, t, value);
    if (timeline === this.timeline) return this.select(ref); // there is one
    this.choose([ref]);
    this.refocus = true;
    this.edit(timeline, "Add a key");
  }

  private remove(refs: KeyRef[]): void {
    const timeline = deleteKeys(this.timeline, refs);
    this.selected = timeline.tracks.length < this.timeline.tracks.length ? null : { track: refs[0].track };
    this.more = [];
    this.edit(timeline, refs.length > 1 ? "Delete keys" : "Delete a key");
  }

  private copy(refs: KeyRef[]): void {
    this.copied = copyKeys(this.timeline, refs);
  }

  /** What was copied, from the playhead on. */
  private paste(): void {
    this.time = this.viewer.pauseForKey();
    const { timeline, refs } = pasteKeys(this.timeline, this.copied, this.time);
    if (refs.length === 0) return;
    this.choose(refs);
    this.refocus = true;
    this.edit(timeline, refs.length > 1 ? "Paste keys" : "Paste a key");
  }

  /** The K key: a key at the playhead on the selected track; without one, on each of the selected item's (or the
   *  camera's) that has keys. */
  keyHere(): void {
    const { tracks } = this.timeline;
    const its = this.selected ? [this.selected.track] : tracks.flatMap((t, i) =>
      (this.item === null && this.viewer.tracksCamera ? this.groupOf(i).id === CAMERA : t.items?.includes(this.item ?? this.viewer.liveCamera!)) && t.keys?.length ? [i] : []);
    const open = its.filter((i) => !blockOf(tracks[i]));
    if (open.length === 0) return;
    this.time = this.viewer.pauseForKey();
    if (open.length === 1) return this.add(open[0], this.time);
    let timeline = this.timeline;
    const refs = open.map((track) => {
      const added = addKey(timeline, track, this.time);
      timeline = added.timeline;
      return added.ref;
    });
    this.choose(refs);
    if (timeline !== this.timeline) this.edit(timeline, "Add keys");
    else this.selectKeys(refs);
  }

  private valueSet(property: TimelineProperty, id: string | null): KeyValue | undefined {
    return this.viewer.animatable(id).find((p) => p.property === property)?.value;
  }

  /** To the key before or after the playhead: the selected track's, or any. */
  toKey(way: 1 | -1): void {
    const { tracks } = this.timeline;
    const times = (this.selected ? [tracks[this.selected.track]] : tracks).flatMap((t) => t.keys?.map((k) => k.t) ?? [])
      .filter((t) => t <= this.timeline.duration && (t - this.time) * way > TICK / 2);
    if (times.length > 0) this.viewer.seekTimeline(way > 0 ? Math.min(...times) : Math.max(...times));
  }

  /** A key pressed in the editor, or where nothing else takes it: whether it was one of its own. */
  onKey(e: KeyboardEvent): boolean {
    if (!this.shown || isTyping(e.target) || e.altKey || this.viewer.isRenderingVideo || document.getElementById("viewer-modal")) return false;
    if (this.dragged) return true; // not in the middle of one
    const { refs } = this, key = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (key === "a") this.selectKeys(this.shownKeys());
      else if (key === "v" && this.copied.length > 0) this.paste();
      else if ((key === "c" || key === "x") && refs.length > 0) {
        this.copy(refs);
        if (key === "x") this.remove(refs);
      } else return false;
    } else if (refs.length === 0) return false;
    else if (key === "delete" || key === "backspace") this.remove(refs);
    else if (key === "escape") this.select(null);
    else if (isSlider(e.target)) return false;
    else if (key === "arrowleft" || key === "arrowright") {
      const moved = moveKeys(this.timeline, refs, (key === "arrowleft" ? -1 : 1) * (e.shiftKey ? TICK : SNAP));
      if (timeOf(moved.timeline, moved.refs[0]) === timeOf(this.timeline, refs[0])) return true; // at an end
      this.choose(moved.refs);
      this.refocus = true;
      this.edit(moved.timeline, refs.length > 1 ? "Move keys" : "Move a key", { key: "timeline:nudge" });
      this.drawSide();
    } else return false;
    return true;
  }

  private isShown({ t }: TimelineKey): boolean {
    return t >= 0 && t <= this.timeline.duration;
  }

  /** The keys there are to see: no block's, none before the start or after the end. */
  private shownKeys(): KeyRef[] {
    return this.timeline.tracks.flatMap((t, track) =>
      blockOf(t) ? [] : (t.keys ?? []).flatMap((k, key) => (this.isShown(k) ? [{ track, key }] : [])));
  }

  // --- The rows --------------------------------------------------------------------------------

  private groupOf(track: number): { id: string; label: string } {
    const { property, items } = this.timeline.tracks[track];
    if (entryOf(property).of === "scene") return property === "ambient" ? { id: SCENE, label: "Scene" } : { id: CAMERA, label: "Camera" };
    const names = items!.map((id) => this.named(id));
    return { id: items!.join("\n"), label: names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(", ") };
  }

  private drawRows(): void {
    const { tracks, duration } = this.timeline;
    const groups = new Map<string, { label: string; tracks: number[] }>();
    tracks.forEach((_, i) => {
      const { id, label } = this.groupOf(i);
      groups.set(id, { label, tracks: [...(groups.get(id)?.tracks ?? []), i] });
    });
    // The camera's and the scene's first, the items' as they came.
    const cameras = camerasOf(this.timeline);
    const first = (id: string) => (id === CAMERA ? 2 : Number(id === SCENE || cameras.includes(id)));
    const order = [...groups].sort(([a], [b]) => first(b) - first(a)), shown = this.shownKeys();
    this.rows.replaceChildren(this.buildRuler());
    for (const [id, group] of order) {
      if (group.tracks.length === 1) {
        this.rows.append(this.buildTrack(group.tracks[0], { id, label: group.label }));
        continue;
      }
      const folded = this.folded.has(id);
      const name = button(`${folded ? "▸" : "▾"} ${group.label}`, folded ? "Show its tracks" : "Fold its tracks away", () => {
        if (!this.folded.delete(id)) this.folded.add(id);
        this.drawRows();
      });
      name.className = "viewer-tl-label";
      const lane = div("viewer-tl-in");
      const times = new Map<number, KeyRef[]>();
      for (const ref of shown) {
        if (!group.tracks.includes(ref.track)) continue;
        const t = timeOf(this.timeline, ref);
        times.set(t, [...(times.get(t) ?? []), ref]);
      }
      for (const [t, refs] of times) {
        const dot = document.createElement("button");
        dot.className = "viewer-tl-dot";
        dot.style.left = `${(100 * t) / duration}%`;
        dot.title = `Its ${refs.length === 1 ? "key" : `${refs.length} keys`} at ${seconds(t)}: select and drag them together`;
        dot.setAttribute("aria-label", dot.title);
        dot.addEventListener("pointerdown", (e) => this.drag(e, dot, refs, lane));
        lane.append(dot);
      }
      this.rows.append(div("viewer-tl-row group", div("viewer-tl-name", name), div("viewer-tl-lane", lane)));
      if (!folded) this.rows.append(...group.tracks.map((i) => this.buildTrack(i)));
    }
    if (tracks.length === 0) this.rows.append(div("viewer-tl-empty", hint("Nothing is animated yet. Press + Animate for the camera or the light, or select an item in the scene first.")));
    this.guide = div("viewer-tl-playhead guide");
    this.guide.hidden = true;
    this.rows.append(div("viewer-tl-playhead"), this.guide);
    this.move(this.time);
    if (this.refocus) {
      this.refocus = false;
      requestAnimationFrame(() => { // and into sight; of a folded group's, nothing is
        const key = this.ref && this.keyElement(this.ref);
        if (key) key.focus();
        else this.root.focus({ preventScroll: true });
      });
    }
  }

  private buildRuler(): HTMLElement {
    const { duration } = this.timeline;
    const wide = window.innerWidth, long = wide - (wide > 760 ? 500 : wide > 600 ? 360 : 180); // beside the names and the side
    const room = Math.min(12, Math.max(3, Math.floor(long / 60))); // labels beside each other
    const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 30, 60, 300, 600].find((s) => duration / s <= room) ?? duration;
    const ticks = div("viewer-tl-in");
    for (let i = 0; i * step <= duration + 1e-9; i++) {
      const tick = document.createElement("span");
      tick.textContent = seconds(i * step);
      tick.style.left = `${(100 * i * step) / duration}%`;
      tick.classList.toggle("end", (i + 0.5) * step > duration); // no room after it
      ticks.append(tick);
    }
    const lane = div("viewer-tl-lane", ticks);
    lane.title = "Drag to another moment (it stops at keys; Shift: anywhere)";
    const stops = this.shownKeys().map((r) => timeOf(this.timeline, r));
    const seek = (e: PointerEvent) => {
      const t = this.timeOf(e, ticks);
      this.viewer.seekTimeline(Math.max(0, Math.min(duration, this.stopAt(t, e, ticks, stops) ?? t)));
    };
    lane.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      lane.setPointerCapture(e.pointerId);
      seek(e);
    });
    lane.addEventListener("pointermove", (e) => lane.hasPointerCapture(e.pointerId) && seek(e));
    return div("viewer-tl-row ruler", div("viewer-tl-name"), lane);
  }

  /** The time under the pointer, along a lane. */
  private timeOf(e: MouseEvent, lane: HTMLElement): number {
    const { left, width } = lane.getBoundingClientRect();
    return ((e.clientX - left) / width) * this.timeline.duration;
  }

  /** `group`: when this row stands for all of it, and has its name. */
  private buildTrack(track: number, group?: { id: string; label: string }): HTMLElement {
    const { property, items = [], pattern, keys = [] } = this.timeline.tracks[track];
    const selected = this.isSelected(track);
    const { label } = PROPERTIES[property];
    const name = document.createElement("button");
    name.className = "viewer-tl-label";
    if (group && !ofScene(group.id)) name.append(group.label, Object.assign(document.createElement("small"), { textContent: label }));
    else name.append(group ? label : label.replace(/^Camera (\w)/, (_, c: string) => c.toUpperCase()));
    name.title = `Select this track${items.length ? " and its item" : ""}`;
    name.addEventListener("click", () => {
      this.select({ track });
      if (items.length && items[0] !== this.item && this.labels.has(items[0])) this.viewer.selectItem(items[0]);
    });
    const here = pictured(ICON_KEY, "", () => this.toggleHere(track));
    here.classList.add("viewer-tl-here");
    here.dataset.of = String(track);
    const cell = div("viewer-tl-name", name);
    if (pattern) cell.append(Object.assign(document.createElement("em"), { textContent: pattern.kind, title: `A ${pattern.kind} over the value` }));
    cell.append(here);

    const lane = div("viewer-tl-in");
    const block = blockOf(this.timeline.tracks[track]);
    if (block) lane.append(this.buildBlock(track, block, lane));
    else {
      lane.append(this.drawValue(track, this.timeline));
      keys.forEach((key, i) => {
        if (this.isShown(key)) lane.append(this.buildKey({ track, key: i }, lane));
      });
    }
    const outer = div("viewer-tl-lane", lane);
    if (!block) outer.title = "Double-click to add a key";
    outer.addEventListener("click", (e) => {
      const on = e.target as Element, shot = on.closest<HTMLElement>(".shot")?.dataset.key;
      if (on.closest(".viewer-tl-key")) return;
      this.select({ track, ...(shot !== undefined && { key: Number(shot) }) });
      const camera = shot !== undefined && (keys[Number(shot)].value as string);
      if (camera && camera !== this.item && this.labels.has(camera)) this.viewer.selectItem(camera);
    });
    outer.addEventListener("dblclick", (e) => {
      if (!block && !(e.target as Element).closest(".viewer-tl-key")) this.add(track, this.snap(this.timeOf(e, lane), e, lane, [this.time]));
    });
    const row = div(`viewer-tl-row${group ? "" : " sub"}${selected ? " selected" : ""}`, cell, outer);
    row.dataset.track = String(track);
    return row;
  }

  /** `t` on what it is near of `stops`, else on a step; with Shift, on any tick. */
  private snap(t: number, e: MouseEvent, lane: HTMLElement, stops: readonly number[]): number {
    const at = this.stopAt(t, e, lane, stops), to = e.shiftKey ? TICK : SNAP;
    this.guide.hidden = at === undefined;
    if (at !== undefined) this.guide.style.setProperty("--at", String(at / this.timeline.duration));
    return at ?? Math.round(t / to) * to;
  }

  private stopAt(t: number, e: MouseEvent, lane: HTMLElement, stops: readonly number[]): number | undefined {
    if (e.shiftKey) return undefined;
    const reach = (REACH * this.timeline.duration) / lane.getBoundingClientRect().width;
    const off = (s: number) => Math.abs(s - t);
    return stops.filter((s) => off(s) <= reach).sort((a, b) => off(a) - off(b))[0];
  }

  /** What a dragged key or block is put on: the ends, the playhead and the keys that stay. */
  private stops(but: readonly KeyRef[]): number[] {
    const { tracks, duration } = this.timeline;
    const kept = tracks.flatMap(({ keys = [] }, track) => keys.filter((_, key) => !but.some((r) => sameKey(r, { track, key }))));
    return [0, duration, this.time, ...kept.map((k) => k.t).filter((t) => t < duration)];
  }

  private keyElement({ track, key }: KeyRef): HTMLElement | null {
    return this.rows.querySelector(`.viewer-tl-key[data-track="${track}"][data-key="${key}"]`);
  }

  private paintHere(b: HTMLElement): void {
    const track = this.timeline.tracks[Number(b.dataset.of)];
    if (!track) return; // removed by an edit that the rows are yet to follow
    const there = keyAt(track, this.time) >= 0;
    if (b.title && b.classList.contains("on") === there) return;
    b.classList.toggle("on", there);
    b.title = there ? "Delete the key at the playhead" : "Add a key at the playhead";
    b.setAttribute("aria-label", b.title);
  }

  private buildKey(ref: KeyRef, lane: HTMLElement): HTMLElement {
    const { keys, property } = this.timeline.tracks[ref.track], key = keys![ref.key];
    const el = document.createElement("button");
    const jump = keys![ref.key + 1]?.t === key.t ? " from" : keys![ref.key - 1]?.t === key.t ? " to" : "";
    const ease = holds(property) ? "hold" : key.ease;
    el.className = `viewer-tl-key${jump}${ease === "hold" || ease === "through" ? ` ${ease}` : ""}`;
    el.classList.toggle("selected", this.isSelected(ref.track, ref.key));
    el.dataset.track = String(ref.track);
    el.dataset.key = String(ref.key);
    el.style.left = `${(100 * key.t) / this.timeline.duration}%`;
    el.title = `${PROPERTIES[property].label} at ${seconds(key.t)}: ${this.told(property, key.value)}. Drag it, or use the arrow keys (Shift: finer); Shift-click selects several; Delete removes`;
    el.setAttribute("aria-label", `${PROPERTIES[property].label} key at ${seconds(key.t)}`);
    el.addEventListener("pointerdown", (e) => this.drag(e, el, [ref], lane));
    el.addEventListener("focus", () => {
      if (el.matches(":focus-visible") && !this.isSelected(ref.track, ref.key)) this.select(ref); // by the Tab key
    });
    return el;
  }

  private named(id: string): string {
    return this.labels.get(id) ?? `${id} (not here)`;
  }

  private told(property: TimelineProperty, value: KeyValue): string {
    if (Array.isArray(value)) return value.join(", ");
    if (property === "camera") return this.named(value as string);
    if (property === "physics") return eventOf(value).label;
    return typeof value === "boolean" ? (value ? "shown" : "hidden") : `${value}${PROPERTIES[property].unit ?? ""}`;
  }

  /** Drag keys that are at one time, `el` standing for them, and with them all others selected; pressed with Shift or
   *  Ctrl they join the selection, or leave it. */
  private drag(e: PointerEvent, el: HTMLElement, own: KeyRef[], lane: HTMLElement): void {
    if (e.button !== 0) return;
    const held = own.every((r) => this.isSelected(r.track, r.key)), adds = e.shiftKey || e.ctrlKey || e.metaKey;
    if (adds) {
      const others = this.refs.filter((r) => !own.some((o) => sameKey(o, r)));
      this.selectKeys(held ? others : [...others, ...own]);
      if (held) return;
    } else if (!held) this.selectKeys(own);
    const before = this.timeline, { refs } = this, t = timeOf(before, own[0]);
    const stops = this.stops(refs), offset = t - this.timeOf(e, lane), lanes = new Map<number, HTMLElement>();
    const shown = refs.flatMap((r, i) => {
      const key = this.keyElement(r);
      if (key) lanes.set(r.track, key.parentElement!);
      return key ? [{ key, i }] : [];
    });
    const at = (x: number) => `${(100 * x) / before.duration}%`;
    this.follow(e, el, refs.length > 1 ? "Move keys" : "Move a key", (m) => {
      const moved = moveKeys(before, refs, this.snap(this.timeOf(m, lane) + offset, m, lane, stops) - t);
      for (const { key, i } of shown) key.style.left = at(timeOf(moved.timeline, moved.refs[i]));
      for (const [track, its] of lanes) its.firstElementChild!.replaceWith(this.drawValue(track, moved.timeline));
      const led = refs.findIndex((r) => sameKey(r, own[0]));
      el.style.left = at(timeOf(moved.timeline, moved.refs[led]));
      this.choose(moved.refs);
      return moved.timeline;
    }, () => !adds && this.selectKeys(own)); // a click on one of several is of that one
  }

  /** Follow a drag of `el`: what `to` makes of it is shown as it goes, and taken when it is let go. `still`: it was a
   *  click. */
  private follow(e: PointerEvent, el: HTMLElement, label: string, to: (e: PointerEvent) => SceneTimeline, still?: () => void, side = true): void {
    const before = this.timeline, { selected, more } = this;
    let moved = false;
    el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      if (moved ? !this.dragged : Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 4) return; // the panel was built anew; a click
      moved = true;
      this.dragged = before;
      const timeline = to(m);
      this.viewer.previewTimeline(timeline);
      this.timeline = timeline;
      if (side) this.drawSide();
    };
    const end = (taken: boolean) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("lostpointercapture", lost);
      if (!moved && taken) still?.();
      if (!this.dragged) return;
      this.dragged = null;
      if (taken && JSON.stringify(this.timeline) !== JSON.stringify(before)) { // else back where it was: no edit
        this.refocus = true;
        this.edit(this.timeline, label, { before });
        return;
      }
      this.timeline = before;
      this.selected = selected;
      this.more = more;
      this.viewer.previewTimeline(before);
      this.drawRows();
      this.drawSide();
    };
    const up = () => end(true), lost = () => end(false);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("lostpointercapture", lost);
  }

  /** A box drawn over the rows with the mouse selects the keys in it. */
  private band(e: PointerEvent): void {
    const on = e.target as Element, { rows } = this;
    if (e.button !== 0 || e.pointerType !== "mouse" || on.closest("button,.viewer-tl-block,.ruler,.viewer-tl-name")) return;
    const others = e.shiftKey || e.ctrlKey || e.metaKey ? this.refs : [];
    const { left, top } = rows.getBoundingClientRect(), x = e.clientX - left, y = e.clientY - top;
    const box = div("viewer-tl-band");
    const move = (m: PointerEvent) => {
      if (!box.isConnected) {
        if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 4) return;
        rows.setPointerCapture(e.pointerId); // from here on it is no click on a row
        rows.append(box);
      }
      const now = rows.getBoundingClientRect(), a = m.clientX - now.left, b = m.clientY - now.top; // it may have scrolled
      Object.assign(box.style, { left: `${Math.min(x, a)}px`, top: `${Math.min(y, b)}px`, width: `${Math.abs(a - x)}px`, height: `${Math.abs(b - y)}px` });
      const area = box.getBoundingClientRect();
      const inside = Array.from(rows.querySelectorAll<HTMLElement>(".viewer-tl-key")).flatMap((k) => {
        const r = k.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const ref = { track: Number(k.dataset.track), key: Number(k.dataset.key) };
        const has = others.some((o) => sameKey(o, ref));
        return !has && cx >= area.left && cx <= area.right && cy >= area.top && cy <= area.bottom ? [ref] : [];
      });
      this.selectKeys([...others, ...inside]);
    };
    const end = () => {
      rows.removeEventListener("pointermove", move);
      rows.removeEventListener("pointerup", end);
      rows.removeEventListener("pointercancel", end);
      if (!box.isConnected) return;
      box.remove();
      this.root.focus({ preventScroll: true });
    };
    rows.addEventListener("pointermove", move);
    rows.addEventListener("pointerup", end);
    rows.addEventListener("pointercancel", end);
  }

  /** An animation's block: its middle moves it, its ends make it longer or shorter (slower or faster). */
  private buildBlock(track: number, block: Block, lane: HTMLElement): HTMLElement {
    const el = div("viewer-tl-block");
    const { duration } = this.timeline;
    const lay = ({ start, length, times }: Block) => {
      el.style.left = `${(100 * start) / duration}%`;
      el.style.width = `${(100 * Math.min(length * times, duration - start)) / duration}%`;
    };
    lay(block);
    el.title = "Drag it to another time, or an end to make it slower or faster";
    for (let i = 1; i < Math.min(block.times, 50); i++) {
      const seam = div("viewer-tl-seam");
      seam.style.left = `${(100 * i) / block.times}%`;
      el.append(seam);
    }
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      this.select({ track });
      const before = this.timeline, { start, length, times } = block, total = length * times;
      const { left, right, width } = el.getBoundingClientRect(), edge = Math.min(8, width / 4);
      const end = e.clientX > right - edge, front = !end && e.clientX < left + edge;
      const stops = this.stops((this.timeline.tracks[track].keys ?? []).map((_, key) => ({ track, key })));
      const snap = (t: number, m: PointerEvent) => this.snap(t, m, lane, stops);
      const grabbed = this.timeOf(e, lane), least = Math.max(SNAP, times * TICK);
      this.follow(e, el, end || front ? "Change an animation's speed" : "Move an animation", (m) => {
        const by = this.timeOf(m, lane) - grabbed;
        const to = { ...block };
        // One past the end goes on from the end that is seen.
        if (end) to.length = Math.min(duration - start, Math.max(least, snap(Math.min(start + total, duration) + by, m) - start)) / times;
        else if (front) {
          to.start = Math.max(0, Math.min(start + total - least, snap(start + by, m)));
          to.length = (start + total - to.start) / times;
        } else to.start = Math.max(0, Math.min(Math.max(start, duration - total), snap(start + by, m)));
        lay(to);
        return changeTrack(before, track, { keys: blockKeys(to) });
      });
    });
    return el;
  }

  /** What a lane shows of its track: the line of a number, the colors, when it is there, or between which keys it
   *  moves. */
  private drawValue(track: number, timeline: SceneTimeline): Element {
    const { duration } = timeline;
    const { property, keys, pattern, closed } = compileTrack(timeline.tracks[track], timeline);
    const { type } = entryOf(property);
    const percent = (t: number) => Math.min(100, (100 * t) / duration);
    /** Even steps, and both sides of each key: a jump is drawn as one. */
    const samples = (n: number) => Array.from({ length: n + 1 }, (_, i) => (duration * i) / n).concat(keys.flatMap((k) => [k.t - 1e-6, k.t]))
      .filter((t) => t >= 0 && t <= duration).sort((a, b) => a - b);
    if (type === "color") {
      const strip = div("viewer-tl-strip");
      strip.style.background = `linear-gradient(90deg,${samples(48).map((t) => `${keyValue(valueOfKeys(keys, t, closed))} ${percent(t).toFixed(3)}%`).join(",")})`;
      return strip;
    }
    if (type !== "number") { // spans: shown, or on the move
      const spans = div("viewer-tl-spans");
      const span = (a: number, b: number, kind: string) => {
        if (a >= duration || b <= a) return;
        const el = div(kind);
        el.style.left = `${percent(a)}%`;
        el.style.width = `${percent(b) - percent(a)}%`;
        spans.append(el);
        return el;
      };
      keys.forEach((k, i) => {
        const next = keys[i + 1]?.t ?? duration;
        if (type === "camera") {
          const shot = span(i === 0 ? 0 : k.t, next, "shot"); // the first has the view before its key, too
          if (shot) Object.assign(shot, { textContent: this.named(k.value as string) }).dataset.key = String(i);
        } else if (type === "event") {
          const event = span(k.t, next, "event");
          if (event) event.textContent = eventOf(k.value).label;
        } else if (type === "switch") k.value === true && span(i === 0 ? 0 : k.t, next, "on");
        else if (keys[i + 1]) span(k.t, next, k.ease === "hold" ? "holds" : "moves");
      });
      return spans;
    }
    const times = samples(240);
    const values = times.map((t) => (keys.length > 0 ? (valueOfKeys(keys, t, closed) as number) : 1));
    const low = Math.min(0, ...values), high = Math.max(...values, low + 1e-6);
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 1000 24");
    svg.setAttribute("preserveAspectRatio", "none");
    const line = (kind: string, of: number[]) => {
      const el = document.createElementNS(SVG, "polyline");
      el.setAttribute("class", kind);
      el.setAttribute("points", of.map((v, i) => `${((1000 * times[i]) / duration).toFixed(2)},${(20 - (16 * (v - low)) / (high - low)).toFixed(2)}`).join(" "));
      svg.append(el);
    };
    line(pattern ? "keys" : "value", values);
    if (pattern) line("pattern", values.map((v, i) => v * patterned(pattern, times[i], 0, 1, timeline.loop === false ? undefined : duration)));
    return svg;
  }

  // --- The side ---------------------------------------------------------------------------------

  private drawSide(): void {
    const { refs } = this;
    if (this.selected) this.settings = false;
    const scroller = this.rows.parentElement, room = scroller?.clientHeight ?? 0;
    this.root.classList.toggle("sheet", !!this.selected || this.settings);
    const close = iconButton("✕", "Close", () => {
      this.settings = false;
      this.select(null);
    });
    close.classList.add("viewer-tl-close");
    this.side.replaceChildren(close, ...(refs.length > 1 ? this.keysSide(refs)
      : refs.length > 0 ? this.keySide(refs[0]) : this.selected ? this.trackSide(this.selected.track) : this.timelineSide()));
    if (this.selected && scroller && scroller.clientHeight < room) { // the sheet has come up over its row
      this.rows.querySelector(`.viewer-tl-row[data-track="${this.selected.track}"]`)?.scrollIntoView({ block: "nearest" });
    }
  }

  private title(track: number): HTMLElement {
    const { label } = PROPERTIES[this.timeline.tracks[track].property];
    const { id, label: group } = this.groupOf(track);
    return div("viewer-tl-title", ofScene(id) ? label : `${group} · ${label}`);
  }

  private keySide(ref: KeyRef): HTMLElement[] {
    const its = () => this.selected as KeyRef; // the time field may have moved it
    const { property, keys } = this.timeline.tracks[ref.track], key = keys![ref.key];
    const { type } = entryOf(property), { label, ...field } = PROPERTIES[property];
    const change = (value: KeyValue) => {
      this.edit(changeKey(this.timeline, its(), { value }), `Change ${label.toLowerCase()}`, { key: `timeline:value:${ref.track}` });
    };
    const out: HTMLElement[] = [this.title(ref.track)];
    out.push(numberRow("Time", key.t, (t) => {
      const { timeline, ref: moved } = moveKey(this.timeline, its(), t);
      this.selected = moved;
      this.edit(timeline, "Move a key", { key: "timeline:time" });
    }, { step: SNAP, min: 0, max: this.timeline.duration, unit: "s" }));
    if (type === "number") out.push(numberRow("Value", key.value as number, change, field));
    else if (type === "switch") out.push(checkbox("Shown", key.value as boolean, change));
    else if (type === "camera") {
      out.push(...this.cameraChoice(key.value as string, false, (id) => this.edit(changeKey(this.timeline, its(), { value: id! }), "Change a shot's camera")));
    } else if (type === "event") {
      out.push(choiceRow(EVENTS, key.value as PhysicsEvent, (value) => this.edit(changeKey(this.timeline, its(), { value }), "Change what happens")),
        hint(eventOf(key.value).title));
    } else if (type === "color") {
      const shown = keyValue(valueAt(this.timeline, ref.track, key.t)!) as string; // a name or rgb() as #rrggbb
      out.push(colorRow("Color", hexToNum(shown), (c) => change(hexColor(c))));
    } else out.push(div("viewer-tl-caption", `X, Y, Z${field.unit ? ` (${field.unit})` : ""}`), vectorRow(label, key.value as [number, number, number], field.step, change));

    if (!holds(property) && ref.key < keys!.length - 1) out.push(...this.easeSide(this.easing()));
    out.push(...this.smoothPath(ref.track));
    out.push(this.keyActions());
    return out;
  }

  private keyActions(): HTMLElement {
    const several = this.refs.length > 1;
    return div("viewer-tl-actions",
      button("Copy here", several ? "The same keys again, from the playhead on (Ctrl+C, Ctrl+V)" : "Another key like it, where the playhead is (Ctrl+C, Ctrl+V)", () => {
        this.copy(this.refs);
        this.paste();
      }, true),
      button("Delete", several ? "Delete these keys (Delete)" : "Delete this key (Delete)", () => this.remove(this.refs), true));
  }

  /** Several keys: when they begin, how long they take, and how they ease. */
  private keysSide(refs: KeyRef[]): HTMLElement[] {
    // From how they are now, or what is typed on the way to a number would press them together.
    let from = this.timeline, last = from;
    const times = refs.map((r) => timeOf(from, r));
    let first = Math.min(...times), long = Math.max(...times) - first, start = first, length = long;
    const change = (key: string, to: { start?: number; length?: number }) => {
      if (this.timeline !== last) { // their curve has changed meanwhile
        [from, refs, first, long] = [this.timeline, this.refs, start, length];
      }
      start = Math.min(to.start ?? start, from.duration - length);
      length = Math.min(to.length ?? length, from.duration - start);
      const moved = retime(from, refs, (t) => start + (long > 0 ? ((t - first) * length) / long : 0));
      this.choose(moved.refs);
      last = moved.timeline;
      this.edit(moved.timeline, "Move keys", { key: `timeline:keys:${key}` });
    };
    const eased = this.easing();
    return [
      div("viewer-tl-title", `${refs.length} keys`),
      numberRow("From", first, (t) => (change("from", { start: t }), start), { step: SNAP, min: 0, max: from.duration, unit: "s" }),
      ...(long > 0 ? [numberRow("Over", long, (t) => (change("over", { length: t }), length), { step: SNAP, min: SNAP, max: from.duration, unit: "s" })] : []),
      ...(eased.length > 0 ? this.easeSide(eased) : []),
      this.keyActions(),
    ];
  }

  /** The selected keys that can ease; where they are now, which a field may have changed. */
  private easing(): KeyRef[] {
    return this.refs.filter((r) => !holds(this.timeline.tracks[r.track].property));
  }

  /** How keys go on to the next: a choice, and the handles of an own curve. */
  private easeSide(refs: KeyRef[]): HTMLElement[] {
    const { tracks } = this.timeline;
    const eases = refs.map((r) => tracks[r.track].keys![r.key].ease ?? "smooth"), has = eases[0];
    const all = eases.every((x) => String(x) === String(has)), own = all && Array.isArray(has);
    const eased = (to: TimelineEase) => this.easing().reduce((t, r) => changeKey(t, r, { ease: to }), this.timeline);
    const label = refs.length > 1 ? "Change how keys ease" : "Change how a key eases";
    const row = div("viewer-tl-eases");
    const choice = (picture: string, title: string, on: boolean, ease: TimelineEase) => {
      const b = pictured(picture, title, () => on || this.edit(eased(ease), label)); // an own curve may be another by now
      b.setAttribute("aria-pressed", String(on));
      row.append(b);
    };
    for (const name of TIMELINE_EASES) {
      if (name === "through" && refs.some((r) => entryOf(tracks[r.track].property).type !== "vector")) continue;
      const { title, path } = EASES[name];
      choice(curved(path), title, all && has === name, name);
    }
    if (own || !isTouchOnly()) choice(ICONS.curve, "Your own curve: drag its two handles", own, curveOf(has));
    const said = !all ? "each its own way" : Array.isArray(has) ? "a curve of its own" : EASES[has].title.split(":")[0];
    return [div("viewer-tl-caption", `To the next key: ${said}`), row,
      ...(own && !isTouchOnly() ? [this.buildCurve(curveOf(has), eased, label)] : [])];
  }

  /** An own curve, from one key (below left) to the next (above right), and its two handles. */
  private buildCurve(curve: [number, number, number, number], eased: (to: TimelineEase) => SceneTimeline, label: string): HTMLElement {
    const { low, high } = CURVE, up = (y: number) => high - y;
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", `0 0 1 ${high - low}`);
    svg.setAttribute("preserveAspectRatio", "none");
    const draw = (kind: string) => {
      const path = document.createElementNS(SVG, "path");
      path.setAttribute("class", kind);
      svg.append(path);
      return path;
    };
    draw("ends").setAttribute("d", `M0 ${up(0)}H1M0 ${up(1)}H1`);
    const arms = draw("arms"), line = draw("line");
    const box = div("viewer-tl-curve");
    box.append(svg);
    const held = (v: number, a: number, b: number) => Math.min(b, Math.max(a, Math.round(100 * v) / 100));
    const handles = [0, 2].map((i) => {
      const el = document.createElement("button");
      el.title = `${i ? "How it comes to the next key" : "How it leaves this key"}: drag, or use the arrow keys`;
      el.setAttribute("aria-label", el.title);
      const to = (x: number, y: number) => {
        curve = [...curve];
        curve[i] = held(x, 0, 1);
        curve[i + 1] = held(y, low, high);
        lay();
        return eased(curve);
      };
      el.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        const { left, top, width, height } = box.getBoundingClientRect();
        this.follow(e, el, label, (m) => to((m.clientX - left) / width, up(((m.clientY - top) / height) * (high - low))), undefined, false);
      });
      el.addEventListener("keydown", (e) => {
        const by = { ArrowLeft: [-0.05, 0], ArrowRight: [0.05, 0], ArrowUp: [0, 0.05], ArrowDown: [0, -0.05] }[e.key];
        if (!by) return;
        e.preventDefault();
        e.stopPropagation(); // the key's own are of another kind
        this.edit(to(curve[i] + by[0], curve[i + 1] + by[1]), label, { key: "timeline:curve" });
      });
      box.append(el);
      return el;
    });
    const lay = () => {
      const [x1, y1, x2, y2] = curve;
      line.setAttribute("d", `M0 ${up(0)}C${x1} ${up(y1)} ${x2} ${up(y2)} 1 ${up(1)}`);
      arms.setAttribute("d", `M0 ${up(0)}L${x1} ${up(y1)}M1 ${up(1)}L${x2} ${up(y2)}`);
      handles.forEach((el, n) => {
        el.style.left = `${100 * curve[2 * n]}%`;
        el.style.top = `${(100 * up(curve[2 * n + 1])) / (high - low)}%`;
      });
    };
    lay();
    return box;
  }

  /** For a way through three keys or more that is not one curve yet: the button that makes it one. */
  private smoothPath(track: number): HTMLElement[] {
    const { property, keys = [] } = this.timeline.tracks[track];
    if (entryOf(property).type !== "vector" || keys.length < 3 || keys.every((k) => k.ease === "through")) return [];
    return [button("Smooth path through all keys", EASES.through.title, () => {
      this.edit(keys.reduce((t, _, key) => changeKey(t, { track, key }, { ease: "through" }), this.timeline), "Smooth path");
    }, true)];
  }

  private trackSide(track: number): HTMLElement[] {
    const { property, keys = [] } = this.timeline.tracks[track], block = blockOf(this.timeline.tracks[track]);
    return [
      this.title(track),
      ...(block ? this.blockSide(track, block) : [
        hint(`${keys.length} ${keys.length === 1 ? "key" : "keys"}. Double-click the row to add one; drag keys to move them.`),
        ...this.smoothPath(track),
        ...(entryOf(property).type === "number" && property !== "progress" ? this.patternSide(track) : []),
      ]),
      ...this.itemsSide(track),
      div("viewer-tl-actions", button("Remove track", "Stop animating this: it stays as the item was set", () => {
        this.select(null);
        this.edit(removeTrack(this.timeline, track), "Remove a track");
      }, true)),
    ];
  }

  private blockSide(track: number, block: Block): HTMLElement[] {
    let now = block;
    const { duration } = this.timeline, natural = this.natural(this.timeline.tracks[track].items![0]);
    const change = (to: Partial<Block>, key?: string) => {
      now = { ...now, ...to };
      this.edit(changeTrack(this.timeline, track, { keys: blockKeys(now) }), "Change an animation", { key });
    };
    return [
      numberRow("Starts at", block.start, (start) => change({ start }, "timeline:block:start"), { step: SNAP, min: 0, max: duration, unit: "s" }),
      numberRow("Lasts", block.length, (length) => change({ length }, "timeline:block:length"), { step: SNAP, min: SNAP, max: 3600, unit: "s" }),
      numberRow("Times", block.times, (times) => change({ times: Math.round(times) }, "timeline:block:times"), { step: 1, min: 1, max: 200 }),
      checkbox("Backwards", block.to < block.from, () => change({ from: now.to, to: now.from })),
      ...(natural && Math.abs(natural - block.length) > TICK
        ? [button("Its own speed", `As long as it is: ${seconds(natural)}, at the playback rate in Display`, () => change({ length: natural }), true)] : []),
    ];
  }

  /** How long an item's own animation lasts, in seconds. */
  private natural(id: string): number {
    const item = this.items.find((i) => i.id === id);
    return item?.duration ?? Math.max(0, (item?.frameCount ?? 1) - 1) / this.fps;
  }

  private patternSide(track: number): HTMLElement[] {
    const { pattern, items = [], property } = this.timeline.tracks[track];
    const change = (to: Partial<TimelinePattern>, key: string) => {
      const has = this.timeline.tracks[track].pattern!;
      this.edit(changeTrack(this.timeline, track, { pattern: { ...has, ...to } }), "Change a pattern", { key: `timeline:pattern:${key}` });
    };
    const choice = choiceRow(
      [{ value: "none", label: "None", title: "What the keys say, as it is" }, ...TIMELINE_PATTERNS.map((value) => ({ value, ...PATTERNS[value] }))],
      pattern?.kind ?? "none",
      (kind) => {
        const timeline = changeTrack(this.timeline, track, { pattern: kind === "none" ? undefined : { ...this.timeline.tracks[track].pattern, kind: kind as TimelinePattern["kind"] } });
        if (timeline.tracks.length < this.timeline.tracks.length) this.selected = null;
        this.edit(timeline, "Change a pattern");
      });
    const out = [div("viewer-tl-caption", "Pattern over the value"), choice];
    if (!pattern) return out;
    const p = { ...DEFAULT_PATTERN, ...pattern };
    out.push(
      numberRow("Every", p.period, (period) => change({ period }, "period"), { step: SNAP, min: 0.4, max: 600, unit: "s" }),
      numberRow("Depth", 100 * p.depth, (depth) => change({ depth: depth / 100 }, "depth"), { step: 5, min: 0, max: 100, unit: "%" }));
    if (p.kind === "blink") out.push(numberRow("On for", 100 * p.duty, (duty) => change({ duty: duty / 100 }, "duty"), { step: 5, min: 0, max: 100, unit: "%" }));
    const bulbs = property === "intensity" && items.some((id) => this.items.find((i) => i.id === id)?.lightString);
    if (items.length > 1 || bulbs) {
      out.push(numberRow("Waves", p.spread, (spread) => change({ spread }, "spread"), { step: 0.5, min: -100, max: 100 }));
      out[out.length - 1].title = `How many times it is under way at once, from the first ${bulbs ? "bulb" : "item"} to the last; 0: all together`;
    }
    return out;
  }

  /** The items a track animates together: take one out, or another in. */
  private itemsSide(track: number): HTMLElement[] {
    const { items, property } = this.timeline.tracks[track];
    if (!items) return [];
    const set = (to: string[], label: string) => this.edit(changeTrack(this.timeline, track, { items: to }), label);
    const others = this.items.filter(({ id }) => !items.includes(id) && this.valueSet(property, id) !== undefined && trackOf(this.timeline, property, id) < 0);
    if (items.length === 1 && others.length === 0) return [];
    const chips = items.map((id) => {
      const name = this.named(id);
      const chip = div("viewer-tl-item", name);
      if (items.length > 1) chip.append(iconButton("✕", `Take ${name} out of this track`, () => set(items.filter((i) => i !== id), "Take an item out")));
      return chip;
    });
    const more = others.length === 0 ? [] : [menuButton("+", "Animate another item with these", others.map(({ id, label }) => ({
      label, title: `Animate ${label} with them`, onClick: () => set([...items, id], "Animate another item"),
    })))];
    return [div("viewer-tl-caption", "Animates"), div("viewer-tl-items", ...chips, ...more)];
  }

  private timelineSide(): HTMLElement[] {
    const { duration, loop, tracks } = this.timeline;
    const late = tracks.flatMap((t) => t.keys ?? []).filter((k) => k.t > duration).length;
    // As it was before the field was typed in: "1" on the way to "15" must not press the keys together.
    let from = this.timeline;
    return [
      div("viewer-tl-title", "Timeline"),
      numberRow("Length", duration, (d) => this.edit(setDuration(from, d, this.stretch), "Change the timeline's length", { key: "timeline:length" }),
        { step: 0.5, min: 0.5, max: 3600, unit: "s" }),
      checkbox("Stretch the keys with it", this.stretch, (on) => {
        this.stretch = on;
        from = this.timeline;
      }),
      ...this.cameraRow(),
      checkbox("Loop", loop !== false, (on) => this.edit({ ...this.timeline, loop: on }, "Loop the timeline")),
      ...(late > 0 ? [hint(`${late} ${late === 1 ? "key is" : "keys are"} after the end, and back when it is longer.`)] : []),
      div("viewer-tl-actions", button("Remove timeline", "Take the timeline away: the scene stays as it was set", () => this.viewer.editTimeline(null, "Remove the timeline"), true)),
    ];
  }

  /** Which camera the view goes with. */
  private cameraRow(): HTMLElement[] {
    const { camera, ...without } = this.timeline;
    if (this.viewer.tracksCamera) {
      return !this.viewer.canItemCamera ? [] : [
        button("Make the camera an item", "The camera's tracks become those of a camera in the scene, with a lens, a focus and a picture size of its own. The film stays the same", () => this.viewer.itemCamera(), true),
      ];
    }
    if (trackOf(this.timeline, "camera", null) >= 0) return []; // its shots say
    return this.cameraChoice(camera, true, (id) => this.edit({ ...without, ...(id !== undefined && { camera: id }) }, "Change the timeline's camera"));
  }

  /** The cameras to choose from, and "None", if `none` can be; nothing where there is no choice. */
  private cameraChoice(camera: string | undefined, none: boolean, choose: (id: string | undefined) => void): HTMLElement[] {
    const ids = [...(none ? [undefined] : []), ...this.items.filter((i) => i.kind === "camera").map((i) => i.id)];
    if (camera !== undefined && !ids.includes(camera)) ids.push(camera); // not here
    if (none && ids.length === 1) return [];
    return [actionRow("Camera", selectBox("The camera that the view goes with", ids.map((id) => (id === undefined ? "None" : this.named(id))), ids.indexOf(camera),
      (to) => choose(ids[to])), "The view goes with it while the timeline plays, until you turn it.")];
  }

  /** Cut to a camera; not with tracks of before for the view's own. */
  private buildCutMenu(): HTMLElement[] {
    if (this.viewer.tracksCamera) return [];
    const cut = (id: string | null) => () => {
      this.viewer.cutToCamera(id);
      const track = trackOf(this.timeline, "camera", null);
      if (track < 0) return;
      // The shot at the playhead: the first one has its key at the start, wherever that is.
      const next = this.timeline.tracks[track].keys!.findIndex((k) => k.t > this.time + TICK / 2);
      this.select({ track, key: (next < 0 ? this.timeline.tracks[track].keys!.length : Math.max(next, 1)) - 1 });
    };
    const menu = menuButton("Cut to", "From the playhead on, the view goes with another camera", () => [
      ...this.items.filter((i) => i.kind === "camera").map(({ id, label }) => ({ label, title: `The view goes with ${label} from the playhead on`, onClick: cut(id) })),
      { label: "A new camera here", title: "Adds a camera that sees what the view shows now, and cuts to it", onClick: cut(null) },
    ]);
    menu.classList.add("viewer-tl-animate");
    return [menu];
  }

  private buildAnimateMenu(): HTMLElement {
    const entry = (id: string | null) => ({ property }: { property: TimelineProperty }) => {
      const { label } = PROPERTIES[property], animated = trackOf(this.timeline, property, id) >= 0;
      return {
        label: animated ? `${label} ✓` : label,
        title: animated ? "Animated already: a key at the playhead" : property === "progress" ? "Play its animation from the playhead on" : "A first key at the playhead, with what it is now",
        onClick: () => {
          const track = trackOf(this.timeline, property, id);
          if (track >= 0 && blockOf(this.timeline.tracks[track])) return this.select({ track }); // a key would break it up
          const value = this.valueSet(property, id);
          if (value === undefined) return;
          this.time = this.viewer.pauseForKey();
          this.more = [];
          let timeline: SceneTimeline;
          if (property === "progress" && !animated) { // once, from here on, at its own speed
            const length = Math.max(SNAP, this.natural(id!)), { tracks, duration } = this.timeline;
            // At the end, where a timeline that does not loop stops, it ends there.
            const start = this.time < duration - SNAP ? this.time : Math.max(0, duration - length);
            const block = { start, length, times: 1, from: 0, to: 1 };
            timeline = { ...this.timeline, tracks: [...tracks, { property, items: [id!], keys: blockKeys(block) }] };
            this.selected = { track: tracks.length };
          } else {
            const added = animate(this.timeline, property, id, this.time, value);
            // Round the middle of the scene as it is now: it moves when anything does.
            timeline = property === "orbit" && !animated ? changeTrack(added.timeline, added.ref.track, { center: id === null ? this.viewer.sceneCenter() : this.viewer.orbitCenter(id) }) : added.timeline;
            this.selected = added.ref;
          }
          this.folded.delete(id ?? (property === "ambient" ? SCENE : CAMERA));
          this.refocus = true;
          this.edit(timeline, `Animate ${label.toLowerCase()}`);
        },
      };
    };
    const { item } = this;
    const film = () => { // the camera at the playhead
      const camera = this.viewer.liveCamera, there = camera !== undefined && this.labels.has(camera);
      return this.viewer.tracksCamera || (there && camera === item) ? [] // among the scene's, or its own
        : there ? this.viewer.animatable(camera).map(entry(camera)).map((e) => ({ ...e, label: `${this.labels.get(camera)}: ${e.label.toLowerCase()}` }))
          : [{ label: "Camera", title: "Adds a camera where the view is, with a first key: turn the view, and key it again at another time", onClick: () => this.keyView() }];
    };
    const menu = menuButton("+ Animate", this.item === null
      ? "Animate the camera or the ambient light; select an item first to animate that"
      : `Animate a setting of ${this.labels.get(this.item)}, the camera or the ambient light`,
    () => [...(item === null ? [] : this.viewer.animatable(item).map(entry(item))), ...film(), ...this.viewer.animatable(null).map(entry(null))]);
    menu.classList.add("viewer-tl-animate");
    return menu;
  }
}
