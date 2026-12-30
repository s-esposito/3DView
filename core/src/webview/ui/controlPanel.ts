// The control UI. On the right (#viewer-ui), an icon rail and the one panel it has open, at
// full height: "Scene" (the item list + add menu), "Display" (scene-wide Show / Lighting /
// View / Camera), "Physics" while the scene holds a chunked object, "Capture" once it holds
// anything; under them the footer (backend, version, theme). At the bottom (#viewer-bars),
// the scene's timeline while it has one, and the simulation's playback bar while there is something to simulate. All are thin views over
// the Viewer: they read `getState()` to render and call Viewer setters on interaction; the
// Viewer owns all state.
import { above, asTree, topmost, type ParentOf } from "../../shared/sceneTree";
import type { Legend, Viewer, ViewerState, SceneItem, ShownAppearance, ItemType, ThemeName, PhysicsItem, PhysicsAction, PhysicsView, ClickMode, PhysicsMode, GizmoMode } from "../viewer";
import type { AppearanceParams, CameraParams, CameraRef, Facing, ItemContents, EnvironmentParams, EnvironmentPreset, BodyParams, ColorBy, ColorMap, LightKind, LightParams, LightStringParams, MaterialParams, TextParams, PanelName, PlaybackMode, SectionHide, SectionParams, SectionSettings, SectionShape, SplitMode, TimelineProperty, ToneMappingMode } from "../../shared/messages";
import { COLOR_BY, COLOR_MAPS, ENVIRONMENT_PRESETS, HEAD_EXPRESSIONS, isEnvironmentPreset, MAX_PANES, PRIMITIVE_SHAPES } from "../../shared/messages";
import { mapColor } from "../dataColors";
import { valueOf } from "../values";
import { NEUTRAL, fullFigure, type FigureState } from "../gnm/params";
import { BODY_POSES, TORSO_CONTROLS, controlValue, limbControls, withControl, type PoseControl } from "../gnm/pose";
import { tileOf } from "../gnm/udim";
import { linesByAxis, splitLines, type PaneRect } from "../split";
import { TIMELINE_VIDEO_DEFAULTS, VIDEO_DEFAULTS } from "../../shared/configDefaults";
import { hexColor } from "../config";
import { PRESET_NAMES, type EnvironmentSettings } from "../environmentLayer";
import { DEFAULT_TEXT, type TextSettings } from "../textLayer";
import { focalLength, fovOf, MAX_SHOT_SIDE, type ShotSettings } from "../shotLayer";
import { DEFAULT_LIGHT, type LightSettings } from "../lightLayer";
import { DEFAULT_LIGHT_STRING, type LightStringSettings } from "../lightString";
import { DEFAULT_PRIMITIVE_MATERIAL, shapeName, type PrimitiveMaterial } from "../primitives";
import { DEFAULT_AMBIENT, TONE_MAPPING_MODES } from "../lighting";
import type { ShownSurface } from "../surface";
import type { PhysicsPreset } from "../physics/run";
import { EARTH_GRAVITY } from "../physics/sim";
import { DEFAULT_FOV } from "../blenderCamera";
import type { ProjectionMode } from "../blenderCamera";
import { SPLAT_RENDER_MODES } from "../splats";
import type { SplatRenderMode } from "../splats";
import {
  section,
  subsection,
  hint,
  checkbox,
  slider,
  colorRow,
  ICON_KEY,
  ICON_PAUSE,
  ICON_PLAY,
  button,
  filePicker,
  choiceRow,
  vectorRow,
  iconButton,
  actionRow,
  menuButton,
  numberRow,
  selectBox,
  hideTooltip,
  isTouchOnly,
  hexToNum,
  withKey,
  type MenuEntry,
  type Showing,
} from "./components";
import { showShortcuts } from "./overlays";
import { EVENTS, TimelineEditor } from "./timelineEditor";
import { photoRows } from "./photoRows";
import { dragRows } from "./rowDrag";
import type { SceneMenu } from "./sceneMenu";

// Inline (themeable, currentColor) eye glyphs for the per-item show/hide toggle.
const EYE_OPEN = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
const EYE_CLOSED = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;

// Theme-switcher glyphs (sun / moon / dimmed-sun), filled with currentColor.
const ICON_LIGHT = `<svg viewBox="0 0 36 36" aria-hidden="true" fill="currentColor"><path fill-rule="evenodd" clip-rule="evenodd" d="M18 12a6 6 0 1 1 0 12 6 6 0 0 1 0-12Zm0 2a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z"/><path d="M17 6.038a1 1 0 1 1 2 0v3a1 1 0 0 1-2 0v-3ZM24.244 7.742a1 1 0 1 1 1.618 1.176L24.1 11.345a1 1 0 1 1-1.618-1.176l1.763-2.427ZM29.104 13.379a1 1 0 0 1 .618 1.902l-2.854.927a1 1 0 1 1-.618-1.902l2.854-.927ZM29.722 20.795a1 1 0 0 1-.619 1.902l-2.853-.927a1 1 0 1 1 .618-1.902l2.854.927ZM25.862 27.159a1 1 0 0 1-1.618 1.175l-1.763-2.427a1 1 0 1 1 1.618-1.175l1.763 2.427ZM19 30.038a1 1 0 0 1-2 0v-3a1 1 0 1 1 2 0v3ZM11.755 28.334a1 1 0 0 1-1.618-1.175l1.764-2.427a1 1 0 1 1 1.618 1.175l-1.764 2.427ZM6.896 22.697a1 1 0 1 1-.618-1.902l2.853-.927a1 1 0 1 1 .618 1.902l-2.853.927ZM6.278 15.28a1 1 0 1 1 .618-1.901l2.853.927a1 1 0 1 1-.618 1.902l-2.853-.927ZM10.137 8.918a1 1 0 0 1 1.618-1.176l1.764 2.427a1 1 0 0 1-1.618 1.176l-1.764-2.427Z"/></svg>`;
const ICON_DARK = `<svg viewBox="0 0 36 36" aria-hidden="true" fill="currentColor"><path d="M12.5 8.473a10.968 10.968 0 0 1 8.785-.97 7.435 7.435 0 0 0-3.737 4.672l-.09.373A7.454 7.454 0 0 0 28.732 20.4a10.97 10.97 0 0 1-5.232 7.125l-.497.27c-5.014 2.566-11.175.916-14.234-3.813l-.295-.483C5.53 18.403 7.13 11.93 12.017 8.77l.483-.297Zm4.234.616a8.946 8.946 0 0 0-2.805.883l-.429.234A9 9 0 0 0 10.206 22.5l.241.395A9 9 0 0 0 22.5 25.794l.416-.255a8.94 8.94 0 0 0 2.167-1.99 9.433 9.433 0 0 1-2.782-.313c-5.043-1.352-8.036-6.535-6.686-11.578l.147-.491c.242-.745.573-1.44.972-2.078Z"/></svg>`;
const ICON_DIM = `<svg viewBox="0 0 36 36" aria-hidden="true" fill="currentColor"><path d="M5 21a1 1 0 0 1 1-1h24a1 1 0 1 1 0 2H6a1 1 0 0 1-1-1ZM12 25a1 1 0 0 1 1-1h10a1 1 0 1 1 0 2H13a1 1 0 0 1-1-1ZM15 29a1 1 0 0 1 1-1h4a1 1 0 1 1 0 2h-4a1 1 0 0 1-1-1ZM18 13a6 6 0 0 1 5.915 7h-2.041A4.005 4.005 0 0 0 18 15a4 4 0 0 0-3.874 5h-2.041A6 6 0 0 1 18 13ZM17 7.038a1 1 0 1 1 2 0v3a1 1 0 0 1-2 0v-3ZM24.244 8.742a1 1 0 1 1 1.618 1.176L24.1 12.345a1 1 0 1 1-1.618-1.176l1.763-2.427ZM29.104 14.379a1 1 0 0 1 .618 1.902l-2.854.927a1 1 0 1 1-.618-1.902l2.854-.927ZM6.278 16.28a1 1 0 1 1 .618-1.901l2.853.927a1 1 0 1 1-.618 1.902l-2.853-.927ZM10.137 9.918a1 1 0 0 1 1.618-1.176l1.764 2.427a1 1 0 0 1-1.618 1.176l-1.764-2.427Z"/></svg>`;

// The rail's panels: layers (Scene), sliders (Display), a ball over the ground (Physics), a
// camera (Capture); and the playback bar's "restore" (an arrow turning back).
const RAIL_SVG = `viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`;
const ICON_SCENE = `<svg ${RAIL_SVG}><path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/></svg>`;
const ICON_DISPLAY = `<svg ${RAIL_SVG}><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/></svg>`;
const ICON_PHYSICS = `<svg ${RAIL_SVG}><circle cx="12" cy="8" r="4"/><path d="M4 20h16M9 14.5l-1 2.5M15 14.5l1 2.5M12 15v2.5"/></svg>`;
const ICON_CAPTURE = `<svg ${RAIL_SVG}><path d="M3 8h4l2-3h6l2 3h4v11H3z"/><circle cx="12" cy="13" r="3.5"/></svg>`;
const ICON_RESTORE = `<svg ${RAIL_SVG}><path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4v5h5"/></svg>`;

// A Scene row's type, by ItemType (14 px, drawn like the rail's icons).
const TYPE_SVG = `viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`;
const TYPE_ICONS: Record<ItemType, string> = {
  reconstruction: `<svg ${TYPE_SVG}><path d="M4 18L12 5l8 13z"/><path d="M12 5v13"/></svg>`,
  sequence: `<svg ${TYPE_SVG}><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4"/></svg>`,
  mesh: `<svg ${TYPE_SVG}><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/></svg>`,
  splats: `<svg ${TYPE_SVG}><ellipse cx="9" cy="10" rx="5.5" ry="3" transform="rotate(-25 9 10)"/><ellipse cx="15.5" cy="15.5" rx="4" ry="2.5" transform="rotate(20 15.5 15.5)"/></svg>`,
  points: `<svg ${TYPE_SVG}><circle cx="6" cy="8" r="1"/><circle cx="12" cy="5" r="1"/><circle cx="17" cy="10" r="1"/><circle cx="8" cy="15" r="1"/><circle cx="14" cy="17" r="1"/><circle cx="19" cy="18" r="1"/></svg>`,
  tracks: `<svg ${TYPE_SVG}><path d="M4 18c4-10 8 2 15-10"/><circle cx="19.5" cy="7.5" r="1.5"/></svg>`,
  voxels: `<svg ${TYPE_SVG}><path d="M4 11h8v9H4zM12 11h8v9h-8zM8 4h8v7H8z"/></svg>`,
  image: `<svg ${TYPE_SVG}><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="M4 18l5.5-4.5 3 2L16 11l5 5"/></svg>`,
  video: `<svg ${TYPE_SVG}><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9v6l5-3z"/></svg>`,
  physics: `<svg ${TYPE_SVG}><circle cx="12" cy="8" r="4"/><path d="M4 20h16M9 14.5l-1 2.5M15 14.5l1 2.5M12 15v2.5"/></svg>`,
  light: `<svg ${TYPE_SVG}><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/></svg>`,
  environment: `<svg ${TYPE_SVG}><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/></svg>`,
  body: `<svg ${TYPE_SVG}><circle cx="12" cy="4.5" r="2.5"/><path d="M12 7v7M5 10l7-1.5 7 1.5M8.5 21l3.5-7 3.5 7"/></svg>`,
  lightString: `<svg ${TYPE_SVG}><path d="M3 5c4 5 14 5 18 0"/><path d="M6.5 8v2.5M12 9v2.5M17.5 8v2.5"/><circle cx="6.5" cy="13" r="2.3"/><circle cx="12" cy="14" r="2.3"/><circle cx="17.5" cy="13" r="2.3"/></svg>`,
  camera: `<svg ${TYPE_SVG}><path d="M3 8h4l2-3h6l2 3h4v11H3z"/><circle cx="12" cy="13" r="3.5"/></svg>`,
  section: `<svg ${TYPE_SVG}><path d="M3 16L16 3M8 21L21 8"/><path d="M4 9V4h5M20 15v5h-5" stroke-dasharray="2 2.5"/></svg>`,
  text: `<svg ${TYPE_SVG}><path d="M5 7V5h14v2M12 5v14M9 19h6"/></svg>`,
  group: `<svg ${TYPE_SVG}><path d="M3 8V4h4M17 4h4v4M21 16v4h-4M7 20H3v-4"/><rect x="7" y="8" width="6" height="5"/><rect x="11" y="11" width="6" height="5"/></svg>`,
  head: `<svg ${TYPE_SVG}><path d="M8 20v-3.5C5.5 15 5 12.5 5 10a7 7 0 0 1 14 0c0 1 .6 1.7 1.5 3L19 14v2.5c0 .8-.7 1.5-1.5 1.5H16v2"/></svg>`,
};

const ICON_TIMELINE = `<svg ${RAIL_SVG}><path d="M3 9h5M3 15h9M16 9h5M16 15h5"/><path d="M12 7v13"/><path d="M9.8 3.5h4.4L12 7z" fill="currentColor"/></svg>`;
const ICON_SIMULATION = `<svg ${RAIL_SVG}><circle cx="12" cy="10.5" r="7"/><path d="M10.3 7.8v5.4l4.4-2.7z" fill="currentColor"/><path d="M4 21h16"/></svg>`;

const ICON_SPLIT = `<svg ${RAIL_SVG}><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/></svg>`;

/** The rail, in order: which panels exist, and when. */
const PANELS: Array<{ id: PanelName; label: string; icon: string; shown: (s: ViewerState) => boolean }> = [
  { id: "scene", label: "Scene", icon: ICON_SCENE, shown: () => true },
  { id: "display", label: "Display", icon: ICON_DISPLAY, shown: () => true },
  { id: "split", label: "Split view", icon: ICON_SPLIT, shown: () => true },
  { id: "physics", label: "Physics", icon: ICON_PHYSICS, shown: (s) => s.physics !== null },
  { id: "capture", label: "Capture", icon: ICON_CAPTURE, shown: (s) => s.items.length > 0 },
];
/** The bars at the bottom, in order, with their buttons under the rail's panels; `shown`: there is something to play. */
const BARS: Array<{ id: "timeline" | "simulation"; label: string; icon: string; shown: (s: ViewerState) => boolean }> = [
  { id: "timeline", label: "Timeline bar", icon: ICON_TIMELINE, shown: (s) => !!s.timeline || s.interaction.edit },
  { id: "simulation", label: "Simulation bar", icon: ICON_SIMULATION, shown: (s) => s.physics !== null && s.interaction.physics },
];
/** The playback bar's speeds (sim seconds per real second), in the order its button cycles. */
const SPEEDS = [1, 0.5, 0.25, 0.1];
/** The gizmo's modes, Blender's keys. */
const GIZMO_MODES: Array<{ value: GizmoMode; label: string; title: string; key: string }> = [
  { value: "translate", label: "Move", title: "Drag the gizmo's arrows or planes to move it", key: "G" },
  { value: "rotate", label: "Rotate", title: "Drag the gizmo's rings to turn it", key: "R" },
  { value: "scale", label: "Scale", title: "Drag the gizmo's handles to resize it", key: "S" },
];
/** The playback bar's click modes. */
const CLICK_MODES: Array<{ value: ClickMode; label: string; title: string; hint: string }> = [
  { value: "select", label: "Select", title: "Pick an item, to move it or change its settings (Esc returns here)", hint: "Click an item to select it" },
  { value: "shoot", label: "Shoot", title: "Punch a hole where you click: a hard hit on one spot, away from you", hint: "Click an object to hit one spot" },
  { value: "blast", label: "Blast", title: "Set off an explosion where you click: it breaks and throws everything near, all ways", hint: "Click an object to blow it up" },
];

/** Button copy for the 3DGS render modes; keyed exhaustively, so adding a mode to
 *  SPLAT_RENDER_MODES fails to compile until it is described here. */
const SPLAT_MODE_COPY: Record<SplatRenderMode, { label: string; title: string }> = {
  splatting: { label: "Splats", title: "True Gaussian splatting, sorted per viewpoint (E cycles)" },
  ellipsoids: { label: "Ellipsoids", title: "Each Gaussian as a solid oriented ellipsoid (E cycles)" },
  points: { label: "Points", title: "Each Gaussian's center as a point, fastest (E cycles)" },
};

/** Where lights are edited while nothing shows them. */
const UNSHADED_HINT = "Lights have no effect until Shaded is on (Display, Lighting).";

const MATERIAL_PRESETS: [string, MaterialParams][] = [
  ["Matte", { roughness: 1, metalness: 0 }],
  ["Plastic", { roughness: 0.35, metalness: 0 }],
  ["Metal", { roughness: 0.35, metalness: 1 }],
  ["Chrome", { roughness: 0.05, metalness: 1 }],
];

/** Buttons side by side. */
function buttons(...children: HTMLElement[]): HTMLElement {
  const row = document.createElement("div");
  row.className = "viewer-scale-row";
  row.append(...children);
  return row;
}

/** How opaque a mesh or a primitive is. */
function opacitySlider(value: number, set: (params: MaterialParams) => void): HTMLElement {
  return slider("Opacity", 0, 1, 0.01, value, (opacity) => set({ opacity }), {
    reset: 1,
    info: "Below 1 you see what is behind it, splats too. It then casts no shadow.",
  });
}

/** Roughness and metalness; `reset`: what a double-click restores, where that is not the file's own. */
function finishSliders(
  roughness: number, metalness: number, set: (params: MaterialParams) => void,
  info?: string, reset?: { roughness: number; metalness: number }
): HTMLElement[] {
  return [
    slider("Roughness", 0, 1, 0.01, roughness, (v) => set({ roughness: v }), { info, reset: reset?.roughness }),
    slider("Metalness", 0, 1, 0.01, metalness, (v) => set({ metalness: v }), { info, reset: reset?.metalness }),
  ];
}

type CameraChoice = { camera: CameraRef; label: string };

export class ControlPanel {
  /** The panel the rail has open (one at a time; none = the rail alone). Scene to begin with:
   *  its "+" is what a first visit needs. */
  private open: PanelName | null = "scene";
  /** Each panel's scroll offset, kept across re-renders and panel switches. */
  private readonly scrollTops = new Map<PanelName, number>();
  /** The selection at the last render: a new one (a click in the view) opens Scene, where its
   *  Inspector is. */
  private selected: string | null = null;
  /** The last frame rate reported (setFps). */
  private fps: number | null = null;
  /** Each physics object's drop height, metres (3 unless set), kept across re-renders. */
  private readonly dropHeights = new Map<string, number>();
  /** How to rewrite each physics status line, by item id ("" = the simulation's) — repopulated
   *  on every render, so a running simulation updates the lines instead of rebuilding the panel. */
  private readonly physicsLines = new Map<string, (status: string) => void>();
  /** The rows of the Scene list a person unfolded (true) or folded away, by item id. */
  private readonly folds = new Map<string, boolean>();
  /** The selected item when last drawn: a new one is shown, whatever it is folded away in. */
  private lastSelected: string | null = null;
  /** A row of the list is being dragged: the panel is built again once it is let go of, if it is `stale`. */
  private dragging = false;
  private stale = false;
  /** Which Capture sub-menus are open, kept across panel re-renders. */
  /** New, open and save, and what the scene is called. */
  sceneMenu?: SceneMenu;
  private readonly captureOpen = { image: true, cameras: true, video: true, timeline: true };
  /** Capture > Cameras: those left out, and how the pictures are. */
  private readonly stills = { without: new Set<string>(), transparent: true, apart: false };
  private timelineFps: number = TIMELINE_VIDEO_DEFAULTS.fps;
  /** How to move each temporal item's playhead, by item id — repopulated on every
   *  render, so playback updates the live slider instead of rebuilding the panel. */
  private readonly playheads = new Map<string, (frame: number, frameCount?: number) => void>();
  private moveTimeline?: (time: number, playing: boolean) => void;
  /** Has the rows of what the timeline can animate show it as it is now. */
  private keyed: (() => void)[] = [];
  private writing = false;
  /** The timeline's bar unfolded. */
  private readonly editor: TimelineEditor;
  /** "Render video" settings, kept across panel re-renders; `item` is unset until
   *  picked, which means the first reconstruction with cameras. */
  private readonly video = { item: "", ...VIDEO_DEFAULTS, overrideFov: false, fov: 60 };

  /** `archives`: offer "COLMAP (zip)" in the "+" menu (the host can unzip one). */
  constructor(
    private readonly viewer: Viewer,
    private readonly options: { archives?: boolean } = {}
  ) {
    this.editor = new TimelineEditor(viewer, () => this.render());
    window.addEventListener("resize", () => {
      this.editor.resized();
      this.makeWay();
    });
  }

  /** When a scene that opens may have it built again, and the timer that then does. */
  private nextRender = 0;
  private later = 0;

  /** Open ``panel`` (null: none, the rail alone), as the configuration asks (Viewer.onOpenPanel);
   *  the render that follows shows it. */
  openPanel(panel: PanelName | null): void {
    this.open = panel;
  }

  /** Render (or re-render) the UI from current Viewer state: at once, but while a scene opens, whose many
   *  changes get a fifth of the time at most. */
  render(): void {
    const now = performance.now();
    if (this.viewer.opens && now < this.nextRender) {
      this.later ||= window.setTimeout(() => this.render(), this.nextRender - now);
      return;
    }
    clearTimeout(this.later);
    this.later = 0;
    this.build();
    const done = performance.now();
    this.nextRender = done + 4 * (done - now);
  }

  private build(): void {
    if (this.dragging) {
      this.stale = true;
      return;
    }
    if (this.viewer.panelWaits()) return;
    hideTooltip();
    this.editor.dropDrag();
    // This rebuilds the UI wholesale — on every rename, remove and load — so a scrolled
    // body would jump back to the top. Carry its offset across.
    const shown = document.querySelector<HTMLElement>("#viewer-ui .viewer-panel");
    if (shown) {
      this.scrollTops.set(shown.dataset.panel as PanelName, shown.querySelector(".viewer-body")!.scrollTop);
    }
    document.getElementById("viewer-ui")?.remove();
    document.getElementById("viewer-bars")?.remove();
    document.getElementById("viewer-panes")?.remove();
    document.getElementById("viewer-shot")?.remove();
    this.physicsLines.clear(); // the lines built below re-register
    this.playheads.clear();
    this.moveTimeline = undefined;
    this.keyed = [];
    const s = this.viewer.getState();
    if (s.split > 1) {
      const sliced = s.splitMode === "slices";
      document.body.appendChild(buildPanes(s.split, s.ui.paneLabels,
        splittable(s) ? (n) => this.viewer.closePane(n) : null,
        sliced && splittable(s) ? (lines) => this.viewer.setSplitLines(lines) : null));
      if (sliced) placeLines(s.splitAt);
    }

    this.showLegends(true);
    if (s.look) document.body.append(this.buildShotFrame(s.look, s));
    if (s.selected !== this.selected) {
      this.selected = s.selected;
      if (s.selected) {
        this.open = "scene";
      }
    }
    // The configured panels, in the configured order, of those that apply now.
    const panels = s.ui.panels.map((id) => PANELS.find((p) => p.id === id)!)
      .filter((p) => p.shown(s) && (p.id !== "physics" || s.interaction.physics));
    if (this.open && !panels.some((p) => p.id === this.open)) {
      // Its panel went (the last chunked object, the last item) or is not offered.
      this.open = panels.some((p) => p.id === "scene") ? "scene" : null;
    }
    const dock = document.createElement("div");
    dock.className = "viewer-dock";
    if (this.open) {
      dock.append(this.buildPanel(this.open, s));
    }
    if (panels.length) {
      dock.append(this.buildRail(panels, s));
    }
    const ui = document.createElement("div");
    ui.id = "viewer-ui";
    ui.className = "viewer-ui";
    ui.append(dock);
    if (s.ui.footer) {
      ui.append(buildFooter(s.backend, s.ui.fps, this.fps, s.ui.help,
        s.ui.themeSwitcher ? this.buildThemeSwitcher(s) : null));
    }
    document.body.appendChild(ui);
    const bars = document.createElement("div");
    bars.id = "viewer-bars";
    bars.className = "viewer-bars";
    for (const { id, shown } of BARS) {
      if (s.ui[id] !== true || !shown(s)) continue;
      if (id === "simulation") bars.append(this.buildTransport(s.physics!, s.clickMode));
      else if (s.timeline) bars.append(this.buildSceneTimeline(s));
    }
    if (bars.childElementCount > 0) document.body.appendChild(bars);
    // Once the bars are there: they make the panel lower.
    const body = ui.querySelector<HTMLElement>(".viewer-body");
    if (body && this.open) {
      body.scrollTop = this.scrollTops.get(this.open) ?? 0;
      body.addEventListener("scroll", hideTooltip, { passive: true });
    }
    this.makeWay();
  }

  /** Around the picture of the camera looked through, the rest dimmed; over it, what to do with it. */
  private buildShotFrame({ camera, label, held }: NonNullable<ViewerState["look"]>, s: ViewerState): HTMLElement {
    const shot = document.createElement("div"), bar = document.createElement("div"), name = document.createElement("span");
    shot.id = "viewer-shot";
    shot.classList.toggle("held", held);
    bar.className = "viewer-shot-bar";
    name.textContent = label;
    const chrome = s.ui.panels.length > 0;
    if (chrome) bar.append(name);
    if (!held && chrome && s.interaction.edit && typeof camera === "string") bar.append(button("Set to this view", "Move the camera to where the view is now", () => this.viewer.setShotToView(), true));
    if (!held) bar.append(button("Back to camera", "See what the camera sees again (0)", () => this.viewer.lookThrough(camera), true));
    // A visitor gets to a photo with a click, so there is always a way out of it.
    if (chrome || typeof camera !== "string") bar.append(iconButton("✕", "Stop looking through it", () => this.viewer.lookThrough(null)));
    if (bar.childElementCount > 0) shot.append(bar);
    this.placeShotFrame(shot);
    return shot;
  }

  /** Put the frame where the picture is, in every pane. */
  placeShotFrame(shot = document.getElementById("viewer-shot")): void {
    const frames = this.viewer.shotFrames();
    if (!shot) return;
    if (frames.length === 0) {
      shot.remove();
      this.makeWay();
      return;
    }
    shot.querySelectorAll(".viewer-shot-pane").forEach((e) => e.remove());
    shot.prepend(...this.viewer.shotPanes().map((pane, i) => {
      const box = document.createElement("div"), frame = document.createElement("div");
      box.className = "viewer-shot-pane";
      const put = (e: HTMLElement, x: number, y: number, r: PaneRect) =>
        Object.assign(e.style, { left: `${x}px`, top: `${y}px`, width: `${r.width}px`, height: `${r.height}px` });
      put(box, pane.x, pane.y, pane);
      put(frame, frames[i].x - pane.x, frames[i].y - pane.y, frames[i]);
      box.append(frame);
      return box;
    }));
    const [{ x, y, width }] = frames, bar = shot.querySelector<HTMLElement>(".viewer-shot-bar");
    if (bar) Object.assign(bar.style, { left: `${x + width / 2}px`, top: `${Math.max(y - 38, 8)}px` });
  }

  /** The unfolded timeline covers the bottom of the view, over its whole width. */
  private makeWay(): void {
    const editor = document.querySelector(".viewer-editor");
    this.viewer.showTimelinePaths(!!editor);
    // A camera's picture makes way for the panel too, where there is room beside it.
    const dock = this.viewer.shotFrames().length > 0 ? document.querySelector("#viewer-ui .viewer-dock") : null;
    const side = dock ? Math.round(window.innerWidth - dock.getBoundingClientRect().left) : 0;
    this.viewer.cover(editor ? Math.round(window.innerHeight - editor.getBoundingClientRect().top) : 0, side < window.innerWidth / 2 ? side : 0);
  }

  private buildPanel(id: PanelName, s: ViewerState): HTMLElement {
    switch (id) {
      case "scene":
        return this.panelFrame(id, "Scene", sceneSummary(s), this.buildSceneBody(s), [
          ...(this.sceneMenu?.offered ? [menuButton("▾", "New, open, save, undo", () => [...this.sceneMenu!.entries(), ...this.undoEntries()])] : []),
          ...(s.interaction.edit ? [this.buildAddMenu()] : []),
        ], this.sceneMenu?.scene);
      case "display":
        return this.panelFrame(id, "Display", null, this.buildDisplayBody(s));
      case "split":
        return this.panelFrame(id, "Split view", null, this.buildSplitBody(s));
      case "physics":
        return this.panelFrame(id, "Physics", null, this.buildPhysicsBody(s.physics!));
      case "capture":
        return this.panelFrame(id, "Capture", null, this.buildCaptureBody(s));
    }
  }

  /** The rail: one button per panel; a click opens it (closing the other), or closes it. Under them, one
   *  per bar at the bottom, which shows or hides it and leaves the panel alone. */
  private buildRail(panels: typeof PANELS, s: ViewerState): HTMLElement {
    const rail = document.createElement("div");
    rail.className = "viewer-rail";
    rail.setAttribute("role", "toolbar");
    rail.setAttribute("aria-label", "Panels");
    rail.setAttribute("aria-orientation", "vertical");
    const button = ({ label, icon }: { label: string; icon: string }, on: boolean, press: () => void) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "viewer-rail-btn";
      btn.innerHTML = icon;
      btn.title = label;
      btn.setAttribute("aria-label", label);
      btn.setAttribute("aria-pressed", String(on));
      btn.addEventListener("click", press);
      rail.append(btn);
    };
    for (const p of panels) {
      button(p, this.open === p.id, () => {
        this.open = this.open === p.id ? null : p.id;
        this.render();
      });
    }
    const bars = BARS.filter((b) => b.shown(s) && s.ui[b.id]);
    if (bars.length > 0) {
      const line = document.createElement("div");
      line.className = "viewer-rail-line";
      rail.append(line);
    }
    for (const b of bars) {
      const on = s.ui[b.id] === true && (b.id !== "timeline" || !!s.timeline);
      button(b, on, () => {
        if (b.id === "timeline" && s.interaction.edit) this.editor.toggled(s.timeline?.spec ?? null, on); // none yet: it begins one
        // Shoot and Blast are the bar's: without it, nothing would say that a click breaks things.
        if (on && b.id === "simulation") this.viewer.setClickMode("select");
        this.viewer.configure({ ui: { [b.id]: on ? "hidden" : true } });
      });
    }
    return rail;
  }

  /** A panel: its title row (title, subtitle, actions such as the Scene "+") over a body
   *  that scrolls by itself — the only scroll box, so the panel never outgrows the window. */
  private panelFrame(
    id: PanelName,
    title: string,
    subtitle: string | null,
    body: HTMLElement,
    actions: HTMLElement[] = [],
    /** What it is called in place of its title, and whether that has changes to save. */
    named?: { name: string; unsaved: boolean }
  ): HTMLElement {
    const panel = document.createElement("div");
    panel.className = "viewer-panel";
    panel.dataset.panel = id;
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", title);
    const header = document.createElement("div");
    header.className = "viewer-header";
    const titles = document.createElement("div");
    titles.className = "viewer-titles";
    const titleEl = document.createElement("span");
    titleEl.className = "viewer-title";
    titleEl.textContent = (named?.unsaved ? "● " : "") + (named?.name || title);
    if (named?.unsaved) titleEl.title = "It has changes that are not saved";
    titles.append(titleEl);
    if (subtitle !== null) {
      const sub = document.createElement("span");
      sub.className = "viewer-sub";
      sub.textContent = subtitle;
      titles.append(sub);
    }
    header.append(titles, ...actions);
    panel.append(header, body);
    return panel;
  }

  /** Rewrite a physics status line, an object's or (``id`` null) the simulation's (the
   *  Viewer's onPhysics, while it runs). */
  setPhysicsStatus(id: string | null, status: string): void {
    this.physicsLines.get(id ?? "")?.(status);
  }

  /** The legends on screen, as text, to build them again only when they changed. */
  private legends = "";

  /** Show what the colors by data stand for, in each pane, as last drawn. */
  showLegends(anew = false): void {
    const legends = this.viewer.legends();
    const now = JSON.stringify(legends);
    if (now === this.legends && !anew) return;
    this.legends = now;
    document.querySelectorAll(".viewer-legend").forEach((el) => el.remove());
    if (!legends.some((rows) => rows.length > 0)) return;
    let panes = document.getElementById("viewer-panes");
    if (!panes) document.body.append((panes = buildPanes(1, false, null, null)));
    legends.forEach((rows, i) => rows.length > 0 && panes!.children[i]?.append(buildLegend(rows)));
  }

  /** The footer's frame rate (the Viewer's onFps); kept for the next rebuild. */
  setFps(fps: number | null): void {
    this.fps = fps;
    const el = document.querySelector<HTMLElement>(".viewer-fps");
    if (el) el.textContent = fpsText(fps);
  }

  /** Move a temporal item's playhead (the Viewer's onFrame, during playback), and its length when it changed. */
  setPlayhead(id: string, frame: number, frameCount?: number): void {
    this.playheads.get(id)?.(frame, frameCount);
  }

  /** How many panes. */
  private buildSplitRow(s: ViewerState): HTMLElement {
    return withKey(actionRow(
      "Split",
      choiceRow(
        Array.from({ length: MAX_PANES }, (_, i) => i + 1)
          .map((n) => ({ value: String(n), label: n === 1 ? "Off" : String(n), title: n === 1 ? "One view" : `${n} panes` })),
        String(s.split),
        (n) => this.viewer.setSplit(Number(n))
      ),
      "Panes side by side under one camera. Every item starts in all of them: the numbers beside it in the Scene list say which panes show it."
    ), "V");
  }

  /** The Split view panel: how many panes, and what each shows. */
  private buildSplitBody(s: ViewerState): HTMLElement {
    const body = document.createElement("div");
    body.className = "viewer-body";
    body.append(section("Panes", [this.buildSplitRow(s)]));
    if (s.split === 1) {
      body.append(hint("Compare items side by side, in up to four panes under one camera."));
      return body;
    }
    body.lastElementChild!.append(actionRow(
      "Each shows",
      choiceRow<SplitMode>([
        { value: "panes", label: "The view", title: "Every pane shows the whole view, smaller" },
        { value: "slices", label: "A slice", title: "One view over the whole window; each pane shows its own part of it" },
      ], s.splitMode, (mode) => this.viewer.setSplitMode(mode)),
      "The view: the same picture in every pane, side by side. A slice: one picture over the whole window, cut at the lines, so an item runs on from one pane into the next. Drag the lines to move the cuts."
    ));
    if (s.splitMode === "slices") {
      body.lastElementChild!.append(button("Reset slice sizes", "Make the slices equally wide again", () => placeLines(this.viewer.setSplitLines([])), true));
    }
    const rows = Array.from({ length: s.split }, (_, i) => i + 1).map((n) => {
      const row = document.createElement("div");
      row.className = "viewer-pane-row";
      const number = document.createElement("b");
      number.textContent = String(n);
      const shown = document.createElement("span");
      shown.textContent = s.items.filter((i) => i.visible && i.panes.includes(n)).map((i) => i.label).join(", ") || "Empty";
      shown.title = shown.textContent;
      row.append(number, shown, iconButton("✕", `Close pane ${n}`, () => this.viewer.closePane(n)));
      return row;
    });
    body.append(section("Shown in each", rows));
    if (s.items.length > 0) {
      body.append(hint("Choose the panes of an item with the numbers beside it in the Scene list. Shift-click: only that one."));
    }
    return body;
  }

  private buildDisplayBody(s: ViewerState): HTMLElement {
    const body = document.createElement("div");
    body.className = "viewer-body";

    // Show — scene-wide visibility toggles, only for content that exists.
    const toggles = document.createElement("div");
    toggles.className = "viewer-toggles";
    const toggle = (label: string, key: string, name: Parameters<Viewer["setGlobal"]>[0], on: boolean) =>
      withKey(checkbox(label, on, (v) => this.viewer.setGlobal(name, v)), key);
    if (s.hasPoints) {
      toggles.append(toggle("Points", "P", "points", s.points));
    }
    if (s.hasCameras) {
      toggles.append(toggle("Frustums", "F", "frustums", s.frustums), toggle("Images", "I", "images", s.images));
    }
    if (s.hasPoints || s.hasAssets) {
      toggles.append(toggle("Box", "B", "box", s.box));
    }
    toggles.append(toggle("Grid", "Shift+G", "grid", s.grid), toggle("Axes", "A", "axes", s.axes));
    if (s.hasMeshes) {
      const wire = checkbox("Wireframe", s.wireframe, (v) => this.viewer.setGlobal("wireframe", v));
      wire.title = "Draw mesh and ellipsoid triangles as wireframes";
      toggles.append(withKey(wire, "W"));
    }
    body.append(section("Show", [toggles]));

    // Lighting — scene-wide lighting switches (Studio rig + Shaded + Ambient + Tone mapping).
    const lighting = document.createElement("div");
    lighting.className = "viewer-toggles-stack";
    const studioCb = checkbox(
      "Studio lights",
      s.studio,
      (v) => this.viewer.setGlobal("studio", v),
      "Built-in key + hemisphere rig lighting meshes, ellipsoids, and material splats."
    );
    const shadedCb = checkbox(
      "Shaded",
      s.shaded,
      (v) => this.viewer.setGlobal("shaded", v),
      "Toggle PBR lighting vs. unlit base albedo across meshes and relit/material splats."
    );
    lighting.append(studioCb, withKey(shadedCb, "Shift+S"));
    if (s.hasLights) {
      const markersCb = checkbox(
        "Light markers",
        s.lightMarkers,
        (v) => this.viewer.setGlobal("lightMarkers", v),
        "Show or hide the colored spheres marking scene lights. Lights keep shining when hidden."
      );
      lighting.append(markersCb);
    }
    const skyboxCb = checkbox(
      "Show skybox",
      s.skybox,
      (v) => this.viewer.setGlobal("skybox", v),
      "Show the environment map behind the scene, instead of a solid color. Add one with + in the Scene panel; with none in the scene, it is a plain room."
    );
    lighting.append(skyboxCb);

    const ambientSlider = this.keyable(null, "ambient", s.ambient, (v) => this.viewer.setAmbient(v), (now, change) =>
      slider("Ambient", 0, 2, 0.05, now, change, {
        reset: DEFAULT_AMBIENT,
        info: "Environment IBL strength for reflections and fill light across meshes and material splats.",
      }));
    const tmCopy: Record<ToneMappingMode, { label: string; title: string }> = {
      none: { label: "None", title: "No tone mapping — linear radiance clips directly at 1.0" },
      aces: { label: "ACES", title: "ACES filmic tone mapping — rolls off bright HDR highlights smoothly" },
      agx: { label: "AgX", title: "AgX: bright colors fade to white, softly, as on film" },
      neutral: { label: "Neutral", title: "Khronos PBR Neutral: colors stay as they are, but for the brightest" },
    };
    const tmRow = actionRow(
      "Tone mapping",
      choiceRow(TONE_MAPPING_MODES.map((value) => ({ value, ...tmCopy[value] })), s.toneMapping, (m) =>
        this.viewer.setToneMapping(m)
      ),
      "Maps bright HDR lighting into screen colors. None clips directly at 1.0; the others roll off highlights smoothly."
    );
    const exposure = slider("Exposure", -4, 4, 0.1, s.exposure, (v) => this.viewer.setExposure(v), {
      reset: 0, format: (v) => `${v > 0 ? "+" : ""}${+v.toFixed(1)}`,
      info: "How bright the whole picture is, in stops: +1 is twice as bright, -1 half.",
    });
    body.append(section("Lighting", [lighting, ambientSlider, exposure, tmRow]));

    // Gaussians — how 3DGS assets are drawn; only when the scene holds one.
    if (s.hasSplat) {
      const modes = SPLAT_RENDER_MODES.map((value) => ({ value, ...SPLAT_MODE_COPY[value] }));
      body.append(
        section(
          "Gaussians",
          [choiceRow(modes, s.splatMode, (mode) => this.viewer.setSplatMode(mode))],
          "Switch 3DGS rendering between sorted Splats, solid oriented Ellipsoids, or lightweight Point centers (press E)."
        )
      );
    }

    if (s.items.some((i) => i.frameCount > 0)) {
      // One rate & mode for every temporal item: each owns its playhead, but they share a
      // clock, which keeps the per-item rows to a scrubber and a play button.
      const playOpts: Array<{ value: PlaybackMode; label: string; title: string }> = [
        { value: "loop", label: "Loop", title: "Wrap back to the first frame at the end" },
        { value: "bounce", label: "Bounce", title: "Ping-pong forward and backward cleanly" },
      ];
      const playRow = actionRow(
        "Direction",
        choiceRow(playOpts, s.playbackMode, (m) => this.viewer.setPlaybackMode(m)),
        "Loop wraps back to frame 1; Bounce reverses cleanly at both ends."
      );
      body.append(section("Playback", [
        slider("Playback FPS", 1, 60, 1, s.playbackFps, (v) => this.viewer.setPlaybackFps(v)),
        playRow,
        ...(s.items.some((i) => i.clips || i.animates) ? [checkbox(
          "Interpolate",
          s.interpolate,
          (on) => this.viewer.setInterpolate(on),
          "Draw animations between their frames while playing, for smooth motion at any rate. Sequences of files still step."
        )] : []),
        ...(s.items.filter((i) => i.frameCount > 0).length > 1 ? [checkbox(
          "Link timelines",
          s.linkTimelines,
          (on) => this.viewer.setLinkTimelines(on),
          "Play, pause and scrub every sequence together, on the same frame. A shorter one stays on its last."
        )] : []),
      ]));
    }

    // View — orientation, following a simulation, reset.
    const view: HTMLElement[] = [
      withKey(checkbox(
        "Upright Y-up",
        s.orientation === "upright",
        (on) => this.viewer.setOrientation(on ? "upright" : "raw"),
        "Flips COLMAP's +Y-down world frame 180° around X so scenes stand upright."
      ), "U"),
    ];
    if (!s.ui.panels.includes("split")) view.push(this.buildSplitRow(s)); // a page from before that panel
    if (s.physics) {
      const follow = checkbox(
        "Follow the pieces",
        s.physics.follow,
        (on) => this.viewer.setPhysicsFollow(on),
        "Ease the camera toward the object last acted on while its physics pieces move."
      );
      view.push(follow);
    }
    view.push(withKey(button("Fit view", "Bring the whole scene into view", () => this.viewer.resetView(), true), "Home"));
    body.append(section("View", view));

    // Camera — projection (Persp/Ortho), perspective FOV, and roll about the view axis.
    const projOptions: Array<{ value: ProjectionMode; label: string; title: string }> = [
      { value: "perspective", label: "Persp", title: "Perspective projection (5 toggles)" },
      { value: "orthographic", label: "Ortho", title: "Orthographic projection, no foreshortening (5 toggles)" },
    ];
    const projRow = actionRow(
      "Projection",
      choiceRow(projOptions, s.projection, (m) => this.viewer.setProjection(m)),
      "Perspective uses a realistic camera lens; Orthographic removes foreshortening (press 5)."
    );
    const isOrtho = s.projection === "orthographic";
    const fovSlider = slider("Field of view", 20, 90, 1, s.fov, (v) => this.viewer.setFov(v),
      { format: (v) => `${v}°`, reset: DEFAULT_FOV, disabled: isOrtho });
    if (isOrtho) {
      fovSlider.title = "Applies in Perspective mode (press 5 to switch)";
    }
    const lens = section("Camera", [
      projRow,
      fovSlider,
      slider("Roll", -180, 180, 1, s.roll, (v) => this.viewer.setRoll(v), { format: (v) => `${v}°`, reset: 0 }),
      button(
        "Default lens",
        "Field of view and roll back to their defaults",
        () => {
          this.viewer.resetCamera();
          this.render(); // a click, not a keystroke — re-reading the sliders is safe
        },
        true
      ),
    ]);
    // A slider has taken the view from the timeline's camera: once it is let go, the way back is shown.
    if (s.timeline?.view === "camera") lens.addEventListener("change", () => this.render());
    body.append(lens);

    return body;
  }

  /**
   * The Physics panel, while the scene holds a chunked object (an .npz from
   * GenerativeReconstruction's export_chunks.py): the World every object shares (so they
   * collide; a split view has one per pane). Its clock is the playback bar; each object's own controls
   * are in its Inspector (Scene).
   */
  private buildPhysicsBody(p: PhysicsView): HTMLElement {
    const gravity = slider("Gravity", 0, 20, 0.1, p.gravity, (v) => this.viewer.setPhysicsGravity(v),
      {
        format: (v) => `${v.toFixed(1)} m/s²`,
        reset: EARTH_GRAVITY,
        info: "Moon 1.6, Mars 3.7, Earth 9.8 m/s². Welds keep the strength calibrated under Earth gravity.",
      });
    const body = document.createElement("div");
    body.className = "viewer-body";
    const floor = checkbox(
      "Floor at the scene's bottom",
      p.floor,
      (on) => this.viewer.setPhysicsFloor(on),
      "Places an endless ground plane under the scene. Off: anything falling past the bottom is lost."
    );
    // The scene's unit on a log scale, 1 mm to 1 km: COLMAP's units are arbitrary, the physics'
    // are metres.
    const unit = slider("Scene unit", -3, 3, 0.1, Math.log10(p.unit), (v) => this.viewer.setPhysicsUnit(10 ** v),
      {
        format: (v) => `${Number((10 ** v).toPrecision(2))} m`,
        parse: (t) => Math.log10(parseFloat(t)),
        reset: 0,
        info: "How many metres one scene unit represents (gravity, drop heights, and shot speeds run in metres).",
      });
    body.append(section("World", [gravity, floor, unit]));
    return body;
  }

  /** The simulation's playback bar (bottom centre): play / pause, restore every object, its
   *  line (updated in place), the speed (a button cycling through SPEEDS) and the click mode. */
  private buildTransport(p: PhysicsView, clickMode: ClickMode): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "viewer-transport";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Simulation");
    const status = document.createElement("span");
    status.className = "viewer-transport-line";
    status.textContent = p.status;
    this.physicsLines.set("", (now) => {
      status.textContent = now;
    });
    const hint = document.createElement("span"), lines = document.createElement("div");
    hint.className = "viewer-transport-hint";
    hint.textContent = p.timed ? "It plays with the timeline" : CLICK_MODES.find((m) => m.value === clickMode)!.hint;
    lines.className = "viewer-transport-lines";
    lines.append(status, hint);
    if (p.timed) {
      bar.append(lines);
      return bar;
    }
    const busy = p.objects.some((o) => o.busy);
    const play = document.createElement("button");
    play.className = "viewer-iconbtn";
    play.innerHTML = p.running ? ICON_PAUSE : ICON_PLAY;
    play.title = p.running ? "Pause the simulation" : "Play the simulation (the first time calibrates every object's welds)";
    play.addEventListener("click", () => this.viewer.playPhysics(!p.running));
    const restore = document.createElement("button");
    restore.className = "viewer-iconbtn";
    restore.innerHTML = ICON_RESTORE;
    restore.title = "Restore all: every object back to rest, whole";
    restore.addEventListener("click", () => this.viewer.resetPhysics());
    play.disabled = restore.disabled = busy;
    const speed = document.createElement("button");
    speed.className = "viewer-scale-btn viewer-transport-speed";
    speed.textContent = `${p.speed}×`;
    speed.title = "Speed: slow motion runs the same steps, fewer a second (click for the next)";
    speed.addEventListener("click", () => {
      this.viewer.setPhysicsSpeed(SPEEDS[(SPEEDS.indexOf(p.speed) + 1) % SPEEDS.length]);
      this.render();
    });
    const mode = choiceRow(CLICK_MODES, clickMode, (m) => this.viewer.setClickMode(m));
    mode.setAttribute("aria-label", "Click mode");
    bar.append(play, restore, speed, lines, mode);
    return bar;
  }

  /** The Inspector's Physics section: whether the item takes part (Off / Static / Dynamic, or a
   *  breakable object's Off / Breakable) and, while it does, its line (updated in place), its
   *  collision shape on demand, and — dynamic — Drop / Restore and the drop height, — breakable —
   *  glue, shatter and the presets. The first action calibrates every
   *  object's welds (~7 simulated seconds each, with progress on its line). */
  private buildPhysicsSection(sceneItem: SceneItem, item: PhysicsItem | undefined): HTMLElement {
    const { mode, modes, shape } = sceneItem.physics!;
    const labels: Record<PhysicsMode, string> = {
      off: "Off",
      static: "Static",
      dynamic: sceneItem.type === "physics" ? "Breakable" : "Dynamic",
    };
    const titles: Record<PhysicsMode, string> = {
      off: "Not in the physics: nothing hits it",
      static: "An environment: it stops what falls on it, and never moves",
      dynamic: sceneItem.type === "physics" ? "Welded chunks that break apart" : "A solid body: it falls, and shots push it",
    };
    const modeRow = choiceRow(modes.map((m) => ({ value: m, label: labels[m], title: titles[m] })), mode,
      (m) => this.viewer.setPhysicsMode(sceneItem.id, m));
    if (!item) {
      return section("Physics", [modeRow]);
    }
    const showShape = checkbox(
      "Show collision shape",
      shape,
      (on) => this.viewer.setPhysicsShape(sceneItem.id, on),
      "Draw the voxelized rigid-body collision boxes as a wireframe."
    );
    const line = hint(item.status);
    this.physicsLines.set(item.id, (status) => {
      line.textContent = status;
    });
    const height = () => this.dropHeights.get(item.id) ?? 3;
    const run = (action: PhysicsAction) => () => this.viewer.runPhysics(item.id, action, height());
    const drop = button("Drop", "Lift it to the drop height, tilted, and let it fall", run("drop"));
    const reset = button("Restore", "This object back to rest, whole, where it is placed", run("reset"), true);
    const row = document.createElement("div");
    row.className = "viewer-scale-row";
    row.append(drop, reset);
    const heightRow = slider("Drop height", 0, 4, 0.1, height(), (v) => {
      this.dropHeights.set(item.id, v);
    }, { format: (v) => `${v} m`, reset: 3 });
    // Glue on a log scale (0.3x to 300x the load each weld carries at rest): the object
    // stands above 1x; shatter's top step is "off".
    const glue = slider("Glue", -0.5, 2.5, 0.05, Math.log10(item.strength),
      (v) => this.viewer.setPhysicsStrength(item.id, 10 ** v),
      {
        format: (v) => `${fmtGlue(10 ** v)}×`,
        parse: (t) => Math.log10(parseFloat(t)),
        reset: 1,
        info: "Weld breaking threshold as a multiple of each joint's settled rest load (below 1× crumbles).",
      });
    const shatterTop = 10.5;
    const shatter = slider("Shatter above", 1, shatterTop,
      0.5, Math.min(item.shatterSpeed, shatterTop),
      (v) => this.viewer.setPhysicsShatterSpeed(item.id, v >= shatterTop ? Number.POSITIVE_INFINITY : v),
      {
        format: (v) => (v >= shatterTop ? "off" : `${v} m/s`),
        parse: (t) => (/off/i.test(t) ? shatterTop : parseFloat(t)),
        reset: shatterTop,
        info: "Chunks impacted faster than this speed break loose immediately (brittle fracture).",
      });
    const presets = document.createElement("div");
    presets.className = "viewer-scale-row";
    const presetCopy: Array<[PhysicsPreset, string, string]> = [
      ["shatter", "Shatter", "Brittle, dropped from 3 m"],
      ["explode", "Explode", "A blast at its middle"],
      ["volley", "Volley", "Five shots through it from here"],
      ["crumble", "Crumble", "The glue vanishes"],
    ];
    const actions = [drop, reset];
    for (const [name, label, title] of presetCopy) {
      const b = document.createElement("button");
      b.className = "viewer-scale-btn";
      b.textContent = label;
      b.addEventListener("click", () => this.viewer.physicsPreset(item.id, name));
      b.title = `${title} (from rest, default glue)`;
      presets.append(b);
      actions.push(b);
    }
    for (const b of actions) {
      b.disabled = item.busy;
    }
    if (!item.dynamic) {
      return section("Physics", [modeRow, line, showShape]);
    }
    const { timed } = this.viewer.getState().physics!, by = timed ? [] : [row, heightRow];
    const events = this.viewer.sceneTimeline ? [this.eventsRow(item)] : [];
    if (!item.breakable) {
      return section("Physics", [modeRow, line, ...by, ...events, showShape]);
    }
    return section("Physics", [modeRow, line, ...by, glue, shatter, ...(timed ? [] : [presets]), ...events, showShape]);
  }

  /** What the timeline can have happen to an item in the physics: a key each, at the playhead. */
  private eventsRow({ id, breakable }: PhysicsItem): HTMLElement {
    const wrap = document.createElement("div"), row = document.createElement("div");
    row.className = "viewer-scale-row";
    row.append(...EVENTS.filter(({ value }) => breakable || value !== "crumble").map(({ value, label, title }) =>
      button(label, `Add a key at the playhead: ${title[0].toLowerCase()}${title.slice(1)}. The simulation then plays with the timeline`, () => this.viewer.addPhysicsKey(id, value), true)));
    wrap.append(hint("On the timeline, at the playhead:"), row);
    return wrap;
  }

  /**
   * The Capture panel: saving the scene as files, once it holds something. The
   * point-gap switch applies to both captures, so it heads the panel; each capture
   * kind is a sub-menu of its own (video only for a reconstruction with a camera
   * path to fly, i.e. two cameras or more).
   */
  private buildCaptureBody(s: ViewerState): HTMLElement {
    const body = document.createElement("div");
    body.className = "viewer-body";

    // "Fill point gaps" changes both captures, and only where there are points to fill: one
    // setting, shown in each capture it affects.
    const hasPoints = s.hasPoints || s.hasPointCloud;
    const fill = (): HTMLElement[] => {
      if (!hasPoints) {
        return [];
      }
      const row = checkbox(
        "Fill point gaps",
        s.adaptivePointSize,
        (on) => this.viewer.setAdaptivePointSize(on),
        "Sizes points in world units by each cloud's local spacing so surfaces stay filled in high-res captures."
      );
      return [row];
    };

    // Image — save a PNG of the current view at 1×/2×/4× resolution.
    const scales = scaleButtons(
      [1, 2, 4],
      (sc) => `Save a PNG of the current view at ${sc}× resolution`,
      (sc) => this.viewer.saveViewpoint(sc)
    );
    const open = this.captureOpen;
    body.append(
      subsection("Image", open.image, (o) => (open.image = o), [...fill(), actionRow("Save PNG at", scales)])
    );

    // A reconstruction's photo is one of them while the view looks through it.
    const shots: CameraChoice[] = s.items.filter((i) => i.type === "camera").map(({ id, label }) => ({ camera: id, label }));
    if (s.look && typeof s.look.camera !== "string") shots.push(s.look);
    if (shots.length > 0) body.append(subsection("Cameras", open.cameras, (o) => (open.cameras = o), [...fill(), ...this.buildCamerasRows(shots, s.split)]));

    // Camera fly-through — only a reconstruction with a camera path to fly; otherwise say so.
    const withPath = s.items.filter((i) => i.cameraCount > 1);
    const rows = withPath.length > 0
      ? [...fill(), ...this.buildVideoRows(withPath, s.split)]
      : [hint("Needs a reconstruction with two cameras or more: the video flies through them.")];
    body.append(subsection("Camera fly-through", open.video, (o) => (open.video = o), rows));

    if (s.timeline) {
      // The timeline, once: a video that loops. The current view, or the timeline's own camera.
      const sizes = document.createElement("div");
      sizes.className = "viewer-scale-row";
      for (const [label, width, height] of [["9:16", 1080, 1920], ["1:1", 1080, 1080], ["16:9", 1920, 1080]] as const) {
        const b = document.createElement("button");
        b.className = "viewer-scale-btn";
        b.textContent = label;
        b.title = `Render the timeline once as a ${width}×${height} video${isTouchOnly() ? "" : " (Esc cancels)"}`;
        b.addEventListener("click", () => void this.viewer.renderTimeline({ width, height, fps: this.timelineFps }));
        sizes.append(b);
      }
      body.append(subsection("Timeline", open.timeline, (o) => (open.timeline = o), [
        slider("Video FPS", 1, 60, 1, this.timelineFps, (n) => (this.timelineFps = n)), actionRow("Render at", sizes),
      ]));
    }

    return body;
  }

  /** A picture with each camera that is ticked. */
  private buildCamerasRows(shots: CameraChoice[], split: number): HTMLElement[] {
    const { stills } = this, key = (camera: CameraRef) => JSON.stringify(camera);
    const ticked = () => shots.map((s) => s.camera).filter((camera) => !stills.without.has(key(camera)));
    const scales = scaleButtons([1, 2, 4], (sc) => `Save a PNG with each of these cameras, at ${sc}× the size of its picture; several come as one .zip`,
      (sc) => void this.viewer.renderCameras(ticked(), { scale: sc, transparent: stills.transparent, apart: stills.apart }));
    const ready = () => scales.querySelectorAll("button").forEach((b) => (b.disabled = ticked().length === 0));
    ready();
    return [
      ...shots.map(({ camera, label }) => checkbox(label, !stills.without.has(key(camera)), (on) => {
        if (on) stills.without.delete(key(camera));
        else stills.without.add(key(camera));
        ready();
      })),
      checkbox("Transparent background", stills.transparent, (on) => (stills.transparent = on)),
      ...(split > 1 ? [checkbox("A file per pane", stills.apart, (on) => (stills.apart = on), "Each pane's picture on its own, whole; else one picture of them all.")] : []),
      actionRow("Save PNG at", scales),
    ];
  }

  /**
   * The Camera fly-through sub-menu: fly through a reconstruction's cameras (in image-name
   * order) and save the video. Settings live on the panel; the scale buttons start it.
   */
  private buildVideoRows(withPath: SceneItem[], split: number): HTMLElement[] {
    const v = this.video;
    if (!withPath.some((i) => i.id === v.item)) {
      v.item = withPath[0].id;
    }
    const rows: HTMLElement[] = [];
    if (withPath.length > 1) {
      rows.push(
        choiceRow(
          withPath.map((i) => ({ label: i.label, value: i.id, title: `${i.cameraCount} cameras` })),
          v.item,
          (id) => (v.item = id)
        )
      );
    }
    rows.push(
      slider("Frames per camera", 1, 30, 1, v.framesPerCamera, (n) => (v.framesPerCamera = n)),
      slider("Video FPS", 1, 60, 1, v.fps, (n) => (v.fps = n)),
      checkbox("Loop back to the first camera", v.loop, (on) => (v.loop = on)),
      checkbox("Override field of view", v.overrideFov, (on) => {
        v.overrideFov = on;
        this.render(); // a click: show or hide the FOV slider
      })
    );
    if (v.overrideFov) {
      const fov = slider("Field of view", 10, 120, 1, v.fov, (n) => (v.fov = n), { format: (n) => `${n}°` });
      fov.title = "Vertical field of view of the video";
      rows.push(fov);
    }
    // Touch has the status pill's Cancel button; a keyboard has Esc.
    const cancel = isTouchOnly() ? "" : " (Esc cancels)";
    const scales = scaleButtons(
      [1, 2],
      (sc) => `Render the camera path at ${sc}× the cameras' image size${split > 1 ? ", in each pane" : ""}; frustums are hidden while it runs${cancel}`,
      (sc) => {
        const { item: itemId, framesPerCamera, fps, loop } = v;
        const fov = v.overrideFov ? v.fov : undefined;
        void this.viewer.renderCameraPath({ itemId, framesPerCamera, fps, loop, fov, scale: sc });
      }
    );
    rows.push(actionRow("Render at", scales));
    return rows;
  }

  /**
   * A 3-segment glass switcher (light/dark/dim) with a sliding thumb, modeled on
   * the reference "Liquid Glass Switcher". It updates in place (no panel
   * re-render) and drives Viewer.setTheme, which retones the CSS palette + the
   * 3D viewport via `body[data-viewer-theme]`.
   */
  private buildThemeSwitcher(s: ViewerState): HTMLElement {
    const opts: { val: ThemeName; label: string; icon: string }[] = [
      { val: "light", label: "Light", icon: ICON_LIGHT },
      { val: "dark", label: "Dark", icon: ICON_DARK },
      { val: "dim", label: "Dim", icon: ICON_DIM },
    ];

    const seg = document.createElement("div");
    seg.className = "viewer-seg";
    seg.dataset.active = s.theme; // positions the thumb via CSS
    seg.setAttribute("role", "radiogroup");
    seg.setAttribute("aria-label", "Theme color scheme");

    const thumb = document.createElement("div");
    thumb.className = "viewer-seg-thumb";
    thumb.setAttribute("aria-hidden", "true");
    seg.append(thumb);

    for (const o of opts) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "viewer-seg-opt";
      btn.innerHTML = o.icon;
      btn.title = `${o.label} theme`;
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-label", o.label);
      btn.setAttribute("aria-checked", String(o.val === s.theme));
      btn.addEventListener("click", () => {
        if (seg.dataset.active === o.val) {
          return;
        }
        seg.dataset.active = o.val; // slides the thumb (CSS transition)
        seg
          .querySelectorAll(".viewer-seg-opt")
          .forEach((el) => el.setAttribute("aria-checked", String(el === btn)));
        // Replay the squish each switch (independent `scale`, like the reference).
        thumb.classList.remove("squish");
        void thumb.offsetWidth; // reflow so the animation restarts
        thumb.classList.add("squish");
        this.viewer.setTheme(o.val);
      });
      seg.append(btn);
    }
    return seg;
  }

  /** A new text, on the selected item where one can have it. */
  private addText(): void {
    const { items, selected } = this.viewer.getState(), on = items.find((i) => i.id === selected);
    this.viewer.addText({ item: on && canHaveText(on) ? on.id : null, select: true });
  }

  /** The Scene panel's "+" add menu (its header's action). */
  private buildAddMenu(): HTMLElement {
    // One entry per loadable kind. The asset entries differ only in how the host
    // filters its file picker — what a file actually is comes from the file itself
    // (a .ply is a mesh, a point cloud or a splat, by what is in it), so a "wrong"
    // entry still loads it.
    const add = (run: () => void) => () => this.viewer.adding(run); // to undo
    return menuButton("+", "Add to scene", [
      { label: "COLMAP", title: "A reconstruction: its cameras, images and points", onClick: () => this.viewer.requestAdd("colmap") },
      // The same, zipped — only where the host can unzip (a phone can't pick the
      // project folder its model and images span).
      ...(this.options.archives
        ? [{ label: "COLMAP (zip)", title: "A reconstruction in one .zip file", onClick: () => this.viewer.requestAdd("archive") }]
        : []),
      { label: "Mesh", title: "A mesh from a file", onClick: () => this.viewer.requestAdd("mesh") },
      { label: "Point cloud", title: "A point cloud from a .ply file", onClick: () => this.viewer.requestAdd("cloud") },
      { label: "3DGS", title: "3D Gaussian splats from a file", onClick: () => this.viewer.requestAdd("splat") },
      { label: "Tracks", title: "3D point tracks, a voxel grid, or another NumPy asset", onClick: () => this.viewer.requestAdd("tracks") },
      { label: "Picture or video", title: "A picture or a video, on a flat plane", onClick: () => this.viewer.requestAdd("picture") },
      // Every asset in a folder, as one temporal item — a per-frame capture, and the
      // way in where a host's file dialog can't select several files at once.
      { label: "Asset folder", title: "Every asset in a folder, such as the frames of a sequence", onClick: () => this.viewer.requestAdd("assetFolder") },
      // Need no file: shapes (one unit, sized by the item's scale), and scene lights for meshes,
      // ellipsoids, and relit/material splats.
      ...PRIMITIVE_SHAPES.map((shape) => ({
        label: shapeName(shape),
        title: `A ${shape}, to size, place and color`,
        onClick: add(() => this.viewer.addPrimitive({ shape, select: true })),
      })),
      { label: "Group", title: "An empty item to attach others to: they move, turn, resize, show and hide with it", onClick: add(() => this.viewer.addEmptyGroup({ select: true })) },
      { label: "Camera", title: "Keeps the current view as a shot, with a picture size of its own", onClick: add(() => this.viewer.addCamera({ select: true })) },
      { label: "Section", title: "Cuts the scene open: a box, or a plane, with nothing drawn on one side of it", onClick: add(() => this.viewer.addSection({ select: true })) },
      { label: "Text", title: "A label in the scene, on the selected item if there is one", onClick: add(() => this.addText()) },
      { label: "String of lights", title: "Glowing bulbs along a path; they light nothing themselves", onClick: add(() => this.viewer.addLightString({ select: true })) },
      { label: "Point light", title: "A light that shines in all directions", onClick: add(() => this.viewer.addLight({ kind: "point", select: true })) },
      { label: "Sun light", title: "Parallel light from far away", onClick: add(() => this.viewer.addLight({ kind: "directional", select: true })) },
      { label: "Spot light", title: "A cone of light", onClick: add(() => this.viewer.addLight({ kind: "spot", select: true })) },
      // A preset to begin with; its Inspector has the others, and loads a file.
      { label: "Environment", title: "What lights the scene from all around: a preset or an .hdr / .exr file", onClick: add(() => this.viewer.addEnvironment({ select: true })) },
    ]);
  }

  /** Undo and redo, with what they do: on a touch screen there are no keys for it. */
  private undoEntries(): MenuEntry[] {
    const { undoLabel, redoLabel, interaction } = this.viewer.getState();
    if (!interaction.edit) return [];
    return [
      ...(undoLabel ? [{ label: `Undo ${undoLabel}`, title: "Take the last change back", key: "Ctrl+Z", onClick: () => void this.viewer.undo() }] : []),
      ...(redoLabel ? [{ label: `Redo ${redoLabel}`, title: "Do again what was undone last", key: "Ctrl+Shift+Z", onClick: () => void this.viewer.redo() }] : []),
    ];
  }

  private buildSceneBody(s: ViewerState): HTMLElement {
    const body = document.createElement("div");
    body.className = "viewer-body";

    if (s.items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "viewer-scene-empty";
      empty.textContent = "Empty — drop or add a reconstruction or asset";
      body.append(empty);
      return body;
    }

    const byId = new Map(s.items.map((i) => [i.id, i])), parentOf = (id: string) => byId.get(id)?.parent ?? null;
    const holds = new Set(s.items.map((i) => i.parent));
    if (s.selected !== this.lastSelected && s.selected) {
      for (const id of above(s.selected, parentOf)) if (this.folds.get(id) === false) this.folds.delete(id);
    }
    this.lastSelected = s.selected;
    const photos = (item: SceneItem) => item.cameraCount > 0 && s.interaction.select;
    const anyFolds = s.items.some((i) => photos(i) || holds.has(i.id));
    const rows = new Map<string, HTMLElement>(); // those in sight
    for (const { item, depth } of asTree(s.items, parentOf)) {
      const up = above(item.id, parentOf);
      if (up.some((id) => this.folds.get(id) === false)) continue;
      const row = document.createElement("div");
      row.className = "viewer-scene-item";
      rows.set(item.id, row);
      // Under it, what is of it is as deep.
      const add = (element: HTMLElement) => {
        if (depth > 0) element.style.setProperty("--depth", String(Math.min(depth, MAX_INDENT)));
        body.append(element);
      };
      const label = document.createElement("span");
      label.className = "label";
      label.textContent = item.label;
      label.title = itemTitle(item);
      const kind = document.createElement("span");
      kind.className = "kind";
      kind.innerHTML = TYPE_ICONS[item.type];
      kind.title = ITEM_TYPE_LABELS[item.type];
      kind.setAttribute("role", "img");
      kind.setAttribute("aria-label", ITEM_TYPE_LABELS[item.type]);

      // A click on the row (not on one of its buttons) selects it for the Inspector, or
      // deselects it; so does Enter on the focused label. With Ctrl it joins what is selected, with Shift all from there to it.
      const selected = s.selection.includes(item.id);
      row.classList.toggle("selected", selected);
      if (s.interaction.select) {
        label.tabIndex = 0;
        label.setAttribute("role", "button");
        label.setAttribute("aria-pressed", String(selected));
        const select = (e: MouseEvent | KeyboardEvent) => {
          if (e.ctrlKey || e.metaKey) this.viewer.toggleItem(item.id);
          else if (e.shiftKey && s.selected !== null && rows.has(s.selected)) {
            const listed = [...rows.keys()], from = listed.indexOf(s.selected), to = listed.indexOf(item.id);
            const range = listed.slice(Math.min(from, to), Math.max(from, to) + 1).filter((id) => id !== s.selected);
            this.viewer.select([...s.selection.filter((id) => id !== s.selected), ...range, s.selected]); // which the next range starts from too
          } else this.viewer.selectItem(selected && s.selection.length === 1 ? null : item.id);
        };
        row.addEventListener("click", (e) => {
          if (!(e.target as HTMLElement).closest("button, input")) {
            select(e);
          }
        });
        label.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            select(e);
          }
        });
      } else {
        row.classList.add("static"); // nothing to select: no pointer, no highlight
      }

      if (anyFolds) row.append(photos(item) || holds.has(item.id) ? this.foldButton(item, holds.has(item.id)) : foldGap());
      row.append(this.visibilityToggle(item));
      if (s.split > 1) {
        row.append(this.paneChips(item, s.split));
        if (!item.panes.some((n) => n <= s.split)) {
          row.classList.add("nowhere");
          label.title += "\nIn no pane: click a number to show it there";
        }
      }
      const hiddenBy = up.find((id) => byId.get(id)?.visible === false);
      if (hiddenBy) {
        row.classList.add("nowhere");
        label.title += `\nHidden with ${byId.get(hiddenBy)!.label}`;
      }
      row.append(label, kind);
      if (item.off) {
        const dimmed = document.createElement("span");
        dimmed.className = "kind temporal";
        dimmed.textContent = "off";
        dimmed.title = item.off;
        row.append(dimmed);
      }
      if (item.frameCount > 0) {
        // What marks an item as temporal in the Scene list.
        const frames = document.createElement("span");
        frames.className = "kind temporal";
        frames.textContent = `⏱ ${item.frameCount}`;
        frames.title = `Temporal item — ${item.frameCount} frames`;
        row.append(frames);
      }
      // Shown on hover / keyboard focus (styles.ts), so a list of items reads calmly.
      if (s.interaction.edit) {
        const actions = document.createElement("span");
        actions.className = "viewer-scene-actions";
        actions.append(
          iconButton("✎", "Rename", () => this.startRename(label, item)),
          iconButton("✕", item.type === "group" && holds.has(item.id) ? "Remove, with what is in it" : "Remove", () => this.viewer.discardItems([item.id]))
        );
        row.append(actions);
      }
      add(row);
      if (photos(item) && this.folds.get(item.id)) add(this.buildPhotos(item, s));
      if (item.frameCount > 1 && !item.driven) add(this.buildTimeline(item));
    }
    if (s.interaction.edit) this.makeDraggable(body, rows, parentOf, s);
    const selected = s.items.find((i) => i.id === s.selected);
    if (s.selection.length > 1) body.append(this.buildSelection(s));
    else if (selected) {
      body.append(this.buildInspector(selected, s));
    }
    return body;
  }

  /** Rows can be dragged: a selected one with all that is selected. */
  private makeDraggable(body: HTMLElement, rows: ReadonlyMap<string, HTMLElement>, parentOf: ParentOf, { selection }: ViewerState): void {
    dragRows(body, {
      rows, parentOf,
      dragged: (id) => (!selection.includes(id) ? [id] : topmost([...rows.keys()].filter((i) => selection.includes(i)), parentOf)),
      can: (ids, parent) => this.viewer.canPlace(ids, parent),
      start: () => {
        hideTooltip();
        this.dragging = true;
      },
      end: (drop) => {
        this.dragging = false;
        if (drop && this.viewer.settings.interaction.edit) this.viewer.placeInList(drop.ids, drop.parent, drop.before);
        if (this.stale) this.render();
      },
    });
  }

  /** Shows and hides what is under an item's row: a reconstruction's photos, and what is attached to it, which shows until
   *  it is folded away. */
  private foldButton({ id, label, cameraCount }: SceneItem, holds: boolean): HTMLButtonElement {
    const open = this.folds.get(id) ?? (holds && cameraCount === 0);
    const what = [cameraCount > 0 && `its ${cameraCount} photos`, holds && "what is attached to it"].filter(Boolean).join(" and ");
    const fold = iconButton(open ? "▾" : "▸", `${open ? "Hide" : "Show"} ${what}`, () => {
      this.folds.set(id, !open);
      this.render();
    });
    fold.classList.add("viewer-fold");
    fold.setAttribute("aria-expanded", String(open));
    fold.setAttribute("aria-label", `Under ${label}`);
    return fold;
  }

  private buildPhotos({ id }: SceneItem, { look }: ViewerState): HTMLElement {
    const through = look && typeof look.camera !== "string" && look.camera.item === id ? look.camera.image : null;
    return photoRows(this.viewer.photosOf(id), through, (image) => {
      if (image === through) this.viewer.lookThrough(null);
      else this.viewer.openPhoto({ item: id, image });
    });
  }

  /**
   * The Inspector, under the Scene list: what the selected item is, its placement, and (a
   * chunked object) its physics. Every per-item setting lives here.
   */
  private buildInspector(item: SceneItem, s: ViewerState): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "viewer-inspector";
    wrap.setAttribute("role", "region");
    wrap.setAttribute("aria-label", `${item.label}: inspector`);
    const head = document.createElement("div");
    head.className = "viewer-inspector-head";
    const name = document.createElement("div");
    name.className = "viewer-inspector-name";
    name.textContent = item.label;
    const what = document.createElement("div");
    what.className = "viewer-inspector-type";
    const [{ contents, problems }] = this.viewer.report([item.id]);
    what.textContent = [itemDescription(item), ...describeContents(contents)].join(" · ");
    head.title = itemTitle(item);
    head.append(name, what, ...problems.map(({ message }) => {
      const problem = document.createElement("div");
      problem.className = "viewer-inspector-problem";
      problem.textContent = message;
      return problem;
    }));
    const gizmo = this.gizmoRow(s,
      item.text ? "A text always faces the view" : item.shot ? "It turns to what it looks at (Look at, below)" : "A point light has no orientation",
      item.text ? "A text's size is below, in pixels" : ["light", "camera"].includes(item.kind)
        ? `A ${item.kind} has no size`
        : "A breakable object's welds are calibrated to its size: turn its physics Off to scale it");
    wrap.append(head);
    if (s.interaction.edit && !item.environment) {
      wrap.append(section("Placement", [gizmo, this.buildTransformEditor(item, s.positionStep, s.rotateLocked, s.scaleLocked), ...this.attachmentRows(item, s.items)]));
    }
    if (item.appearance && s.interaction.edit) {
      wrap.append(this.buildAppearanceSection(item.id, item.appearance));
    }
    if (item.text && s.interaction.edit) {
      wrap.append(this.buildTextSection(item, item.text));
    }
    if (item.shot && s.interaction.edit) {
      wrap.append(this.buildShotSection(item.id, item.shot, s.items, s.positionStep));
    }
    if (item.section && s.interaction.edit) {
      wrap.append(this.buildSectionSection(item.id, item.section, s.items));
    }
    if (item.light && s.interaction.edit) {
      wrap.append(this.buildLightSection(item.id, item.light, s.shaded));
    }
    if (item.environment && s.interaction.edit) {
      wrap.append(this.buildEnvironmentSection(item, item.environment, s));
    }
    if (item.surface && s.interaction.edit) {
      wrap.append(this.buildMaterialSection(item, item.surface, s.shaded));
    }
    if (item.primitive && s.interaction.edit) {
      wrap.append(this.buildPrimitiveSection(item.id, item.primitive, s.shaded));
    }
    if (item.lightString && s.interaction.edit) {
      wrap.append(this.buildLightStringSection(item.id, item.lightString));
    }
    if (item.figure && s.interaction.edit) {
      wrap.append(...this.buildFigureSections(item, item.figure));
    }
    if (item.facing && s.interaction.edit) {
      wrap.append(section("Facing", [choiceRow(
        [
          { value: "fixed", label: "Fixed", title: "As it is placed" },
          { value: "vertical", label: "Upright", title: "Turns to the camera about its own vertical, as a tree would" },
          { value: "camera", label: "Camera", title: "Always faces the camera" },
        ],
        item.facing,
        (facing) => this.viewer.setFacing(item.id, facing as Facing)
      )]));
    }
    if (item.clips && item.clips.length > 1 && s.interaction.edit) {
      // One on the timeline at a time; its frames are 1/fps of it (Display, Playback).
      wrap.append(section("Animation", [choiceRow(
        item.clips.map((name, i) => ({ value: String(i), label: name, title: name })),
        String(item.clip ?? 0),
        (clip) => this.viewer.setClip(item.id, Number(clip))
      )]));
    }
    if (item.physics && s.interaction.physics) {
      wrap.append(this.buildPhysicsSection(item, s.physics?.objects.find((o) => o.id === item.id)));
    }
    return wrap;
  }

  /** The gizmo's modes; those that are locked say why. */
  private gizmoRow(s: ViewerState, noTurn: string, noScale: string): HTMLElement {
    const row = choiceRow(GIZMO_MODES.map((g) => ({ ...g, title: `${g.title} (${g.key})` })), s.gizmoMode, (m) => this.viewer.setGizmoMode(m));
    const [, turn, scale] = Array.from(row.querySelectorAll<HTMLButtonElement>("button"));
    if (s.rotateLocked) [turn.disabled, turn.title] = [true, noTurn];
    if (s.scaleLocked) [scale.disabled, scale.title] = [true, noScale];
    return row;
  }

  /** In the Inspector's place while several items are selected: what can be done with all of them at once. */
  private buildSelection(s: ViewerState): HTMLElement {
    const items = s.items.filter((i) => s.selection.includes(i.id)), ids = s.selection, all = `${items.length} items`;
    const wrap = document.createElement("div");
    wrap.className = "viewer-inspector";
    wrap.setAttribute("role", "region");
    wrap.setAttribute("aria-label", `${all} selected`);
    const name = document.createElement("div");
    name.className = "viewer-inspector-name";
    name.textContent = `${all} selected`;
    wrap.append(name);
    if (!s.interaction.edit) return wrap;
    const visible = items.some((i) => i.visible), placed = items.some((i) => !i.environment);
    wrap.append(section("Selection", [
      ...(placed ? [this.gizmoRow(s, "", "Locked by one of them: a light, a camera or a text has no size, and a breakable object keeps its own while its physics is on")] : []),
      buttons(
        button(visible ? "Hide" : "Show", `${visible ? "Hide" : "Show"} all of them`, () => this.viewer.showItems(ids, !visible), true),
        ...(placed ? [
          button("Group", "Put them in a new group", () => this.viewer.groupItems(ids), true),
          button("Duplicate", "Add copies beside them, with what is attached to them and their animation (Ctrl+D)", () => this.viewer.duplicateItems(ids), true),
        ] : []),
        button("Remove", "Remove all of them (Delete)", () => this.viewer.discardItems(ids), true),
      ),
    ]));
    return wrap;
  }

  /** What an item is attached to, and a group for it to be in. */
  private attachmentRows(item: SceneItem, items: SceneItem[]): HTMLElement[] {
    const ids = new Set(this.viewer.hostsFor(item.id)), hosts = items.filter((i) => ids.has(i.id)), rows: HTMLElement[] = [], actions: HTMLElement[] = [];
    if (hosts.length > 0) {
      const on = selectBox("Attached to", ["Nothing", ...hosts.map((i) => i.label)], 1 + hosts.findIndex((i) => i.id === item.parent),
        (at) => this.viewer.setParent(item.id, at === 0 ? null : hosts[at - 1].id, { keys: true }));
      rows.push(actionRow("Attached to", on, item.text ? "It goes along with that item, shows and hides with it, and is removed with it."
        : "It goes along with that item, shows and hides with it. Its position and rotation count from there."));
    }
    if (item.type === "group" && items.some((i) => i.parent === item.id)) {
      actions.push(button("Ungroup", "Remove the group only: what is in it stays where it is", () => this.viewer.ungroup(item.id), true));
    }
    if (!item.text) actions.push(button("Group", "Put it in a new group, which others can then be attached to", () => this.viewer.groupItems([item.id]), true));
    actions.push(button("Duplicate", "Add a copy beside it, with what is attached to it and its animation (Ctrl+D)", () => this.viewer.duplicateItems([item.id]), true));
    return [...rows, buttons(...actions)];
  }

  /** A mesh's material, or a splat's while it is lit (Viewer.setMaterial). */
  private buildMaterialSection({ id, material: splat }: SceneItem, m: ShownSurface, shaded: boolean): HTMLElement {
    const set = (params: MaterialParams) => this.viewer.setMaterial(id, params);
    const rows: HTMLElement[] = [];
    if (splat && !splat.native) {
      rows.push(checkbox("Relight", splat.relight, (relight) => set({ relight }),
        "Shade plain 3DGS against Studio lights, Ambient IBL, and scene lights using each Gaussian's thinnest axis as its normal."));
    }
    if (splat && !splat.native && !splat.relight) return section("Material", rows);
    if (m.color !== null) rows.push(colorRow("Color", m.color, (c) => set({ color: hexColor(c) })));
    const finish = m.roughness !== null && m.metalness !== null; // an unlit glTF has neither
    if (finish) {
      // A material splat's own values are only scaled: no preset would make it that material.
      if (!splat?.native) rows.push(this.materialPresets(id));
      const info = splat?.native ? "Scales the file's own, Gaussian by Gaussian."
        : m.textures ? "Scales the file's own texture, where it has one." : undefined;
      rows.push(...finishSliders(m.roughness!, m.metalness!, set, info, splat && { roughness: 1, metalness: splat.native ? 1 : 0 }));
    }
    if (m.opacity !== null) rows.push(opacitySlider(m.opacity, set));
    if (m.textures !== null) {
      rows.push(checkbox("Use textures", m.textures, (textures) => set({ textures }),
        "Off: the bare shape, without any of the file's textures (colour, relief, glow)."));
    }
    if (splat) {
      rows.push(slider("Translucency", 0, 1, 0.01, splat.wrap, (v) => set({ wrap: v }), {
        reset: 0,
        info: "Wraps diffuse light past the terminator around the surface (0 = crisp opaque, 1 = soft translucent wrap).",
      }));
    }
    rows.push(button("Reset material", "Back to the material in its file", () => set({
      color: null, roughness: null, metalness: null, opacity: 1, textures: true, ...(splat && { wrap: 0 }),
    }), true));
    if (!shaded && finish) rows.push(hint(splat ? UNSHADED_HINT : "Roughness and metalness show with Shaded on (Display, Lighting)."));
    return section("Material", rows);
  }

  /** Ready-made roughness and metalness; the colour stays. */
  private materialPresets(id: string): HTMLElement {
    return buttons(...MATERIAL_PRESETS.map(([name, params]) =>
      button(name, `Roughness ${params.roughness}, metalness ${params.metalness}; the color stays`, () => this.viewer.setMaterial(id, params, true, true), true)));
  }

  /** A primitive's material (Viewer.setMaterial). Shadows only, it is its shadows' strength alone. */
  private buildPrimitiveSection(id: string, m: PrimitiveMaterial, shaded: boolean): HTMLElement {
    const set = (params: MaterialParams) => this.viewer.setMaterial(id, params);
    const rows: HTMLElement[] = [
      checkbox("Shadows only", m.shadowOnly, (shadowOnly) => set({ shadowOnly }),
        "Draw only the shadows cast onto it (a shadow catcher); it still hides what is behind it, as a floor would."),
    ];
    if (m.shadowOnly) {
      rows.push(slider("Shadow strength", 0, 1, 0.01, m.shadowStrength, (shadowStrength) => set({ shadowStrength }),
        { reset: DEFAULT_PRIMITIVE_MATERIAL.shadowStrength }));
    } else {
      rows.push(
        colorRow("Color", m.color, (c) => set({ color: hexColor(c) })),
        this.materialPresets(id),
        ...finishSliders(m.roughness, m.metalness, set, undefined, DEFAULT_PRIMITIVE_MATERIAL),
        opacitySlider(m.opacity, set),
      );
    }
    if (!shaded) rows.push(hint(UNSHADED_HINT));
    return section("Material", rows);
  }

  /** A string of lights (Viewer.setLightString). */
  private buildLightStringSection(id: string, l: LightStringSettings): HTMLElement {
    const set = (params: LightStringParams, refresh = false) => this.viewer.setLightString(id, params, true, refresh);
    const d = DEFAULT_LIGHT_STRING;
    return section("Lights", [
      buttons(...STRING_COLORS.map(([name, colors]) => button(name, colors.length > 1 ? "Bulbs of several colors, in turn" : `All bulbs ${name.toLowerCase()} white`, () => {
        if (colors.length === 1 && this.viewer.writeKeys(id, { color: colors[0] })) this.render();
        else set({ colors: [...colors] }, true);
      }, true))),
      ...(l.colors.length === 1 || this.viewer.animated(id, "color")
        ? [this.keyable(id, "color", l.colors[0], (c) => set({ colors: [hexColor(c)] }), (now, change) => colorRow("Color", now, change))] : []),
      this.keyable(id, "intensity", l.intensity, (intensity) => set({ intensity }), (now, change) =>
        slider("Brightness", 0, 4, 0.05, now, change, { reset: d.intensity })),
      slider("Bulbs", 1, 1000, 1, l.count, (count) => set({ count }), { reset: d.count }),
      slider("Glow", 0, 20, 0.5, l.glow, (glow) => set({ glow }), { reset: d.glow }),
      this.keyable(id, "reveal", l.reveal, (reveal) => set({ reveal }), (now, change) => slider("Lit", 0, 1, 0.01, now, change, {
        reset: d.reveal, info: "The share of the bulbs that is lit, from the first one.",
      })),
      checkbox("Wire", l.wire !== null, (on) => set({ wire: on ? hexColor(d.wire!) : null }),
        "The bulbs light nothing themselves: add a light where they should."),
    ]);
  }

  /** A GNM Head's or Body's expression, pose and identity (Viewer.setFigure). Sliders change what the closure
   *  holds and send it whole, as the Inspector is not rebuilt while one is dragged; a button rebuilds it. */
  private buildFigureSections({ id, type, animates }: SceneItem, h: FigureState): HTMLElement[] {
    const set = (params: BodyParams, refresh = false) => this.viewer.setFigure(id, params, true, refresh);
    const weights = { ...h.expressions };
    const head = [...h.head] as [number, number, number];
    const eyes = [...h.eyes] as [number, number];
    const deg = { format: (v: number) => `${v}°`, reset: 0 };

    const expression: HTMLElement[] = [];
    if (h.expression) expression.push(hint("Set from GNM coefficients; moving a slider replaces them."));
    for (const name of HEAD_EXPRESSIONS) {
      expression.push(slider(expressionLabel(name), 0, 1, 0.05, h.expression ? 0 : (weights[name] ?? 0), (w) => {
        weights[name] = w;
        set({ expressions: { ...weights } });
      }, { reset: 0 }));
    }
    expression.push(slider("Variation", 0, 50, 1, h.variation, (variation) => set({ variation }), {
      reset: 0,
      info: "Another face of the same mix: 0 is its average one.",
    }));

    const pose = [
      slider("Nod", -45, 45, 1, head[0], (v) => set({ head: ((head[0] = v), [...head]) }), deg),
      slider("Turn", -60, 60, 1, head[1], (v) => set({ head: ((head[1] = v), [...head]) }), deg),
      slider("Tilt", -45, 45, 1, head[2], (v) => set({ head: ((head[2] = v), [...head]) }), deg),
      slider("Look down", -30, 30, 1, eyes[0], (v) => set({ eyes: ((eyes[0] = v), [...eyes]) }), deg),
      slider("Look left", -30, 30, 1, eyes[1], (v) => set({ eyes: ((eyes[1] = v), [...eyes]) }), deg),
    ];

    let { joints } = h;
    const turns = (controls: PoseControl[]) => controls.map((c) =>
      slider(c.label, c.min, c.max, 1, controlValue(joints, c), (v) => set({ joints: (joints = withControl(joints, c, v)) }), deg));
    const poses = Object.entries(BODY_POSES).map(([name, pose]) => button(name, `Put the body in this pose: ${name}`, () => set({ joints: pose }, true), true));
    const limbs: [string, HTMLElement[]][] = type !== "body" ? [] : [
      ["Body", [
        buttons(...poses.slice(0, 3)),
        buttons(...poses.slice(3)),
        ...turns(TORSO_CONTROLS),
      ]],
      ["Left arm and leg", turns(limbControls("left"))],
      ["Right arm and leg", turns(limbControls("right"))],
    ];

    const identity = [
      ...(h.identity ? [hint("Set from GNM coefficients.")] : []),
      buttons(
        button("Random", "Another random identity", () => set({ identitySeed: 1 + Math.floor(Math.random() * 999_999) }, true), true),
        button("Average", "The average identity of the model", () => set({ identitySeed: 0 }, true), true),
        button("Reset", "Everything back to neutral, without an animation or textures", () => set(fullFigure(NEUTRAL), true), true),
      ),
    ];
    const input = filePicker(".npz", ([file]) => set({ animation: URL.createObjectURL(file), animationName: file.name }, true));
    const animation = [
      hint(h.animation
        ? `Playing ${h.animationName ?? "an animation"} on its timeline.`
        : `GNM's parameters per frame, in an .npz: expression (frames, 383), rotations (frames, ${type === "body" ? 64 : 4}, 3), translation (frames, 3).`),
      buttons(
        button(h.animation ? "Replace…" : "Load…", "Choose an .npz with an animation", () => input.click(), true),
        ...(h.animation ? [button("Remove", "Take the animation away", () => set({ animation: null }, true), true)] : []),
      ),
      input,
    ];
    const tilesInput = filePicker("image/*", (files) => {
      // A tile is named by its UDIM number; one image alone without a number is the skin.
      const tiles = files.map((file) => [tileOf(file.name) ?? (files.length === 1 ? 1001 : undefined), file] as const)
        .filter((entry): entry is readonly [number, File] => entry[0] !== undefined);
      if (tiles.length === 0) return;
      set({
        textures: { ...h.textures, ...Object.fromEntries(tiles.map(([tile, file]) => [tile, URL.createObjectURL(file)])) },
        textureNames: { ...h.textureNames, ...Object.fromEntries(tiles.map(([tile, file]) => [tile, file.name])) },
      }, true);
    }, true);
    const loaded = Object.keys(h.textures ?? {}).sort();
    const textures = [
      hint(loaded.length > 0
        ? `UDIM tiles ${loaded.join(", ")}.`
        : "UDIM tiles, named by their number: 1001 skin, 1002-1005 the eyes, 1006 teeth and gums, 1007 tongue."),
      buttons(
        button(loaded.length > 0 ? "Add tiles…" : "Load tiles…", "Choose images, named by their UDIM number", () => tilesInput.click(), true),
        ...(loaded.length > 0 ? [button("Remove", "Take the textures away", () => set({ textures: null }, true), true)] : []),
      ),
      tilesInput,
    ];
    const played = () => [hint("From the animation.")];
    return [
      ...(animates?.pose ? [] : limbs.map(([title, rows]) => section(title, rows))),
      section("Expression", animates?.expression ? played() : expression),
      section(type === "body" ? "Head" : "Pose", animates?.pose ? played() : pose),
      section("Identity", animates?.identity ? played() : identity),
      section("Animation", animation),
      section("Textures", textures),
    ];
  }

  /** How the item is drawn: its points, its camera frustums, its tracks (Viewer.setAppearance). */
  private buildAppearanceSection(id: string, look: ShownAppearance): HTMLElement {
    const px = { format: (v: number) => `${v} px` };
    const set = (params: AppearanceParams) => this.viewer.setAppearance(id, params);
    const rows: HTMLElement[] = [];
    if (look.pointSize !== undefined) {
      rows.push(slider("Point size", 0.5, 6, 0.5, look.pointSize, (pointSize) => set({ pointSize }), px));
    }
    if (look.frustumColor !== undefined) {
      const max = look.frustumScaleMax;
      rows.push(
        slider("Frustum size", 0, max, max / 80, look.frustumScale!, (frustumScale) => set({ frustumScale })),
        slider("Frustum line width", 1, 10, 0.5, look.frustumLineWidth!, (frustumLineWidth) => set({ frustumLineWidth }), px),
        colorRow("Frustum color", look.frustumColor, (c) => set({ frustumColor: hexColor(c) }))
      );
    }
    if (look.trackTrail !== undefined) {
      // Trail length in time steps; at the far right the whole trajectory shows.
      // Opacity and density are how a few thousand overlapping trails stay readable;
      // thickness (screen px, as for frustums) is how a sparse set stops being a
      // hairline, and smoothing (in time steps) is how a jittery tracker reads.
      const steps = look.trackSteps;
      rows.push(
        slider("Trail length", 2, steps, 1, look.trackTrail, (v) => set({ trackTrail: v >= steps ? null : v })),
        slider("Opacity", 0.05, 1, 0.05, look.trackOpacity!, (trackOpacity) => set({ trackOpacity })),
        slider("Density", 0.05, 1, 0.05, look.trackDensity!, (trackDensity) => set({ trackDensity }),
          { info: "Draws a stable random subset of tracks to keep dense trajectories readable." }),
        slider("Line width", 1, 10, 0.5, look.trackLineWidth!, (trackLineWidth) => set({ trackLineWidth }), px),
        slider("Smoothing", 0, 5, 0.25, look.trackSmoothing!, (trackSmoothing) => set({ trackSmoothing }),
          { info: "Gaussian temporal filter over visible samples to reduce tracker jitter without bridging occlusions." })
      );
    }
    if (look.colorBy !== undefined) {
      const pick = (params: AppearanceParams) => {
        set(params);
        this.render();
      };
      const { colorBy, colorMap = "viridis", colorRange } = look, own = valueOf(colorBy ?? null);
      const names = [...COLOR_BY.map((by) => ({ by: by as ColorBy, label: dataName(by), classes: false })), ...look.values.map(({ name, classes }) => ({ by: { value: name }, label: `File: ${name}`, classes }))];
      const chosen = names.findIndex(({ by }) => (own === undefined ? by === colorBy : valueOf(by) === own));
      const by = selectBox("Color by", ["Own colors", ...names.map(({ label }) => label)], chosen + 1, (i) => {
        // A range is of one kind of value, and only classes have a color each.
        const to = names[i - 1];
        pick({ colorBy: to?.by ?? null, colorRange: null, ...(to?.classes ? { colorMap: "classes" } : colorMap === "classes" && { colorMap: "viridis" }) });
      });
      rows.push(actionRow("Color by", by, "Shows what it is instead of how it looks: its distance from the camera, its height in the scene, the way its surface faces, or a value of its file. No light falls on it then."));
      if (colorBy && colorBy !== "normal") {
        const maps = COLOR_MAPS.filter((m) => m !== "classes" || own !== undefined);
        rows.push(actionRow("Colors", selectBox("Colors", maps.map((m) => MAP_NAMES[m]), maps.indexOf(colorMap), (i) => pick({ colorMap: maps[i] }))));
        if (colorMap !== "classes") {
          const bar = colorBar(colorMap);
          const range = choiceRow([
            { value: "measured", label: "Own", title: colorBy === "depth" ? "From the nearest of it to the farthest, as the view is" : "From the lowest of it to the highest" },
            { value: "shared", label: "Shared", title: "From the lowest to the highest of all items colored by the same that are set to Shared: to compare them" },
            { value: "fixed", label: "Fixed", title: "From and to values of your own" },
          ], colorRange === "shared" ? "shared" : colorRange ? "fixed" : "measured", (to) => pick({ colorRange: to === "fixed" ? this.viewer.rangeShown(id) : to === "shared" ? to : null }));
          rows.push(bar, actionRow("Range", range));
        }
        if (Array.isArray(colorRange) && colorMap !== "classes") {
          let ends = colorRange;
          const end = (label: string, i: 0 | 1) => numberRow(label, ends[i], (v) => {
            ends = i ? [ends[0], v] : [v, ends[1]];
            set({ colorRange: ends });
            return v;
          }, { step: Math.abs(ends[1] - ends[0]) / 50 });
          rows.push(end("From", 0), end("To", 1));
        }
      }
      if (look.takesValues) {
        const input = filePicker(".npy,.npz", ([file]) => void this.viewer.setValues(id, URL.createObjectURL(file), file.name));
        if (look.valuesFile) rows.push(hint(`With values from ${look.valuesFile}.`));
        rows.push(buttons(
          button(look.valuesFile ? "Other values…" : "Values from a file…", "Choose an .npy or .npz with a number for each vertex, point or splat (an error, a confidence, a class), to color it by", () => input.click(), true),
          ...(look.valuesFile ? [button("Remove", "Take these values away", () => void this.viewer.setValues(id, null), true)] : []),
        ), input);
      }
    }
    return section("Appearance", rows);
  }

  /** An environment map's source and turn (environmentLayer.ts). */
  private buildEnvironmentSection(item: SceneItem, env: EnvironmentSettings, s: ViewerState): HTMLElement {
    const set = (params: EnvironmentParams) => this.viewer.setEnvironment(item.id, params);
    const titles: Record<EnvironmentPreset, string> = {
      room: "Balanced neutral room (what a scene without an environment has)",
      studio: "Photographic softbox rig on dark cyclorama",
      outdoor: "Clear blue sky with overhead sun",
      sunset: "Warm golden-hour horizon with cool twilight fill",
    };
    const preset = isEnvironmentPreset(env.source);
    const presets = choiceRow<string>(
      ENVIRONMENT_PRESETS.map((value) => ({ value, label: PRESET_NAMES[value], title: titles[value] })),
      env.source,
      (source) => set({ source })
    );
    const input = filePicker(".hdr,.exr", ([file]) => set({ source: URL.createObjectURL(file), name: file.name }));
    const load = button(preset ? "Load .hdr / .exr…" : `Replace ${item.source}…`, "Choose an environment map from a file", () => input.click(), true);
    const rotation = slider("Rotation", 0, 360, 1, env.rotation, (v) => set({ rotation: v }), {
      format: (v) => `${Math.round(v)}°`,
      reset: 0,
      info: "Turns the reflections and the skybox about the vertical axis.",
    });
    const rows: HTMLElement[] = [presets, load, input, rotation];
    if (!item.visible) rows.push(hint("Not in use: show it (the eye in the list) to light the scene with it."));
    else if (!s.shaded && !s.skybox) rows.push(hint("It shows with Shaded or Show skybox on (Display, Lighting)."));
    return section("Environment", rows);
  }

  /** A text (textLayer.ts): what it says, and how it looks. */
  private buildTextSection({ id, label }: SceneItem, t: TextSettings): HTMLElement {
    const set = (params: TextParams) => this.viewer.setText(id, params);
    const words = document.createElement("textarea");
    words.className = "viewer-text";
    words.rows = Math.min(4, label.split("\n").length + 1);
    words.value = label;
    words.setAttribute("aria-label", "What it says");
    words.addEventListener("input", () => set({ text: words.value }));
    words.addEventListener("change", () => this.render()); // its name in the list
    words.addEventListener("keydown", (e) => {
      if (e.key === "Escape") words.blur();
    });
    return section("Text", [
      words,
      slider("Size", 8, 96, 1, t.size, (size) => set({ size }), { reset: DEFAULT_TEXT.size, format: (v) => `${v} px` }),
      colorRow("Color", t.color, (c) => set({ color: hexColor(c) })),
      checkbox("Hidden behind objects", t.occluded, (occluded) => set({ occluded }),
        "Meshes and points in front of it hide it; splats never do. Off: it is drawn over everything."),
    ]);
  }

  /** A camera's lens and picture (shotLayer.ts). */
  private buildShotSection(id: string, shot: ShotSettings, items: SceneItem[], step: number): HTMLElement {
    const set = (params: CameraParams) => this.viewer.setCamera(id, params);
    const change = (params: CameraParams) => { // other rows, or other values in them
      set(params);
      this.render();
    };
    const projection = actionRow("Projection", choiceRow([
      { value: "perspective", label: "Persp", title: "Perspective, as a lens sees" },
      { value: "orthographic", label: "Ortho", title: "Orthographic, no foreshortening" },
    ], shot.projection, (to: ProjectionMode) => change({ projection: to })));
    const { look: looks, focusing } = this.viewer.getState();
    let { size, fov } = shot;
    const lensRow = () => shot.projection === "perspective"
      ? this.keyable(id, "fov", fov, (to) => set({ fov: (fov = to) }), (now, change) => {
          const row = slider("Focal length", 8, 300, 1, focalLength(now, size), (mm) => change(fovOf(mm, size)), {
            format: (mm) => `${Math.round(mm)} mm`,
            info: "As on a full-frame camera, whose picture is 36 mm along its longer side: 24 is wide, 50 normal, 100 a telephoto lens.",
          }), show = row.show;
          return Object.assign(row, { show: (to: number) => show(focalLength(to, size)) });
        })
      : numberRow("Height shown", shot.orthoHeight, (orthoHeight) => set({ orthoHeight }), { step: 0.1, min: 0.0001 });
    let lens = lensRow();
    const others = items.filter((i) => i.id !== id && !i.environment);
    const { lookAt } = shot, seen = lookAt && !Array.isArray(lookAt) ? others.findIndex((i) => i.id === lookAt.item) : -1;
    const target = selectBox("Look at", ["Nothing", "A point", ...others.map((i) => i.label)],
      seen >= 0 ? 2 + seen : Array.isArray(lookAt) ? 1 : 0,
      (at) => change({ lookAt: at === 0 ? null : at === 1 ? this.viewer.pointAtFocus(id) : { item: others[at - 2].id } }));
    const aim = [actionRow("Look at", target, "It keeps turned to it, wherever either of them moves.")];
    if (Array.isArray(lookAt)) {
      aim.push(this.keyable(id, "lookAt", lookAt, (at) => set({ lookAt: at, autofocus: shot.autofocus }), (now, input) => vectorRow("Point", now, step, input)));
    }
    if (lookAt && shot.projection === "perspective") {
      aim.push(checkbox("Autofocus", shot.autofocus, (autofocus) => change({ autofocus }), "What it looks at is sharp."));
    }
    const depth = shot.projection === "perspective" ? [
      this.keyable(id, "blur", shot.blur, (blur) => set({ blur }), (now, input) => slider("Blur", 0, 0.1, 0.002, now, input, {
        format: (v) => `${+(v * 100).toFixed(1)}%`, reset: 0,
        info: "Of what is nearer or farther than the focus: how wide a far-off point of light gets, as a share of the picture's height. The view through the camera shows it once it stands still.",
      })),
      ...(shot.autofocus ? [] : [this.keyable(id, "focus", shot.focus, (focus) => set({ focus }), (now, input) =>
        numberRow("Focus distance", now, input, { step: 0.1, min: 0.0001 }))]),
      focusing ? button("Click what is to be sharp…", "Not now (Esc)", () => this.viewer.pickFocus(null))
        : button("Focus on…", "Then click in the view what is to be sharp", () => this.viewer.pickFocus(id)),
    ] : [];
    const sizes = document.createElement("select");
    sizes.className = "viewer-select";
    sizes.setAttribute("aria-label", "Picture");
    sizes.append(...SHOT_SIZES.map(([label, w, h]) => new Option(label, `${w},${h}`)), new Option("Custom", "", false, false));
    sizes.options[SHOT_SIZES.length].disabled = true; // shown for a size of its own, not to be picked
    const showSize = () => {
      sizes.value = size.join();
      if (sizes.selectedIndex < 0) sizes.value = "";
    };
    showSize();
    sizes.addEventListener("change", () => change({ size: sizes.value.split(",").map(Number) as [number, number] }));
    const side = (label: string, i: 0 | 1) => numberRow(label, size[i], (v) => { // in place, so the field stays
      size = [i ? size[0] : Math.round(v), i ? Math.round(v) : size[1]];
      set({ size });
      showSize();
      const old = lens;
      old.replaceWith((lens = lensRow()));
      return size[i];
    }, { step: 1, min: 1, max: MAX_SHOT_SIDE, unit: "px" });
    const through = looks?.camera === id && looks.held;
    const look = through
      ? button("Stop looking through it", "Back to the view from before (0)", () => this.viewer.lookThrough(null))
      : button("Look through it", "See what it sees, in a frame as large as its picture (0)", () => this.viewer.lookThrough(id));
    const framed = lookAt && !Array.isArray(lookAt) ? [lookAt.item] : undefined;
    const frame = button(framed ? "Fit what it looks at" : "Fit the scene", "Move it nearer or farther, the way it looks now, until its picture is just filled",
      () => this.viewer.frame({ items: framed, camera: id }, true));
    return section("Camera", [look, frame, ...aim, projection, lens, ...depth, actionRow("Picture", sizes, "The size of its picture: the same in every window."), side("Width", 0), side("Height", 1)]);
  }

  /** What a section cuts, and how (sectionLayer.ts). */
  private buildSectionSection(id: string, { shape, hide, items }: SectionSettings, all: SceneItem[]): HTMLElement {
    const set = (params: SectionParams) => this.viewer.setSection(id, params), plane = shape === "plane";
    const cuttable = all.filter((i) => ["asset", "reconstruction", "group"].includes(i.kind) && !i.lightString);
    return section("Section", [
      actionRow("Shape", choiceRow([
        { value: "box", label: "Box", title: "A box, as large as its scale" },
        { value: "plane", label: "Plane", title: "A plane without an end" },
      ], shape, (to: SectionShape) => set({ shape: to }))),
      actionRow("Hide", choiceRow([
        { value: "outside", label: plane ? "Above" : "Outside", title: plane ? "Nothing is drawn above it, as it lies" : "Only what is in the box is drawn" },
        { value: "inside", label: plane ? "Below" : "Inside", title: plane ? "Nothing is drawn below it, as it lies" : "What is in the box is not drawn: a hole" },
      ], hide, (to: SectionHide) => set({ hide: to })), "It is hidden, not deleted: hide the section, and all of it is back. A splat is hidden whole, by its middle."),
      actionRow("Cuts", selectBox("Cuts", ["Everything", "Chosen items"], items ? 1 : 0, (at) => set({ items: at ? cuttable.map((i) => i.id) : null }))),
      ...(items ? cuttable.map((i) => checkbox(i.label, items.includes(i.id), (on) => set({ items: on ? [...items, i.id] : items.filter((other) => other !== i.id) }))) : []),
      button("Fit", "Make it as large as what it cuts, around it", () => this.viewer.fitSection(id), true),
    ]);
  }

  /** A light's own parameters (lightLayer.ts); hold L to place/aim it with the pointer. */
  private buildLightSection(id: string, light: LightSettings, shaded: boolean): HTMLElement {
    const set = (params: LightParams) => this.viewer.setLight(id, params);
    const kindOpts: Array<{ value: LightKind; label: string; title: string }> = [
      { value: "point", label: "Point", title: "Omnidirectional bulb with inverse-square falloff" },
      { value: "directional", label: "Sun", title: "Parallel directional rays steered by rotation (press R)" },
      { value: "spot", label: "Spot", title: "A cone of light from its position along its rotation arrow (press R)" },
    ];
    const kindRow = actionRow(
      "Type",
      choiceRow(kindOpts, light.kind, (kind) => set({ kind })),
      "Point shines in all directions from its position; Sun casts parallel rays along its rotation arrow; Spot shines a cone along it."
    );
    const color = this.keyable(id, "color", light.color, (c) => set({ color: hexColor(c) }), (now, change) => colorRow("Color", now, change));
    color.title = "Light color tint";
    const intensity = this.keyable(id, "intensity", light.intensity, (v) => set({ intensity: v }), (now, change) =>
      slider("Intensity", 0, 10, 0.1, now, change, {
        reset: DEFAULT_LIGHT.intensity,
        info: "Irradiance delivered at the scene center (calibrated to match meshes, ellipsoids, and material splats).",
      }));
    const rows: HTMLElement[] = [kindRow, color, intensity];
    if (light.kind === "spot") {
      rows.push(
        slider("Cone angle", 1, 89, 1, light.angle, (v) => set({ angle: v }), {
          format: (v) => `${Math.round(v)}°`,
          reset: DEFAULT_LIGHT.angle,
          info: "Half the cone's opening, from its axis to its edge.",
        }),
        slider("Edge", 0, 1, 0.05, light.penumbra, (v) => set({ penumbra: v }), {
          reset: DEFAULT_LIGHT.penumbra,
          info: "How much of the cone the light fades out over: 0 a hard edge, 1 from the axis on.",
        })
      );
    }
    rows.push(
      checkbox(
        "Cast shadows",
        light.castShadow,
        (castShadow) => set({ castShadow }),
        "Shadows of this light, from and onto meshes and splats."
      )
    );
    if (light.castShadow) {
      rows.push(
        slider("Shadow softness", 0, 1, 0.05, light.shadowSoftness, (v) => set({ shadowSoftness: v }), {
          reset: DEFAULT_LIGHT.shadowSoftness,
          info: "Blurs the shadows' edges: 0 as sharp as the shadow map allows.",
        })
      );
    }
    if (!shaded) {
      rows.push(hint(UNSHADED_HINT));
    }
    if (!isTouchOnly()) {
      rows.push(
        hint(
          light.kind !== "point"
            ? `Press R to aim the ${light.kind === "spot" ? "spot" : "sun rays"}, or hold L to move it to the pointer, aimed at the scene center.`
            : "Hold L to move this light to the pointer."
        )
      );
    }
    return section("Light", rows);
  }

  /**
   * A temporal item's timeline: play/pause, a scrubber, and where it is. Always
   * shown (no disclosure — a timeline you have to unfold is one you forget), and it
   * drives the Viewer directly: scrubbing must not re-render the panel, or the drag
   * would lose the element under the pointer. Playback comes back the other way,
   * through `playheads`.
   */
  private buildTimeline(item: SceneItem): HTMLElement {
    let frames = item.frameCount;
    const bar = playbackBar({
      playing: item.playing, min: 1, max: frames, step: 1, value: item.frame + 1,
      text: (v) => `${v}/${frames}`,
      onPlay: (on) => this.viewer.setItemPlaying(item.id, on),
      onScrub: (v) => this.viewer.setItemFrame(item.id, v - 1),
    });
    // Playback moves the same two controls, without rebuilding them.
    this.playheads.set(item.id, (frame, frameCount = frames) => {
      frames = frameCount;
      bar.move(frame + 1, frames);
    });
    return bar.element;
  }

  /** The bar of the scene's own timeline (Viewer.setTimeline), bottom centre as the simulation's. */
  private buildSceneTimeline(s: ViewerState): HTMLElement {
    const { spec: { duration }, time, playing } = s.timeline!;
    if (this.editor.open && s.interaction.edit) {
      this.moveTimeline = (at, playing) => this.editor.move(at, playing);
      return this.editor.build(s);
    }
    const bar = playbackBar({
      playing, min: 0, max: duration, step: 0.01, value: time,
      text: (v) => `${v.toFixed(1)} / ${duration.toFixed(1)} s`,
      onPlay: (on) => this.viewer.playTimeline(on),
      onScrub: (v) => this.viewer.seekTimeline(v),
    });
    this.moveTimeline = (at, playing) => bar.move(at, undefined, playing);
    bar.element.classList.add("viewer-transport");
    bar.element.setAttribute("role", "toolbar");
    bar.element.setAttribute("aria-label", "Scene timeline");
    bar.element.append(...this.editor.viewButton(s));
    if (s.interaction.edit) bar.element.append(this.editor.foldButton());
    return bar.element;
  }

  /** The scene timeline is at another time, or another (the Viewer's onTimeline): its playhead, and the settings it
   *  animates. */
  setTimelineTime(time: number, playing: boolean): void {
    this.moveTimeline?.(time, playing);
    if (!this.writing) for (const show of this.keyed) show();
  }

  /** The keys of the scene's timeline, while its bar is there: whether `e` was one. */
  timelineKey(e: KeyboardEvent): boolean {
    const { timeline } = this.viewer.getState();
    if (!timeline || !this.moveTimeline) return false;
    if (this.editor.onKey(e)) return true;
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    // Space presses the button or checkbox that Tab went to, not one that was clicked; the arrows move a slider, but the playhead's.
    const on = e.target instanceof HTMLElement && e.target.matches("button:not(.viewer-tl-key),input[type=checkbox]") ? e.target : null;
    const slides = e.target instanceof HTMLElement && e.target.matches("input[type=range]") && !e.target.closest(".viewer-transport");
    if (slides && e.key.startsWith("Arrow")) return false;
    if (e.key === " " && !on?.matches(":focus-visible")) {
      on?.blur();
      if (!e.repeat) this.viewer.playTimeline(!timeline.playing);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const to = timeline.time + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 0.01 : 0.1);
      this.viewer.seekTimeline(Math.max(0, Math.min(timeline.spec.duration, to)));
    } else if (!this.editor.shown) return false;
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") this.editor.toKey(e.key === "ArrowUp" ? 1 : -1);
    else if (e.key.toLowerCase() === "k") this.editor.keyHere();
    else return false;
    return true;
  }

  /**
   * The row of a setting the timeline can animate, of an item (null: of the scene), `own` being what it was set to.
   * While the scene has a timeline: a diamond that sets or deletes its key at the playhead, and the value it is animated
   * to. Changed, it writes its key where it has any, and is `set` where not.
   */
  private keyable<T extends number | [number, number, number]>(
    id: string | null, property: TimelineProperty, own: T, set: (value: T) => void,
    build: (value: T, onInput: (value: T) => void) => Showing<T>
  ): HTMLElement {
    const color = property === "color"; // a number to the panel, "#rrggbb" to a key
    const row = build(own, (value) => {
      this.writing = true; // the playhead stops first, which is no reason to show the value from before
      const written = this.viewer.writeKeys(id, { [property]: color ? hexColor(value as number) : value });
      this.writing = false;
      if (!written) return set(value);
      this.editor.refresh();
      for (const show of this.keyed) show();
    });
    if (!this.viewer.sceneTimeline) return row;
    const diamond = iconButton("", "", () => this.viewer.toggleKey(id, property));
    diamond.innerHTML = ICON_KEY;
    const show = () => {
      const now = this.viewer.animated(id, property);
      diamond.className = `viewer-key${now ? (now.here ? " animated on" : " animated") : ""}`;
      diamond.title = now?.here ? "Delete the key at the playhead" : now ? "Add a key at the playhead" : "Animate: a first key at the playhead";
      diamond.setAttribute("aria-label", `${diamond.title}: ${property}`);
      if (now?.value !== undefined) row.show((color ? hexToNum(now.value as string) : now.value) as T);
    };
    show();
    this.keyed.push(show);
    const wrap = document.createElement("div");
    wrap.className = "viewer-keyable";
    wrap.append(diamond, row);
    return wrap;
  }

  /**
   * Per-item position + rotation fields, Blender-style: the item's own placement in
   * the scene. Edits go straight to the Viewer and update nothing else in the panel,
   * so a field keeps focus while it is being typed in or nudged.
   */
  private buildTransformEditor(item: SceneItem, positionStep: number, rotateLocked: boolean, scaleLocked: boolean): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "viewer-xform";

    const sized = ["asset", "reconstruction", "section"].includes(item.kind);
    const origin = item.parent === null ? "the origin" : "the middle of what it is attached to";
    const reset = document.createElement("button");
    reset.className = "viewer-xform-reset";
    reset.textContent = "Reset placement";
    reset.title = !sized ? `Move this ${item.kind} back to ${origin}` : `Back to ${origin}, unrotated, its own size`;
    reset.addEventListener("click", () => {
      const keyed = (["position", "rotation", "scale"] as const).some((p) => this.viewer.hasKeys(item.id, p));
      if (keyed) this.viewer.changePlace(item.id, { position: [0, 0, 0], rotation: [0, 0, 0], ...(!scaleLocked && { scale: [1, 1, 1] }) });
      else this.viewer.resetItemTransform(item.id);
      this.render(); // a click, not a keystroke — re-reading the fields is safe here
    });

    const row = (property: "position" | "rotation" | "scale", label: string, step: number) =>
      this.keyable(item.id, property, item.transform[property], (v) => this.viewer.setItemTransform(item.id, { [property]: v }),
        (now, change) => vectorRow(label, now, step, change));
    wrap.append(row("position", "Position", positionStep));
    if (!rotateLocked) wrap.append(row("rotation", "Rotation°", 1));
    if (sized) wrap.append(lockable(row("scale", "Scale", 0.1), scaleLocked));
    if (item.kind === "group") {
      const scale = this.keyable(item.id, "scale", item.transform.scale, (v) => this.viewer.setItemTransform(item.id, { scale: v }), (now, change) => {
        const one = numberRow("Scale", now[0], (v) => change([v, v, v]), { step: 0.1, min: 0.001 }), wrap = document.createElement("div");
        wrap.append(one);
        return Object.assign(wrap, { show: ([v]: [number, number, number]) => one.show(v) });
      });
      wrap.append(lockable(scale, scaleLocked));
    }
    wrap.append(reset);
    return wrap;
  }

  /** Open-/closed-eye button that toggles a scene item's visibility in place. */
  private visibilityToggle(item: SceneItem): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.className = "viewer-iconbtn";
    let visible = item.visible;
    const paint = () => {
      btn.innerHTML = visible ? EYE_OPEN : EYE_CLOSED;
      btn.title = visible ? "Hide" : "Show";
    };
    paint();
    btn.addEventListener("click", () => {
      visible = !visible;
      this.viewer.setItemVisible(item.id, visible);
      paint();
    });
    return btn;
  }

  /** Which panes show an item: a number each, to click on and off. */
  private paneChips(item: SceneItem, split: number): HTMLElement {
    const chips = document.createElement("span");
    chips.className = "viewer-chips";
    chips.setAttribute("role", "group");
    chips.setAttribute("aria-label", `Panes showing ${item.label}`);
    for (let n = 1; n <= split; n++) {
      const on = item.panes.includes(n);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "viewer-chip";
      chip.textContent = String(n);
      chip.title = `${on ? "Shown" : "Not shown"} in pane ${n} (Shift-click: only there)`;
      chip.setAttribute("aria-label", `Pane ${n}`);
      chip.setAttribute("aria-pressed", String(on));
      chip.addEventListener("click", (e) => {
        this.viewer.setItemPanes(item.id, e.shiftKey ? [n] : on ? item.panes.filter((p) => p !== n) : [...item.panes, n]);
      });
      chips.append(chip);
    }
    return chips;
  }

  /** Replace a scene item's label with an inline text field; commit on Enter/blur, cancel on Esc. */
  private startRename(label: HTMLElement, item: SceneItem): void {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "viewer-rename";
    input.value = item.label;
    let done = false;
    const finish = (save: boolean) => {
      if (done) {
        return;
      }
      done = true;
      const next = input.value.trim();
      if (save && next && next !== item.label) {
        this.viewer.renameItem(item.id, next); // fires onChange → re-render
      } else {
        input.replaceWith(label); // cancel: restore the original label in place
      }
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        finish(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));
    label.replaceWith(input);
    input.focus();
    input.select();
  }
}

/** Whether a person can change the split here: an embedding page that offers neither panel with its
 *  switch decides on it itself. */
const splittable = (s: ViewerState): boolean => s.ui.panels.some((p) => p === "split" || p === "display");

/** The lines between the panes of a split view, and their numbers, each with a button to close it
 *  (``close`` null: none): over the canvas, so never in a capture. The stylesheet lays them out as
 *  split.ts does; where they are slices, at the lines placeLines sets, which ``move`` (null: they stay)
 *  moves as they are dragged. */
function buildPanes(count: number, labels: boolean, close: ((pane: number) => void) | null,
  move: ((lines: number[]) => number[]) | null): HTMLElement {
  const panes = document.createElement("div");
  panes.id = "viewer-panes";
  panes.className = "viewer-panes";
  panes.dataset.count = String(count);
  for (let n = 1; n <= count; n++) {
    const pane = document.createElement("div");
    if (labels) {
      const label = document.createElement("span");
      label.textContent = String(n);
      if (close) {
        const x = iconButton("✕", `Close pane ${n}`, () => close(n));
        x.setAttribute("aria-label", `Close pane ${n}`);
        label.append(x);
      }
      pane.append(label);
    }
    panes.append(pane);
  }
  for (let i = 0; move && i < splitLines(count).length; i++) {
    const line = document.createElement("i");
    line.title = "Drag to move; double-click for even slices";
    line.addEventListener("dblclick", () => placeLines(move([])));
    line.addEventListener("pointerdown", (down) => {
      down.preventDefault();
      const level = line.classList.contains("level");
      // On the window: the panel may be rebuilt under the drag, and this line with it.
      const drag = (e: PointerEvent) => {
        if (e.buttons === 0) return end(); // let go where no pointerup reached us
        const lines = [...linesNow];
        lines[i] = level ? e.clientY / window.innerHeight : e.clientX / window.innerWidth;
        placeLines(move(lines));
      };
      const end = () => {
        window.removeEventListener("pointermove", drag);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
      };
      window.addEventListener("pointermove", drag);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
    });
    panes.append(line);
  }
  return panes;
}

/** The lines between the slices, as last placed. */
let linesNow: readonly number[] = [];

/** Lay the slices on screen out at these lines (split.ts splitLines), as split.ts slices draws them. */
function placeLines(lines: readonly number[]): void {
  linesNow = lines;
  const panes = document.getElementById("viewer-panes");
  if (!panes) return;
  const [columns, rows] = linesByAxis(Number(panes.dataset.count), lines, window.innerWidth >= window.innerHeight);
  const tracks = (cuts: number[]) =>
    [...cuts, 1].map((end, i) => `minmax(0,${end - (cuts[i - 1] ?? 0)}fr)`).join(" ");
  panes.style.gridTemplate = `${tracks(rows)} / ${tracks(columns)}`;
  panes.querySelectorAll<HTMLElement>("i").forEach((line, i) => {
    const level = i >= columns.length;
    line.classList.toggle("level", level);
    line.style.left = level ? "0" : `${100 * columns[i]}%`;
    line.style.top = level ? `${100 * rows[i - columns.length]}%` : "0";
  });
}
// A window turned on its side has its lines the other way.
window.addEventListener("resize", () => {
  if (document.querySelector("#viewer-panes")?.getAttribute("style")) placeLines(linesNow);
});

/** A glue multiple as the slider reads it: "0.5", "3", "30". */
function fmtGlue(k: number): string {
  return k < 1 ? k.toFixed(1) : k < 10 ? k.toFixed(1).replace(/\.0$/, "") : String(Math.round(k));
}

/** A row of "1×", "2×", … buttons that each start a render at that scale. */
function scaleButtons(
  scales: number[],
  title: (scale: number) => string,
  onClick: (scale: number) => void
): HTMLElement {
  const row = document.createElement("div");
  row.className = "viewer-scale-row";
  for (const sc of scales) {
    const b = document.createElement("button");
    b.className = "viewer-scale-btn";
    b.textContent = `${sc}×`;
    b.title = title(sc);
    b.addEventListener("click", () => onClick(sc));
    row.append(b);
  }
  return row;
}

/** The footer: the frame rate (``fps``, if ``showFps``), the backend, the version, the "?" help
 *  (``help``) and the theme switcher (``theme``, if any) — the parts the configuration keeps. */
function buildFooter(backend: ViewerState["backend"], showFps: boolean, fps: number | null, help: boolean,
  theme: HTMLElement | null): HTMLElement {
  const foot = document.createElement("div");
  foot.className = "viewer-foot";
  if (showFps) {
    const rate = document.createElement("span");
    rate.className = "viewer-fps";
    rate.textContent = fpsText(fps);
    rate.title = "Frames drawn per second; idle while nothing changes (the view redraws on demand)";
    foot.append(rate);
  }
  if (backend) {
    const el = document.createElement("span");
    el.className = "viewer-backend";
    el.dataset.backend = backend;
    el.textContent = backend;
    el.title =
      backend === "WebGPU"
        ? "Rendering with WebGPU"
        : "WebGPU isn't available here — rendering with the WebGL2 fallback";
    foot.append(el);
  }
  foot.append(buildVersion());
  if (help) {
    const button = document.createElement("button");
    button.className = "viewer-help";
    button.textContent = "?";
    button.title = "Shortcuts and mouse controls (?)";
    button.addEventListener("click", showShortcuts);
    foot.append(button);
  }
  if (theme) foot.append(theme);
  return foot;
}

/** A small muted "v<x.y.z>" caption under the panels; the running build's version
 *  (`__APP_VERSION__` is inlined from package.json at build time). */
function buildVersion(): HTMLElement {
  // A new tab: a browser host opens one, and VS Code's webview hands external
  // links to the system browser rather than navigating the panel away.
  const el = document.createElement("a");
  el.className = "viewer-version";
  el.textContent = `v${__APP_VERSION__}`;
  el.title = "3DView on GitHub";
  el.href = "https://github.com/s-esposito/3DView";
  el.target = "_blank";
  el.rel = "noopener";
  return el;
}

/** Strip a leading http(s) origin from a host URI so the tooltip reads as a file path. */
function sourcePath(uri: string): string {
  return uri.replace(/^https?:\/\/[^/]+/i, "");
}

/** ``row`` with its inputs disabled when ``locked`` (a breakable object's scale). */
function lockable(row: HTMLElement, locked: boolean): HTMLElement {
  row.querySelectorAll("input").forEach((input) => (input.disabled = locked));
  if (locked) row.title = "Locked while its physics is on (its welds are calibrated to its size)";
  return row;
}

/** The footer's frame rate: "60 fps", or "idle" while nothing is drawn. */
function fpsText(fps: number | null): string {
  return fps === null ? "idle" : `${fps} fps`;
}

/** Each item type as the Inspector names it. */
const ITEM_TYPE_LABELS: Record<ItemType, string> = {
  reconstruction: "COLMAP reconstruction",
  sequence: "Sequence",
  mesh: "Mesh",
  splats: "3D Gaussian splats",
  points: "Point cloud",
  tracks: "Point tracks",
  voxels: "Voxel grid",
  image: "Picture",
  video: "Video",
  physics: "Breakable object (physics)",
  light: "Point light",
  environment: "Environment map",
  head: "GNM head",
  body: "GNM body",
  lightString: "String of lights",
  text: "Text",
  camera: "Camera",
  section: "Section",
  group: "Group",
};

/** The deepest that a row of the Scene list is moved in. */
const MAX_INDENT = 6;

const DATA_NAMES = { depth: "Depth", height: "Height", normal: "Surface direction" };
const dataName = (by: ColorBy) => (typeof by === "string" ? DATA_NAMES[by] : by.value);

/** The colors of a map from its lowest value to its highest. */
function colorBar(map: ColorMap): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "viewer-colormap";
  bar.style.background = `linear-gradient(to right, ${Array.from({ length: 17 }, (_, i) => cssColor(map, i / 16)).join()})`;
  return bar;
}

const cssColor = (map: ColorMap, value: number) => `rgb(${mapColor(map, value).map((v) => Math.round(255 * v)).join()})`;

/** What the colors of a pane's items stand for: a strip, or a color per class. */
function buildLegend(legends: Legend[]): HTMLElement {
  const box = document.createElement("div");
  box.className = "viewer-legend";
  for (const { by, map, range, classes, of } of legends) {
    const title = document.createElement("b");
    title.textContent = dataName(by) + (legends.length > 1 ? `: ${of.join(", ")}` : "");
    box.append(title);
    const row = document.createElement("div");
    if (classes) {
      row.className = "viewer-legend-classes";
      row.append(...classes.named.map((label) => {
        const one = document.createElement("span");
        one.style.setProperty("--class", cssColor("classes", label));
        one.textContent = String(label);
        return one;
      }));
      if (classes.more > 0) row.append(`+${classes.more}`);
      box.append(row);
      continue;
    }
    row.className = "viewer-legend-ends";
    row.append(...range.map((v) => Object.assign(document.createElement("span"), { textContent: String(Number(v.toPrecision(3))) })));
    box.append(colorBar(map), row);
  }
  return box;
}
const MAP_NAMES: Record<ColorMap, string> = { viridis: "Viridis", inferno: "Inferno", gray: "Gray", diverging: "Blue to red", classes: "One per class" };

/** Whether a new text goes on an item: on what has a place of its own. */
const canHaveText = (item: SceneItem) => !["text", "environment", "camera", "section"].includes(item.kind);

/** An item's file, on hover; its name when it comes from none. */
const itemTitle = (item: SceneItem): string =>
  item.source && !/^(primitive|lightString):/.test(item.source) ? sourcePath(item.source) : item.label;

/** Ready-made colours of a string of lights. */
const STRING_COLORS: readonly (readonly [string, readonly string[]])[] = [
  ["Warm", ["#ffc46b"]],
  ["Cool", ["#bfdcff"]],
  ["Festive", ["#ff3b30", "#ffb02e", "#34c759", "#2f7bff", "#ff4fd8"]],
];

/** Ready-made sizes of a camera's picture. */
const SHOT_SIZES: readonly (readonly [string, number, number])[] = [
  ["HD (16:9)", 1920, 1080],
  ["4K (16:9)", 3840, 2160],
  ["Photo (3:2)", 3000, 2000],
  ["Photo, upright (2:3)", 2000, 3000],
  ["Square", 2048, 2048],
  ["Phone, upright (9:16)", 1080, 1920],
];

/** "wink_left" → "Wink left". */
function expressionLabel(name: string): string {
  const words = name.replace(/_/g, " ");
  return words[0].toUpperCase() + words.slice(1);
}

/** What a Scene item is, for the Inspector: its type and, where known, its size. */
function itemDescription(item: SceneItem): string {
  if (item.primitive) {
    const { shape, shadowOnly } = item.primitive;
    return `${shapeName(shape)}${shadowOnly ? " · Shadows only" : ""}`;
  }
  if (item.light) {
    return { point: "Point light", directional: "Sun light (directional)", spot: "Spot light" }[item.light.kind ?? "point"];
  }
  const type = item.material?.native
    ? "3D Gaussian splats · PBR"
    : item.material?.relight
      ? `${ITEM_TYPE_LABELS[item.type]} · Relit`
      : ITEM_TYPE_LABELS[item.type];
  if (item.cameraCount > 0) return `${type} · ${item.cameraCount} cameras`;
  if (item.frameCount > 0) return `${type} · ${item.frameCount} frames`;
  return type;
}

/** How much is in an item, but its photos, which its description has. */
const describeContents = ({ photos, vertices, ...counts }: ItemContents): string[] =>
  Object.entries(counts).map(([what, n]) => `${n.toLocaleString("en")} ${what}`);

/** Play / pause, a scrubber, and where it is. Moves in place: a rebuild would lose what is being dragged. */
function playbackBar({ playing, min, max, step, value, text, onPlay, onScrub }: {
  playing: boolean; min: number; max: number; step: number; value: number;
  text: (value: number) => string; onPlay: (on: boolean) => void; onScrub: (value: number) => void;
}): { element: HTMLElement; move: (value: number, max?: number, playing?: boolean) => void } {
  const element = document.createElement("div");
  element.className = "viewer-timeline";
  const play = document.createElement("button");
  play.className = "viewer-iconbtn";
  const paintPlay = () => {
    play.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
    play.title = playing ? "Pause" : "Play";
    play.setAttribute("aria-label", play.title);
  };
  play.addEventListener("click", () => {
    playing = !playing;
    onPlay(playing);
    paintPlay();
  });
  paintPlay();
  const range = document.createElement("input");
  range.type = "range";
  range.min = String(min);
  range.max = String(max);
  range.step = String(step);
  range.value = String(value);
  range.title = "Drag to another moment";
  range.setAttribute("aria-label", "Position");
  const at = document.createElement("span");
  at.className = "viewer-timeline-at";
  const paint = (to: number) => {
    at.textContent = text(to);
    range.setAttribute("aria-valuetext", at.textContent);
    at.style.minWidth = `${text(Number(range.max)).length}ch`; // the scrubber keeps its length
    const all = Number(range.max) - min;
    range.style.setProperty("--at", String(all > 0 ? (to - min) / all : 0)); // how far the track is filled
  };
  paint(value);
  range.addEventListener("input", () => {
    onScrub(Number(range.value));
    paint(Number(range.value));
  });
  element.append(play, range, at);
  return {
    element,
    move: (to, end, plays = playing) => {
      if (plays !== playing) {
        playing = plays;
        paintPlay();
      }
      if (end !== undefined) range.max = String(end);
      range.value = String(to);
      paint(to);
    },
  };
}

/** Human-readable scene summary, e.g. "1 reconstruction · 2 assets". */
function sceneSummary(s: ViewerState): string {
  const parts = (["reconstruction", "asset", "group", "light", "environment", "text", "camera", "section"] as const).flatMap((kind) => {
    const n = s.items.filter((i) => i.kind === kind).length;
    return n > 0 ? [`${n} ${kind}${n > 1 ? "s" : ""}`] : [];
  });
  return parts.join(" · ") || "Empty scene";
}

/** In place of a row's fold button, where only others have one. */
function foldGap(): HTMLElement {
  const gap = document.createElement("span");
  gap.className = "viewer-fold";
  return gap;
}
