// The scene controller: owns the renderer, scene graph, camera, and interaction.
// A scene is a list of SceneLayers (reconstructions + assets) under `root`, whose
// rotation implements the raw<->upright-Y-up toggle. The UI drives this via a
// small imperative API; the Viewer owns all state.
import { forgetSideFiles, sideFilesOf } from "./sideFiles";
import * as THREE from "three";
import { pmremTexture } from "three/tsl";
import type { Node, WebGPURenderer } from "three/webgpu";
import { createRenderer, getGpuCaps } from "@sparkjsdev/radix";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type {
  CameraView, Bounds, ModelData, AddKind, ViewerConfig, ViewerEvent, ItemType, PhysicsMode, ViewerSnapshot,
  PanelName, ShowName, SplitMode, AppearanceParams, LightParams, MaterialParams, ToneMappingMode, PlaybackMode, SavedLight,
  ColorBy, EnvironmentParams, AddEnvironmentMsg, ConfigureMsg, SetItemPanesMsg, PhysicsParams, SceneManifest, ColmapModelRef,
  AddPrimitiveMsg, AddLightStringMsg, AddTextMsg, TextParams, LightStringParams, TimelineVideoOptions, PhysicsEvent, PrimitiveShape, SceneTimeline, TimelineProperty, TimelineView,
  SetTransformMsg, SetItemVisibleMsg, BodyParams, AddCameraMsg, AddSectionMsg, SectionParams, SectionSettings, CameraParams, CameraRef, CaptureMsg, FrameItemsMsg, ItemReport, PhotoRef, HostToWebview, AddItem, AddReconstructionMsg,
} from "../shared/messages";
import { API_VERSION, PRIMITIVE_SHAPES, isEnvironmentPreset } from "../shared/messages";
import { buildSceneManifest, type ManifestItemSource } from "../shared/manifest";
import {
  expand, hexColor, inRange, isPoint, readAppearance, whenNumber, writeAppearance, FULL_INTERACTION, FULL_UI, type InteractionConfig, type UiConfig,
} from "./config";
import { themeColor } from "./theme";
import { bakeEnvironment, type BakedEnvironment } from "./environments";
import {
  DEFAULT_ENVIRONMENT, EnvironmentLayer, environmentName, mergeEnvironment, type EnvironmentSettings,
} from "./environmentLayer";
import {
  buildGrid,
  cloudColor,
  diagonalOf,
  unionBounds,
  transformBounds,
  computeLocalBounds,
  frustumScaleFromDepth,
  frustumScaleFromSpacing,
  disposeObject,
  estimatePointSpacing,
  PointCloud,
  type ViewCamera,
} from "./builders";
import {
  SceneLayer,
  ReconstructionLayer,
  Appearance,
  AssetOptions,
  DEFAULT_APPEARANCE,
  DisplayOptions,
  DisplayToggles,
  hasScale,
} from "./sceneLayer";
import { AssetLayer, loadSplatCloud } from "./assetLayer";
import { TemporalLayer } from "./temporalLayer";
import { SplatDrawer, splatsIn } from "./splatDrawer";
import { ALL_PANES, gridOf, layout, paneAt, paneNumbers, paneSet, slices, splitLines, withoutPane, type PaneRect, type PaneSet } from "./split";
import { PaneEnvironments, SKY_BLUR } from "./paneEnvironments";
import { fetchBytesWithProgress, type ProgressUpdate } from "./loadingTracker";
import { MAX_LIGHTS, SceneLighting } from "./lighting";
import { animate, asCameraItem, camerasOf, cutTo, deleteKey, keyAt, keyValue, reframe, setKey, sorted, stateAt, tick, trackOf, withCamera, type KeyValue } from "./timeline/edit";
import { STEPS, TimelinePaths, type Way } from "./timeline/paths";
import { TimelinePlayer } from "./timeline/player";
import { entryOf, parseValue, PROPERTY_NAMES, type Stage } from "./timeline/properties";
import { DEFAULT_LIGHT_STRING, LightString, lightStringFields, mergeLightString, type LightStringSettings } from "./lightString";
import { DEFAULT_TEXT, TextLayer, above, mergeText, textFields, type TextSettings } from "./textLayer";
import { Averager } from "./averager";
import { surfaceAt } from "./pick";
import { DEFAULT_SECTION, SectionLayer, mergeSection } from "./sectionLayer";
import { MAX_SECTIONS, Sections } from "./sections";
import { DataColors, type Paint } from "./dataColors";
import { NO_VALUES, areClasses, classesIn, givenValues, rangeOf, rangeOfValues, valueOf, type Values } from "./values";
import { farOff, type Facts } from "./contents";
import { frame } from "./framing";
import { blurs, lensOf, lensPoint, SAMPLES, samplesOf, toLensPoint } from "./lens";
import { aim, middleOf, turnTo } from "./aim";
import { GroupLayer, evenScale } from "./groupLayer";
import { Mount, frameOf, placeInScene, putInScene, scaleInScene, toItsFrame, turnOf, atScale, groupScale } from "./mount";
import { freeIds, nextName, renameItems } from "../shared/sceneFiles";
import * as tree from "../shared/sceneTree";
import { DEFAULT_SHOT_SIZE, PLAIN_SHOT, ShotLayer, TURNED, heightAt, frameIn, mergeShot, sizeOf, type Pose, type Shot, type ShotSettings } from "./shotLayer";
import { DEFAULT_LIGHT, LightLayer, aimed, lightFields, mergeLight, registerLightNodes, type LightSettings } from "./lightLayer";
import { HistoryStack, type HistoryEntry } from "./history";
import { fullFigure, type FigureState } from "./gnm/params";
import { FigureAnimation } from "./gnm/animation";
import { buildAtlas } from "./gnm/atlas";
import { UDIM_TILES } from "./gnm/udim";
import { readNpy, readNpz } from "./npz";
import type { GnmFigure } from "./gnm/figure";
import {
  DEFAULT_PRIMITIVE_MATERIAL, Primitive, mergePrimitiveMaterial, primitiveFields, shapeName, type PrimitiveMaterial,
} from "./primitives";
import { surfaceFields, surfaceParams, type ShownSurface } from "./surface";
import { LightShadows } from "./shadows";
import { SPLAT_RENDER_MODES, sameSplatLayout } from "./splats";
import type { SplatCloud, SplatRenderMode } from "./splats";
import { Bullets } from "./physics/bullets";
import { PhysicsRun, PhysicsRuntime, type PhysicsPreset } from "./physics/run";
import type { Script } from "./physics/takes";
import { geometryShape, mountRigid, unmountRigid } from "./physics/rigidObject";
import { ASSET_KIND_EXTS, FACINGS, extOf, type Facing } from "../shared/messages";
import { CameraInteraction, type PanePoint } from "./cameraInteraction";
import {
  nearestCardinalView,
  resizeOrthoCamera,
  standardViewDirection,
  STEP_ANGLE_RAD,
  stepOrbitOffset,
  DEFAULT_FOV,
  syncOrthoFromPerspective,
  syncPerspectiveFromOrtho,
  WalkController,
  ZOOM_STEP_FACTOR,
  type ProjectionMode,
  type StandardView,
} from "./blenderCamera";
import { cameraPose, orderCameras, samplePath } from "./cameraPath";
import { encodeVideo, toDataUrl, type EncodedVideo } from "./videoEncoder";
import { fileNames, zip } from "../shared/zip";
import { yieldToPaint } from "./loadingTracker";
import { CONFIG_DEFAULTS, TIMELINE_VIDEO_DEFAULTS } from "../shared/configDefaults";

// Cap render resolution: above this, HiDPI fill/memory cost (∝ ratio²) isn't
// worth the marginal sharpness for point clouds. Never below 1.
const MAX_PIXEL_RATIO = 1.5;
/** Between the panes of a split view, in CSS pixels. */
const PANE_GAP = 2;
/** Pictures taken at once, in bytes: they are handed over as one text, which has a largest size. */
const MAX_ZIP = 300e6;

/** Scene-wide toggles the control panel exposes (the configuration's `show`). */
export type GlobalToggle = ShowName;
export type Orientation = "raw" | "upright";
export type ThemeName = "light" | "dark" | "dim";

export type Vec3 = [number, number, number];

/** A scene item's own placement: metres and degrees, as the UI shows them. */
export interface ItemTransform {
  position: Vec3;
  /** Euler XYZ in degrees (Three's default order), like Blender's rotation fields. */
  rotation: Vec3;
  /** Per axis, about the item's origin; 1 is its own size. */
  scale: Vec3;
}

/** Points or vertices above which building a collision shape is announced (it takes a moment). */
const BIG_GEOMETRY = 200_000;
/** How long a frame works on the timeline's take of the simulation (ms); a step takes 1 to 9. */
const TAKE_MS = 12;

/** The gizmo's size, as a share of three's default: Blender's is about half of it on screen. */
const GIZMO_SIZE = 0.5;

/** What the gizmo on the selected item does (Blender's G / R / S). */
export type GizmoMode = "translate" | "rotate" | "scale";

/** One frame of a temporal item, resolved to what a layer needs — the same two
 *  shapes the single-item add paths take. */
export type TemporalFrame =
  | { kind: "reconstruction"; id: string; label: string; data: ModelData; source?: string }
  | { kind: "asset"; id: string; label: string; uri: string; name: string };

/** What a click in the view does: select the item under it, or (with a physics object in the
 *  scene) shoot the piece it hits / blow up a blast there. */
export type ClickMode = "select" | "shoot" | "blast";

/** Where a click took effect, in CSS pixels: the box of the item it selected, or the point it hit and
 *  how far around it. */
export type ClickMark =
  | { mode: "select"; label: string; box: PaneRect }
  | { mode: "shoot" | "blast" | "focus"; x: number; y: number; radius: number };

export type { ItemType, PhysicsMode } from "../shared/messages";

/** A layer's ItemType: a lone asset says what it holds; several frames are a sequence. */
function itemType(l: SceneLayer): ItemType {
  if (l instanceof ReconstructionLayer) return "reconstruction";
  if (l instanceof LightLayer) return "light";
  if (l instanceof EnvironmentLayer) return "environment";
  if (l instanceof TextLayer) return "text";
  if (l instanceof ShotLayer) return "camera";
  if (l instanceof SectionLayer) return "section";
  if (l instanceof GroupLayer) return "group";
  return l instanceof AssetLayer && (l.frameCount === 0 || l.hasTimeline) ? l.type : "sequence"; // frames of its own: a head's, a glTF's
}

/** A layer's box in the scene's frame, its placement included; null with nothing to measure. */
function itemBounds(l: SceneLayer): Bounds | null {
  const local = l.bounds();
  return local ? transformBounds(local, placeInScene(l.object)) : null;
}

/** The box of all of them, what is about the scene aside. */
function boxOf(layers: readonly SceneLayer[]): Bounds | null {
  const parts = layers.filter((l) => !l.aside).map(itemBounds).filter((b): b is Bounds => b !== null);
  return parts.length > 0 ? unionBounds(parts) : null;
}

const middleOfBox = ({ min, max }: Bounds) => new THREE.Vector3(...min).add(new THREE.Vector3(...max)).multiplyScalar(0.5);

/** How large a box is, or a `share` of that; no side is nothing. */
const sizeOfBox = (box: Bounds, share = 1) =>
  new THREE.Vector3().fromArray(box.min.map((from, i) => Math.max(share * (box.max[i] - from), 1e-3 * diagonalOf(box))));

/** The points of what is in an item, in its frame; null where it has none that stay in place. */
const ownPointsOf = (l: SceneLayer) => (l instanceof AssetLayer || l instanceof ReconstructionLayer ? l.outline : null);

const cornersOf = (box: Bounds | null | undefined) =>
  Float32Array.from(box ? [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [0, 1, 2].map((k) => ((i >> k) & 1 ? box.max : box.min)[k])) : []);

/** The values in the bytes of an .npy (one, by the file's name) or an .npz, for frames that need `counts` of them. */
const valuesFrom = async (bytes: Uint8Array, name: string, counts: number[]) =>
  givenValues(bytes[0] === 0x50 ? await readNpz(bytes) : new Map([[name.replace(/\.npy$/i, ""), readNpy(bytes)]]), counts);

/** The values that what an item draws can be coloured by. */
function valuesIn(item: SceneLayer | undefined): Values {
  const drawn = item && drawnOf(item);
  return drawn instanceof AssetLayer || drawn instanceof ReconstructionLayer ? drawn.values : NO_VALUES;
}

/** A thousand or so of these points, spread over them. */
function sampleOf(points: Float32Array): THREE.Vector3[] {
  const count = points.length / 3, step = Math.max(1, Math.floor(count / 1000));
  return Array.from({ length: Math.ceil(count / step) }, (_, i) => new THREE.Vector3().fromArray(points, 3 * step * i));
}

/** The points that an item fills the view with, in the scene's frame: its own, or its box's corners. */
function outlineOf(l: SceneLayer): Float32Array {
  const points = ownPointsOf(l) ?? cornersOf(l.bounds()), place = placeInScene(l.object), p = new THREE.Vector3(), out = new Float32Array(points.length);
  for (let i = 0; i < points.length; i += 3) out.set(p.fromArray(points, i).applyMatrix4(place).toArray(), i);
  return out;
}

function joined(parts: readonly Float32Array[]): Float32Array {
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (all.set(p, at), at + p.length), 0);
  return all;
}

/** A matrix as messages have it: row by row. */
const rowMajor = (m: THREE.Matrix4): number[] => m.clone().transpose().toArray();

/** One entry in the Scene list. */
export interface SceneItem {
  id: string;
  label: string;
  kind: SceneLayer["kind"];
  type: ItemType;
  /** A light's parameters; undefined for anything else. */
  light?: LightSettings;
  /** A text's parameters; undefined for anything else. */
  text?: TextSettings;
  /** A camera's; undefined for anything else. */
  shot?: ShotSettings;
  section?: SectionSettings;
  /** An environment map's parameters; undefined for anything else. `visible`: it is the one in use. */
  environment?: EnvironmentSettings;
  /** Why a light that is shown does not shine, or a section does not cut: more are in use than can be. */
  off?: string;
  /** A splat item's material controls (`wrap`, `relight`, `native`); undefined for non-splats. */
  material?: { wrap: number; relight: boolean; native: boolean };
  /** A mesh's or splat's colour, roughness, metalness and textures as drawn; undefined for anything else. */
  surface?: ShownSurface;
  /** A string of lights; undefined for anything else. */
  lightString?: LightStringSettings;
  /** A primitive's shape and material; undefined for anything else. */
  primitive?: { shape: PrimitiveShape } & PrimitiveMaterial;
  /** A GNM Head's or Body's parameters, every field filled; undefined for anything else. */
  figure?: FigureState;
  /** A glTF's animations (their names), and the one playing. */
  clips?: string[];
  clip?: number;
  /** How long a glTF's animation or a video plays, in seconds. */
  duration?: number;
  /** Which way a picture or a video faces. */
  facing?: Facing;
  /** What a head's animation plays (the rest is the head's own parameters). */
  animates?: { expression: boolean; pose: boolean; identity: boolean };
  /** Its physics mode and the modes it can take; null when it cannot take part (tracks, a
   *  sequence). Off by default, but for a breakable object. */
  physics: { mode: PhysicsMode; modes: PhysicsMode[]; shape: boolean } | null;
  visible: boolean;
  /** The item it is attached to; null: none. */
  parent: string | null;
  /** The panes of a split view it is in, by number; an environment out of use is in none. */
  panes: number[];
  /** Source location (e.g. asset file URI) for the hover tooltip; undefined when unknown. */
  source?: string;
  transform: ItemTransform;
  /** Frames in this item's sequence; 0 when it isn't a temporal item. */
  frameCount: number;
  /** Which frame is on screen (0-based). */
  frame: number;
  /** Whether the playback clock is advancing this item. */
  playing: boolean;
  /** The scene's timeline says which frame it shows (its `progress`). */
  driven: boolean;
  /** How it is drawn, the fields that apply to what it shows now; undefined when none does. */
  appearance?: ShownAppearance;
  /** Cameras in this item (a reconstruction's frustums); 0 for assets and temporal items. */
  cameraCount: number;
}

/** An item's appearance for its sliders: the values drawn, and where the two open-ended ones end. */
export interface ShownAppearance extends Partial<Appearance> {
  frustumScaleMax: number;
  trackSteps: number;
  /** The values that it can be coloured by, and whether they are classes. */
  values: { name: string; classes: boolean }[];
  /** Whether it can be given values from a file, and the name of the one that it has. */
  takesValues: boolean;
  valuesFile?: string;
}

/** What the colours of some items in a pane stand for (Viewer.legends). */
export interface Legend extends Paint {
  /** Of what "classes" shows: the most frequent classes, in their order, and how many more there are. */
  classes?: { named: number[]; more: number };
  /** The items' names. */
  of: string[];
}

/** How many classes a legend names. */
const CLASSES_NAMED = 12;

/** The longest frustum the panel offers, as a share of the item's extent. */
const FRUSTUM_REACH = 0.16;

const DATA_FIELDS = ["colorBy", "colorMap", "colorRange"] as const;
const FRUSTUM_FIELDS = ["frustumScale", "frustumLineWidth", "frustumColor"] as const;
const TRACK_FIELDS = ["trackTrail", "trackOpacity", "trackDensity", "trackLineWidth", "trackSmoothing"] as const;

/** H.264 needs even dimensions. */
const even = (v: number) => Math.max(2, 2 * Math.round(v / 2));

/** What encodeCameraPath renders. */
export interface CameraPathVideo {
  /** The reconstruction whose cameras the path follows, in image-name order. */
  itemId: string;
  /** Frames per camera-to-camera segment: 1 renders exactly the cameras' views. */
  framesPerCamera: number;
  fps: number;
  /** Close the path back to the first camera (for orbits). */
  loop: boolean;
  /** Output size as a multiple of the first camera's image size. */
  scale: number;
  /** Vertical field of view (degrees) for every frame, overriding the cameras' own. */
  fov?: number;
}

/** One drawing of those a picture is the mean of: the `index`-th, through the lens of `shot`, if it is a camera's. */
interface Sample {
  index: number;
  shot?: Shot;
}

/** A drawing at a size of its own: a video's frames, a camera's picture. */
interface OffWindow {
  width: number;
  height: number;
  /** How the panes of a split view lie in it. */
  wide: boolean;
  camera: ViewCamera;
  /** Its pixels per pixel of its size: what has a size in pixels grows with it. */
  ratio?: number;
  /** The timeline's camera counts. */
  timed?: boolean;
  /** A text's size is in its pixels, not the window's. */
  ownPixels?: boolean;
  /** It is of what the window shows, with the camera that looks through. */
  ofView?: boolean;
  /** Slices as panes: each whole. */
  whole?: boolean;
}

/** Read-only snapshot of view state, for the UI to render controls from. */
export interface ViewerState {
  points: boolean;
  frustums: boolean;
  images: boolean;
  box: boolean;
  grid: boolean;
  axes: boolean;
  wireframe: boolean;
  shaded: boolean;
  studio: boolean;
  lightMarkers: boolean;
  skybox: boolean;
  ambient: number;
  toneMapping: ToneMappingMode;
  exposure: number;
  splatMode: SplatRenderMode;
  orientation: Orientation;
  theme: ThemeName;
  /** Perspective field of view, in degrees. */
  fov: number;
  /** Camera projection: perspective or orthographic (Numpad 5). */
  projection: ProjectionMode;
  /** How many panes the view is split into; 1 is no split. */
  split: number;
  /** Camera roll (tilt) about the view axis, in degrees. */
  roll: number;
  /** Whether renders (viewpoint PNG, camera-path video) size points by the cloud's
   *  own spacing, so they fill in instead of thinning out at render resolution. */
  adaptivePointSize: boolean;
  hasPoints: boolean;
  hasCameras: boolean;
  hasAssets: boolean;
  /** Whether the scene currently draws any triangle meshes (mesh assets or splats in ellipsoids mode). */
  hasMeshes: boolean;
  hasSplat: boolean;
  hasLights: boolean;
  /** Whether any asset is a bare point cloud: there are points a capture may fill in. */
  hasPointCloud: boolean;
  /** Sensible nudge for the position fields, derived from the scene's size. */
  positionStep: number;
  /** How fast temporal items play back, in frames per second (shared by all of them). */
  playbackFps: number;
  playbackMode: PlaybackMode;
  linkTimelines: boolean;
  /** Playback draws between frames what can be (a glTF's animation, a GNM Head's). */
  interpolate: boolean;
  /** The scene's timeline; null without one. */
  timeline: { spec: SceneTimeline; time: number; playing: boolean; view: TimelineView | undefined } | null;
  splitMode: SplitMode;
  /** Where the lines between the slices lie (split.ts splitLines). */
  splitAt: number[];
  /** Which GPU backend draws the scene; null until the renderer is up. */
  backend: "WebGPU" | "WebGL2" | null;
  items: SceneItem[];
  /** The scene's physics, for the Physics panel; null while no item takes part. */
  physics: PhysicsView | null;
  /** The Scene item the Inspector shows; null when none is selected. */
  selected: string | null;
  /** All that are selected, `selected` last. */
  selection: readonly string[];
  /** What Ctrl+Z would undo, and Ctrl+Shift+Z redo; null: nothing. */
  undoLabel: string | null;
  redoLabel: string | null;
  /** The camera whose picture is framed; `held`: the view is where it is. */
  look: { camera: CameraRef; label: string; held: boolean } | null;
  /** What a click in the view does. */
  clickMode: ClickMode;
  /** The camera whose focus the next click in the view sets, if any. */
  focusing: string | null;
  /** What the gizmo on the selected item does; scale is locked for a breakable object whose
   *  physics is on (its welds are calibrated to its size). */
  gizmoMode: GizmoMode;
  /** The configured chrome, and what a person may do (Viewer.configure). */
  ui: UiConfig;
  interaction: InteractionConfig;
  rotateLocked: boolean;
  scaleLocked: boolean;
}

/** The scene's simulation, as the Physics panel shows it. */
export interface PhysicsView {
  /** Whether its clock runs. */
  running: boolean;
  /** Whether the timeline has it instead. */
  timed: boolean;
  /** Sim seconds per real second. */
  speed: number;
  /** m/s². */
  gravity: number;
  /** Whether there is a floor (at the scene's bottom). */
  floor: boolean;
  /** Metres per scene unit. */
  unit: number;
  /** Whether the camera follows the object last acted on while its pieces move. */
  follow: boolean;
  /** "2 objects, moving", ... */
  status: string;
  objects: PhysicsItem[];
}

/** A chunked object's physics, as its Inspector shows it. */
export interface PhysicsItem {
  id: string;
  label: string;
  /** Calibrating its welds (its actions wait). */
  busy: boolean;
  /** A chunked object (welds, presets) rather than a rigid one. */
  breakable: boolean;
  /** A dynamic body (it moves) or a static one (it only stops others). */
  dynamic: boolean;
  /** "calibrating 40%", "3 pieces, largest 80%, moving", ... */
  status: string;
  /** Glue, x the load each weld carries at rest. */
  strength: number;
  /** Shatter on impact above this speed (m/s); Infinity = off. */
  shatterSpeed: number;
}

/** What an object's Inspector can ask of its physics. */
export type PhysicsAction = "reset" | "drop";

export class Viewer {
  /** Fired with the photo selected, which the view then looks through, and with null once there is none. */
  onSelect?: (camera: CameraView | null) => void;
  /** Fired after the scene's content or layout changes. */
  onChange?: () => void;
  /** Fired when a light's parameters or the split's lines change (for hosts persisting them without
   *  rebuilding the UI). */
  onLightsChange?: () => void;
  /** Fired after a frame was drawn: anything that shows has a frame of its own. */
  onDrawn?: () => void;
  /** Called once: the first picture is on the screen (till then the canvas is black), or there will be none. */
  onShown?: () => void;
  /** Fired when async content (e.g. an asset) fails to load. */
  onError?: (message: string) => void;
  /** Fired with structured loading progress (`update` null clears task `id`). */
  onProgress?: (id: string, label: string, update: ProgressUpdate | null) => void;
  /** Fired as a temporal item plays, so the panel can move the playhead in place.
   *  Deliberately not onChange — that would rebuild the slider several times a second. With
   *  `frameCount` when the item's length changed (a glTF clip at a new rate). */
  onFrame?: (id: string, frame: number, frameCount?: number) => void;
  /** Fired about twice a second with the frames drawn per second, or null while nothing is
   *  drawn (the loop renders on demand, so an idle scene draws no frames). */
  onFps?: (fps: number | null) => void;
  /** Fired with a physics object's status (``id`` null: the simulation's) as it changes
   *  (every step while it moves), so the panel can update its lines in place — not onChange, for
   *  the same reason as onFrame. */
  onPhysics?: (id: string | null, status: string) => void;
  /** Fired when the "+" add action is invoked (the host opens a picker). */
  onRequestAdd?: (kind: AddKind) => void;
  /** Undo and redo put items back by the messages that made them: main.ts handles these as a host's. */
  onMessages?: (messages: HostToWebview[]) => void;
  /** Fired with what a host hears about the items (messages.ts ViewerEvent): added, loaded,
   *  failed, removed, selected. */
  onEvent?: (event: ViewerEvent) => void;
  /** Fired when the configuration asks for a panel to be opened (ViewerConfig.ui.open, null: none):
   *  once, then the rail is the person's. */
  onOpenPanel?: (panel: PanelName | null) => void;
  /** Called with what a click in the view did, to show it there. */
  onClickMark?: (mark: ClickMark) => void;
  /** Fired with a rendered file (viewpoint PNG, camera-path video) as a data URL, to save (main.ts: via the host, or an in-page download). */
  onSaveFile?: (data: string, suggestedName: string) => void;

  /** Set once the GPU device is up (see initRenderer); nothing renders before. */
  private renderer?: WebGPURenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly orthoCamera: THREE.OrthographicCamera;
  private projection: ProjectionMode = "perspective";
  private readonly controls: OrbitControls;
  private readonly walk: WalkController;
  private readonly root: THREE.Group;
  private readonly interaction: CameraInteraction;
  private altSnappedDuringOrbit = false;
  private orbitButtonDown = false;
  private orbitMoved = false;
  private readonly orbitStart = new THREE.Vector2();
  private lastAnimTime = 0;

  private layers: SceneLayer[] = [];
  private readonly byId = new Map<string, SceneLayer>();
  private grid?: THREE.GridHelper;
  private axes?: THREE.AxesHelper;
  /** The splat renderer — one per scene, created lazily the first time splatting
   *  is used and removed once no splat asset is left (see syncSplats). */
  private splats?: SplatDrawer;
  /** What the scene's sections hide. */
  private readonly sections = new Sections();
  /** The items' colours by data. */
  private readonly data = new DataColors();
  /** Unified scene lighting: built-in Studio rig + point light items for meshes and material splats. */
  private readonly lighting = new SceneLighting(this.sections, this.data);
  /** Created with the first light that casts shadows. */
  private shadows?: LightShadows;
  /** Bounded undo/redo stack for reversible scene edits (transforms, lights, materials, visibility, rename). */
  private readonly history = new HistoryStack({
    later: (of, run) => {
      const loading = of.find((o) => o.startsWith(EDITS) && this.loading.has(o.slice(EDITS.length)));
      return loading !== undefined && this.whenLoaded(loading.slice(EDITS.length), true, run);
    },
  });
  /** What the gizmo is on when it moves several items: a node in their middle, and where that was as the drag began. */
  private readonly pivot = new THREE.Object3D();
  private pivotFrom = new THREE.Matrix4();
  /** The light the pointer moves while the L key is held, and where the pointer last was. */
  private placingLight: LightLayer | null = null;
  private lightCount = 0;
  private groupCount = 0;
  private primitiveCount = 0;
  private textCount = 0;
  private shotCount = 0;
  private sectionCount = 0;
  private lightStringCount = 0;
  /** Primitives added while content was loading, placed once it is in (unless placed meanwhile). */
  private readonly unplaced = new Set<string>();
  private readonly pointer = new THREE.Vector2();
  private readonly scratchLo = new THREE.Vector3();
  private readonly scratchHi = new THREE.Vector3();
  private readonly scratchCenter = new THREE.Vector3();
  private bounds: Bounds = { min: [-1, -1, -1], max: [1, 1, 1] };
  /** Environments being put back of which the host was never told (`EnvironmentLayer.quiet`). */
  private readonly quietly = new Set<string>();
  /** What is to be built again once many items are changed (`asOne`). */
  private pending: { panel: boolean; helpers: boolean } | null = null;
  /** What to select again once it is back: it was, when its place was taken (expectItem). */
  private reselect: readonly string[] | null = null;
  /** The host's starting viewpoint (see SetViewMsg), in the scene's own frame;
   *  null fits the camera to the scene's bounds instead. */
  private homeView: { position: Vec3; target: Vec3; once: boolean } | null = null;

  // Scene-wide display state.
  private readonly opts: DisplayToggles = {
    points: true,
    frustums: true,
    images: true,
    box: true,
  };
  private showGrid = true;
  private showAxes = true;
  private wireframe = false;
  // Lighting is off by default, as every lighting switch is: "Shaded" off shows
  // unlit albedo (base color + texture only).
  private shaded = false;
  private lightMarkers = false;
  private showSkybox = false;
  /** The environment lighting the scene, and the built-in one it has with none in use. */
  private bakedEnv: BakedEnvironment | null = null;
  private room?: BakedEnvironment;
  /** How many panes the view is split into (1: no split), and the panes each item is in, by its id;
   *  one never changed is not in it: it is in all of them. Kept while there are fewer panes. */
  private split: number = CONFIG_DEFAULTS.split;
  private readonly panes = new Map<string, PaneSet>();
  /** What each item is attached to; a text says so in its settings (`parentOf`). */
  private readonly parents = new Map<string, string>();
  /** While the panes have different environments. */
  /** While a picture is the mean of many drawings. */
  private averager?: Averager;
  private paneEnvironments?: PaneEnvironments;
  /** Added to the environment's turn: 0 or a whole one, the other each time its map changes (`applyEnvironment`). */
  private wholeTurn = 0;
  private splatMode: SplatRenderMode = "splatting";
  /** How each item is drawn, by its id; one never changed is not in it. */
  private readonly looks = new Map<string, Appearance>();
  /** The frustum size measured for each item with cameras (see measureFrustums). */
  private readonly measuredFrustums = new Map<string, number>();
  private orientation: Orientation = "upright";
  // UI + viewport color scheme; applied to <body data-viewer-theme> so the CSS
  // palette and the 3D background follow it. Default is dark (the glass look).
  private themeName: ThemeName = "dark";
  // Palette turn for the next scene item's fallback color. Taken per ITEM, not per
  // layer — see addTemporal, where one turn covers every frame.
  private readonly colorTurns = new Map<string, number>();
  /** The items' ids as the Scene list has them (but for the tree), from when they are asked for: their downloads end in any order. */
  private order: string[] = [];
  /** What was sent about each item still loading: a saved scene does not have it yet. */
  private readonly sent = new Map<string, HostToWebview[]>();
  /** The files that a step to undo reads again: they stay readable. */
  private readonly heldFiles = new Set<string[]>();
  // Temporal items currently playing, and the clock that steps them (shared, so
  // several sequences advance together). Empty is the common case: the clock in
  // `animate` costs one Set size check per frame.
  private readonly playingLayers = new Set<Timeline>();
  private readonly playDirs = new WeakMap<Timeline, 1 | -1>();
  /** The scene's physics: every physics object's run, in a World per pane. */
  private readonly physics = new PhysicsRuntime();
  private readonly bullets = new Bullets();
  /** Whether something moved in the last frame (advancePhysics). */
  private physicsMoving = false;
  /** Frames drawn since ``fpsSince`` (ms), for onFps. */
  private fpsFrames = 0;
  private fpsSince = 0;
  /** What the Physics panel was last built from (physicsChanged). */
  private physicsShown = "";
  /** Whether the camera follows ``followRun`` (the object last acted on) while its pieces move. */
  private followPhysics = true;
  private followRun?: PhysicsRun;
  /** The pane it is followed in: where it was last acted on. */
  private followPane = 0;
  /** Whether the physics has a floor (at the scene's bottom: placeFloor). */
  private floorOn = true;
  /** The selected items, in the order they were selected. */
  private picked: readonly string[] = [];
  /** Items given a body on demand (setPhysicsMode): its run, its node, its holder, its mode. */
  private readonly rigid = new Map<string, { run: PhysicsRun; holder: THREE.Object3D }>();
  /** setPhysicsMode calls by item id: one awaiting a big voxelization drops out if a later call
   *  came meanwhile. */
  private readonly modeCalls = new Map<string, number>();
  /** Items whose content is not all there yet, with what stops their load (expectItem), and what waits
   *  for it (whenLoaded), by id. */
  private readonly loading = new Map<string, AbortController>();
  private readonly afterLoad = new Map<string, { run: () => void; regardless: boolean }[]>();
  /** Play was asked for while items were loading: ask again once they are in, as a World with
   *  nothing moving in it yet puts itself to sleep. */
  private playAfterLoad = false;
  /** Items to be bodies of the physics once loaded, by id: a scene's `play` waits for them (playPhysics). */
  private readonly joining = new Set<string>();
  /** Loading items that take the place of an item that was all there (its file read again). */
  private readonly inPlace = new Set<string>();
  /** What each item, or a sequence's frame, was read from, by its id: a file's URL, or a model's (rememberFiles). */
  private readonly readFrom = new Map<string, { item: string; from: string | ColmapModelRef; name?: string }>();
  /** Deferred setPlaying intents for temporal items that arrived while still loading (e.g. manifests). */
  private readonly pendingPlaying = new Map<string, boolean>();
  /** What is being read for a figure (figureFile), by "kind:id": the last one asked for; for an animation,
   *  with the frame / playback asked for meanwhile. */
  private readonly loads = new Map<string, Held>();
  /** The scene unit asked for (setPhysicsUnit), applied to the physics once the slider settles. */
  private unitWanted = 1;
  private unitTimer?: ReturnType<typeof setTimeout>;
  /** Pending re-voxelizations of rescaled rigid items (reshapeSoon), by item id. */
  private readonly reshapes = new Map<string, ReturnType<typeof setTimeout>>();
  /** Chunked objects switched off (they take part by default). */
  private readonly physicsOff = new Set<string>();
  private clickMode: ClickMode = "select";
  private focusing?: string;
  /** Deferred clickMode from a manifest `physics` message that arrived while its asset was loading. */
  private pendingClickMode?: ClickMode;
  /** The configured chrome and interaction (configure; the "full" preset until then), and the
   *  viewport background replacing the theme's, if any. */
  private ui: UiConfig = { ...FULL_UI };
  private allowed: InteractionConfig = { ...FULL_INTERACTION };
  private background: THREE.Color | null = null;
  /** The gizmo on the selected item (three's TransformControls), what it does, and whether the
   *  pointer went down on it (so the click it makes selects or shoots nothing). */
  private readonly gizmo: TransformControls;
  private gizmoMode: GizmoMode = "translate";
  private gizmoPressed = false;
  private readonly canvas: HTMLCanvasElement;
  private playbackFps = 10;
  private playbackMode: PlaybackMode = "loop";
  private linkTimelines: boolean = CONFIG_DEFAULTS.linkTimelines;
  private interpolate: boolean = CONFIG_DEFAULTS.interpolate;
  private readonly timeline = new TimelinePlayer();
  /** The scene's timeline is at another time, or is another. */
  onTimeline?: (time: number, playing: boolean) => void;
  /** What is being moved by hand (`hold`). `frame`: what its place is in. */
  private held: { layer: SceneLayer; own: Place; drawn: Place; frame: THREE.Matrix4 }[] | null = null;
  /** The view's own camera as it was when it was freed from the timeline's; null while it is not (freeView). */
  private away: ViewPose | null = null;
  /** The pointer went down on the view, which is free from here once it turns: a click leaves it as it was. */
  private taking: ViewPose | null = null;
  /** The camera the view looks through; null: none. */
  private look: Look | null = null;
  /** The view's own as it was, while a person has the view, which the timeline's camera item had; else null. */
  private roams: OwnView | null = null;
  /** The one it looked through last. */
  private lastShot?: CameraRef;
  /** Where its picture is in the window has changed (`shotFrames`). */
  onFrames?: () => void;
  /** The pointer has the view: OrbitControls is between its start and its end. */
  private turning = false;
  /** The timeline is being edited: its ways are drawn, by what they were last drawn for. */
  private paths: TimelinePaths | null = null;
  private pathsOf: unknown[] = [];
  private splitMode: SplitMode = CONFIG_DEFAULTS.splitMode;
  private splitAt: number[] = [];
  private lastStep = 0;
  // Camera roll (tilt) about the view axis, in degrees. Re-applied every frame
  // after OrbitControls.update() (which owns the un-rolled orientation).
  private rollDeg = 0;
  // On-demand rendering: render only when the camera is moving (damping) or
  // something requested a redraw, instead of re-rasterizing the cloud every frame.
  private needsRender = true;
  /** The timeline has shown another frame of a sequence, whose images are read once it stands still. */
  private staleTextures = false;
  /** How much of the view something covers, in pixels (`cover`). */
  private covered = { bottom: 0, right: 0 };
  /** What makes an orthographic view's sideways pan follow the pointer (fitAspect). */
  private orthoPanX = 1;
  // The camera-path video being rendered, if any; while set, the live render loop
  // stands down (the canvas is the video's frame buffer, and shows its frames).
  private videoRender?: { cancelled: boolean; split: number; wide: boolean; sliced: boolean; at: number[]; timed?: THREE.Camera; ownPixels: boolean; ofView: boolean };
  /** The pictures being taken one after another (renderCameras). */
  private pictures?: { cancelled: boolean };
  /** Settles once they are: a page's capture waits for it. */
  picturesTaken: Promise<void> = Promise.resolve();
  // Renders size points by each cloud's spacing (see adaptPoints); the spacing is
  // measured once per geometry, on its first render.
  private adaptivePointSize: boolean = CONFIG_DEFAULTS.adaptivePointSize;
  private readonly pointSpacing = new WeakMap<THREE.BufferGeometry, number>();

  constructor(container: HTMLElement = document.body) {
    // Apply the default theme before reading any themed CSS var below (the
    // 3D background reads --vscode-editor-background, which the theme overrides).
    document.body.dataset.viewerTheme = this.themeName;
    const canvas = document.createElement("canvas");
    container.appendChild(canvas);
    this.canvas = canvas;

    this.scene = new THREE.Scene();
    this.scene.background = themeColor("--vscode-editor-background", 0x1e1e1e);
    this.root = new THREE.Group();
    this.scene.add(this.root);

    this.scene.add(this.lighting.studioGroup);
    this.scene.add(this.bullets.object);

    this.camera = new THREE.PerspectiveCamera(
      DEFAULT_FOV,
      window.innerWidth / window.innerHeight,
      0.01,
      1e6
    );
    const initAspect = window.innerWidth / Math.max(window.innerHeight, 1);
    this.orthoCamera = new THREE.OrthographicCamera(-initAspect, initAspect, 1, -1, 0.01, 1e6);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    // It pans by the canvas' size, and the view may be a part of it (fitAspect). `panSpeed` sets that right, but
    // for an orthographic view's width, which is measured by the canvas' width.
    const controls = this.controls as unknown as { _pan(x: number, y: number): void };
    const pan = controls._pan;
    controls._pan = (x, y) => pan.call(controls, this.projection === "orthographic" ? x * this.orthoPanX : x, y);
    // Hybrid Blender navigation: MMB = orbit, Shift+MMB = pan, Ctrl+MMB = zoom,
    // while LMB = orbit and RMB = pan remain active for trackpads and web embeds.
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.ROTATE,
      RIGHT: THREE.MOUSE.PAN,
    };
    canvas.addEventListener(
      "pointerdown",
      (e) => {
        if (e.button === 1) {
          this.controls.mouseButtons.MIDDLE =
            e.ctrlKey || e.metaKey ? THREE.MOUSE.DOLLY : THREE.MOUSE.ROTATE;
        }
        const isOrbitBtn =
          !this.gizmoPressed &&
          (e.button === 0 || e.button === 1) &&
          !e.shiftKey &&
          !e.ctrlKey &&
          !e.metaKey;
        this.orbitButtonDown = isOrbitBtn;
        this.orbitMoved = false;
        this.orbitStart.set(e.clientX, e.clientY);
        this.altSnappedDuringOrbit = false;
      },
      true
    );
    // Suppress browser middle-click autoscroll icon while using Blender MMB orbit/pan/zoom.
    canvas.addEventListener("mousedown", (e) => {
      if (e.button === 1) e.preventDefault();
    });
    canvas.addEventListener("auxclick", (e) => {
      if (e.button === 1) e.preventDefault();
    });
    this.controls.addEventListener("start", () => {
      this.turning = true;
      this.startTurn();
    });
    this.controls.addEventListener("end", () => {
      this.turning = false;
      this.viewTurned();
      if (this.taking) this.returnToCamera();
      if (this.altSnappedDuringOrbit) {
        this.altSnappedDuringOrbit = false;
        this.snapToNearestCardinal();
      }
      this.orbitButtonDown = false;
      this.orbitMoved = false;
      this.refreshTextures();
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Alt" && this.orbitButtonDown && this.orbitMoved) {
        this.altSnappedDuringOrbit = true;
      }
    });

    this.walk = new WalkController({
      dom: canvas,
      camera: this.camera,
      onConfirm: (forward, dist) => {
        this.controls.target.copy(this.camera.position).addScaledVector(forward, dist);
        this.controls.enabled = true;
        this.controls.update();
        this.gizmo.enabled = true;
        this.refreshTextures();
        this.onChange?.();
        this.requestRender();
      },
      onCancel: (saved) => {
        this.camera.position.copy(saved.position);
        this.controls.target.copy(saved.target);
        this.rollDeg = saved.rollDeg;
        this.controls.enabled = true;
        this.gizmo.enabled = true;
        if (saved.projection === "orthographic") {
          this.setProjection("orthographic", false);
        } else {
          this.controls.update();
          this.requestRender();
        }
      },
      onMoved: this.requestRender,
    });

    this.gizmo = new TransformControls(this.camera, canvas);
    this.gizmo.size = GIZMO_SIZE;
    // Before the gizmo's own listeners: which pane the pointer is at it in.
    for (const type of ["pointerdown", "pointermove"] as const) {
      canvas.addEventListener(type, (e) => this.aimGizmo(e), true);
    }
    // Around the gizmo's own: a drag starts from where the item is by then.
    canvas.addEventListener("pointerdown", (e) => {
      if (e.button === 0 && this.gizmo.object && this.gizmo.enabled) this.hold(this.movable());
    }, true);
    canvas.addEventListener("pointerdown", () => {
      if (!this.held || this.placingLight) return;
      if (!this.gizmo.dragging) this.dropHeld();
      else if (this.held.some(({ layer }) => this.timeline.places(layer.id))) this.pauseForKey();
    });
    canvas.addEventListener("pointercancel", () => this.gizmo.pointerUp(null)); // it knows of none itself
    this.gizmo.addEventListener("change", () => this.requestRender());
    this.gizmo.addEventListener("objectChange", () => {
      if (this.gizmo.object === this.pivot) return this.movePicked();
      const [layer] = this.movable();
      if (layer) this.keepEven(layer);
    });
    this.gizmo.addEventListener("mouseDown", () => {
      this.gizmoPressed = true;
    });
    this.gizmo.addEventListener("dragging-changed", (e) => {
      this.controls.enabled = !e.value; // the gizmo's drag is not an orbit
      if (!e.value) setTimeout(() => (this.gizmoPressed = false), 0); // after this pointerup's click handler
      const object = this.gizmo.object;
      if (e.value && object) {
        this.pivotFrom.copy(this.pivot.matrix);
      } else if (this.held) {
        this.letGo();
      }
    });
    this.scene.add(this.gizmo.getHelper());
    this.root.add(this.pivot);
    canvas.addEventListener("pointermove", (e) => {
      this.pointer.set(e.clientX, e.clientY);
      if (this.orbitButtonDown && !this.gizmoPressed) {
        if (!this.orbitMoved && Math.hypot(e.clientX - this.orbitStart.x, e.clientY - this.orbitStart.y) > 5) {
          this.orbitMoved = true;
        }
        if (this.orbitMoved && e.altKey) {
          this.altSnappedDuringOrbit = true;
        }
      }
      if (this.placingLight) this.placeLight();
    });

    this.interaction = new CameraInteraction({
      dom: canvas,
      getCamera: () => this.activeCamera,
      asDrawn: (read) => this.asDrawn(read),
      reconstructions: (pane) => this.reconstructionLayers(pane),
      locate: (x, y) => this.locate(x, y),
      onPick: (layerId, image) => this.lookThrough({ item: this.itemOf(layerId), image }),
      onSelect: (cam) => this.onSelect?.(cam),
      requestRender: this.requestRender,
      onMiss: (ray, pane, more) => this.viewClick(ray, pane, more),
      takesClick: (ray, pane) => this.focusClick(ray, pane),
      ignoreClick: () => this.gizmoPressed || this.walk.active,
    });
    this.physics.onChange = () => this.byItself(() => this.physicsChanged());
    this.physics.asDrawn = (read) => this.asDrawn(read);
    this.physics.shows = (run, pane) => {
      const layer = this.layers.find((l) => this.runOf(l) === run);
      return !layer || this.shown(layer, pane);
    };

    window.addEventListener("resize", () => this.onResize());

    // Default empty scene so the viewport is navigable before any content.
    // applyOrientation (not just fitCamera) so the default upright flip is
    // applied to `root` from the start, not only after the first U toggle.
    this.rebuildHelpers();
    this.applyOrientation();
    this.rendererUp = this.initRenderer(canvas).catch((err: unknown) => {
      console.error("3DView: no renderer", err);
      this.onError?.(`Can't start the renderer: ${err instanceof Error ? err.message : String(err)}`);
      this.onShown?.();
    });
  }

  /** Settles once the renderer is up, or could not start (capture throws then). `ready` is sent
   *  before it, so content loads while the GPU starts. */
  readonly rendererUp: Promise<void>;

  /**
   * Bring up the renderer: WebGPU where the host has it, else three's WebGL2 backend
   * (Radix, which draws the splats, runs on either). Asynchronous — the GPU device
   * has to be requested — so nothing renders until it resolves; content added
   * meanwhile is simply drawn by the first frame. `directCanvas: false` keeps three's
   * usual sRGB output, which every material here is tuned for.
   */
  private async initRenderer(canvas: HTMLCanvasElement): Promise<void> {
    const renderer = await createRenderer({ canvas, antialias: true, directCanvas: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    renderer.setSize(window.innerWidth, window.innerHeight);
    this.lighting.tone(renderer);
    this.renderer = renderer;
    registerLightNodes(renderer);
    this.lighting.webgpu = this.onWebGPU;
    // Lighting for lit mesh materials (glTF PBR, PLY/OBJ) and material splats. The IBL
    // is load-bearing, not decoration: without it metalness/roughness maps render black.
    this.scene.environmentIntensity = this.lighting.ambient;
    this.applyEnvironment();
    this.syncSplats(); // a splat may have arrived before the renderer did
    this.animate();
    this.onChange?.(); // the panel shows which backend came up
  }

  // --- Public API -----------------------------------------------------------
  getState(): ViewerState {
    const recon = this.reconstructionLayers();
    return {
      points: this.opts.points,
      frustums: this.opts.frustums,
      images: this.opts.images,
      box: this.opts.box,
      grid: this.showGrid,
      axes: this.showAxes,
      wireframe: this.wireframe,
      shaded: this.shaded,
      studio: this.lighting.studio,
      lightMarkers: this.lightMarkers,
      skybox: this.showSkybox,
      ambient: this.lighting.ambient,
      exposure: this.lighting.exposure,
      toneMapping: this.lighting.toneMapping,
      splatMode: this.splatMode,
      orientation: this.orientation,
      theme: this.themeName,
      fov: this.camera.fov,
      projection: this.projection,
      split: this.split,
      roll: this.rollDeg,
      adaptivePointSize: this.adaptivePointSize,
      hasPoints: recon.some((l) => l.pointCount > 0),
      hasCameras: recon.some((l) => l.cameraCount > 0),
      hasAssets: this.layers.some((l) => l.kind === "asset"),
      hasMeshes: this.assetLayers().some(
        (l) => l.type === "mesh" || l.type === "voxels" || l.figure || (l.isSplat && this.splatMode === "ellipsoids")
      ),
      hasSplat: this.assetLayers().some((l) => l.isSplat),
      hasLights: this.lightLayers().length > 0,
      hasPointCloud: this.assetLayers().some((l) => l.isPointCloud),
      positionStep: roundToPowerOfTen(diagonalOf(this.bounds) / 100),
      playbackFps: this.playbackFps,
      playbackMode: this.playbackMode,
      linkTimelines: this.linkTimelines,
      timeline: this.timeline.timeline && { spec: this.timeline.timeline, time: this.timeline.time, playing: this.timeline.playing, view: this.timelineView },
      interpolate: this.interpolate,
      splitMode: this.splitMode,
      splitAt: [...this.splitAt],
      backend: this.renderer
        ? this.onWebGPU
          ? "WebGPU"
          : "WebGL2"
        : null,
      physics: this.physics.runs.length === 0 ? null : {
        running: this.physics.running,
        timed: this.physics.timed,
        speed: this.physics.speed,
        gravity: this.physics.gravity,
        floor: this.floorOn,
        unit: this.unitWanted,
        follow: this.followPhysics,
        status: this.physics.status,
        objects: this.layers.flatMap((l) => {
          const run = this.runOf(l);
          return run ? [{ id: l.id, label: l.label, busy: run.calibrating, status: run.status,
            breakable: run.breakable, dynamic: run.dynamic,
            strength: run.strength, shatterSpeed: run.shatterSpeed }] : [];
        }),
      },
      undoLabel: this.history.undoLabel,
      redoLabel: this.history.redoLabel,
      selected: this.selectedId,
      selection: this.picked,
      look: this.look?.framed ? { camera: this.look.camera, label: this.lookedThrough?.label ?? "", held: this.look.held } : null,
      clickMode: this.clickMode,
      focusing: this.focusing ?? null,
      gizmoMode: this.gizmoMode,
      ui: this.ui,
      interaction: this.allowed,
      rotateLocked: this.rotateLocked(),
      scaleLocked: this.scaleLocked(),
      items: (() => {
        const lights = [...Array(this.split).keys()].map((pane) => this.lightLayers().filter((l) => this.shown(l, pane)));
        const shining = new Set(lights.flatMap((here) => here.slice(0, MAX_LIGHTS)));
        const dimmed = new Set(lights.flat().filter((l) => !shining.has(l))), cutting = this.sectionsUsed();
        return this.layers.map((l) => ({
          id: l.id,
          label: l.label,
          kind: l.kind,
          type: itemType(l),
          physics: this.physicsModes(l),
          visible: l.visible,
          parent: this.parentOf(l.id),
          panes: this.shownIn(l),
          source: l.source,
          transform: readTransform(l.object),
          frameCount: timelineOf(l)?.frameCount ?? 0,
          frame: timelineOf(l)?.frame ?? 0,
          playing: this.playingLayers.has(l as Timeline),
          driven: this.timeline.drives(l.id),
          cameraCount: l instanceof ReconstructionLayer ? l.cameraCount : 0,
          light: l instanceof LightLayer ? { ...l.settings } : undefined,
          environment: l instanceof EnvironmentLayer ? l.settings : undefined,
          text: l instanceof TextLayer ? { ...l.settings } : undefined,
          shot: l instanceof ShotLayer ? l.settings : undefined,
          section: l instanceof SectionLayer ? l.settings : undefined,
          off: l instanceof LightLayer && dimmed.has(l) ? `At most ${MAX_LIGHTS} visible lights shine at once — hide another light to turn this one on`
            : l instanceof SectionLayer && this.shown(l) && cutting.length === MAX_SECTIONS && !cutting.includes(l) ? `At most ${MAX_SECTIONS} sections cut at a time — hide another to turn this one on` : undefined,
          material: this.itemMaterialState(l),
          surface: this.drawnAsset(l)?.shownSurface,
          ...(l instanceof AssetLayer && l.lightString && { lightString: l.lightString.settings }),
          ...(l instanceof AssetLayer && l.primitive && { primitive: { shape: l.primitive.shape, ...l.primitive.settings } }),
          ...(l instanceof AssetLayer && l.figure && { figure: l.figure.state }),
          ...(l instanceof AssetLayer && l.clipNames && { clips: l.clipNames, clip: l.clip }),
          ...(l instanceof AssetLayer && l.duration !== undefined && { duration: l.duration }),
          ...(l instanceof AssetLayer && l.facing && { facing: l.facing }),
          ...(l instanceof AssetLayer && l.figure?.animation && { animates: {
            expression: !!l.figure.animation.expression, pose: !!l.figure.animation.rotations, identity: !!l.figure.animation.identity,
          } }),
          appearance: this.shownAppearance(l),
        }));
      })(),
    };
  }

  addReconstruction(id: string, label: string, data: ModelData, source?: string, signal = this.expectItem(id)): void {
    if (signal.aborted) return; // removed while it was fetched
    this.attach(this.buildReconstruction(id, id, label, data, source));
    this.loaded(id);
  }

  /** An item is on its way and not yet in the scene (main.ts: a COLMAP model being fetched, a
   *  group's members; addTemporal: its frames decoding). removeItem stops it meanwhile: the signal, which
   *  goes to its downloads, and after which it must not enter the scene, nor anything be said about it.
   *  An item of that id makes way, and the view stays: silently if it was itself still loading (sent
   *  again: this one is meant). */
  expectItem(id: string): AbortSignal {
    const again = this.loading.has(id);
    if (!again && !this.byId.has(id)) this.enters(id);
    else this.makeWay(id, again);
    const load = new AbortController();
    this.loading.set(id, load);
    return load.signal;
  }

  /** Take an item out for another of its id, which is added next: it takes over the selection, the panes, what is attached
   *  to it and what looks at it, and the view stays. */
  makeWay(id: string, again = false): void {
    const panes = this.panes.get(id), inPlace = !again || this.inPlace.has(id);
    if (this.picked.includes(id)) this.reselect ??= this.picked;
    this.removeItem(id, { again, back: true });
    if (panes !== undefined) this.panes.set(id, panes);
    if (inPlace) this.inPlace.add(id);
  }

  /** Hold ``run`` until item ``id`` is loaded, if it is on its way; false when there is nothing to
   *  wait for. ``content``: wait for a listed item's content too (its body is made from it). What
   *  comes after something held is held too, or it would be undone by it. ``regardless``: also when that item never comes. */
  whenLoaded(id: string, content: boolean, run: () => void, regardless = false): boolean {
    if (!this.loading.has(id) || (!content && this.byId.has(id) && !this.afterLoad.has(id))) return false;
    this.afterLoad.set(id, [...(this.afterLoad.get(id) ?? []), { run, regardless }]);
    return true;
  }

  /** A held message makes ``id`` a body, once it is loaded. */
  willJoin(id: string): void {
    this.joining.add(id);
  }

  /** ``id`` is in the physics, or will not be: the last one starts a `play` that waited. They join in the scene's
   *  order, not in that of their downloads: what happens depends on it, and is to be the same in every pane. */
  private joined(id: string): void {
    if (!this.joining.delete(id) || this.joining.size > 0 || !this.playAfterLoad) return;
    const order = this.layers.map((l) => this.runOf(l));
    this.physics.runs.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    this.playPhysics(true);
  }

  /** What `id` is read from, itself an item or a frame of `item`: a manifest names it, and it can be read again to save the
   *  scene with its files. A dropped one (blob:) stays readable till its item goes: it is the file on disk, not a copy. */
  rememberFiles(id: string, from: string | ColmapModelRef, item = id, name?: string): void {
    this.readFrom.set(id, { item, from, name });
  }

  private forgetFiles(item: string): void {
    const urls = this.filesOf(item);
    for (const [id, file] of this.readFrom) if (file.item === item) this.readFrom.delete(id);
    this.releaseFiles(urls);
  }

  /** The URLs of all that an item (none given: every one) was read from. */
  private filesOf(item?: string): string[] {
    return [...this.readFrom.values()].filter((file) => item === undefined || file.item === item).flatMap(({ from }) =>
      typeof from === "string" ? [from, ...sideFilesOf(from)] : [...Object.values(from.urls), ...Object.values(from.imageUrls ?? {})]);
  }

  /** Those of `urls` that neither an item nor a step to undo is of any more need not be readable. */
  private releaseFiles(urls: string[]): void {
    urls = urls.filter((url) => url.startsWith("blob:"));
    if (urls.length === 0) return;
    const used = new Set([...this.filesOf(), ...[...this.heldFiles].flat()]);
    for (const url of urls) {
      if (used.has(url)) continue;
      URL.revokeObjectURL(url);
      forgetSideFiles(url);
    }
  }

  /** ``id`` is no longer loading: what waited for it runs if it ``arrived``, else is dropped.
   *  ``again``: its load starts over. */
  private settleLoad(id: string, arrived: boolean, again = false): void {
    this.loading.delete(id);
    this.sent.delete(id);
    this.inPlace.delete(id);
    this.pendingPlaying.delete(id);
    const waiting = this.afterLoad.get(id) ?? [];
    this.afterLoad.delete(id);
    for (const { run, regardless } of waiting) if (arrived || regardless) run();
    if (!arrived) this.joined(id);
    if (arrived && this.reselect?.includes(id)) {
      const { reselect } = this;
      this.select(reselect);
      if (this.picked.length < reselect.length) this.reselect = reselect; // others are being read again too
    }
    if (again) return;
    if (this.playAfterLoad && this.loading.size === 0) this.playPhysics(true, false);
    if (this.loading.size === 0 && this.unplaced.size > 0) {
      const waiting = [...this.unplaced].map((s) => this.byId.get(s)), shapes = waiting.filter((l) => l instanceof AssetLayer);
      shapes.forEach((l) => this.placePrimitive(l)); // still out of the bounds they are placed against
      this.unplaced.clear();
      if (shapes.length > 0) this.placed(shapes[0].id, true); // bounds, grid, Inspector: one refresh for all
      const sections = waiting.filter((l) => l instanceof SectionLayer);
      sections.forEach((l) => this.placeSection(l));
      if (sections.length > 0) this.placed(sections[0].id, false);
      const texts = waiting.filter((l) => l instanceof TextLayer);
      texts.forEach((l) => this.placeText(l)); // above those, too
      if (texts.length > 0) this.placed(texts[0].id, false);
    }
  }

  /** ``id`` could not be loaded: the host hears itemFailed, the person sees ``message``;
   *  neither if it was removed meanwhile (``signal``). */
  fail(id: string, message: string, signal?: AbortSignal): void {
    if (signal?.aborted) return;
    this.settleLoad(id, false);
    this.forgetFiles(id);
    if (!this.byId.has(id)) this.leaves(id);
    this.onProgress?.(id, "", null); // before the message, which it would hide
    if (!this.byId.has(id)) this.panes.delete(id);
    this.onEvent?.({ type: "itemFailed", id, message });
    this.onError?.(message);
  }

  /**
   * Build a reconstruction layer for the item `item` (itself, or the sequence it is a frame of),
   * sizing that item's frustums from the first model to arrive (see CLAUDE.md, "Frustum size is
   * measured, not guessed"): a sequence's do not change from frame to frame.
   */
  private buildReconstruction(
    item: string,
    id: string,
    label: string,
    data: ModelData,
    source?: string
  ): ReconstructionLayer {
    if (!this.byId.has(item)) { // its first model: it joins the scene with it
      this.measuredFrustums.set(item, this.measureFrustums(data));
    }
    return new ReconstructionLayer(id, label, data, this.displayOptions(item), this.requestRender, source);
  }

  /** The frustum size what the cameras see asks for, falling back to one slider step of the model's
   *  extent when it gives nothing to measure, and capped at the slider's own maximum so the initial
   *  value is always one it can express. */
  private measureFrustums(data: ModelData): number {
    const max = FRUSTUM_REACH * diagonalOf(computeLocalBounds(data));
    const spacingCap = frustumScaleFromSpacing(data.cameras);
    const initial = frustumScaleFromDepth(data) || max / 80;
    return Math.min(spacingCap > 0 ? Math.min(initial, spacingCap) : initial, max);
  }

  addAsset(id: string, label: string, uri: string, name: string): void {
    const signal = this.expectItem(id);
    this.rememberFiles(id, uri, id, name);
    const layer = new AssetLayer(id, label, fileOf({ uri, name }), this.colorFor(id));
    layer.onRedraw = () => this.requestRender();
    this.list(layer);
    this.hang(layer);
    this.onEvent?.({ type: "itemAdded", id, label });
    this.onProgress?.(id, label, { phase: "Loading", fraction: null });
    layer
      .load(uri, name, this.assetOptions(id), (u) => signal.aborted || this.onProgress?.(id, label, u), signal)
      .then(() => {
        if (signal.aborted) return layer.dispose(); // removed while it decoded
        layer.setVisible(layer.visible); // as wanted: a host or the eye may have hidden it meanwhile
        this.syncShown(layer);
        if (layer.physics && !this.simulable(id)) this.physicsOff.add(id);
        else if (layer.physics) {
          layer.physics.setEnabled(this.shown(layer)); // hidden while loading: nothing hits it
          this.physics.add(layer.physics);
          if (this.pendingClickMode) {
            const m = this.pendingClickMode;
            this.pendingClickMode = undefined;
            this.setClickMode(m);
          }
          if (this.physics.running) {
            // A manifest or host started physics before this asset finished loading: join now.
            void this.physics.play();
          }
        }
        const { position, quaternion, scale } = layer.object;
        if (layer.figure && !layer.object.userData.hostMatrix && position.lengthSq() === 0 && quaternion.equals(UNTURNED) && scale.equals(UNSCALED)) {
          // Stood up in the view: GNM's +y is up, the data frame's is down while Upright is on. Not
          // when a host or a manifest placed it while it loaded: its placement wins.
          layer.object.rotation.set(this.orientation === "upright" ? Math.PI : 0, 0, 0);
          layer.object.updateMatrix();
        }
        // The scene state may have changed while this was loading; a no-op otherwise.
        this.syncLayerState(layer, id);
        this.syncSplats(); // this asset may be the scene's first splat
        this.refreshScene(this.contentCount() === 1 && !this.inPlace.has(id)); // fit only if it's the first item
        this.loaded(id);
      })
      .catch((err: Error) => {
        if (signal.aborted) return; // removed while loading: nothing failed
        this.onEvent?.({ type: "itemFailed", id, message: err.message });
        this.removeItem(id);
        this.onError?.(err.message);
      })
      .finally(() => {
        if (!signal.aborted) this.onProgress?.(id, label, null);
      });
  }

  /**
   * Add a geometric primitive (primitives.ts): one unit, placed by its item scale. Placed under the
   * scene's content: a plane at its bottom, as wide as it; another shape standing on that bottom at
   * its centre, a quarter of its radius in size; in an empty scene, at the origin.
   */
  addPrimitive({ id, label, shape, select = false, ...params }: Omit<AddPrimitiveMsg, "type" | "id" | "panes"> & {
    id?: string; select?: boolean;
  }): void {
    if (!PRIMITIVE_SHAPES.includes(shape)) return;
    this.primitiveCount = id ? this.primitiveCount + 1 : this.freeNumber("shape", this.primitiveCount);
    id ??= `shape-${this.primitiveCount}`;
    if (this.byId.has(id)) return;
    const name = `${shapeName(shape)} ${this.primitiveCount}`;
    const layer = new AssetLayer(id, label ?? name, `primitive:${shape}`, 0); // no cloud to colour
    layer.adoptPrimitive(new Primitive(shape, mergePrimitiveMaterial(DEFAULT_PRIMITIVE_MATERIAL, params)));
    this.addShape(layer, select);
  }

  /** The next number after `n` that makes an id of `prefix` not in the scene (a replay may have taken it). */
  private freeNumber(prefix: string, n: number): number {
    const taken = this.takenIds();
    do n += 1; while (taken.has(`${prefix}-${n}`));
    return n;
  }

  /** The ids that a new item, or a frame of one, cannot have. */
  takenIds(): Set<string> {
    const tracks = this.timeline.timeline?.tracks ?? []; // one gone may still have its own, which would move the new one
    const frames = this.layers.flatMap((l) => (l instanceof TemporalLayer ? l.members.map((f) => f.id) : []));
    const edited = this.history.about.flatMap((of) => (of.startsWith(EDITS) ? of.slice(EDITS.length) : [])); // of one removed, perhaps
    return new Set([...this.itemIds(), ...frames, ...this.readFrom.keys(), ...tracks.flatMap((t) => t.items ?? []), ...camerasOf(this.timeline.timeline), ...edited]);
  }

  /** Add a string of lights (lightString.ts), placed as a primitive is, or, along points given, at the origin. */
  addLightString({ id, label, select = false, ...params }: Omit<AddLightStringMsg, "type" | "id" | "panes"> & {
    id?: string; select?: boolean;
  }): void {
    const n = (this.lightStringCount = id ? this.lightStringCount + 1 : this.freeNumber("lights", this.lightStringCount));
    id ??= `lights-${n}`;
    if (this.byId.has(id)) return;
    const layer = new AssetLayer(id, label ?? `Light string ${n}`, "lightString:", 0);
    layer.adoptLightString(new LightString(mergeLightString(DEFAULT_LIGHT_STRING, params)));
    this.addShape(layer, select, layer.lightString!.settings.points === DEFAULT_LIGHT_STRING.points);
  }

  /** Add a text (textLayer.ts), at a point of the scene or of the item it belongs to; none given: just above that. */
  addText({ id, text, position, select = false, ...params }: Omit<AddTextMsg, "type" | "id" | "panes"> & {
    id?: string; select?: boolean;
  }): void {
    this.textCount = id ? this.textCount + 1 : this.freeNumber("text", this.textCount);
    id ??= `text-${this.textCount}`;
    if (this.byId.has(id)) return;
    const layer = new TextLayer(id, text === undefined ? `Text ${this.textCount}` : String(text), mergeText(DEFAULT_TEXT, params));
    if (position) layer.object.position.fromArray(position);
    else if (this.loading.size > 0) this.unplaced.add(id);
    else this.placeText(layer);
    this.attach(layer);
    this.loaded(id);
    if (select && this.allowed.select) this.selectItem(id);
  }

  private placeText(layer: TextLayer): void {
    const host = this.byId.get(this.parentOf(layer.id) ?? ""), box = host ? host.bounds() : this.contentCount() > 0 ? this.bounds : undefined;
    layer.object.position.set(0, 0, 0);
    if (!box) return;
    this.root.updateMatrixWorld(true);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion((host?.object ?? this.root).getWorldQuaternion(new THREE.Quaternion()).invert());
    layer.object.position.copy(above(box, up));
    layer.object.updateMatrix();
  }

  /** Change a text; the panel is not rebuilt, as it is typed in. `keepPlace`: with another item, it stays where it is seen. */
  setText(id: string, { text, item, ...params }: TextParams, record = true, keepPlace = false): void {
    const layer = this.byId.get(id);
    if (!(layer instanceof TextLayer)) return;
    if (item !== undefined) this.setParent(id, mergeText(layer.settings, { item }).item, { keepPlace, record });
    const now = () => ({ label: layer.label, settings: layer.settings });
    const before = now();
    if (text !== undefined) layer.label = String(text);
    layer.settings = mergeText(layer.settings, params);
    this.requestRender();
    if (!record) return;
    const after = now();
    if (before.label === after.label && JSON.stringify(before.settings) === JSON.stringify(after.settings)) return;
    const apply = ({ label, settings }: typeof before) => {
      const l = this.byId.get(id);
      if (l instanceof TextLayer) Object.assign(l, { label, settings });
    };
    this.history.push({
      of: itemEdits(id), key: `text:${id}`, label: `Edit ${before.label}`,
      undo: () => apply(before), redo: () => apply(after),
    });
  }

  /** Ready the texts a pane shows for its draw, whose view is `height` pixels high on screen, at `scale` times that. */
  private poseTexts(camera: THREE.Camera, pane: number, height: number, scale: number): void {
    const texts = this.textLayers();
    if (texts.length === 0) return;
    camera.updateMatrixWorld();
    for (const text of texts) text.pose(camera, height, scale, this.shown(text, pane));
  }

  /** The text at a point of the window in a pane, if any: the last drawn. */
  private textAt(x: number, y: number, pane: number): { text: TextLayer; at: THREE.Vector2; scale: number } | undefined {
    const texts = this.textLayers().filter((l) => this.shown(l, pane)).reverse();
    if (texts.length === 0) return undefined;
    return this.asDrawn(() => {
      const tall = this.textHeight(), scale = this.viewRects()[pane].height / tall;
      this.poseTexts(this.activeCamera, pane, tall, scale * (this.renderer?.getPixelRatio() ?? 1));
      for (const text of texts) {
        const at = this.onScreen(text.object.getWorldPosition(new THREE.Vector3()), pane);
        if (text.covers((x - at.x) / scale, (y - at.y) / scale)) return { text, at, scale };
      }
    });
  }

  /** Change a string of lights. `refresh`: the Inspector shows other values (a button's, not a slider's). */
  setLightString(id: string, params: LightStringParams, record = true, refresh = false): void {
    const layer = this.byId.get(id);
    const before = layer instanceof AssetLayer ? layer.lightString?.settings : undefined;
    if (!before) return;
    const apply = (settings: LightStringSettings) => {
      const l = this.byId.get(id);
      if (!(l instanceof AssetLayer && l.lightString)) return;
      const { bounds } = l.lightString;
      l.setLightString(settings);
      // One that waits for the content to be placed under it still does.
      if (l.lightString.bounds !== bounds && !this.unplaced.has(id)) this.placed(id, false, false);
      this.requestRender();
    };
    const after = mergeLightString(before, params);
    apply(after);
    if (record) {
      const redraw = (settings: LightStringSettings) => {
        apply(settings);
        this.onChange?.();
      };
      this.history.push({
        of: itemEdits(id),
        key: refresh ? undefined : `string:${id}`, label: `Edit ${layer!.label}`,
        undo: () => redraw(before), redo: () => redraw(after),
      });
    }
    if (refresh) this.onChange?.();
  }

  /** Put in what needs no file, placed for it (`place`) under what is there or still loading. */
  private addShape(layer: AssetLayer, select: boolean, place = true): void {
    const { id } = layer;
    if (place && this.loading.size > 0) this.unplaced.add(id); // once that is in
    else if (place) this.placePrimitive(layer);
    this.attach(layer);
    this.syncLayerState(layer, id);
    this.loaded(id);
    if (select && this.allowed.select) this.selectItem(id);
  }

  /** Put a primitive under the scene's content, the way up the view has (Upright: -y); in an empty
   *  scene, at the origin, one unit. */
  private placePrimitive(layer: AssetLayer): void {
    const { object } = layer;
    const up = this.orientation === "upright" ? -1 : 1;
    object.rotation.set(up > 0 ? Math.PI : 0, 0, 0); // its face, or tip, up
    if (this.contentCount() === 0) return;
    const { min, max } = this.bounds;
    const center = [(min[0] + max[0]) / 2, up < 0 ? max[1] : min[1], (min[2] + max[2]) / 2] as const;
    if (layer.primitive?.shape === "plane") {
      const side = Math.max(max[0] - min[0], max[2] - min[2], 1e-3);
      object.position.set(...center);
      object.scale.set(side, 1, side);
    } else {
      const size = Math.max(diagonalOf(this.bounds) / 8, 1e-3);
      object.position.set(center[0], center[1] + (up * size) / 2, center[2]);
      object.scale.setScalar(size);
    }
    object.updateMatrix(); // bounds read `matrix`, not the render-time one
  }

  /** The primitives in replayable form (beside savedLights): for a host that brings them back. */
  savedPrimitives(): (AddPrimitiveMsg | SetTransformMsg | SetItemVisibleMsg)[] {
    return this.layers.flatMap((l) => {
      const shape = l instanceof AssetLayer ? l.primitive : undefined;
      if (!shape) return [];
      return [
        { type: "addPrimitive", id: l.id, label: l.label, shape: shape.shape, ...primitiveFields(shape.settings) },
        { type: "setTransform", id: l.id, matrix: this.ownPlace(l).transpose().toArray() },
        ...(l.visible ? [] : [{ type: "setItemVisible", id: l.id, visible: false } as const]),
      ];
    });
  }

  /**
   * Add several items as ONE scene item with a timeline — a capture's timesteps
   * rather than that many unrelated things in the scene.
   *
   * Frames load eagerly (they are all scrubbable the moment the item exists) and
   * SEQUENTIALLY: progress then reads as "frame k/N", peak decode pressure is one
   * frame rather than fifty concurrent Spark decodes, and a frame that fails is
   * skipped instead of taking the sequence down with it.
   */
  async addTemporal(
    id: string, label: string, frames: TemporalFrame[], signal: AbortSignal,
    /** What went wrong with the frames that could not be: told once the rest are in. */
    problems: string[]
  ): Promise<void> {
    const none = () => this.fail(id, [`${label}: no frame could be loaded.`, ...problems.slice(0, 1)].join(" "), signal);
    if (frames.length === 0) return none(); // every member failed to fetch
    const first = frames[0];
    const source = first.kind === "reconstruction" ? first.source : fileOf(first);
    // Attaching frame 1 fits the view if the scene was empty — on that one frame.
    // Re-fit once the rest have landed, so the first thing opened is framed by all
    // of its content and not by a prefix of it.
    const fitWhenLoaded = this.contentCount() === 0 && !this.inPlace.has(id);
    // ONE color for the whole sequence: its frames are timesteps of one capture, so
    // uncolored ones must not change color as the item is scrubbed or played.
    const color = this.colorFor(id);

    // A 3DGS sequence whose frames share a layout is taken in as ONE layer that
    // swaps between them, which is the only way the splat renderer shows a new
    // frame without first re-sorting it (see AssetLayer.showFrame).
    this.onProgress?.(id, label, { phase: `Frame 1/${frames.length}`, fraction: 0 });
    try {
      const clouds = await this.decodeSplatFrames(id, label, frames, signal);
      if (signal.aborted) return;
      if (clouds) {
        this.attachSplatSequence(id, label, source, frames, clouds, color);
        this.loaded(id);
        return;
      }

      const layer = new TemporalLayer(id, label, first.kind, source);
      for (const [at, frame] of frames.entries()) {
        const progress = (u: ProgressUpdate) =>
          signal.aborted || this.onProgress?.(id, label, {
            phase: `Frame ${at + 1}/${frames.length} — ${u.phase}`,
            fraction: (at + (u.fraction ?? 0.5)) / frames.length,
            detail: u.detail,
          });
        let built: SceneLayer;
        try {
          built = await this.buildFrame(id, frame, progress, color, signal);
        } catch (err) {
          if (signal.aborted) break;
          problems.push(`${frame.label}: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        if (signal.aborted) {
          built.dispose(); // removed while this frame was loading
          break;
        }
        layer.addFrame(built);
        if (layer.frameCount === 1) {
          // Show the sequence as soon as it has content, so fit-to-view lands on
          // something real and the remaining frames have somewhere to appear.
          this.attach(layer);
        }
      }
      if (signal.aborted) return; // what it had is disposed of (removeItem)
      if (layer.frameCount === 0) return none();
      layer.frames.forEach((f) => this.syncLayerState(f, id));
      this.syncSplats(); // the sequence may hold the scene's first splat
      this.refreshScene(fitWhenLoaded);
      this.loaded(id);
    } finally {
      if (!signal.aborted) {
        this.onProgress?.(id, label, null);
        const more = problems.length > 1 ? ` (and ${problems.length - 1} more of its frames)` : "";
        if (this.byId.has(id) && problems.length > 0) this.onError?.(problems[0] + more);
      }
    }
  }

  /**
   * Decode every frame of a would-be 3DGS sequence; undefined when this isn't one,
   * for the caller to load a frame at a time. Attempted only when every frame is a
   * splat-shaped file, so the give-up cases — a `.ply` that turns out to be a mesh,
   * a decode failure — cost at most the one download that revealed it.
   */
  private async decodeSplatFrames(
    id: string,
    label: string,
    frames: TemporalFrame[],
    signal: AbortSignal
  ): Promise<SplatCloud[] | undefined> {
    const splatFile = (name: string) => ASSET_KIND_EXTS.splat.includes(extOf(name));
    // flatMap, not filter: it narrows the frames to the asset shape as it goes.
    const assets = frames.flatMap((f) => (f.kind === "asset" && splatFile(f.name) ? [f] : []));
    if (assets.length !== frames.length) {
      return undefined;
    }
    const clouds: SplatCloud[] = [];
    for (const [at, asset] of assets.entries()) {
      try {
        clouds.push(
          await loadSplatCloud(asset.uri, asset.name, (u) =>
            signal.aborted || this.onProgress?.(id, label, {
              phase: `Frame ${at + 1}/${assets.length} — ${u.phase}`,
              fraction: (at + (u.fraction ?? 0.5)) / assets.length,
              detail: u.detail,
            }), signal
          )
        );
      } catch {
        return undefined; // stopped, not 3DGS after all, or unreadable — fall back
      }
    }
    return clouds;
  }

  /**
   * Add decoded splat frames as one scene item. Frames that share a packed layout
   * live in a single layer that swaps between them — the fast path, where a frame
   * shows immediately and the re-sort follows. Frames that don't get a layer each,
   * built from the clouds already decoded so nothing is fetched twice.
   */
  private attachSplatSequence(
    id: string,
    label: string,
    source: string | undefined,
    frames: TemporalFrame[],
    clouds: SplatCloud[],
    fallbackColor: number
  ): void {
    // One layer holding every frame, or one layer per frame — the same timeline
    // either way; only who owns the frames differs.
    const swappable = clouds.every((cloud) => sameSplatLayout(cloud, clouds[0]));
    const made = frames.map((f) => ({ id: f.id, label: f.label, source: f.kind === "asset" ? fileOf(f) : f.source }));
    const build = (held: SplatCloud[], at: number) => {
      const layer = new AssetLayer(frames[at].id, frames[at].label, made[at].source ?? label, fallbackColor);
      layer.adoptSplatFrames(held, this.assetOptions(id));
      this.syncLayerState(layer, id);
      return layer;
    };
    const temporal = new TemporalLayer(
      id,
      label,
      "asset",
      source,
      swappable ? build(clouds, 0) : undefined,
      made
    );
    if (!swappable) {
      clouds.forEach((cloud, at) => temporal.addFrame(build([cloud], at)));
    }
    this.attach(temporal); // fits the view when this is the scene's first item
    this.syncSplats(); // the sequence may hold the scene's first splat
  }

  /** One frame of the temporal item `item`, built the same way a lone item of its kind is. */
  private async buildFrame(
    item: string,
    frame: TemporalFrame,
    onProgress: (update: ProgressUpdate) => void,
    fallbackColor: number,
    signal: AbortSignal
  ): Promise<SceneLayer> {
    if (frame.kind === "reconstruction") {
      return this.buildReconstruction(item, frame.id, frame.label, frame.data, frame.source);
    }
    const layer = new AssetLayer(frame.id, frame.label, fileOf(frame), fallbackColor);
    await layer.load(frame.uri, frame.name, this.assetOptions(item), onProgress, signal); // addTemporal frees its URL
    return layer;
  }

  /** Draw frame `frame` of a temporal item. Like setItemTransform, deliberately does
   *  NOT fire onChange — the caller is a live slider, and a panel re-render would
   *  destroy it mid-drag. Returns the frame shown (clamped); undefined for another item. */
  setItemFrame(id: string, frame: number): number | undefined {
    const held = this.loads.get(`animation:${id}`);
    if (held) {
      held.frame = frame;
      return frame;
    }
    const layer = timelineOf(this.byId.get(id));
    if (layer) {
      for (const l of this.linkedWith(layer)) {
        this.showFrame(l, frame, true);
        if (l !== layer) this.onFrame?.(l.id, l.frame);
      }
      return layer.frame; // the frame shown: clamped
    }
    return undefined;
  }

  /** What plays by itself: not what the scene's timeline drives. */
  private sequences(): Timeline[] {
    return this.layers.map(timelineOf).filter((l): l is Timeline => l !== undefined && !this.timeline.drives(l.id));
  }

  /** The sequences that move with one: all of them when linked, else itself alone. */
  private linkedWith(layer: Timeline): Timeline[] {
    return this.linkTimelines && !this.timeline.drives(layer.id) ? this.sequences() : [layer];
  }

  /** Have playback draw between frames what can be drawn there (an animation's in-between poses). */
  setInterpolate(on: boolean): void {
    if (on === this.interpolate) return;
    this.interpolate = on;
    if (!on) for (const l of this.playingLayers) l.setFrame(l.frame); // back on a frame
    this.requestRender();
    this.onChange?.();
  }

  /** Give the scene a timeline, or (null) none; throws on one that is wrong. */
  setTimeline(timeline: SceneTimeline | null): void {
    this.putTimeline(timeline, false);
    this.history.drop("timeline");
    this.onChange?.();
  }

  /** `edit`: another version of the one it has, whose clock goes on. */
  private putTimeline(timeline: SceneTimeline | null, edit: boolean): void {
    this.dropHeld(this.isPlaced);
    const had = !!this.star, own = this.freed;
    const driven = this.layers.filter((l) => this.timeline.drives(l.id));
    if (edit && timeline && this.timeline.timeline) this.timeline.replace(timeline);
    else this.timeline.set(timeline);
    for (const l of driven) if (!this.timeline.drives(l.id)) timelineOf(l)?.setFrame(timelineOf(l)!.frame); // back on a frame
    if (!edit || !this.tracksCamera) this.away = this.taking = null; // the view stays where it is
    if (!edit || !!this.star !== had) { // from one camera to another, `ride` cuts
      if (this.riding) this.stopLooking(false, true);
      this.roams = this.away = null;
      if (edit && own) this.stayFree(own);
    }
    if (!this.timeline.physics) this.takeTo(0, 0); // the physics has its own clock again, for what is asked of it next
    if (this.turning) this.startTurn();
    this.requestRender();
    this.tellTimeline();
  }

  /** The view's own, while a person has the view, which the timeline's camera had; else null. */
  private get freed(): OwnView | null {
    const { away } = this;
    return this.roams ?? (away && { fov: (this.look?.before ?? this.camera).fov, ...away, roll: away.roll ?? this.rollDeg, projection: away.projection ?? this.projection });
  }

  /** The view, free with `own` as its own, stays so with the camera that the timeline has by now. */
  private stayFree(own: OwnView): void {
    if (this.star) this.roams = own;
    else if (this.tracksCamera) { // they have no lens: it is the view's
      this.away = own;
      (this.look?.before ?? this.camera).fov = own.fov;
      this.camera.updateProjectionMatrix();
    }
  }

  private tellTimeline(): void {
    this.onTimeline?.(this.timeline.time, this.timeline.playing);
  }

  get sceneTimeline(): SceneTimeline | null {
    return this.timeline.timeline;
  }

  /** How the timeline has a setting of an item (null: of the scene) now: its value, if it has keys, and whether one
   *  is here; undefined when it does not animate it. */
  animated(id: string | null, property: TimelineProperty): ReturnType<typeof stateAt> {
    const { timeline, time } = this.timeline;
    return timeline ? stateAt(timeline, property, id, time) : undefined;
  }

  /** A person changed settings of an item (null: of the scene): those that have keys take the values at the
   *  playhead, which stops. False when none has: they are the item's own to change. As one keyed `editTimeline`,
   *  so a slider can stream it. */
  writeKeys(id: string | null, values: Partial<Record<TimelineProperty, KeyValue>>): boolean {
    const names = (Object.keys(values) as TimelineProperty[]).filter((p) => this.hasKeys(id, p));
    if (names.length === 0) return false;
    this.editTimeline(this.withKeys(id, values, this.timeline.timeline!), `Change ${names.join(" and ")}`, { key: `timeline:${id}:${names}` });
    return true;
  }

  /** `timeline` with these values at the playhead, which stops, for what has keys. */
  private withKeys(id: string | null, values: Partial<Record<TimelineProperty, KeyValue>>, timeline: SceneTimeline): SceneTimeline {
    const t = this.pauseForKey();
    return Object.entries(values).reduce((to, [name, value]) => {
      const property = name as TimelineProperty;
      if (!this.hasKeys(id, property)) return to;
      const taken = property === "scale" ? ((value as Vec3).map((v) => Math.max(MIN_SCALE, v)) as Vec3) : value;
      return setKey(to, property, id, t, taken).timeline;
    }, sorted(timeline));
  }

  /** Whether the timeline has keys for a setting of an item (null: of the scene). */
  hasKeys(id: string | null, property: TimelineProperty): boolean {
    return this.animated(id, property)?.value !== undefined;
  }

  /** A key at the playhead for a setting, with the value it has; the one that is there goes. */
  toggleKey(id: string | null, property: TimelineProperty): void {
    const value = this.animatable(id).find((p) => p.property === property)?.value;
    if (value === undefined || !this.timeline.timeline) return;
    const t = this.pauseForKey(), timeline = sorted(this.timeline.timeline);
    const track = trackOf(timeline, property, id), key = track < 0 ? -1 : keyAt(timeline.tracks[track], t);
    if (key >= 0) this.editTimeline(deleteKey(timeline, { track, key }), "Delete a key");
    else this.editTimeline(animate(timeline, property, id, t, value).timeline, "Add a key");
  }

  /** Have something happen to an item in the physics at the playhead: the simulation is then the timeline's. */
  addPhysicsKey(id: string, what: PhysicsEvent): void {
    if (!this.timeline.timeline) return;
    const t = this.pauseForKey();
    this.editTimeline(setKey(sorted(this.timeline.timeline), "physics", id, t, what).timeline, "Add a key");
  }

  /** Stop the timeline for a key, at a time one can have: the time. */
  pauseForKey(): number {
    const t = tick(this.timeline.time, this.timeline.timeline!);
    if (!this.timeline.playing && t === this.timeline.time) return t;
    if (this.timeline.playing) this.refreshTextures();
    this.timeline.play(false);
    this.goToTime(t);
    return t;
  }

  /** A person's edit of the timeline (null: it is gone), to undo. `key`: of those of one key in a row, one step,
   *  and the panel is not rebuilt (a field is being typed in). `before`: what undo gives back, after previews. */
  editTimeline(timeline: SceneTimeline | null, label: string, { key, before = this.timeline.timeline }: {
    key?: string; before?: SceneTimeline | null;
  } = {}): void {
    this.putTimeline(timeline, true);
    const redo = (to: SceneTimeline | null) => this.putTimeline(to, true);
    this.history.push({ label, key, of: "timeline", undo: () => redo(before), redo: () => redo(timeline) });
    if (!key) this.onChange?.();
  }

  /** Show an edit under way (a key being dragged): `editTimeline` follows, or the one before again. */
  previewTimeline(timeline: SceneTimeline): void {
    this.putTimeline(timeline, true);
  }

  /** What the timeline can animate of an item (null: of the scene), with the values it was set to. */
  animatable(id: string | null): Array<{ property: TimelineProperty; value: KeyValue }> {
    const stage = this.stage(this.activeCamera), layer = id === null ? undefined : this.byId.get(id);
    return PROPERTY_NAMES.flatMap((property) => {
      const entry = entryOf(property);
      if (entry.type === "camera" || (entry.camera && !this.tracksCamera)) return []; // the shots' own lane; a camera item's to move
      const on = entry.of === "scene" ? (id === null ? stage : undefined) : layer && entry.has!(layer, stage) ? layer : undefined;
      return on ? [{ property, value: keyValue(entry.read(on, stage)) }] : [];
    });
  }

  /** The camera item that the timeline has the view go with now, if it is there. The view looks through it, filled
   *  rather than framed (`ride`), unless a person has turned away (`roams`) or looks through another. */
  private get star(): ShotLayer | undefined {
    return this.starAt();
  }

  /** The same at a `time`, and without the items `gone`. */
  private starAt(time?: number, gone: readonly string[] = []): ShotLayer | undefined {
    const id = this.timeline.star((c) => this.byId.get(c) instanceof ShotLayer && !gone.includes(c), time);
    return id === undefined ? undefined : (this.byId.get(id) as ShotLayer);
  }

  /** Whether the timeline moves the view's own camera (`cameraPosition` and such), as it did before it could name an item. */
  get tracksCamera(): boolean {
    return this.timeline.camera && !this.star;
  }

  /** Whether the view is what the timeline's camera item sees. */
  private get riding(): boolean {
    return !!this.look && !this.look.framed;
  }

  /** Whether the timeline's camera has the view, but for a camera looked through. */
  private get led(): boolean {
    return this.star ? !this.roams : this.timeline.camera && (!this.away || !!this.taking);
  }

  /** Whether the view goes with the timeline's camera; undefined when it has none. */
  get timelineView(): TimelineView | undefined {
    return !this.star && !this.timeline.camera ? undefined : this.look?.framed || !this.led ? "free" : "camera";
  }

  /** Go on from what the timeline's camera sees with the view's own: a person turns it, or a page asks. */
  freeView(quiet = false): void {
    if (this.timelineView !== "camera") return;
    if (this.star) { // with its lens, too
      this.roams = this.look?.before ?? this.ownView();
      this.look = null;
      this.dropAverager();
      this.requestRender();
    } else if (this.taking) this.taking = null;
    else this.leaveCamera(this.drawnView());
    if (!quiet) this.onChange?.();
  }

  /** The pointer has the view, which the timeline's camera had. */
  private startTurn(): void {
    if (this.taking || this.star || this.timelineView !== "camera" || this.ui.timeline !== true) return; // of each finger
    this.taking = this.drawnView();
    this.leaveCamera(this.taking);
  }

  private leaveCamera(to: ViewPose): void {
    this.away = this.pose();
    this.putView(to);
  }

  /** Tell, once, that a person has turned the view away from the camera that had it. */
  private viewTurned(): void {
    const from = this.look ? this.look.held && this.look.at : this.taking;
    if (!from) return;
    const { position, target, zoom } = from, now = this.pose(), least = 1e-6 * position.distanceTo(target);
    if (now.position.distanceTo(position) <= least && now.target.distanceTo(target) <= least && now.zoom === zoom) return;
    if (!this.look) return this.freeView();
    this.takeView();
    if (!this.riding) return;
    this.putView(from); // it cannot go free
    this.controls.update(); // the loop tilts it
  }

  /** See with the timeline's camera again. */
  backToCamera(): void {
    if (!this.riding) this.stopLooking();
    if (this.timelineView) this.walk.cancel(); // a page may ask
    if (!this.roams && !this.away) return;
    this.returnToCamera();
    this.requestRender();
    if (this.turning) this.startTurn(); // still held: it is free again once it turns
    this.refreshTextures();
    this.onChange?.();
  }

  private returnToCamera(): void {
    if (this.roams) {
      this.restoreView(this.roams);
      this.roams = null;
      return;
    }
    const { roll = this.rollDeg, projection = this.projection } = this.away!;
    this.putView(this.away!); // what an orbit of the camera, alone, goes round from
    this.away = this.taking = null;
    this.rollDeg = roll;
    this.setProjection(projection);
  }

  /** A person is about to change the view: it goes free from the camera that has it, an item or the timeline's.
   *  Where there is no bar to go back with, the timeline keeps it. */
  private takeView(quiet = false): void {
    if (this.look?.framed) {
      if (!this.look.held) return;
      this.look.held = false;
      this.onChange?.();
    } else if (this.ui.timeline === true) this.freeView(quiet);
  }

  /** The view's lens is about to change: it is the view's own again, where it is. `person`: see `resetView`; false if
   *  they cannot, as the timeline's camera keeps the view (`takeView`). */
  private takeLens(person: boolean, quiet = false): boolean {
    if (person && this.star && !this.roams) {
      if (this.ui.timeline !== true) return false;
      if (this.look?.framed) this.roams = this.look.before;
      else this.freeView(quiet);
    }
    this.stopLooking(true, quiet);
    return true;
  }

  /** See with the timeline's camera item, when nothing else has the view: before a draw. From one to another it is a cut. */
  private ride(): void {
    const { star, look } = this;
    if (!star || this.roams || look?.framed || look?.camera === star.id) return;
    if (look) {
      this.look = { ...look, camera: star.id, shot: star, seen: "", at: undefined, blurs: false };
      this.dropAverager();
      this.cut = true;
      return;
    }
    this.walk.cancel(); // a page has given the timeline a camera
    this.look = { camera: star.id, shot: star, framed: false, held: true, before: this.ownView(), seen: "", blurs: false };
    this.onChange?.();
  }

  /** Look through a camera, following it; (null) or no longer. Its picture is shown whole, framed (`shotFrames`). */
  lookThrough(camera: CameraRef | null): void {
    if (camera === null) return this.stopLooking();
    const shot = this.shotFor(camera) ?? (this.look && sameCamera(this.look.camera, camera) ? this.look.shot : undefined);
    if (!shot) return;
    const { photo } = this.interaction;
    if (photo && !sameCamera(camera, { item: this.itemOf(photo.layerId), image: photo.image })) this.interaction.clearSelection();
    this.walk.cancel();
    if (this.taking) this.returnToCamera(); // pressed, not turned
    this.look = { camera, shot, framed: true, held: true, before: this.look?.before ?? this.ownView(), seen: "", blurs: false };
    this.lastShot = camera;
    this.followShot();
    this.refreshTextures();
    this.onFrames?.();
    this.onChange?.();
  }

  /** Look through the selected camera, or the last one, or back from it (the 0 key). */
  toggleLook(): void {
    if (this.look?.framed) return this.look.held ? this.stopLooking() : this.lookThrough(this.look.camera);
    const camera = [this.selectedId, this.lastShot, this.shotLayers().at(-1)?.id].find((c) => this.shotFor(c)) ?? null;
    if (camera && typeof camera !== "string") this.openPhoto(camera);
    else this.lookThrough(camera);
  }

  /** As a click on its frustum: look through a photo and show it. */
  openPhoto({ item, image }: PhotoRef): void {
    const its = this.byId.get(item), layer = its && drawnOf(its);
    if (layer) this.interaction.selectPhoto(layer.id, image);
  }

  /** The names of a reconstruction's photos, in order. */
  photosOf(id: string): string[] {
    const layer = this.byId.get(id);
    return layer instanceof ReconstructionLayer ? orderCameras(layer.data.cameras).map((c) => c.name) : [];
  }

  /** The view goes back to where it was; where a person has turned it since (or with `stay`) it stays, with its own
   *  lens. `quiet`: the panel is not rebuilt, as a slider of it is being dragged. */
  private stopLooking(stay = false, quiet = false): void {
    const { look } = this;
    if (!look) return;
    this.look = null;
    this.dropAverager();
    if (typeof look.camera !== "string") this.interaction.clearSelection();
    // While the timeline's camera has the view, its own pose is what that goes round from.
    if ((stay || !look.held) && !this.led) {
      this.camera.fov = look.before.fov;
      this.camera.updateProjectionMatrix();
      this.rollDeg = look.before.roll;
      const { away } = this; // it was of the own projection all along
      this.away = null;
      this.setProjection(look.before.projection);
      this.away = away;
    } else {
      this.restoreView(look.before);
    }
    this.refreshTextures();
    this.onFrames?.();
    if (!quiet) this.onChange?.();
    this.requestRender();
  }

  private ownView(): OwnView {
    return { ...this.pose(), fov: this.camera.fov, roll: this.rollDeg, projection: this.projection };
  }

  private restoreView(view: OwnView): void {
    this.useProjection(view.projection);
    this.snapControls(() => this.putOwnView(view));
  }

  private putOwnView(view: OwnView): void {
    this.projection = view.projection;
    this.camera.fov = view.fov;
    this.camera.updateProjectionMatrix();
    this.rollDeg = view.roll;
    this.takePose(view);
    this.activeCamera.lookAt(view.target);
    this.activeCamera.rotateZ(THREE.MathUtils.degToRad(view.roll));
  }

  /** What `read` gives of the view as it is when it looks through no camera. */
  private notLooking<T>(read: () => T): T {
    return this.look ? this.withView(this.look.before, read) : read();
  }

  /** What `read` gives with `view` as the view, looking through no camera. */
  private withView<T>(view: OwnView, read: () => T): T {
    const { look } = this, now = this.ownView(), turn = this.activeCamera.quaternion.clone(); // in a walk, not to the target
    this.look = null;
    this.putOwnView(view);
    try {
      return read();
    } finally {
      this.look = look;
      this.putOwnView(now);
      this.activeCamera.quaternion.copy(turn);
    }
  }

  /** Give the view the lens of the camera it looks through, as wide as its picture needs to be whole, and, while
   *  no person has turned it, its place. */
  private followShot(): void {
    this.viewTurned(); // from the camera that had it, before a cut
    this.ride();
    const { look } = this, shot = this.lookedThrough;
    if (!look || !shot) return;
    const { settings } = this.drawnShot(shot), { projection, fov, orthoHeight, focus } = settings;
    look.blurs = blurs(settings);
    const wider = this.openPart(this.viewRects()[0]).height / this.shotViews()[0].height;
    this.useProjection(projection);
    if (projection === "orthographic") {
      const { orthoCamera } = this, top = (orthoHeight / 2) * wider;
      if (!look.held) orthoCamera.zoom *= top / orthoCamera.top; // what a person has zoomed stays
      Object.assign(orthoCamera, { top, bottom: -top });
      resizeOrthoCamera(orthoCamera, this.camera.aspect);
    } else {
      this.camera.fov = wider === 1 ? fov : 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(fov / 2)) * wider));
      this.camera.updateProjectionMatrix();
    }
    if (!look.held) return;
    const at = this.shotCamera(shot, 1), about = this.placeShot(at, shot);
    const seen = [...at.position, ...at.quaternion.toArray(), projection, focus].join();
    if (seen === look.seen) return;
    look.seen = seen;
    const camera = this.activeCamera, ahead = new THREE.Vector3(0, 0, -1).applyQuaternion(at.quaternion);
    const distance = Math.max(about.sub(at.position).dot(ahead), at.near);
    if (camera instanceof THREE.OrthographicCamera) Object.assign(camera, { zoom: 1, near: at.near, far: at.far });
    this.rollDeg = 0;
    this.snapControls(() => {
      camera.position.copy(at.position);
      this.controls.target.copy(at.position).addScaledVector(ahead, distance);
      camera.updateProjectionMatrix();
    });
    const { z, w } = camera.quaternion.clone().invert().multiply(at.quaternion);
    this.rollDeg = 2 * THREE.MathUtils.radToDeg(Math.atan(z / w)); // a full turn is none
    if (Math.abs(this.rollDeg) < 1e-6) this.rollDeg = 0;
    camera.rotateZ(THREE.MathUtils.degToRad(this.rollDeg));
    camera.updateMatrixWorld();
    look.at = this.pose();
    this.needsRender = true;
  }

  /** The camera the view looks through; a photo that is not there now (another frame, a reload) as it was last. */
  private get lookedThrough(): Shot | undefined {
    const { look } = this;
    return look ? (look.shot = this.shotFor(look.camera) ?? look.shot) : undefined;
  }

  /** The item of a reconstruction's layer: itself, or the sequence it is a frame of. */
  private itemOf(layerId: string): string {
    return this.layers.find((l) => drawnOf(l)?.id === layerId)?.id ?? layerId;
  }

  /** A camera item, or a reconstruction's photo; undefined: there is none such. */
  private shotFor(camera: CameraRef | null | undefined): Shot | undefined {
    if (!camera) return undefined;
    if (typeof camera !== "string") return this.photoShot(camera);
    const item = this.byId.get(camera);
    return item instanceof ShotLayer ? item : undefined;
  }

  /** A photo as a camera: COLMAP's place and vertical field of view. What a camera does not have is left out:
   *  distortion, a principal point off the middle, pixels that are not square. */
  private photoShot({ item, image }: PhotoRef): Shot | undefined {
    // A sequence's photo is that of the frame it is at, by its name, and where that has none it stays where it was. So
    // it is looked up each time: an undrawn frame is not in the scene, and its pose would lack the item's place.
    const find = () => {
      const own = this.byId.get(item), layer = own && drawnOf(own);
      const photo = layer instanceof ReconstructionLayer ? layer.data.cameras.find((c) => c.name === image) : undefined;
      if (!photo) return undefined;
      layer!.object.updateWorldMatrix(true, false);
      return { photo, ...cameraPose(photo, layer!.object.matrixWorld, DEFAULT_FOV) };
    };
    let last = this.asDrawn(find);
    if (!last) return undefined;
    const { photo: { width, height }, position, quaternion, fov } = last;
    const { center, radius } = this.sceneSphere(), ahead = new THREE.Vector3(0, 0, -1).applyQuaternion(quaternion);
    const focus = Math.max(center.clone().sub(position).dot(ahead), radius / 10);
    return {
      label: urlName(image), pose: () => (last = find() ?? last!),
      settings: { projection: "perspective", fov, orthoHeight: heightAt(focus, fov), size: [width, height], focus, ...PLAIN_SHOT },
    };
  }

  /** The frames of the camera looked through, where the window shows any. */
  shotFrames(): PaneRect[] {
    return this.look?.framed ? this.shotViews() : [];
  }

  /** Where the picture of the camera looked through is in the window: in every pane, or once. The timeline's fills it. */
  private shotViews(): PaneRect[] {
    const shot = this.lookedThrough;
    if (!shot) return [];
    return this.shotPanes().map((view) => {
      const open = this.openPart(view), { width, height } = this.riding ? open : frameIn(shot.settings.size, open);
      return { x: view.x + (open.width - width) / 2, y: view.y + (open.height - height) / 2, width, height };
    });
  }

  /** What those frames are in: the panes, or the window. */
  shotPanes(): PaneRect[] {
    const views = this.viewRects();
    return this.sliced ? views.slice(0, 1) : views;
  }

  /** How high the view is as texts are measured: in the picture of a camera looked through, by that one's pixels. */
  private textHeight(): number {
    const { height } = this.viewRects()[0], shot = this.lookedThrough;
    return shot ? (height * shot.settings.size[1]) / this.shotViews()[0].height : height;
  }

  /** Move the camera the view looks through to where the view is by now. */
  setShotToView(): void {
    const shot = this.lookedThrough;
    if (!(shot instanceof ShotLayer) || this.look!.held || !this.allowed.edit) return; // a photo is where it was taken
    this.together(`Set ${shot.label} to the view`, () => this.moveShot(shot));
    this.lookThrough(shot.id);
  }

  /** Put a camera where the view is (or `to`), with its lens; what the timeline has keys for takes them at the playhead. `key`: it
   *  gets keys for its place and where it looks, too. */
  private moveShot(shot: ShotLayer, key = false, to = this.shotOfView()): void {
    const { position, quaternion, settings: { focus, fov, orthoHeight, projection } } = to, { object, id } = shot;
    const { lookAt } = shot.settings, ahead = new THREE.Vector3(0, 0, 1).applyQuaternion(quaternion);
    const seen = this.asDrawn(() => this.lookedAt(shot));
    const change = (part: Pick<CameraParams, "focus" | "fov"> & { lookAt?: Vec3 }) => this.writeKeys(id, part) || this.setCamera(id, part);
    // It goes on looking at what is in the middle of the view: a point goes there, an item is let go of, if it is not.
    if (lookAt && !isPoint(lookAt) && !(seen && seen.sub(position).angleTo(ahead) < 0.01)) this.setCamera(id, { lookAt: null });
    if (key) this.keyShot(shot);
    if (isPoint(lookAt)) change({ lookAt: keyValue(position.clone().addScaledVector(ahead, focus)) as Vec3 });
    const keyed = this.timeline.places(id), before = readTransform(object);
    if (keyed) this.hold([shot]);
    putInScene(object, position, quaternion);
    if (keyed) this.letGo(); // its keys take it
    else {
      this.placed(id, false);
      this.recordPlace(shot, before);
    }
    this.setCamera(id, { projection, orthoHeight });
    if (projection === "perspective") change({ fov });
    if (!shot.settings.autofocus) change({ focus });
  }

  /** Keys at the playhead for where a camera is and looks, with what it has there. */
  private keyShot({ id, settings: { lookAt } }: ShotLayer): void {
    const t = this.pauseForKey(), aim = isPoint(lookAt) ? "lookAt" : "rotation"; // what looks at an item needs none
    const its = this.animatable(id).filter(({ property }) => property === "position" || property === aim);
    this.editTimeline(its.reduce((to, { property, value }) => animate(to, property, id, t, value).timeline, sorted(this.timeline.timeline!)), "Add a key");
  }

  private pose(): ViewPose {
    const { zoom, top } = this.orthoCamera;
    return { position: this.activeCamera.position.clone(), target: this.controls.target.clone(), zoom, top };
  }

  private takePose(pose: ViewPose): void {
    this.activeCamera.position.copy(pose.position);
    this.controls.target.copy(pose.target);
    this.orthoCamera.zoom = pose.zoom;
    this.orthoCamera.top = pose.top;
    this.orthoCamera.bottom = -pose.top;
    resizeOrthoCamera(this.orthoCamera, this.camera.aspect);
  }

  private putView(pose: ViewPose): void {
    this.snapControls(() => this.takePose(pose));
    this.requestRender();
  }

  /** What the view shows now: the camera's place and what it looks at, in the world. */
  private drawnView(): ViewPose {
    if (this.away || this.look || this.star) return this.pose();
    const camera = this.activeCamera.clone(), stage = this.stage(camera);
    return this.timeline.trace(null, [this.timeline.time], (id) => this.byId.get(id), stage,
      () => ({ ...this.pose(), position: camera.position.clone(), target: stage.target.clone() }))[0];
  }

  /** Keys at the playhead for the timeline's camera, which then sees what the view shows now. Without one, it gets a
   *  camera item. */
  keyView(): void {
    if (!this.timeline.timeline) return;
    const t = this.pauseForKey();
    if (!this.tracksCamera) {
      this.followShot(); // at that time
      this.together("Key the view", () => this.moveShot(this.star ?? this.addStar(this.shotOfView()), true));
      return this.backToCamera();
    }
    const { position, target } = this.drawnView();
    // An orbit of the camera goes over its keys: they are what it turns.
    const turned = this.timeline.cameraTurn;
    const camera = this.activeCamera.clone();
    camera.position.copy(position);
    if (turned) entryOf("cameraOrbit").apply({ ...this.stage(camera), camera, target }, -turned, this.stage(camera));
    const inScene = (v: THREE.Vector3) => keyValue(this.root.worldToLocal(v.clone()));
    const timeline = setKey(sorted(this.timeline.timeline), "cameraPosition", null, t, inScene(camera.position)).timeline;
    this.editTimeline(setKey(timeline, "cameraTarget", null, t, inScene(target)).timeline, "Key the view");
    if (this.away) { // what no key says stays as the view has it
      const { zoom, top } = this.pose();
      Object.assign(this.away, { zoom, top, roll: undefined, projection: undefined });
    }
    this.backToCamera();
  }

  /** Add a camera for the timeline to have the view go with. It looks at the point it is focused on, which is sharp. */
  private addStar({ position, quaternion, settings }: ReturnType<Viewer["shotOfView"]>, to = (id: string): SceneTimeline => withCamera(this.timeline.timeline!, id), label = "Give the timeline a camera"): ShotLayer {
    const middle = new THREE.Vector3(0, 0, settings.focus).applyQuaternion(quaternion).add(position);
    const lookAt = keyValue(middle) as Vec3;
    const add = () => this.addCamera({ ...settings, position: position.toArray(), target: lookAt, lookAt, autofocus: true });
    const star = () => this.shotLayers().at(-1)!;
    this.together(label, () => {
      this.adding(add);
      this.editTimeline(to(star().id), label);
    });
    return star();
  }

  /** Cut, at the playhead, to a camera item, or (null) to a new one that sees what the view shows now. */
  cutToCamera(id: string | null): void {
    const { timeline } = this.timeline;
    if (!timeline || this.tracksCamera) return;
    const t = this.pauseForKey(), cut = (to: string) => cutTo(sorted(timeline), to, t);
    if (id !== null) this.editTimeline(cut(id), "Cut to a camera");
    else {
      this.followShot(); // at that time
      this.addStar(this.shotOfView(), cut, "Cut to a new camera");
    }
    this.backToCamera();
  }

  /** The camera item that the view goes with at the playhead. */
  get liveCamera(): string | undefined {
    return this.star?.id;
  }

  /** What the timeline's camera tracks are as a camera item's; null when they cannot be: see `asCameraItem`. */
  private itemTracks(id: string): { seen: ReturnType<Viewer["shotOfView"]>; timeline: SceneTimeline } | null {
    const { timeline } = this.timeline, own = this.away ?? this.look?.before;
    const projection = own?.projection ?? this.projection, roll = own?.roll ?? this.rollDeg;
    if (!timeline || !this.tracksCamera || projection !== "perspective" || roll !== 0) return null;
    const camera = this.timelineCamera() as THREE.PerspectiveCamera, target = own?.target ?? this.controls.target;
    const tracks = asCameraItem(timeline, id, keyValue(this.root.worldToLocal(target.clone())) as Vec3);
    const focus = camera.position.distanceTo(target);
    return tracks && {
      seen: {
        ...this.inScene(camera),
        settings: { projection, fov: camera.fov, orthoHeight: heightAt(focus, camera.fov), size: DEFAULT_SHOT_SIZE, focus, ...PLAIN_SHOT },
      },
      timeline: tracks,
    };
  }

  /** Whether the timeline's camera tracks can become a camera item's, for the same film. */
  get canItemCamera(): boolean {
    return this.itemTracks("") !== null;
  }

  /** Give the timeline a camera item that moves as its camera tracks have the view move, in place of them. */
  itemCamera(): void {
    const its = this.itemTracks("");
    if (!its) return;
    this.addStar(its.seen, (id) => this.itemTracks(id)!.timeline);
  }

  /** While the timeline is edited, draw the ways it has the camera (seen from outside) and the selected item go. */
  showTimelinePaths(on: boolean): void {
    if (on === !!this.paths) return;
    this.pathsOf = [];
    if (on) this.scene.add((this.paths = new TimelinePaths()).group);
    else {
      this.paths!.dispose();
      this.paths!.group.removeFromParent();
      this.paths = null;
    }
    this.requestRender();
  }

  /** Draw the ways again if anything they are of has changed. */
  private updatePaths(): void {
    const { timeline: spec, time } = this.timeline, { paths } = this;
    if (!paths) return;
    const size = 0.06 * diagonalOf(this.bounds);
    // Not from where the camera is itself.
    const { star } = this; // which shows itself
    const away = this.timelineView === "free" && (!!star || this.outOfCamera(2 * size));
    const item = this.held ? undefined : this.byId.get(this.selectedId ?? "");
    const its = item && this.shown(item) && this.wayOf(item.id).some((id) => this.timeline.places(id)) ? item : undefined;
    const now = [spec, star, away, this.bounds, this.root.rotation.x, this.themeName, its, ...(its ? this.ownPlace(its).elements : []), away && time, away && this.camera.fov, away && this.camera.aspect];
    if (now.length === this.pathsOf.length && now.every((x, i) => x === this.pathsOf[i])) return;
    this.pathsOf = now;
    if (!spec) return paths.clear();
    this.root.updateMatrixWorld(true);
    const find = (id: string) => this.byId.get(id);
    const even = Array.from({ length: STEPS + 1 }, (_, i) => (spec.duration * i) / STEPS);
    const way = (id: string | null, stage: Stage, properties: TimelineProperty[], place: () => THREE.Vector3): Way | null => {
      const keys = properties.flatMap((p) => spec.tracks[trackOf(spec, p, id)]?.keys ?? []).map((k) => k.t).filter((t) => t <= spec.duration);
      const ids = id === null ? null : this.wayOf(id);
      const points = this.timeline.trace(ids, even, find, stage, place);
      return points.some((p) => p.distanceTo(points[0]) > 1e-6) ? { points, keys: this.timeline.trace(ids, keys, find, stage, place) } : null;
    };
    let seen: THREE.PerspectiveCamera | THREE.OrthographicCamera | null = null, own: Way | null = null, moves: Way | null = null;
    const itemWay = (l: SceneLayer) => {
      const its = way(l.id, this.stage(this.activeCamera), ["position"], () => {
        return l.object.getWorldPosition(new THREE.Vector3());
      });
      l.object.updateMatrixWorld(true);
      return its;
    };
    if (away && star) own = star === its ? null : itemWay(star);
    else if (away) {
      seen = this.timelineCamera();
      const camera = seen, stage = this.stage(camera);
      own = way(null, stage, ["cameraPosition"], () => camera.position.clone());
      const pose = this.timeline.trace(null, [time], find, stage, () => [camera.position.clone(), camera.quaternion.clone()] as const)[0];
      seen.position.copy(pose[0]);
      seen.quaternion.copy(pose[1]);
    }
    if (its) moves = itemWay(its);
    paths.show(own, moves, seen, size, themeColor("--vscode-focusBorder", 0x0e639c));
  }

  /** The camera the timeline moves, where it is without it; of the whole view. */
  private timelineCamera(): ViewCamera {
    if (this.look) return this.notLooking(() => this.timelineCamera());
    const camera = this.activeCamera.clone();
    if (this.away) {
      const { position, target, zoom, top } = this.away;
      camera.position.copy(position);
      camera.up.set(0, 1, 0);
      camera.lookAt(target);
      camera.rotateZ(THREE.MathUtils.degToRad(this.away.roll ?? this.rollDeg));
      if (camera instanceof THREE.OrthographicCamera) {
        Object.assign(camera, { zoom, top, bottom: -top });
        resizeOrthoCamera(camera, this.camera.aspect);
      }
    }
    camera.clearViewOffset();
    return camera;
  }

  /** The view as it is now, for a drawing off the window: its camera, whether the timeline's camera tracks move that
   *  one, and the camera item it goes with. */
  private viewNow(): { camera: ViewCamera; timed: boolean; through?: Shot } {
    const { covered } = this;
    this.cover(0);
    this.followShot(); // in the whole window
    const timed = !this.look && !this.away, camera = timed ? this.timelineCamera() : this.activeCamera.clone();
    camera.clearViewOffset();
    this.cover(covered.bottom, covered.right);
    return { camera, timed, through: this.lookedThrough };
  }

  /** Whether the freed view is this far from where the timeline's camera is. */
  private outOfCamera(least: number): boolean {
    const camera = this.timelineCamera();
    const at = this.timeline.trace(null, [this.timeline.time], (id) => this.byId.get(id), this.stage(camera), () => camera.position.clone())[0];
    return at.distanceTo(this.activeCamera.position) > least;
  }

  playTimeline(on: boolean): void {
    if (on) {
      this.dropHeld(this.isPlaced);
      if (!this.look?.framed) this.backToCamera(); // a camera item may be what plays
    }
    this.timeline.play(on);
    if (!on) this.refreshTextures(); // of the frames it stopped on
    this.requestRender();
    this.onChange?.();
  }

  seekTimeline(time: number): void {
    this.dropHeld(this.isPlaced);
    this.goToTime(time);
  }

  private goToTime(time: number): void {
    this.timeline.seek(time);
    if (this.physics.timed) this.splats?.requestSort();
    this.requestRender();
    this.tellTimeline();
  }

  /** Lay the timeline over the scene for a draw with `camera`; what it returns takes it back. */
  private showTimeline(camera: THREE.Camera, aimed = true): () => void {
    // A fly-through has a camera path of its own.
    const itsCamera = this.tracksCamera && ((camera === this.activeCamera && !this.away && !this.look) || camera === this.videoRender?.timed);
    // A light goes by where it was put, not by where what it is attached to has moved it.
    const lights = this.lightLayers().filter((l) => !l.home && this.parentOf(l.id) !== null);
    for (const l of lights) l.home = new THREE.Vector3().setFromMatrixPosition(this.ownPlace(l)).applyMatrix4(this.root.matrixWorld);
    const back = this.timeline.timeline ? this.timeline.show((id) => this.byId.get(id), this.stage(camera), itsCamera) : () => {};
    const stages = this.physics.timed && !this.staged && !this.held;
    if (stages) {
      this.staged = true;
      this.placePhysics(this.stagedPane);
    }
    const turnBack = aimed ? this.aimShots() : [];
    return () => {
      for (const turn of turnBack) turn();
      if (stages) {
        this.physics.takes.show(null, 0);
        this.boxPhysics();
        this.staged = false;
      }
      back();
      for (const l of lights) l.home = undefined;
    };
  }

  /** Whether the bodies are where the timeline's take has them (showTimeline), and in which pane. */
  private staged = false;
  private stagedPane = 0;

  /** What the timeline has the simulation do; null: it goes by its own clock. */
  private physicsScript(): Script | null {
    if (!this.timeline.physics || this.physics.runs.length === 0) return null;
    const { gravity, unit, floor } = this.physics, layers = this.layers.filter((l) => this.runOf(l));
    const parts = layers.map((layer) => {
      const run = this.runOf(layer)!, way = this.wayOf(layer.id), place = placeInScene(layer.object);
      const moves = way.some((id) => this.timeline.places(id));
      return {
        run, moves, events: run.dynamic ? this.timeline.events(layer.id) : [],
        place: (t: number) => (moves ? this.timeline.trace(way, [t], (id) => this.byId.get(id), this.stage(this.activeCamera), () => placeInScene(layer.object))[0] : place),
      };
    });
    const panes = Array.from({ length: this.split }, (_, pane) => layers.flatMap((l, i) => (this.shown(l, pane) ? [i] : [])));
    const middle = this.sceneSphere().center; // an orbit's
    return {
      key: JSON.stringify([this.timeline.physicsKey, gravity, unit, floor, panes, middle, parts.map(({ run }, i) =>
        [run.id, run.strength, String(run.shatterSpeed), this.wayOf(layers[i].id).map((id) => this.byId.get(id)!.object).map(({ position, quaternion, scale }) => [position, quaternion.toArray(), scale])])]),
      parts, panes, world: { gravity, unit, floor },
    };
  }

  /** Have the timeline's take of the simulation as the scene is now, up to `time`, working on it for some `ms`; whether it is there. */
  private takeTo(time: number, ms: number): boolean {
    if (this.held) return true; // at rest while something is moved by hand
    if (this.physics.follow(this.physicsScript())) {
      if (this.physics.timed && this.clickMode !== "select") this.setClickMode("select"); // a shot has no place in a take
      this.physicsChanged();
    }
    const there = this.physics.runTo(time, ms), { takes } = this.physics;
    if (there !== this.takeThere) {
      this.takeThere = there;
      if (there) this.onProgress?.("take", "Simulating", null);
      this.requestRender();
    }
    if (!there && time - takes.end > 0.5) this.onProgress?.("take", "Simulating", { phase: `${takes.end.toFixed(1)} of ${time.toFixed(1)} s`, fraction: takes.end / time });
    return there;
  }
  private takeThere = true;

  /** `takeTo`, waited for. */
  private async simulated(time: number): Promise<void> {
    while (!this.takeTo(time, 8 * TAKE_MS)) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  /** Turn the cameras that look at something to where it is now; what takes that back. */
  private aimShots(shots = this.shotLayers()): (() => void)[] {
    return shots.flatMap((l) => {
      const at = this.lookedAt(l);
      return at ? [aim(l, at, this.upInScene())] : [];
    });
  }

  /** The point a camera looks at, in the scene's frame; an item that is not there (yet) has none. */
  private lookedAt(shot: ShotLayer): THREE.Vector3 | null {
    const { lookAt } = shot.settings;
    if (!lookAt || Array.isArray(lookAt)) return lookAt && new THREE.Vector3(...lookAt);
    const layer = this.byId.get(lookAt.item);
    // Nor is there a way to turn at what turns with it.
    if (!layer || layer === shot || layer.kind === "environment" || this.wayOf(layer.id).includes(shot.id)) return null;
    return this.root.worldToLocal(middleOf(layer, this.carrierOf(layer)));
  }

  /** What an item's content moves with: its body's holder, in the physics. */
  private carrierOf(l: SceneLayer): THREE.Object3D {
    return this.rigid.get(l.id)?.holder ?? l.object;
  }

  /** The world's way up, in the scene's frame. */
  private upInScene(): THREE.Vector3 {
    return new THREE.Vector3(0, 1, 0).applyQuaternion(this.root.getWorldQuaternion(new THREE.Quaternion()).invert());
  }

  /** The scene as the timeline's properties read and change it, drawn with `camera`. */
  private stage(camera: THREE.Camera): Stage {
    const { lighting, scene, controls, root } = this, own = camera === this.activeCamera ? null : this.away ?? this.look?.before;
    return {
      // Not where the freed view has gone: that is not the timeline's.
      camera, target: (own?.target ?? controls.target).clone(), root,
      roll: THREE.MathUtils.degToRad(own?.roll ?? this.rollDeg), center: root.worldToLocal(this.sceneSphere().center.clone()),
      get ambient() {
        return lighting.ambient;
      },
      set ambient(value) {
        lighting.setAmbient(value);
        scene.environmentIntensity = lighting.ambient;
      },
      falls: (l) => this.runOf(l)?.dynamic ?? false,
      frames: (l) => {
        const own = timelineOf(l);
        return own && { count: own.frameCount, at: own.frame };
      },
      goTo: (l, position) => {
        const own = timelineOf(l)!;
        const to = this.interpolate || (own instanceof AssetLayer && own.keepsTime) ? position : Math.round(position);
        if (own instanceof AssetLayer) own.goTo(to);
        else {
          this.staleTextures ||= own.frame !== Math.round(to);
          this.showFrame(own, Math.round(to), false);
        }
      },
    };
  }

  /** What `read` gives with every item, and the view's camera, where the timeline draws them: for the pointer. */
  private asDrawn<T>(read: () => T, aimed = true): T {
    if (!this.timeline.timeline && !(aimed && this.shotLayers().some((l) => l.settings.lookAt))) return read();
    const back = this.showTimeline(this.activeCamera, aimed);
    try {
      this.activeCamera.updateMatrixWorld();
      this.root.updateMatrixWorld();
      return read();
    } finally {
      back();
    }
  }

  /** Items are about to be moved by hand (the gizmo, the L key): they take the place they are drawn at, which may be the
   *  timeline's, and follow the hand from there. */
  private hold(layers: SceneLayer[]): void {
    if (this.held || layers.length === 0) return;
    const drawn = this.asDrawn(() => layers.map(({ object }) => ({ // how a camera is aimed is no turn of the hand
      drawn: placeOf(object), frame: frameOf(object)?.clone() ?? new THREE.Matrix4(), home: object.getWorldPosition(new THREE.Vector3()),
    })), false);
    this.held = layers.map((layer, i) => {
      const { home, ...at } = drawn[i], own = placeOf(layer.object);
      if (layer instanceof LightLayer && this.timeline.places(layer.id)) layer.home = home; // its reach goes by it
      putPlace(layer.object, at.drawn);
      return { layer, own, ...at };
    });
    this.timeline.held = layers.map((l) => l.id);
  }

  /** The gizmo has moved the node in the middle of several items: they go along, as one. */
  private movePicked(): void {
    const { pivot, gizmoMode: mode } = this;
    pivot.scale.setScalar(evenScale(pivot.scale.toArray()));
    pivot.updateMatrix();
    const moved = pivot.matrix.clone().multiply(this.pivotFrom.clone().invert());
    for (const { layer, drawn, frame } of this.held ?? []) {
      const { object } = layer, its = turnOf(frame);
      object.position.copy(drawn.position).applyMatrix4(frame.clone().invert().multiply(moved).multiply(frame));
      // Each on its own: taken apart from one matrix, a mirrored item's would come out as others.
      if (mode === "rotate" && !this.rotateLockedFor(layer)) object.quaternion.copy(its).invert().multiply(pivot.quaternion).multiply(its).multiply(drawn.quaternion);
      if (mode === "scale") object.scale.copy(drawn.scale).multiplyScalar(pivot.scale.x);
      object.updateMatrix();
    }
  }

  /** The hand lets go: what it changed goes to the keys at the playhead, or, of what has none, to the item. */
  private letGo(): void {
    const moved = this.held!.map((held) => ({ ...held, to: placeOf(held.layer.object) })), put: string[] = [];
    this.dropHeld();
    this.together(`Transform ${this.named(moved.map(({ layer }) => layer.id))}`, () => {
      for (const { layer, own, drawn, to } of moved) {
        const { id, object } = layer;
        if (this.byId.get(id) !== layer) continue; // removed meanwhile
        if (!this.timeline.places(id)) {
          const before = readTransform(object);
          putPlace(object, to);
          this.recordPlace(layer, before);
          put.push(id);
          continue;
        }
        // An orbit turns what the keys (or the item) say: the change is made before that turn.
        const at = this.animated(id, "position")?.value as Vec3 | undefined, angles = this.animated(id, "rotation")?.value;
        const position = at ? new THREE.Vector3(...at) : own.position;
        const rotation = angles ? (parseValue("rotation", angles) as THREE.Quaternion) : own.quaternion;
        const unturn = rotation.clone().multiply(drawn.quaternion.clone().invert());
        const values: Partial<ItemTransform> = {};
        if (!to.position.equals(drawn.position)) {
          values.position = keyValue(to.position.clone().sub(drawn.position).applyQuaternion(unturn).add(position)) as Vec3;
        }
        if (!to.quaternion.equals(drawn.quaternion)) values.rotation = keyValue(unturn.multiply(to.quaternion)) as Vec3;
        if (!to.scale.equals(drawn.scale)) values.scale = keyValue(to.scale) as Vec3;
        if (Object.keys(values).length > 0) this.changePlace(id, values);
      }
    });
    this.placed(put, moved.some(({ drawn, to }) => !to.scale.equals(drawn.scale)), false);
    this.onChange?.();
  }

  /** What is held is where it was set to be again, and any drag of it over; only if some of it is `of` what changes. */
  private dropHeld(of: (layer: SceneLayer) => boolean = () => true): void {
    if (!this.held?.some(({ layer }) => of(layer))) return;
    for (const { layer, own } of this.held) {
      putPlace(layer.object, own);
      if (layer instanceof LightLayer) layer.home = undefined;
      if (this.placingLight === layer) this.stopPlacing();
    }
    this.held = null;
    this.timeline.held = [];
    this.gizmo.dragging = false;
    this.requestRender();
  }

  /** The timeline has a say in its place. */
  private readonly isPlaced = (layer: SceneLayer): boolean => this.timeline.places(layer.id);

  /** Read or change the items' own places (one's: `id`), also while they are held somewhere else. */
  private atOwn<T>(use: () => T, id?: string): T {
    const its = (this.held ?? []).filter((h) => id === undefined || h.layer.id === id);
    const hands = its.map(({ layer, own }) => {
      const hand = placeOf(layer.object);
      putPlace(layer.object, own);
      return hand;
    });
    try {
      return use();
    } finally {
      its.forEach((held, i) => {
        held.own = placeOf(held.layer.object);
        putPlace(held.layer.object, hands[i]);
      });
    }
  }

  /** A person placed an item: its keys at the playhead, where it has them, and else its own place; one step to undo. */
  changePlace(id: string, values: Partial<ItemTransform>): void {
    const layer = this.byId.get(id), entries = Object.entries(values);
    if (!layer) return;
    const own = Object.fromEntries(entries.filter(([p]) => !this.hasKeys(id, p as TimelineProperty)));
    if (Object.keys(own).length === 0) return void this.writeKeys(id, values);
    if (!this.timeline.timeline) {
      this.setItemTransform(id, values);
      return this.onChange?.();
    }
    const spec = this.timeline.timeline, before = readTransform(layer.object);
    // An orbit without a center goes round the scene's middle, which this moves: it keeps the one it has.
    const center = this.defaultCenter(id);
    const tracks = spec.tracks.map((t) => (t.property === "orbit" && t.items?.includes(id) && !t.center ? { ...t, center } : t));
    const timeline = this.withKeys(id, values, { ...spec, tracks });
    const put = (to: SceneTimeline, at: ItemTransform) => {
      this.putTimeline(to, true);
      this.applyTransformSnapshot(id, at);
    };
    this.setItemTransform(id, own, false);
    const after = readTransform(layer.object);
    this.putTimeline(timeline, true);
    this.history.push({ label: `Transform ${layer.label}`, of: "timeline", undo: () => put(spec, before), redo: () => put(timeline, after) });
  }

  /** Play another of a glTF's animations (setClip); its timeline stays where it is. */
  setClip(id: string, clip: number): void {
    const layer = this.byId.get(id);
    if (!(layer instanceof AssetLayer) || !layer.clipNames) return;
    layer.setClip(clip);
    this.recomputeBounds();
    this.rebuildHelpers(); // requests a render
    this.onChange?.();
  }

  /** Which way a picture or a video faces (setFacing). One that turns to the camera leaves the physics. */
  setFacing(id: string, facing: Facing, record = true): void {
    const layer = this.byId.get(id), before = layer instanceof AssetLayer ? layer.facing : undefined;
    if (!before || before === facing || !FACINGS.includes(facing)) return;
    const mode = this.rigidMode(id);
    if (mode !== "off") void this.setPhysicsMode(id, "off");
    (layer as AssetLayer).setFacing(facing);
    if (record) {
      this.history.push({
        of: itemEdits(id), label: `Turn ${layer!.label}`,
        undo: () => {
          this.setFacing(id, before, false);
          if (mode !== "off") void this.setPhysicsMode(id, mode);
        },
        redo: () => this.setFacing(id, facing, false),
      });
    }
    this.recomputeBounds();
    this.rebuildHelpers(); // requests a render
    this.onChange?.();
  }

  /** Have every sequence play, pause and scrub with the others. */
  setLinkTimelines(on: boolean): void {
    if (on === this.linkTimelines) return;
    this.linkTimelines = on;
    this.alignTimelines();
    this.onChange?.();
  }

  /** Linked: put the sequences on one frame, all playing if one is. `joining`, just loaded, takes
   *  the others' frame. */
  private alignTimelines(joining?: Timeline): void {
    const lead = longest(this.sequences().filter((l) => l !== joining));
    if (!this.linkTimelines || !lead) return;
    this.setItemFrame(lead.id, lead.frame);
    this.setItemPlaying(lead.id, this.sequences().some((l) => this.playingLayers.has(l)));
  }

  /**
   * Draw one frame of a temporal item. `withTextures` is false while playing: each
   * frame carries its own frustum thumbnails, and re-running the nearest-N budget
   * ten times a second would keep the loader thrashing for images nobody can see at
   * that rate. A scrub, and the pause that ends playback, refresh them.
   */
  private showFrame(layer: Timeline, frame: number, withTextures: boolean): void {
    const before = layer.frame;
    if (!(layer instanceof TemporalLayer)) {
      layer.setFrame(frame); // an asset with frames of its own: the same layer, reshaped
      this.requestRender();
      return;
    }
    const outgoing = layer.drawnFrame;
    layer.setFrame(frame);
    if (layer.frame === before) {
      return; // clamped to the frame already drawn
    }
    if (outgoing && outgoing !== layer.drawnFrame) {
      // That frame's layer left the scene, as far as hover/selection is concerned.
      // A sequence layer stays and swaps its data, so there is nothing to drop.
      const { drawnFrame } = layer;
      if (outgoing instanceof ReconstructionLayer && drawnFrame instanceof ReconstructionLayer) this.interaction.handleFrame(outgoing, drawnFrame);
      else this.interaction.handleRemoved(outgoing.id);
    }
    if (layer.drawnFrame) {
      // It may have been hidden while the scene's state moved under it.
      this.syncLayerState(layer.drawnFrame, layer.id);
    }
    if (withTextures) {
      this.refreshTextures();
    }
    this.requestRender();
  }

  /** Start / stop playback of a temporal item; it wraps at the end. Works while loading too. */
  setItemPlaying(id: string, playing: boolean): void {
    if (this.loading.has(id)) this.pendingPlaying.set(id, playing); // it may have no second frame yet
    const held = this.loads.get(`animation:${id}`);
    if (held) held.playing = playing;
    const layer = timelineOf(this.byId.get(id));
    if (!layer || (playing && this.timeline.drives(id))) return;
    for (const l of this.linkedWith(layer)) {
      if (playing && l.frameCount > 1) this.playingLayers.add(l);
      else if (this.playingLayers.delete(l)) l.setFrame(l.frame); // back on a frame, if drawn between
    }
    if (!this.playingLayers.has(layer)) this.refreshTextures(); // the frame it stopped on is worth its thumbnails
    this.requestRender();
    if (this.linkTimelines) this.onChange?.(); // the other rows' play buttons
  }

  /** Drive an object's physics (its Inspector). ``height``: a drop's, in metres. */
  runPhysics(id: string, action: PhysicsAction, height = 3): void {
    const run = this.physicsOf(id);
    if (!run || this.physics.timed) {
      return;
    }
    this.followRun = run;
    this.followPane = 0;
    this.recentre(run); // the pieces go back to rest
    if (action === "reset") run.reset();
    else void run.drop(height);
    this.requestRender();
  }

  /** The last one selected: the Inspector's, the one that keys for one item act on. */
  private get selectedId(): string | null {
    return this.picked.at(-1) ?? null;
  }

  /** Select a Scene item for the Inspector (null: none). */
  selectItem(id: string | null, pane?: number): void {
    this.select(id === null ? [] : [id], pane);
  }

  /** Add an item to the selection, or take it out. */
  toggleItem(id: string, pane?: number): void {
    this.select(this.picked.includes(id) ? this.picked.filter((other) => other !== id) : [...this.picked, id], pane);
  }

  /** Select items; the last one is the Inspector's, and as a physics object the one that the camera follows. */
  select(ids: readonly string[], pane?: number): void {
    this.reselect = null;
    const next = [...new Set(ids)].filter((id) => this.byId.has(id));
    if (next.length === this.picked.length && next.every((id, i) => id === this.picked[i])) {
      return; // e.g. a click on empty space with nothing selected: no panel rebuild
    }
    this.dropHeld();
    this.picked = next;
    if (this.focusing !== this.selectedId) this.focusing = undefined; // its button is in the Inspector
    this.showCursor();
    this.attachGizmo();
    this.onEvent?.({ type: "selected", id: this.selectedId, ids: [...next], ...(pane !== undefined && { pane: pane + 1 }) });
    const run = this.physicsOf(this.selectedId ?? "");
    if (run) {
      this.followRun = run;
    }
    this.onChange?.();
  }

  /** Of these items, those that are attached to no other of them, which go along with it. */
  private topmost(ids: readonly string[]): SceneLayer[] {
    return tree.topmost(ids, this.parentOf).map((id) => this.byId.get(id)!).filter((l) => l && l.kind !== "environment");
  }

  /** What the gizmo moves. */
  private movable(): SceneLayer[] {
    return this.topmost(this.picked);
  }

  /** The middle of items, in the scene's frame. */
  private middleOf(layers: SceneLayer[]): THREE.Vector3 {
    const box = new THREE.Box3();
    for (const l of layers) {
      const bounds = l.aside ? null : this.boundsOf(l);
      if (bounds) box.expandByPoint(new THREE.Vector3(...bounds.min)).expandByPoint(new THREE.Vector3(...bounds.max));
      else box.expandByPoint(new THREE.Vector3().setFromMatrixPosition(placeInScene(l.object)));
    }
    return box.getCenter(new THREE.Vector3());
  }

  /** What a click in the view does; anything but Select shows a crosshair. Shoot and Blast need
   *  a physics object in the scene. */
  setClickMode(mode: ClickMode): void {
    if (this.physics.runs.length === 0 && mode !== "select" && this.allowed.physics) {
      // Allow a manifest to request Shoot / Blast before its breakable .npz finishes decoding.
      this.pendingClickMode = mode;
      return;
    }
    this.pendingClickMode = undefined;
    this.clickMode = this.physics.runs.length > 0 && !this.physics.timed && this.allowed.physics ? mode : "select";
    this.showCursor();
    this.onChange?.();
  }

  private showCursor(): void {
    this.canvas.style.cursor = this.clickMode === "select" && this.focusing === undefined ? "" : "crosshair";
  }

  /** The point at a camera's focus, in the scene's frame, as it is drawn now. */
  pointAtFocus(id: string): [number, number, number] {
    const { position, quaternion, settings } = this.drawnShot(this.shotOf(id));
    const at = new THREE.Vector3(0, 0, -settings.focus).applyQuaternion(quaternion).add(position);
    return keyValue(this.root.worldToLocal(at)) as Vec3;
  }

  /** Have the next click in the view set how far away a camera's focus is: at the surface there. Null: no more. */
  pickFocus(id: string | null): void {
    this.focusing = this.byId.get(id ?? "") instanceof ShotLayer ? id! : undefined;
    this.showCursor();
    this.onChange?.();
  }

  private focusClick(ray: THREE.Ray, pane: number): boolean {
    const shot = this.byId.get(this.focusing ?? "");
    if (!(shot instanceof ShotLayer)) return false;
    const point = this.surfaceAt(ray, pane), focus = point && this.asDrawn(() => shot.distanceTo(point));
    if (!focus || focus <= 0) return true; // nothing there, or behind it: another click may do
    this.focusing = undefined;
    this.showCursor();
    this.together(`Focus ${shot.label}`, () => {
      if (!this.writeKeys(shot.id, { focus })) this.setCamera(shot.id, { focus });
      else if (shot.settings.autofocus) this.setCamera(shot.id, { autofocus: false }); // the keys have it
    });
    const { x, y } = this.onScreen(point, pane);
    this.onClickMark?.({ mode: "focus", x, y, radius: 14 });
    this.onChange?.();
    return true;
  }

  /** The point (in the world) of what a pane shows that `ray` meets first (pick.ts). */
  private surfaceAt(ray: THREE.Ray, pane: number): THREE.Vector3 | null {
    if (this.physics.apart) this.placePhysics(pane);
    const camera = this.activeCamera, height = this.viewRects()[pane].height;
    const across = camera instanceof THREE.OrthographicCamera ? () => (camera.top - camera.bottom) / camera.zoom
      : (t: number) => 2 * t * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    return this.asDrawn(() => {
      this.cutPane(pane);
      return surfaceAt(
        this.layers.filter((l) => !l.aside && this.shown(l, pane)).map((l) => this.carrierOf(l)),
        ray, (t) => across(t) / height, this.sections,
      );
    });
  }

  /** What the gizmo does: move, rotate or scale the selected item (rotate/scale are refused while locked). */
  setGizmoMode(mode: GizmoMode): void {
    if ((mode === "rotate" && this.rotateLocked()) || (mode === "scale" && this.scaleLocked())) {
      return;
    }
    this.gizmoMode = mode;
    this.gizmo.setMode(mode);
    this.onChange?.();
    this.requestRender();
  }

  /** Rotate is locked for what has no way it is turned (a text, a point light), or not its own (a camera that looks at
   *  something); several turn about their middle. */
  private rotateLocked(): boolean {
    const layers = this.movable();
    return layers.length === 1 && this.rotateLockedFor(layers[0]);
  }

  private rotateLockedFor(layer: SceneLayer): boolean {
    return layer instanceof TextLayer || (layer instanceof ShotLayer && layer.settings.lookAt !== null) || (layer instanceof LightLayer && layer.settings.kind === "point");
  }

  /** The scale of something selected is locked (scaleLockedFor). */
  private scaleLocked(): boolean {
    return this.movable().some((l) => this.scaleLockedFor(l));
  }

  /** What has no size (a light, a text, a camera) or a breakable object whose physics is on (welds calibrated to its
   *  size), as for the group that it is in. */
  private scaleLockedFor(layer: SceneLayer | undefined): boolean {
    const calibrated = (l: SceneLayer) => l instanceof AssetLayer && l.physics !== undefined && this.runOf(l) !== undefined;
    return !!layer && (!hasScale(layer) || calibrated(layer) || (layer instanceof GroupLayer && this.under(layer.id).some(calibrated)));
  }

  /** A rigid item's mode (off when it has no body). */
  private rigidMode(id: string): PhysicsMode {
    const rigid = this.rigid.get(id);
    return !rigid ? "off" : rigid.run.dynamic ? "dynamic" : "static";
  }

  /** A rescaled rigid item gets its new collision shape once the scale stops changing (a field
   *  typed in, a host streaming matrices): voxelizing is not per keystroke, and the panel is not
   *  rebuilt, so the field keeps its focus. */
  private reshapeSoon(id: string): void {
    clearTimeout(this.reshapes.get(id));
    this.reshapes.set(id, setTimeout(() => {
      this.reshapes.delete(id);
      if (this.rigid.has(id)) void this.setPhysicsMode(id, this.rigidMode(id), false);
    }, 300));
  }

  /** The gizmo on what is selected while it is shown, off otherwise; out of scale mode where
   *  scale is locked. */
  private attachGizmo(): void {
    const layers = this.movable();
    if (!this.allowed.edit || !layers.some((l) => this.shown(l))) this.gizmo.detach();
    else this.gizmo.attach(layers.length > 1 ? this.pivot : layers[0].object);
    if ((this.gizmoMode === "rotate" && this.rotateLocked()) || (this.gizmoMode === "scale" && this.scaleLocked())) {
      this.gizmoMode = "translate";
      this.gizmo.setMode("translate");
    }
    this.requestRender();
  }

  /** Items were moved (the gizmo, the Inspector's fields, a host): their bounds, the grid, and their
   *  physics — a body rests where it is placed, whole; a rigid one rescaled gets a new shape. */
  private placed(moved: string | string[], rescaled: boolean, notify = true): void {
    const ids = [moved].flat().filter((id) => this.byId.has(id));
    if (ids.length === 0) return;
    ids.forEach((id) => this.unplaced.delete(id)); // a placement of its own: it stays there
    for (const l of ids.flatMap((id) => [this.byId.get(id)!, ...this.under(id)])) {
      if (rescaled && this.rigid.has(l.id)) {
        this.reshapeSoon(l.id); // voxelized again at the new scale
      } else {
        this.runOf(l)?.reset();
      }
    }
    this.recomputeBounds();
    this.rebuildHelpers(); // the grid + axes span the scene, so they follow
    this.refreshTextures();
    if (notify) {
      this.onChange?.(); // the Inspector's fields (not for a host streaming matrices)
    }
    this.requestRender();
  }

  /** Start or stop the simulation's clock (every object's). A scene's or a page's start (``person`` false) waits
   *  for the items still to join, or what is there would fall before its ground comes. */
  playPhysics(on: boolean, person = true): void {
    const waits = on && !person && this.joining.size > 0;
    this.playAfterLoad = on && (this.loading.size > 0 || waits);
    if (waits) return;
    if (on) void this.physics.play();
    else this.physics.pause();
  }

  /** Every chunked object back to rest, whole; the clock stops. */
  resetPhysics(): void {
    this.playAfterLoad = false;
    if (this.followRun) this.recentre(this.followRun);
    this.physics.resetAll();
  }

  /** Sim seconds per real second (slow motion below 1). */
  setPhysicsSpeed(speed: number): void {
    this.physics.setSpeed(speed);
  }

  /** m/s², down. */
  setPhysicsGravity(g: number): void {
    this.physics.setGravity(g);
  }

  /** A floor at the scene's bottom, or none (things fall until they are lost). */
  setPhysicsFloor(on: boolean): void {
    this.floorOn = on;
    this.placeFloor();
    this.onChange?.();
  }

  /** Metres per scene unit (COLMAP's units are arbitrary): gravity, drop heights and speeds are
   *  in metres. The physics is built again in the new units (objects back at rest, breakable ones
   *  calibrated again), so a live slider's steps are applied once it settles; no onChange, which
   *  would rebuild the slider mid-drag. */
  setPhysicsUnit(metres: number): void {
    if (metres === this.unitWanted) return; // the same again would put every object back at rest
    this.unitWanted = metres;
    clearTimeout(this.unitTimer);
    if (this.physics.runs.length === 0) {
      this.physics.setUnit(metres); // nothing to rebuild
      return;
    }
    this.unitTimer = setTimeout(() => this.physics.setUnit(metres), 300);
  }

  /** The floor at the bottom of the scene's bounds (data y points down, so its largest y; the
   *  World's frame is the data frame turned, y up), or none. */
  private placeFloor(): void {
    this.physics.setFloor(this.floorOn ? -this.bounds.max[1] : null);
  }

  /** Run a physics preset; a volley's five shots come from the camera, through the object's
   *  middle, 10 cm apart across the view. */
  physicsPreset(id: string, name: PhysicsPreset): void {
    const run = this.physicsOf(id);
    if (!run || this.physics.timed) {
      return;
    }
    this.followRun = run;
    this.followPane = 0;
    this.recentre(run); // a preset starts from rest
    void run.preset(name, (middle) => {
      const cam = this.activeCamera;
      const forward = cam.getWorldDirection(new THREE.Vector3());
      const across = forward.clone().cross(cam.up).normalize();
      return [-2, -1, 0, 1, 2].map((i) => {
        const target = middle.clone().addScaledVector(across, (0.1 * i) / this.physics.unit); // 10 cm, in units
        if (cam instanceof THREE.OrthographicCamera) {
          const dist = Math.max(cam.position.distanceTo(middle), 1);
          return new THREE.Ray(target.clone().addScaledVector(forward, -dist), forward.clone());
        }
        return new THREE.Ray(cam.position.clone(), target.sub(cam.position).normalize());
      });
    });
    this.onChange?.(); // the panel's sliders show the preset's glue and shatter
  }

  setPhysicsStrength(id: string, strength: number): void {
    this.physicsOf(id)?.setStrength(strength);
  }

  /** Shatter on impact above ``speed`` m/s; Infinity turns it off. */
  setPhysicsShatterSpeed(id: string, speed: number): void {
    this.physicsOf(id)?.setShatterSpeed(speed);
  }

  /** With follow on, bring the view back to the object at rest, keeping the camera's offset to
   *  its target: the pieces are about to jump back there, and the follow only eases. */
  private recentre(run: PhysicsRun): void {
    if (this.followPhysics) {
      this.shiftView(run.middleWorld(true).sub(this.controls.target));
    }
  }

  /** Move the camera and its target together. */
  private shiftView(shift: THREE.Vector3): void {
    if (this.look) return;
    this.controls.target.add(shift);
    this.activeCamera.position.add(shift);
  }

  setPhysicsFollow(on: boolean): void {
    this.followPhysics = on;
    this.onChange?.();
  }

  private physicsOf(id: string): PhysicsRun | undefined {
    const layer = this.byId.get(id);
    return layer && this.runOf(layer);
  }

  /** A layer's run while it takes part: a chunked object's own unless switched off, or the one
   *  made for it (setPhysicsMode). */
  private runOf(l: SceneLayer): PhysicsRun | undefined {
    if (l instanceof AssetLayer && l.physics) return this.physicsOff.has(l.id) ? undefined : l.physics;
    return this.rigid.get(l.id)?.run;
  }

  /** What the Inspector offers for a layer's physics (SceneItem.physics). */
  private physicsModes(l: SceneLayer): SceneItem["physics"] {
    if (!this.simulable(l.id)) return null;
    const run = this.runOf(l);
    const shape = run?.shapeShown ?? false;
    if (l instanceof AssetLayer && l.physics) return { mode: run ? "dynamic" : "off", modes: ["off", "dynamic"], shape };
    if (l instanceof ReconstructionLayer) return { mode: this.rigidMode(l.id), modes: ["off", "static"], shape };
    if (l instanceof AssetLayer && ["mesh", "voxels", "points", "splats", "image", "video"].includes(l.type) &&
        (l.frameCount === 0 || l.hasTimeline) && (l.facing ?? "fixed") === "fixed") { // not a splat sequence; a glTF's animations collide in their bind pose
      return { mode: this.rigidMode(l.id), modes: ["off", "static", "dynamic"], shape };
    }
    return null;
  }

  /** What an item in the physics says of itself in the state: its parameters (PhysicsParams). */
  private physicsParams(l: SceneLayer): PhysicsParams {
    const run = this.runOf(l);
    if (!run) return {};
    return {
      ...(run.breakable && {
        strength: run.strength,
        shatterSpeed: Number.isFinite(run.shatterSpeed) ? run.shatterSpeed : null,
      }),
      shape: run.shapeShown,
    };
  }

  /** Change an item's physics parameters: the fields given. Not in the physics: nothing. */
  setPhysicsParams(id: string, params: PhysicsParams): void {
    whenNumber("strength", params.strength, (v) => this.setPhysicsStrength(id, v));
    const shatter = params.shatterSpeed === null ? Number.POSITIVE_INFINITY : inRange("shatterSpeed", params.shatterSpeed);
    if (shatter !== undefined) this.setPhysicsShatterSpeed(id, shatter);
    if (params.shape !== undefined) this.setPhysicsShape(id, params.shape);
  }

  /**
   * Take an item into the physics or out of it. A breakable object goes in or out as it is (off:
   * back to rest, out of the World; on: it calibrates again). Any other item gets a body from its
   * own geometry (rigidObject.ts: voxelized, or a voxel grid's own cells, merged into boxes at the defaults for its mode);
   * dynamic, its content hangs on the body; off, the body goes and the content is back where it
   * was. Turning one on prepares the World, so it joins at once.
   */
  async setPhysicsMode(id: string, mode: PhysicsMode, notify = true): Promise<void> {
    try {
      await this.changePhysicsMode(id, mode, notify);
    } finally {
      this.joined(id);
    }
  }

  private async changePhysicsMode(id: string, mode: PhysicsMode, notify: boolean): Promise<void> {
    const layer = this.byId.get(id);
    if (!layer || (mode !== "off" && !this.simulable(id))) {
      return;
    }
    const call = (this.modeCalls.get(id) ?? 0) + 1;
    this.modeCalls.set(id, call);
    let announced = false;
    if (layer instanceof AssetLayer && layer.physics) {
      const run = layer.physics;
      if (mode === "off" && !this.physicsOff.has(id)) {
        run.reset();
        this.physics.remove(run);
        this.physicsOff.add(id);
      } else if (mode !== "off" && this.physicsOff.delete(id)) {
        if (!layer.object.scale.equals(new THREE.Vector3(1, 1, 1))) {
          layer.object.scale.set(1, 1, 1); // scaled while off: back to its own size (scaleLockedFor)
          this.placed(id, false, false);
        }
        this.physics.add(run);
        run.setEnabled(this.shown(layer));
      }
    } else {
      const old = this.rigid.get(id);
      const shapeShown = old?.run.shapeShown ?? false;
      if (old) {
        if (layer instanceof AssetLayer) layer.mountOn(undefined);
        this.physics.remove(old.run);
        unmountRigid(old.holder);
        this.rigid.delete(id);
      }
      const size = mode === "off" ? 0
        : layer instanceof AssetLayer ? layer.geometrySize : layer instanceof ReconstructionLayer ? layer.pointCount : 0;
      if (size > BIG_GEOMETRY) {
        // Reading and voxelizing it runs on this thread: say so, and let that paint first.
        this.onProgress?.(`phys-${id}`, layer.label, { phase: "Building collision shape", fraction: null });
        announced = true;
        await new Promise((resolve) => setTimeout(resolve, 30));
        if (this.modeCalls.get(id) !== call || !this.byId.has(id)) {
          this.onProgress?.(`phys-${id}`, layer.label, null);
          return; // switched again, or removed, meanwhile: the later call decides
        }
      }
      const geometry = mode === "off" ? null
        : layer instanceof AssetLayer || layer instanceof ReconstructionLayer ? layer.collisionGeometry() : null;
      if (geometry) {
        const body = mode === "dynamic" ? "dynamic" : "static";
        const { scene, node, holder } = mountRigid(layer.object, geometryShape(geometry, body, scaleInScene(layer.object)));
        if (body === "dynamic" && layer instanceof AssetLayer) layer.mountOn(holder);
        const run = new PhysicsRun(scene, [node], body);
        run.setEnabled(this.shown(layer));
        run.setShapeVisible(shapeShown); // a new shape (rescaled) keeps the wireframe if it was on
        this.physics.add(run);
        this.rigid.set(id, { run, holder });
      }
    }
    this.physicsDropped();
    if (mode !== "off" && !(this.playAfterLoad && this.joining.size > 0)) {
      void this.physics.prepared(); // it joins the World at once
    }
    this.attachGizmo(); // a breakable object's scale locks while its physics is on
    if (announced) {
      this.onProgress?.(`phys-${id}`, layer.label, null);
    }
    if (notify || announced) {
      this.onChange?.();
    }
    this.requestRender();
  }

  /** The physics may have lost a run: stop following one that is gone, and leave Shoot / Blast
   *  once nothing is left to hit. */
  private physicsDropped(): void {
    if (this.followRun && !this.physics.runs.includes(this.followRun)) {
      this.followRun = undefined;
    }
    if (this.physics.runs.length === 0) {
      this.pendingClickMode = undefined;
      if (this.clickMode !== "select") this.setClickMode("select");
      if (this.physics.running) this.physics.pause();
    }
  }

  /** Draw an item's collision shape (its bodies' boxes, as a wireframe) or not. */
  setPhysicsShape(id: string, on: boolean): void {
    this.physicsOf(id)?.setShapeVisible(on);
    this.onChange?.();
    this.requestRender();
  }

  /**
   * A click in the view that hit no camera. Select: the item whose box it crosses (the smallest,
   * so an object inside a room's reconstruction wins over the room; a chunked object by its
   * pieces' current extent), or none. Shoot / Blast: the first chunk on the ray, if the ray
   * crosses a physics object's box — of one on empty space, only the bullet is seen.
   */
  private viewClick(ray: THREE.Ray, pane: number, more: boolean): void {
    const pick = (id: string | null) => {
      const at = this.split > 1 ? pane : undefined;
      if (!more) {
        if (id !== null && id === this.selectedId) this.onOpenPanel?.("scene"); // its Inspector, were it closed
        this.selectItem(id, at);
      } else if (id !== null) this.toggleItem(id, at);
    };
    if (this.physics.apart) this.placePhysics(pane);
    if (this.clickMode === "select" && this.allowed.select) {
      const point = this.onScreen(ray.at(this.controls.getDistance(), new THREE.Vector3()), pane), hit = this.textAt(point.x, point.y, pane);
      if (hit) {
        const { text, at: middle, scale } = hit, [width, height] = text.extent.map((v) => v * scale);
        pick(text.id);
        this.onClickMark?.({ mode: "select", label: text.label, box: { x: middle.x - width / 2, y: middle.y - height / 2, width, height } });
        return;
      }
    }
    const hits = this.asDrawn(() => this.layers.flatMap((l) => {
      const chunked = l instanceof AssetLayer && l.physics ? l.physics : undefined;
      const local = chunked ? chunked.extent() : l.bounds();
      if (!local || !this.shown(l, pane) || (this.look?.held && l.id === this.look.camera)) return [];
      if (l instanceof LightLayer && !this.lightMarkers) return [];
      // A dynamic rigid item is drawn through its body's holder; its bounds move with it.
      const frame = this.carrierOf(l);
      frame.updateWorldMatrix(true, false);
      const box = new THREE.Box3(new THREE.Vector3(...local.min), new THREE.Vector3(...local.max))
        .applyMatrix4(frame.matrixWorld);
      if (!ray.intersectsBox(box)) return [];
      // By its diagonal: by volume a flat floor would be smaller than what stands on it.
      return [{ layer: l, box, size: box.min.distanceTo(box.max) }];
    })).sort((a, b) => a.size - b.size);
    if (this.clickMode === "select") {
      if (!this.allowed.select) return;
      const hit = hits[0];
      pick(hit?.layer.id ?? null);
      if (hit) this.onClickMark?.({ mode: "select", label: hit.layer.label, box: this.boxOnScreen(hit.box, pane) });
      return;
    }
    const hit = hits.map((h) => this.runOf(h.layer)).find((r) => r !== undefined);
    if (hit) {
      this.followRun = hit;
      this.followPane = pane;
    }
    // A bullet can be fired past everything.
    const run = hit ?? (this.clickMode === "shoot" ? this.physics.runs[0] : undefined);
    if (run) {
      if (this.clickMode === "blast") {
        void run.blast(ray, pane).then((hit) => {
          if (!hit || pane >= this.split) return; // closed while the physics got ready
          const at = this.onScreen(hit.point, pane);
          const up = new THREE.Vector3().setFromMatrixColumn(this.activeCamera.matrixWorld, 1);
          const edge = this.onScreen(hit.point.clone().addScaledVector(up, hit.radius * this.root.matrixWorld.getMaxScaleOnAxis()), pane);
          this.onClickMark?.({ mode: "blast", x: at.x, y: at.y, radius: at.distanceTo(edge) });
        });
      } else {
        void run.shoot(ray, pane, { onHit: (point, pane) => {
          const at = this.onScreen(point, pane);
          this.onClickMark?.({ mode: "shoot", x: at.x, y: at.y, radius: 14 });
        } });
      }
    }
  }

  /** A world-space point in a pane, in CSS pixels. */
  private onScreen(point: THREE.Vector3, pane: number): THREE.Vector2 {
    const p = this.asDrawn(() => point.clone().project(this.activeCamera)), r = this.viewRects()[pane];
    return new THREE.Vector2(r.x + ((p.x + 1) / 2) * r.width, r.y + ((1 - p.y) / 2) * r.height);
  }

  /** The rectangle around a world-space box in a pane, as far as the pane shows it. */
  private boxOnScreen(box: THREE.Box3, pane: number): PaneRect {
    const r = this.paneRects()[pane];
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => new THREE.Vector3(
      k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z));
    // A corner behind the eye projects to nonsense: the item then surrounds the view.
    const eye = this.activeCamera.matrixWorldInverse;
    if (corners.some((c) => c.clone().applyMatrix4(eye).z > 0)) return r;
    const on = new THREE.Box2().setFromPoints(corners.map((c) => this.onScreen(c, pane)));
    on.intersect(new THREE.Box2(new THREE.Vector2(r.x, r.y), new THREE.Vector2(r.x + r.width, r.y + r.height)));
    return { x: on.min.x, y: on.min.y, width: on.max.x - on.min.x, height: on.max.y - on.min.y };
  }

  /** The physics moved or changed: every object's box and line, and the simulation's line, in
   *  place; the panel itself is rebuilt only when what it is built from changes (the clock
   *  starting or stopping, a calibration starting or ending). */
  private physicsChanged(): void {
    this.boxPhysics();
    for (const layer of this.layers) {
      const run = this.runOf(layer);
      if (run) this.onPhysics?.(layer.id, run.status);
    }
    this.onPhysics?.(null, this.physics.status);
    const shown = `${this.physics.running} ${this.physics.timed} ${this.physics.runs.map((r) => r.calibrating).join()}`;
    if (shown !== this.physicsShown) {
      this.physicsShown = shown;
      this.onChange?.();
    }
    this.requestRender();
  }

  /** Put every physics object where it is in a pane. */
  private placePhysics(pane: number): void {
    if (this.physics.timed) {
      this.stagedPane = pane;
      if (!this.staged) return;
      this.physics.takes.show(this.timeline.time, pane);
    } else this.physics.place(pane);
    this.boxPhysics();
  }

  /** Each breakable object's box around its pieces (a rigid item's rides on its body). */
  private boxPhysics(): void {
    for (const layer of this.layers) {
      if (layer instanceof AssetLayer && layer.physics && this.runOf(layer)) layer.setBoxBounds(layer.physics.extent());
    }
  }

  /** How fast temporal items play back, in frames per second (shared by all of them). */
  setPlaybackFps(fps: number): void {
    this.playbackFps = Math.max(1, Math.min(60, fps));
    for (const l of this.layers) {
      if (!(l instanceof AssetLayer) || !l.clipNames) continue;
      l.setRate(this.playbackFps); // a glTF clip's frames: as many as the rate gives its length
      this.onFrame?.(l.id, l.frame, l.frameCount);
    }
    this.requestRender();
  }

  /** Loop back to frame 0 or ping-pong ("bounce") at sequence ends. */
  setPlaybackMode(mode: PlaybackMode): void {
    this.playbackMode = mode;
    this.onChange?.();
  }

  /** Split the view into `count` panes of one camera, each showing the items in it; 1 is no split. */
  setSplit(count: number, record = true): void {
    const before = this.split;
    if (count === before) return;
    this.split = count;
    if (record) {
      this.history.push({
        label: "Split view",
        undo: () => this.setSplit(before, false),
        redo: () => this.setSplit(count, false),
      });
    }
    this.splitChanged();
  }

  /** Close a pane (by number) of a split view: those after it move up, with what each shows. What is
   *  left when one pane is left is what it showed: the items that were not in it are hidden. */
  closePane(number: number, record = true): void {
    const count = this.split;
    if (count === 1 || !Number.isInteger(number) || number < 1 || number > count || this.videoRender) return;
    const undo = this.keepPanes();
    this.physics.closePane(number - 1);
    this.followPane = 0;
    for (const [id, set] of this.panes) {
      const left = withoutPane(set, number - 1);
      const layer = this.byId.get(id);
      if (layer instanceof EnvironmentLayer && !left) {
        layer.setVisible(false); // its only pane: out of use
        this.panes.delete(id);
      } else this.panes.set(id, left);
    }
    this.split = count - 1;
    if (this.split === 1) {
      for (const l of this.layers) {
        if (!l.visible || this.panesOf(l.id) & 1) continue;
        if (l instanceof EnvironmentLayer) l.setVisible(false);
        else this.setItemVisible(l.id, false, false);
        this.panes.delete(l.id); // shown again, it is everywhere
      }
    }
    this.splitChanged();
    if (record) this.history.push({ label: `Close pane ${number}`, undo, redo: () => this.closePane(number, false) });
  }

  /** How the view is split and what is in which pane now, to go back to. */
  private keepPanes(): () => void {
    const split = this.split, panes = new Map(this.panes);
    const visible = this.layers.map((l) => [l.id, l.visible] as const);
    return () => {
      this.split = split;
      for (const [id, was] of visible) {
        const layer = this.byId.get(id);
        if (!layer) continue;
        const set = panes.get(id);
        if (set === undefined) this.panes.delete(id);
        else this.panes.set(id, set);
        if (layer instanceof EnvironmentLayer) layer.setVisible(was);
        else if (layer.visible !== was) this.setItemVisible(id, was, false);
      }
      this.splitChanged();
    };
  }

  /** What each pane of a split shows: the whole view, or its slice of it (ViewerConfig.splitMode). */
  setSplitMode(mode: SplitMode): void {
    if (mode === this.splitMode || (mode !== "panes" && mode !== "slices")) return;
    this.splitMode = mode;
    this.fitAspect();
    this.onChange?.();
  }

  /** Move the lines between the slices (ViewerConfig.splitAt); none given: even. Returns where they are
   *  then. Drawn at once, with no change to the panel: a drag calls this all the time. */
  setSplitLines(lines: readonly number[]): number[] {
    this.splitAt = splitLines(this.split, lines);
    this.requestRender();
    this.onLightsChange?.(); // a host keeping the split hears where its lines are
    return this.splitAt;
  }

  private splitChanged(): void {
    this.splitAt = splitLines(this.split);
    this.physics.setPanes(this.split);
    this.fitAspect();
    this.applyEnvironment(); // the first pane's may be another
    this.onChange?.();
  }

  /** The panes an item is in, by number (1 to 4); they count while the view is split that far. An
   *  environment replaces the one each of them has. */
  setItemPanes(id: string, numbers: readonly number[], record = true): void {
    const layer = this.byId.get(id);
    if (!layer) return;
    const before = this.panesOf(id);
    const panes = paneSet(numbers);
    if (layer instanceof EnvironmentLayer) {
      if (panes !== (layer.visible ? before : 0)) this.useEnvironment(layer, panes, record);
      return;
    }
    if (panes === before) return;
    this.panes.set(id, panes);
    this.physics.refresh();
    if (record) {
      this.history.push({
        of: itemEdits(id),
        label: `Panes of ${layer.label}`,
        undo: () => this.setItemPanes(id, paneNumbers(before), false),
        redo: () => this.setItemPanes(id, paneNumbers(panes), false),
      });
    }
    this.requestRender();
    this.onChange?.();
  }

  /** The panes an item about to be added starts in. */
  startInPanes(id: string, numbers?: readonly number[]): void {
    const again = this.loading.has(id);
    if (numbers && (again || !this.byId.has(id))) this.panes.set(id, paneSet(numbers));
    else if (again) this.panes.delete(id);
  }

  /** By number; an environment that is not in use is in none. */
  private shownIn(l: SceneLayer): number[] {
    return l instanceof EnvironmentLayer && !l.visible ? [] : paneNumbers(this.panesOf(l.id));
  }

  private panesOf(id: string): PaneSet {
    return this.panes.get(id) ?? ALL_PANES;
  }

  /** How many panes are drawn; a video keeps those it began with. */
  private get paneCount(): number {
    return this.videoRender?.split ?? this.split;
  }

  /** Whether a pane (0-based) shows an item, if it is shown at all: without a split, every one. */
  private inPane(layer: SceneLayer, pane: number): boolean {
    return this.paneCount === 1 || (this.panesOf(layer.id) & (1 << pane)) !== 0;
  }

  /** Whether an item is shown (in a pane): it, and all it is attached to. */
  private shown(layer: SceneLayer, pane?: number): boolean {
    return [layer, ...this.wayOf(layer.id).slice(1).map((id) => this.byId.get(id))]
      .every((l) => l?.visible && (pane === undefined || this.inPane(l, pane)));
  }

  /** An item, or what it is attached to, was shown or hidden. */
  private syncShown(layer: SceneLayer): void {
    for (const l of [layer, ...this.under(layer.id)]) {
      const shown = this.shown(l);
      if (l.kind !== "light") l.object.visible = shown; // it is at no strength (SceneLighting.update)
      this.runOf(l)?.setEnabled(shown); // a hidden object leaves the World: nothing hits it
    }
  }

  // --- Attached items -------------------------------------------------------
  private parentOf = (id: string): string | null => {
    const layer = this.byId.get(id);
    return layer instanceof TextLayer ? layer.settings.item : this.parents.get(id) ?? null;
  };

  /** An item and all it is attached to, nearest first. */
  private wayOf(id: string): string[] {
    return [id, ...tree.above(id, this.parentOf)];
  }

  /** All that is attached to an item, and to that in turn. */
  private under(id: string): SceneLayer[] {
    return tree.below(id, this.layers.map((l) => l.id), this.parentOf).map((other) => this.byId.get(other)!);
  }

  /** These items, and all that is in the groups among them. */
  private withGroups(ids: readonly string[]): string[] {
    return ids.flatMap((id) => [id, ...(this.byId.get(id) instanceof GroupLayer ? this.under(id).map((l) => l.id) : [])]);
  }

  /** Put an item's object in the scene, in the frame of what it is attached to. */
  private hang(layer: SceneLayer): void {
    const { object, id } = layer, had = object.parent;
    if (this.parentOf(id) === null) this.root.add(object);
    else {
      const host = () => this.byId.get(this.parentOf(id) ?? "");
      const mount = new Mount(() => {
        const its = host();
        return its && this.carrierOf(its);
      }, () => {
        const its = host();
        return !its || layer instanceof TextLayer || its instanceof GroupLayer ? null : groupScale(its.object); // a text is at a point of it
      });
      if (had instanceof Mount) mount.matrix.copy(had.matrix); // should that not be there
      this.root.add(mount.add(object));
    }
    if (had instanceof Mount) had.removeFromParent();
  }

  /** The frame that what is attached to an item is placed in, a text aside. */
  frameFor(id: string): THREE.Matrix4 | undefined {
    const host = this.byId.get(id), its = host && this.ownPlace(host);
    return its && !(host instanceof GroupLayer) ? atScale(its, this.frameFor(this.parentOf(id) ?? "")?.getMaxScaleOnAxis() ?? 1) : its;
  }

  /** Where an item was put, in the scene's frame, wherever the timeline or the physics have what it is attached to. */
  private ownPlace(layer: SceneLayer): THREE.Matrix4 {
    layer.object.updateMatrix();
    const place = layer.object.matrix.clone(), host = this.byId.get(this.parentOf(layer.id) ?? "");
    if (!host) return frameOf(layer.object)?.clone().multiply(place) ?? place;
    return (layer instanceof TextLayer ? this.ownPlace(host) : this.frameFor(host.id)!).multiply(place);
  }

  /** The box of an item in the scene's frame; of a group, of all in it. */
  private boundsOf(layer: SceneLayer): Bounds | null {
    return layer instanceof GroupLayer ? boxOf(this.under(layer.id)) : itemBounds(layer);
  }

  /** Whether an item can be in the physics: attached to groups only, as another moves it otherwise. */
  private simulable(id: string): boolean {
    return tree.above(id, this.parentOf).every((up) => this.byId.get(up) instanceof GroupLayer);
  }

  /** What an item can be attached to: not to what is attached to it, nor to a text or an environment. */
  hostsFor(id: string): string[] {
    return this.layers.map((l) => l.id).filter((other) => this.canHost(other, id));
  }

  private canHost(parent: string, id: string): boolean {
    const [layer, host] = [this.byId.get(id), this.byId.get(parent)];
    return !!layer && !!host && layer.kind !== "environment" && host.kind !== "text" && host.kind !== "environment" && tree.canHang(id, parent, this.parentOf);
  }

  /** Attach an item to another (null: to none), to move, show and hide with it. `keepPlace`: it stays where it is
   *  seen, else its placement is one in the other's frame from now on. `keys`: so do those the timeline has for it.
   *  `at`: the other's frame (frameFor) when that was asked for, if not now. */
  setParent(id: string, parent: string | null, { keepPlace = true, record = true, keys = false, at }: { keepPlace?: boolean; record?: boolean; keys?: boolean; at?: THREE.Matrix4 } = {}): void {
    const layer = this.byId.get(id), had = this.parentOf(id);
    if (!layer || had === parent) return;
    // A text may be of an item that is still to come.
    if (parent !== null && !this.canHost(parent, id) && !(layer instanceof TextLayer && !this.byId.has(parent))) return;
    this.dropHeld((l) => l.id === id || this.wayOf(l.id).includes(id));
    const { object } = layer, state = () => ({
      parent: this.parentOf(id), place: readTransform(object), timeline: this.timeline.timeline,
      modes: [layer, ...this.under(id)].map((l) => [l.id, this.physicsModes(l)?.mode ?? "off"] as const),
    });
    const before = state(), from = frameOf(object)?.clone() ?? new THREE.Matrix4(), center = this.defaultCenter(id);
    const size = scaleInScene(object);
    this.link(layer, parent);
    if (keepPlace) {
      const to = (at ?? frameOf(object) ?? new THREE.Matrix4()).clone().invert().multiply(from);
      const position = new THREE.Vector3(), quaternion = new THREE.Quaternion(), scale = new THREE.Vector3();
      if (layer instanceof TextLayer) object.position.applyMatrix4(to);
      else {
        object.updateMatrix();
        to.clone().multiply(object.matrix).decompose(position, quaternion, scale);
        object.position.copy(position);
        object.quaternion.copy(quaternion);
        if (hasScale(layer)) object.scale.copy(scale); // the size it is drawn at stays
      }
      const { timeline } = before, moved = keys && timeline ? reframe(timeline, id, to, center) : timeline;
      if (moved !== timeline) this.putTimeline(moved, true);
    }
    this.placed(id, scaleInScene(object).distanceTo(size) > 1e-6 * size.length(), false);
    for (const l of [layer, ...this.under(id)]) if (!this.simulable(l.id) && this.runOf(l)) void this.setPhysicsMode(l.id, "off");
    const after = state();
    if (record) {
      const put = (to: typeof before) => {
        const its = this.byId.get(id);
        if (!its) return;
        this.link(its, to.parent);
        its.object.scale.fromArray(to.place.scale); // a locked one's too
        this.applyTransformSnapshot(id, to.place);
        for (const [other, mode] of to.modes) {
          const l = this.byId.get(other);
          if (l && (this.runOf(l) ? this.physicsModes(l)?.mode ?? "" : "off") !== mode) void this.setPhysicsMode(other, mode);
        }
        if (before.timeline !== after.timeline) this.putTimeline(to.timeline, true);
      };
      this.history.push({
        of: [itemEdits(id), ...[had, parent].flatMap((p) => (p === null ? [] : itemEdits(p))), ...(before.timeline !== after.timeline ? ["timeline"] : [])],
        label: parent === null ? `Detach ${layer.label}` : `Attach ${layer.label}`,
        undo: () => put(before), redo: () => put(after),
      });
    }
    this.onChange?.();
  }

  private link(layer: SceneLayer, parent: string | null): void {
    if (layer instanceof TextLayer) layer.settings = { ...layer.settings, item: parent };
    else if (parent === null) this.parents.delete(layer.id);
    else this.parents.set(layer.id, parent);
    this.hang(layer);
    this.syncShown(layer);
    this.attachGizmo();
    this.requestRender();
  }

  /** Add a group (groupLayer.ts), empty, at the origin; what it is called. */
  addEmptyGroup({ id, label, select = false }: { id?: string; label?: string; select?: boolean } = {}): string {
    this.groupCount = id ? this.groupCount + 1 : this.freeNumber("group", this.groupCount);
    id ??= `group-${this.groupCount}`;
    if (this.byId.has(id)) return id;
    this.attach(new GroupLayer(id, label ?? `Group ${this.groupCount}`));
    this.loaded(id);
    if (select && this.allowed.select) this.selectItem(id);
    return id;
  }

  /** Put items in a new group, for others to join: in their middle, attached to what they all are attached to. */
  groupItems(ids: readonly string[]): void {
    const layers = this.topmost(ids);
    if (layers.length === 0) return;
    const middle = this.middleOf(layers), [up, ...others] = new Set(layers.map((l) => this.parentOf(l.id)));
    this.together(`Group ${this.named(layers.map((l) => l.id))}`, () => {
      let group = "";
      this.adding(() => (group = this.addEmptyGroup()));
      const { object } = this.byId.get(group)!;
      this.setParent(group, others.length > 0 ? null : up, { keepPlace: false, record: false });
      putInScene(object, middle);
      for (const { id } of layers) this.setParent(id, group, { keys: true });
      if (this.allowed.select) this.selectItem(group);
    });
  }

  /** Show or hide items, as one step. */
  showItems(ids: readonly string[], visible: boolean): void {
    const layers = ids.map((id) => this.byId.get(id)).filter((l): l is SceneLayer => !!l);
    this.together(`${visible ? "Show" : "Hide"} ${this.named(layers.map((l) => l.id))}`, () => layers.forEach((l) => this.setItemVisible(l.id, visible)));
    this.onChange?.();
  }

  /** Take an item away with all that is attached to it. */
  removeTree(id: string): void {
    this.asOne(() => [id, ...this.under(id).map((l) => l.id)].reverse().forEach((other) => this.removeItem(other)));
  }

  /** What is attached to an item that is being removed stays where it is, with what that was attached to. `undoable`: a
   *  person's removal, which may bring it back. */
  private release(id: string, undoable = false): void {
    const up = this.parentOf(id);
    for (const l of this.layers.filter((other) => this.parentOf(other.id) === id && !(other instanceof TextLayer))) { // those go with it
      const { timeline } = this.timeline;
      this.setParent(l.id, up, { record: false, keys: true });
      if (undoable) continue;
      this.history.drop(itemEdits(l.id)); // they are in the frame of what is gone
      if (timeline !== this.timeline.timeline) this.history.drop("timeline");
    }
  }

  setItemVisible(id: string, visible: boolean, record = true): void {
    const layer = this.byId.get(id);
    if (!layer) return;
    if (layer instanceof EnvironmentLayer) {
      // Without a split there is one view to light, whichever panes the others are kept for.
      const panes = visible ? this.panesOf(id) : 0;
      const idle = visible && this.split === 1 && layer !== this.environmentInUse(); // in use in a pane not drawn
      const taken = this.split === 1 && (visible || layer === this.environmentInUse()) ? ALL_PANES : panes;
      if (visible !== layer.visible || idle) this.useEnvironment(layer, panes, record, taken);
      return;
    }
    const prev = layer.visible;
    layer.setVisible(visible);
    this.syncShown(layer);
    this.attachGizmo();
    if (record && prev !== visible) {
      this.history.push({
        of: itemEdits(id),
        label: `${visible ? "Show" : "Hide"} ${layer.label}`,
        undo: () => this.setItemVisible(id, prev, false),
        redo: () => this.setItemVisible(id, visible, false),
      });
    }
    if (layer instanceof LightLayer || layer instanceof SectionLayer || this.under(id).length > 0) {
      // Refresh "off" badges (of more lights or sections than can be) and persist visibility to hosts (VS Code).
      this.onChange?.();
    }
    this.requestRender();
  }

  /**
   * Move / rotate one scene item, Blender-style: its own placement inside the
   * scene, independent of every other item. Only the given fields change, so the
   * UI can drive one axis at a time. Rotation is Euler XYZ in degrees.
   *
   * Deliberately does not fire `onChange` — the caller is a live number field, and
   * a panel re-render would steal its focus mid-edit.
   */
  setItemTransform(id: string, patch: Partial<ItemTransform>, record = true): void {
    const layer = this.byId.get(id);
    if (!layer) {
      return;
    }
    this.atOwn(() => this.changeTransform(layer, patch, record), id);
  }

  private changeTransform(layer: SceneLayer, patch: Partial<ItemTransform>, record: boolean): void {
    const { id } = layer, before = record ? readTransform(layer.object) : null;
    if (patch.position) {
      layer.object.position.fromArray(patch.position);
    }
    if (patch.rotation) {
      const [x, y, z] = patch.rotation.map(THREE.MathUtils.degToRad);
      layer.object.rotation.set(x, y, z);
    }
    const rescaled = patch.scale !== undefined && !this.scaleLockedFor(layer);
    if (rescaled) {
      layer.object.scale.fromArray(patch.scale!.map((v) => Math.max(MIN_SCALE, v)));
      this.keepEven(layer);
    }
    this.placed(id, rescaled, false); // no onChange: the field being typed in keeps its focus
    if (layer instanceof LightLayer || (layer instanceof AssetLayer && layer.primitive)) {
      this.onLightsChange?.(); // persist typed coordinates to hosts without rebuilding Inspector
    }
    if (before) this.recordPlace(layer, before, `xform:${id}`);
  }

  /** A group has one scale. */
  private keepEven(layer: SceneLayer): void {
    const { scale } = layer.object;
    if (layer instanceof GroupLayer) scale.setScalar(evenScale(scale.toArray()));
  }

  /** Put an item's move, from `before` to where it is now, on the undo stack. */
  private recordPlace({ id, label, object }: SceneLayer, before: ItemTransform, key?: string): void {
    const after = readTransform(object);
    if (sameTransform(before, after)) return;
    this.history.push({
      of: itemEdits(id), key, label: `Transform ${label}`,
      undo: () => this.applyTransformSnapshot(id, before),
      redo: () => this.applyTransformSnapshot(id, after),
    });
  }

  private applyTransformSnapshot(id: string, xform: ItemTransform): void {
    this.dropHeld(); // undone in the middle of a drag
    const layer = this.byId.get(id);
    if (!layer) return;
    const scaleBefore = layer.object.scale.clone();
    layer.object.position.fromArray(xform.position);
    const [x, y, z] = xform.rotation.map(THREE.MathUtils.degToRad);
    layer.object.rotation.set(x, y, z);
    if (!this.scaleLockedFor(layer)) {
      layer.object.scale.fromArray(xform.scale); // a mirrored one's too
    }
    this.placed(id, !layer.object.scale.equals(scaleBefore), true);
    if (layer instanceof LightLayer || (layer instanceof AssetLayer && layer.primitive)) {
      this.onLightsChange?.();
    }
  }

  /**
   * Place a scene item — or `node`, a named object inside it (a glTF node) — by a
   * full 4x4 matrix, row-major: rotation, translation and scale (see SetTransformMsg).
   * Like setItemTransform it fires no `onChange`, so a host can stream it; a matrix
   * the target already has costs nothing, so a host may resend it every pass.
   */
  setItemMatrix(id: string, rowMajor: number[], node?: string): void {
    this.atOwn(() => this.changeMatrix(id, rowMajor, node), id);
  }

  private changeMatrix(id: string, rowMajor: number[], node?: string): void {
    const layer = this.byId.get(id);
    const target = node ? layer?.object.getObjectByName(node) : layer?.object;
    if (!layer || !target || layer.kind === "environment" || rowMajor.length !== 16) return;
    const key = rowMajor.join(), had = target.userData.hostMatrix as { key: string; place: Place } | undefined;
    if (had?.key === key && samePlace(had.place, target)) return; // there already, and not moved by hand since
    const scaleBefore = target.scale.clone();
    const m = new THREE.Matrix4();
    m.set(...(rowMajor as Parameters<THREE.Matrix4["set"]>));
    m.decompose(target.position, target.quaternion, target.scale);
    if (target === layer.object && this.scaleLockedFor(layer)) {
      target.scale.set(1, 1, 1); // a breakable object's scale stays 1 while its physics is on
    }
    if (target === layer.object) this.keepEven(layer);
    target.userData.hostMatrix = { key, place: placeOf(target) };
    target.updateMatrix(); // bounds below read `matrix`, not the render-time one
    if (target === layer.object) {
      this.placed(id, !target.scale.equals(scaleBefore), false); // its physics: reset, or a new shape
      return;
    }
    this.recomputeBounds();
    this.rebuildHelpers();
    this.refreshTextures();
    this.requestRender();
  }

  /** What an item is to orbit round: a camera round what it looks at, others round the middle of the scene. */
  orbitCenter(id: string): Vec3 {
    const item = this.byId.get(id), at = item instanceof ShotLayer && this.asDrawn(() => this.lookedAt(item));
    return at ? (keyValue(toItsFrame(item!.object, at)) as Vec3) : this.defaultCenter(id);
  }

  /** What an item orbits round if it is told nothing else, in the frame it is placed in: what it is attached to. */
  private defaultCenter(id: string): Vec3 {
    return this.parentOf(id) === null ? this.sceneCenter() : [0, 0, 0];
  }

  /** The middle of the scene, in its own frame: what an orbit goes round if it is told nothing else. */
  sceneCenter(): Vec3 {
    return keyValue(this.stage(this.activeCamera).center) as Vec3;
  }

  /** Put a scene item back at the origin, unrotated. */
  resetItemTransform(id: string): void {
    const layer = this.byId.get(id);
    if (!layer) return;
    const before = readTransform(layer.object);
    const after: ItemTransform = {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: this.scaleLockedFor(layer) ? before.scale : [1, 1, 1],
    };
    if (sameTransform(before, after)) return;
    this.applyTransformSnapshot(id, after);
    this.history.push({
      of: itemEdits(id),
      label: `Reset ${layer.label}`,
      undo: () => this.applyTransformSnapshot(id, before),
      redo: () => this.applyTransformSnapshot(id, after),
    });
  }

  /** Rename a scene item's display label; re-renders the Scene list via onChange. */
  renameItem(id: string, label: string, record = true): void {
    const layer = this.byId.get(id);
    if (!layer) {
      return;
    }
    const prev = layer.label;
    if (prev === label) return;
    layer.label = String(label);
    if (record) {
      this.history.push({
        of: itemEdits(id),
        label: `Rename ${prev}`,
        undo: () => this.renameItem(id, prev, false),
        redo: () => this.renameItem(id, label, false),
      });
    }
    this.onChange?.();
  }

  /** Do what changes many items: the panel and the grid, which each change has built again, are built once, at the end. */
  private asOne<T>(run: () => T): T {
    if (this.pending) return run();
    const pending = (this.pending = { panel: false, helpers: false });
    try {
      return run();
    } finally {
      this.pending = null;
      if (pending.helpers) this.rebuildHelpers();
      if (pending.panel) this.onChange?.();
    }
  }

  /** Whether what changes now does so by no person: a load that is done, a message of the host's. */
  private automatic = false;
  /** Whether a scene is being opened, and that changes it now: more is to come, so the panel need not have each step. */
  get opens(): boolean {
    return this.automatic && this.loading.size > 0;
  }

  byItself(run: () => void): void {
    const before = this.automatic;
    this.automatic = true;
    try {
      run();
    } finally {
      this.automatic = before;
    }
  }

  /** Whether the panel is not to be built now: `onChange` comes once all is changed (`asOne`). */
  panelWaits(): boolean {
    if (this.pending) this.pending.panel = true;
    return this.pending !== null;
  }

  /** What `edit` changes is one step to undo. */
  private together(label: string, edit: () => void): void {
    this.asOne(() => this.history.together(label, edit));
  }

  /** What a page or a host changes by `messages`, as one step that a person can undo: by those of `undo`. */
  step(label: string, messages: readonly HostToWebview[], undo: readonly HostToWebview[]): void {
    const about = (m: HostToWebview) => (m.type === "setTimeline" ? "timeline" : "id" in m && m.id ? itemEdits(String(m.id)) : "");
    const others = new Set<string>(), of = [...new Set([...messages, ...undo].map(about))].filter((o) => o !== "");
    const send = (all: readonly HostToWebview[]) => this.onMessages?.(all.filter((m) => !others.has(about(m))));
    const { order, timeline: { timeline } } = this;
    let first = true, changed = timeline;
    const again = (all: readonly HostToWebview[], was: readonly string[]) => { // the view stays, and what comes back is where it was
      const ids = all.flatMap((m) => (ADDS.test(m.type) && "id" in m && m.id ? [String(m.id)] : []));
      ids.forEach((id) => this.inPlace.add(id));
      this.order = tree.putBack(this.order, was, ids);
      send(all);
    };
    let after = order;
    this.asOne(() => this.history.take({
      label, of, atOnce: true,
      redo: () => {
        if (first) send(messages);
        else again(messages, after);
        first = false;
        [changed, after] = [this.timeline.timeline, this.order];
      },
      undo: () => {
        const same = this.timeline.timeline === changed;
        again(undo, order);
        if (same && changed !== timeline) this.putTimeline(timeline, true); // its keys too that went with an item
      },
      without: (what) => {
        others.add(what);
        of.splice(0, of.length, ...of.filter((o) => o !== what));
        return of.length > 0;
      },
    }));
    this.onChange?.();
  }

  /** Undo the most recent reversible scene edit (Ctrl+Z). */
  undo(): boolean {
    const label = this.asOne(() => this.history.undo());
    if (!label) return false;
    this.onChange?.();
    this.requestRender();
    return true;
  }

  /** Redo the most recently undone scene edit (Ctrl+Shift+Z / Ctrl+Y). */
  redo(): boolean {
    const label = this.asOne(() => this.history.redo());
    if (!label) return false;
    this.onChange?.();
    this.requestRender();
    return true;
  }

  /** A person takes items away. What is attached to one stays, but its texts; a group goes with all that is in it. */
  discardItems(ids: readonly string[]): void {
    const all = new Set(this.withGroups(ids));
    if (all.size > 0) this.discard([...all], this.named(ids));
  }

  /** A person takes a group away, not what is in it. */
  ungroup(id: string): void {
    this.discard([id], this.nameOf(id));
  }

  /** Add copies of items, with all that is attached to them, their look, physics and keys. They are beside the items, as in the
   *  same place two bodies would fly apart: on the right as the view is now, or for a page along x. A person's are selected. */
  duplicateItems(ids: readonly string[], { as, person = true }: { as?: string; person?: boolean } = {}): void {
    const layers = this.topmost(ids);
    if (layers.length === 0) return;
    const all = layers.flatMap((l) => [l, ...this.under(l.id)]), messages = this.messagesOf(this.inTree(all.map((l) => l.id))), { timeline } = this.timeline;
    const taken = this.takenIds(), names = freeIds(messages, as ? new Set([...taken, as]) : taken), labels = new Set(this.layers.map((l) => l.label));
    if (as && !taken.has(as)) names.set(layers[0].id, as);
    const by = this.beside(all, person);
    const copies = layers.map(({ id, label, object }) => {
      const frame = frameOf(object)?.clone() ?? new THREE.Matrix4(), to = frame.clone().invert().multiply(by).multiply(frame);
      // The first about it is what adds it.
      const first = messages.findIndex((m) => "id" in m && m.id === id), own = messages.findIndex((m) => m.type === "setTransform" && m.id === id);
      const place = object.matrix.clone().premultiply(to), position = new THREE.Vector3().setFromMatrixPosition(place).toArray();
      let added = messages[first];
      if (added.type === "addText" || added.type === "addLight") added = { ...added, position };
      if ("label" in added) {
        added = { ...added, label: nextName(label, labels) } as HostToWebview;
        labels.add((added as { label: string }).label);
      }
      messages[first] = added;
      const put = { type: "setTransform", id, matrix: rowMajor(place) } as const;
      if (own >= 0) messages[own] = put;
      else if (!("position" in added)) messages.splice(first + 1, 0, put);
      return { id: names.get(id)!, to, center: this.defaultCenter(id) };
    });
    const add = () => {
      this.onMessages?.(renameItems(messages, names));
      const tracks = (timeline?.tracks ?? []).flatMap((t) => {
        const items = t.items?.filter((i) => names.has(i)) ?? [];
        return items.length > 0 ? renameItems([{ ...t, items }], names) : [];
      });
      if (tracks.length === 0) return;
      const moved = copies.reduce<SceneTimeline>((its, { id, to, center }) => reframe(its, id, to, center), { ...timeline!, tracks });
      this.putTimeline({ ...timeline!, tracks: [...timeline!.tracks, ...moved.tracks] }, true);
    };
    if (!person) {
      const before = this.timeline.timeline;
      add();
      if (this.timeline.timeline !== before) this.history.drop("timeline"); // undoing to an earlier one would lose the copy's keys
      return;
    }
    this.adding(add, `Duplicate ${this.named(layers.map((l) => l.id))}`);
    const made = copies.map((c) => c.id);
    if (this.allowed.select) this.onMessages?.([{ type: "selectItem", id: made.at(-1)!, ids: made }]);
  }

  /** What moves `layers` by their own width, along the scene's x or (`seen`) that of its axes that goes most to the right in the view. */
  private beside(layers: SceneLayer[], seen: boolean): THREE.Matrix4 {
    const right = new THREE.Vector3(1, 0, 0);
    if (seen) right.setFromMatrixColumn(this.activeCamera.matrixWorld, 0).transformDirection(this.root.matrixWorld.clone().invert());
    const axis = Math.abs(right.x) >= Math.abs(right.z) ? 0 : 2;
    const box = boxOf(layers), width = box ? 1.1 * (box.max[axis] - box.min[axis]) : 0;
    const by = new THREE.Vector3().setComponent(axis, (width || 0.2 * this.sceneSphere().radius) * (Math.sign(right.getComponent(axis)) || 1));
    return new THREE.Matrix4().makeTranslation(by);
  }

  private discard(ids: string[], named: string): void {
    const texts = this.textLayers().filter((l) => ids.includes(l.settings.item ?? "")).map((l) => l.id);
    const step = this.itemsStep([...new Set([...ids, ...texts])], `Remove ${named}`);
    this.asOne(step.away);
    this.history.push({ ...step.entry, undo: step.back, redo: step.away });
    this.onChange?.();
  }

  /** What a person has `add` put in the scene is one step to undo. */
  adding(add: () => void, label?: string): void {
    const before = this.itemIds(), environments = this.keepEnvironments(), { timeline } = this.timeline;
    this.asOne(add);
    const ids = [...this.itemIds()].filter((id) => !before.has(id));
    if (ids.length === 0) return;
    const step = this.itemsStep(ids, label ?? `Add ${this.named(ids)}`);
    const joined = this.timeline.timeline; // a scene's, joining one without
    const swap = (from: SceneTimeline | null, to: SceneTimeline | null) => { // not one that a page has set since
      if (from !== to && this.timeline.timeline === from) this.putTimeline(to, true);
    };
    this.history.push({
      ...step.entry,
      redo: () => {
        step.back();
        swap(timeline, joined);
      },
      undo: () => {
        const lit = ids.some((id) => this.byId.get(id) instanceof EnvironmentLayer);
        step.away();
        if (lit) environments(); // those it replaced
        swap(joined, timeline);
      },
    });
    this.onChange?.();
  }

  /** How a step to undo calls items. */
  private named(ids: readonly string[]): string {
    return ids.length === 1 ? this.nameOf(ids[0]) : `${ids.length} items`;
  }

  private nameOf(id: string): string {
    const [first] = this.sent.get(id) ?? [];
    return this.byId.get(id)?.label ?? ((first && "label" in first && first.label) || "item");
  }

  /** What was sent about an item, for when it is taken away before it is there. */
  noteSent(msg: HostToWebview): void {
    if (!("id" in msg) || !msg.id || !this.loading.has(msg.id)) return;
    if (/^(add|load)/.test(msg.type)) this.sent.set(msg.id, [msg]);
    else this.sent.get(msg.id)?.push(msg);
  }

  /** `ids` as the Scene list has them: what others are attached to before them. */
  private inTree(ids: readonly string[]): string[] {
    return tree.asTree(this.order.map((id) => ({ id })), this.parentOf).map(({ item }) => item.id).filter((id) => ids.includes(id));
  }

  /** The messages that put items there again as they are now: those a saved scene has, their places exact. */
  private messagesOf(ids: readonly string[]): HostToWebview[] {
    const { sources } = this.manifest(true);
    return ids.flatMap((id) => {
      const layer = this.byId.get(id), sent = this.sent.get(id);
      if (sent || !layer) return [...(sent ?? []), ...(layer ? this.changedMeanwhile(layer) : [])];
      const frames = layer instanceof TemporalLayer ? layer.frames : [layer];
      /** A model that a host gave parsed is read from nowhere. */
      const given = <M extends AddItem>(m: M): M | AddReconstructionMsg => {
        const model = this.readFrom.has(m.id) ? undefined : frames.find((f) => f.id === m.id);
        return model instanceof ReconstructionLayer ? { type: "addReconstruction", id: model.id, label: model.label, data: model.data, source: model.source } : m;
      };
      const matrix = rowMajor(layer.object.matrix);
      return sources.filter((m) => "id" in m && m.id === id).map((m): HostToWebview => {
        if (m.type === "setTransform") return { ...m, matrix };
        if (m.type === "addText" || m.type === "addLight") return { ...m, position: [matrix[3], matrix[7], matrix[11]] };
        if (m.type === "addGroup") return { ...m, members: m.members.map(given) };
        return m.type === "loadColmap" ? given(m) : m;
      });
    });
  }

  /** What a person may have changed of an item that is listed, but still loading: `sent` does not have it. */
  private changedMeanwhile(layer: SceneLayer): HostToWebview[] {
    const { id, label, object, visible } = layer;
    object.updateMatrix();
    const placed = !object.matrix.equals(new THREE.Matrix4()); // else it is still to be stood up, or put on the ground
    return [
      { type: "setItemLabel", id, label },
      { type: "setItemVisible", id, visible },
      { type: "setItemPanes", id, panes: this.shownIn(layer) },
      { type: "setParent", id, parent: this.parentOf(id), keepPlace: false },
      ...(placed ? [{ type: "setTransform", id, matrix: rowMajor(object.matrix) } as const] : []),
    ];
  }

  /** Items to take `away` and to put `back`, each any number of times: what they are is kept as messages, with what of the
   *  others and the view went with them. */
  private itemsStep(some: string[], label: string): { entry: Pick<HistoryEntry, "label" | "of" | "atOnce" | "without" | "gone">; away: () => void; back: () => void } {
    let ids = some, back = () => {};
    const of = ids.map(itemEdits), files: string[] = [];
    const away = () => {
      this.dropHeld();
      ids = this.inTree(ids);
      const went = (id: string | null | undefined) => id != null && ids.includes(id);
      const gone = ids, quiet = ids.filter((id) => this.byId.has(id) && isQuiet(this.byId.get(id)!));
      const messages = this.messagesOf(ids), { order, picked, homeView } = this, { timeline } = this.timeline;
      const attached = this.layers.filter((l) => !went(l.id) && went(this.parentOf(l.id)))
        .map((l) => ({ id: l.id, parent: this.parentOf(l.id)!, place: placeOf(l.object) }));
      const aimed = this.shotLayers().flatMap(({ id, settings, object }) => {
        const { lookAt } = settings, turn = object.quaternion.clone();
        return !went(id) && lookAt && !isPoint(lookAt) && went(lookAt.item) ? [{ id, at: lookAt.item, settings, turn }] : [];
      });
      const camera = this.look?.framed ? this.look.camera : null, through = went(typeof camera === "string" ? camera : camera?.item);
      const star = went(this.star?.id) && !this.starAt(undefined, ids) ? { id: this.star!.id, own: this.roams ?? this.look?.before ?? this.ownView(), free: !!this.roams } : null;
      const environments = ids.some((id) => this.byId.get(id) instanceof EnvironmentLayer) ? this.keepEnvironments() : undefined;
      files.splice(0, files.length, ...ids.flatMap((id) => this.filesOf(id)));
      this.heldFiles.add(files);
      if (picked.some(went)) this.select(picked.filter((id) => !went(id))); // told once
      if (star) this.freeView(true); // the view stays where it is
      for (const id of [...ids].reverse()) this.removeItem(id, { undoable: true });
      if (this.contentCount() === 0 && this.loading.size === 0) this.homeView = null; // it was for what is gone now
      const rekeyed = this.timeline.timeline;
      back = () => {
        this.order = tree.putBack(this.order, order, ids);
        for (const id of ids) this.inPlace.add(id); // the view stays
        // Not of one whose id is another's now (`without`).
        for (const id of quiet) this.quietly.add(id);
        this.onMessages?.(messages.filter((m) => !("id" in m) || !m.id || ids.includes(m.id)));
        this.quietly.clear();
        environments?.();
        if (rekeyed !== timeline && this.timeline.timeline === rekeyed) this.putTimeline(timeline, true);
        this.homeView ??= homeView;
        const once = (id: string, run: () => void) => this.whenLoaded(id, false, run) || run();
        for (const { id, parent, place } of attached) if (ids.includes(parent)) once(parent, () => {
          const layer = this.byId.get(id);
          if (!layer) return;
          putPlace(layer.object, place);
          this.link(layer, parent);
          this.placed(id, true, false);
        });
        for (const { id, at, settings, turn } of aimed) if (ids.includes(at)) once(at, () => this.aimAgain(id, settings, turn));
        if (star) once(star.id, () => { // the timeline's camera has the view again, if it had
          this.roams = star.own;
          if (!star.free) this.backToCamera();
        });
        const again = picked.filter((id) => !gone.includes(id) || ids.includes(id));
        if (again.some(went)) this.onMessages?.([{ type: "selectItem", id: again.at(-1)!, ids: again }]);
        if (through) this.onMessages?.([{ type: "lookThrough", camera }]);
      };
    };
    return {
      away, back: () => back(),
      entry: {
        label, of, atOnce: true,
        without: (what) => {
          of.splice(0, of.length, ...of.filter((o) => o !== what));
          ids = ids.filter((id) => itemEdits(id) !== what);
          return ids.length > 0;
        },
        gone: () => {
          if (this.heldFiles.delete(files)) this.releaseFiles(files);
        },
      },
    };
  }

  /** Take everything away, and what a person could undo with it. */
  clear(): void {
    for (const id of this.itemIds()) this.removeItem(id);
    this.setTimeline(null);
    this.homeView = null;
    this.history.clear();
    this.colorTurns.clear();
    this.playPhysics(false);
  }

  /** The items there are, those still loading too. */
  itemIds(): Set<string> {
    return new Set([...this.byId.keys(), ...this.loading.keys()]);
  }

  /** `again`: it was loading, and its load starts over, of which the host does not hear. `back`: another of
   *  its id takes its place, and its edits can still be undone. `undoable`: a person's removal, which they may undo
   *  (`itemsStep`), and then what they did before it. */
  removeItem(id: string, { again = false, back = false, undoable = false }: { again?: boolean; back?: boolean; undoable?: boolean } = {}): void {
    if (undoable) this.order = this.order.filter((other) => other !== id);
    else if (!back) this.leaves(id); // a later item of that id is another
    this.onProgress?.(id, "", null);
    const layer = this.byId.get(id), load = this.loading.get(id);
    load?.abort();
    if (!again) this.forgetFiles(id);
    if (!back) this.release(id, undoable);
    if (!layer) {
      this.settleLoad(id, false, again);
      this.panes.delete(id);
      if (!back) this.parents.delete(id);
      if (load && !again) this.onEvent?.({ type: "removed", id }); // still on its way
      return;
    }
    const star = !back && this.star === layer && !this.starAt(undefined, [id]);
    if (star) this.freeView(true); // the view stays where it is
    // What is looked through stays so while it is read again.
    if (!back && this.look && (this.look.camera === id || (this.look.camera as PhotoRef).item === id)) this.stopLooking();
    if (!back) for (const l of this.shotLayers()) if ((l.settings.lookAt as { item?: string } | null)?.item === id) this.setCamera(l.id, { lookAt: null }, false);
    this.interaction.handleRemoved(id);
    if (layer instanceof TemporalLayer) {
      // Hover/selection belong to a FRAME's id, never the container's.
      layer.frames.forEach((f) => this.interaction.handleRemoved(f.id));
    }
    this.playingLayers.delete(layer as Timeline);
    this.valueFiles.delete(id);
    for (const key of [`animation:${id}`, `textures:${id}`, `values:${id}`]) {
      this.loads.get(key)?.stop?.abort();
      this.loads.delete(key);
    }
    const unpicked = this.picked.includes(id);
    if (unpicked) {
      this.dropHeld();
      this.picked = this.picked.filter((other) => other !== id);
      this.focusing = undefined;
      this.showCursor();
      this.gizmo.detach();
      this.onEvent?.({ type: "selected", id: this.selectedId, ids: [...this.picked] });
    }
    const run = this.runOf(layer);
    if (run) {
      this.physics.remove(run);
    }
    this.rigid.delete(id);
    this.physicsOff.delete(id);
    this.physicsDropped();
    clearTimeout(this.reshapes.get(id));
    this.reshapes.delete(id);
    const mount = layer.object.parent;
    layer.object.removeFromParent();
    if (mount instanceof Mount) mount.removeFromParent();
    layer.dispose();
    this.layers = this.layers.filter((l) => l !== layer);
    this.byId.delete(id);
    if (!back) this.parents.delete(id);
    if (unpicked) this.attachGizmo(); // on what is still selected
    if (star) this.roams = null; // of the next one of that id
    if (layer instanceof EnvironmentLayer) this.applyEnvironment();
    this.looks.delete(id);
    this.panes.delete(id);
    this.measuredFrustums.delete(id);
    this.syncSplats(); // that may have been the scene's last splat
    this.recomputeBounds();
    this.settleLoad(id, false, again); // what waits to be placed goes by the scene without it
    this.rebuildHelpers();
    this.onChange?.();
    if (!isQuiet(layer) && !again) this.onEvent?.({ type: "removed", id });
    if (back) return;
    for (const l of this.textLayers()) if (l.settings.item === id) this.removeItem(l.id, { undoable });
  }

  setGlobal(toggle: GlobalToggle, on: boolean): void {
    switch (toggle) {
      case "grid":
        this.showGrid = on;
        if (this.grid) this.grid.visible = on;
        break;
      case "axes":
        this.showAxes = on;
        if (this.axes) this.axes.visible = on;
        break;
      case "images":
        this.opts.images = on;
        this.applyAppearances();
        this.refreshTextures();
        break;
      case "box":
        // Boxes wrap both reconstructions and assets.
        this.opts.box = on;
        this.layers.forEach((l) => l.setBoxVisible(on));
        break;
      case "wireframe":
        this.wireframe = on;
        this.layers.forEach((l) => l.setWireframe(on));
        break;
      case "shaded":
        this.shaded = on;
        this.lighting.setShaded(on);
        this.layers.forEach((l) => l.setShaded(on));
        break;
      case "studio":
        this.lighting.setStudio(on);
        break;
      case "lightMarkers":
        this.lightMarkers = on;
        break;
      case "skybox":
        this.showSkybox = on;
        this.applyBackground();
        break;
      default:
        this.opts[toggle] = on; // points | frustums
        this.applyAppearances();
    }
    this.requestRender();
  }

  toggleGlobal(toggle: GlobalToggle): void {
    this.setGlobal(toggle, !this.getState()[toggle]);
  }

  /** Switch how 3DGS assets are drawn; each splat layer rebuilds from its decoded cloud. */
  setSplatMode(mode: SplatRenderMode): void {
    const changed = mode !== this.splatMode;
    this.splatMode = mode;
    this.applyAppearances();
    this.syncSplats();
    this.requestRender();
    if (changed) {
      // Ellipsoids count as meshes (Display's Wireframe), and Points have a size (the Inspector).
      this.onChange?.();
    }
  }

  /** Step through the 3DGS render modes (the E key), in decreasing fidelity. */
  cycleSplatMode(): void {
    const at = SPLAT_RENDER_MODES.indexOf(this.splatMode);
    this.setSplatMode(SPLAT_RENDER_MODES[(at + 1) % SPLAT_RENDER_MODES.length]);
  }

  /**
   * Change how one item is drawn: the fields given merge into its own appearance, which a sequence's
   * frames share. Does not fire onChange, so dragging a slider never rebuilds the Inspector mid-drag.
   */
  setAppearance(id: string, params: AppearanceParams, record = true): void {
    const layer = this.byId.get(id);
    if (!layer) return;
    const before = this.lookOf(id);
    const given = readAppearance(params);
    const fields = (Object.keys(given) as (keyof Appearance)[]).filter((k) => JSON.stringify(given[k]) !== JSON.stringify(before[k]));
    if (fields.length === 0) return;
    const after = { ...before, ...given };
    this.looks.set(id, after);
    this.applyAppearance(drawnOf(layer), id);
    if (fields.includes("frustumScale")) this.refreshTextures(); // the frustums were rebuilt
    this.requestRender();
    if (record) {
      this.history.push({
        of: itemEdits(id),
        key: `look:${id}:${fields.join()}`,
        label: `Appearance ${layer.label}`,
        undo: () => this.setAppearance(id, writeAppearance(before, fields), false),
        redo: () => this.setAppearance(id, writeAppearance(after, fields), false),
      });
    }
  }

  private lookOf(id: string): Appearance {
    return this.looks.get(id) ?? DEFAULT_APPEARANCE;
  }

  /** What an asset of the item `id` draws with. */
  private assetOptions(id: string): AssetOptions {
    return { ...this.lookOf(id), splatMode: this.splatMode };
  }

  /** What a reconstruction of the item `id` draws with. */
  private displayOptions(id: string): DisplayOptions {
    const look = this.lookOf(id);
    return { ...look, ...this.opts, frustumScale: look.frustumScale ?? this.measuredFrustums.get(id) ?? 0 };
  }

  /** Bring every item's content up to date: a scene-wide switch changed. */
  private applyAppearances(): void {
    this.layers.forEach((l) => this.applyAppearance(drawnOf(l), l.id));
  }

  /** Bring a layer of the item `item` (itself, or a frame) up to that item's appearance and the
   *  display switches; only what changed is rebuilt. */
  private applyAppearance(layer: SceneLayer | undefined, item: string): void {
    if (layer instanceof ReconstructionLayer) {
      const options = this.displayOptions(item);
      layer.rebuildCameras(options);
      layer.applyOptions(options);
    } else {
      layer?.applyAssetOptions(this.assetOptions(item));
    }
  }

  /** The appearance fields that apply to what an item holds. */
  private appearanceFields(item: SceneLayer): (keyof Appearance)[] {
    const layer = drawnOf(item);
    if (layer instanceof ReconstructionLayer) {
      return [...(layer.pointCount > 0 ? ["pointSize" as const, ...DATA_FIELDS] : []), ...(layer.cameraCount > 0 ? FRUSTUM_FIELDS : [])];
    }
    if (!(layer instanceof AssetLayer) || layer.lightString) return [];
    if (layer.trackSteps > 1) return [...TRACK_FIELDS, ...DATA_FIELDS];
    return layer.isPointCloud || layer.isSplat ? ["pointSize", ...DATA_FIELDS] : [...DATA_FIELDS];
  }

  /** The Inspector's Appearance section: as `appearanceFields`, but splats have points to size only
   *  while they are drawn as points. */
  private shownAppearance(item: SceneLayer): ShownAppearance | undefined {
    const layer = drawnOf(item);
    const asset = layer instanceof AssetLayer ? layer : undefined;
    const fields = this.appearanceFields(item).filter((k) => k !== "pointSize" || !asset?.isSplat || this.splatMode === "points");
    if (fields.length === 0) return undefined;
    const trackSteps = asset?.trackSteps ?? 0;
    const drawn = { ...this.displayOptions(item.id), trackTrail: Math.min(this.lookOf(item.id).trackTrail, trackSteps) };
    const bounds = item.bounds();
    return {
      ...Object.fromEntries(fields.map((k) => [k, drawn[k]])),
      values: [...valuesIn(item)].map(([name, values]) => ({ name, classes: areClasses(name, values) })),
      takesValues: this.valued(item.id).some((l) => l.valueCounts.length > 0),
      valuesFile: this.valueFiles.get(item.id)?.name,
      trackSteps,
      frustumScaleMax: bounds ? FRUSTUM_REACH * diagonalOf(bounds) : 1,
    };
  }

  /**
   * Match the splat renderer to what the scene needs — it goes up when splatting is
   * in use and comes down once no splat asset is left, since it holds GPU buffers
   * sized to what it has drawn. It belongs to the scene rather than to `root`: it
   * draws each splat object through that object's own matrixWorld. `onDirty` is what
   * makes it fit our on-demand loop — it fires when a sort lands after its frame,
   * exactly when the last frame went stale.
   */
  private syncSplats(): void {
    // A chunked object always draws as splats; a 3DGS cloud only in "splatting" mode.
    const chunked = this.assetLayers().some((l) => l.isChunked);
    const hasSplat = chunked || this.assetLayers().some((l) => l.isSplat);
    if (this.splats && !hasSplat) {
      this.splats.dispose();
      this.splats = undefined;
    } else if (!this.splats && hasSplat && (chunked || this.splatMode === "splatting") && this.renderer) {
      this.splats = new SplatDrawer(this.renderer, this.requestRender, this.lighting);
      this.splats.setSceneScale(Math.max(diagonalOf(this.bounds) / 2, 1e-9));
      this.scene.add(this.splats.mesh);
    }
  }

  /** Set the perspective field of view, in degrees. */
  setFov(deg: number, person = true): void {
    if (!this.takeLens(person, true)) return;
    this.camera.fov = deg;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  /** Roll (tilt) the camera about its view axis, in degrees. Applied each frame in
   *  `animate` on top of OrbitControls' orientation, so orbit/pan/zoom are unaffected. */
  setRoll(deg: number, person = true): void {
    if (!this.takeLens(person, true)) return;
    this.rollDeg = deg;
    delete this.away?.roll; // the timeline's camera takes it too
    this.requestRender();
  }

  /** Whether renders size points by each cloud's spacing (see adaptPoints). */
  setAdaptivePointSize(on: boolean): void {
    this.adaptivePointSize = on;
  }

  /** Reset the camera controls (projection, field of view, and roll) to their defaults. */
  resetCamera(): void {
    this.setProjection("perspective");
    this.setRoll(0);
    this.setFov(DEFAULT_FOV);
  }

  setOrientation(orientation: Orientation): void {
    if (orientation === this.orientation) return; // turning it re-fits the view
    this.orientation = orientation;
    this.applyOrientation();
  }

  toggleOrientation(): void {
    this.setOrientation(this.orientation === "upright" ? "raw" : "upright");
  }

  /** Switch the UI + viewport color scheme (light/dark/dim). */
  setTheme(theme: ThemeName): void {
    this.themeName = theme;
    document.body.dataset.viewerTheme = theme;
    // The CSS palette retones via the [data-viewer-theme] vars; re-read the now
    // themed editor background for the 3D viewport (it was read once at init).
    this.applyBackground();
    this.requestRender();
  }

  private applyBackground(): void {
    if (this.bakedEnv && this.showsSky(this.environmentInUse())) {
      this.scene.background = this.bakedEnv.background;
      this.scene.backgroundBlurriness = this.bakedEnv.isPmremBackground ? SKY_BLUR : 0;
    } else {
      this.scene.background = this.backgroundColor();
      this.scene.backgroundBlurriness = 0;
    }
  }

  /** Whether the backdrop shows an environment where this one is in use. With none in use it is the plain
   *  background (the room that then lights it is no item); the room, if the scene has no environment at all. */
  private showsSky(layer: EnvironmentLayer | undefined): boolean {
    return this.showSkybox && (layer !== undefined || this.environmentLayers().length === 0);
  }

  private backgroundColor(): THREE.Color {
    return this.background ?? themeColor("--vscode-editor-background", 0x1e1e1e);
  }

  private environmentLayers(): EnvironmentLayer[] {
    return this.layers.filter((l): l is EnvironmentLayer => l instanceof EnvironmentLayer);
  }

  /** The environment in use in a pane, the first one's unless told otherwise. */
  private environmentInUse(pane = 0): EnvironmentLayer | undefined {
    const used = this.environmentLayers().filter((l) => l.visible);
    return used.find((l) => this.panesOf(l.id) & (1 << pane)) ?? (this.paneCount === 1 ? used[0] : undefined);
  }

  /** An environment's maps: the built-in Room's for none, or until its file is there. */
  private bakedOf(layer: EnvironmentLayer | undefined): BakedEnvironment {
    if (layer && !layer.baked && isEnvironmentPreset(layer.settings.source)) {
      layer.baked = bakeEnvironment(this.renderer!, layer.settings.source);
    }
    return layer?.baked ?? (this.room ??= bakeEnvironment(this.renderer!, "room"));
  }

  /** Light the scene with the environment in use. */
  private applyEnvironment(): void {
    if (!this.renderer) return; // initRenderer does it
    const layer = this.environmentInUse();
    this.bakedEnv = this.bakedOf(layer);
    this.scene.environment = this.bakedEnv.envMap;
    // Read through one node, whose map is changed: with another node, three builds every lit shader again.
    const scene = this.scene as { environmentNode?: Node & { value: THREE.Texture } };
    if (scene.environmentNode) scene.environmentNode.value = this.bakedEnv.envMap;
    else scene.environmentNode = pmremTexture(this.bakedEnv.envMap) as unknown as Node & { value: THREE.Texture };
    // A mesh that did not move takes the other map only if something that three compares changed: a whole turn does.
    this.wholeTurn = this.wholeTurn ? 0 : 2 * Math.PI;
    this.turnEnvironment(this.bakedEnv, layer);
    this.applyBackground();
    this.requestRender();
  }

  private turnEnvironment({ envMap }: BakedEnvironment, layer: EnvironmentLayer | undefined): void {
    const turn = THREE.MathUtils.degToRad(layer?.settings.rotation ?? 0);
    this.scene.environmentRotation.set(0, turn + this.wholeTurn, 0);
    this.scene.backgroundRotation.set(0, turn, 0);
    this.lighting.setEnvironment(envMap);
    this.lighting.setEnvironmentRotation(turn);
  }

  /** Add an environment map as a scene item (environmentLayer.ts) and put it in use. `quiet`: the
   *  host hears nothing of it (configureEnvironment). */
  addEnvironment({ id, label, select = false, quiet = false, ...params }: EnvironmentParams & {
    id?: string; label?: string; select?: boolean; quiet?: boolean;
  } = {}): void {
    id ??= `environment-${this.freeNumber("environment", 0)}`;
    if (this.byId.has(id)) return;
    const layer = new EnvironmentLayer(id, label, mergeEnvironment(DEFAULT_ENVIRONMENT, params));
    layer.quiet = quiet || this.quietly.has(id);
    layer.replaced = this.keepEnvironments();
    const panes = this.panesOf(id);
    if (!panes) {
      layer.setVisible(false);
      this.panes.delete(id);
    }
    this.takePanes(layer, panes);
    this.expectItem(id);
    this.attach(layer);
    void this.loadEnvironment(layer);
    if (select && this.allowed.select) this.selectItem(id);
  }

  /** Change an environment item: the fields given merge in. No onChange for a turn alone, so that
   *  its slider is not rebuilt mid-drag. */
  setEnvironment(id: string, params: EnvironmentParams, record = true): void {
    const layer = this.byId.get(id);
    if (!(layer instanceof EnvironmentLayer)) return;
    const before = layer.settings;
    const after = mergeEnvironment(before, params);
    const newSource = after.source !== before.source;
    if (!newSource && after.rotation === before.rotation) return;
    layer.set(after);
    const keep = (was: EnvironmentSettings) => {
      if (!record) return;
      this.history.push({
        of: itemEdits(id),
        key: newSource ? undefined : `environment:${id}`,
        label: `Edit ${layer.label}`,
        undo: () => this.setEnvironment(id, was, false),
        redo: () => this.setEnvironment(id, after, false),
      });
    };
    if (newSource) {
      // To undo once it is there: a file that cannot be loaded changes nothing.
      const was = { ...(layer.loaded ?? before), rotation: before.rotation };
      void this.loadEnvironment(layer, () => keep(was));
      this.onChange?.();
    } else {
      keep(before);
      this.applyEnvironment();
      this.onLightsChange?.();
    }
  }

  /** A dropped .hdr / .exr: it replaces the selected environment, else the one in use, else it is
   *  added. */
  placeEnvironment(file: Blob, name: string): void {
    const selected = this.environmentLayers().find((l) => l.id === this.selectedId);
    const target = selected ?? this.environmentInUse();
    const params = { source: URL.createObjectURL(file), name };
    if (target) {
      this.setEnvironment(target.id, params);
      this.setItemVisible(target.id, true);
    } else this.adding(() => this.addEnvironment(params));
  }

  /** Put an environment in use in `panes`; in each of `taken` it replaces the one there. One replaced
   *  everywhere, or given no pane, is out of use, and keeps its panes for when it is back. */
  private useEnvironment(layer: EnvironmentLayer, panes: PaneSet, record: boolean, taken = panes): void {
    const undo = this.keepEnvironments();
    const label = `${!panes ? "Hide" : layer.visible ? "Panes of" : "Show"} ${layer.label}`;
    if (panes) this.panes.set(layer.id, panes);
    layer.setVisible(panes !== 0);
    this.takePanes(layer, taken);
    this.applyEnvironment();
    if (record) this.history.push({ of: itemEdits(layer.id), label, undo, redo: this.keepEnvironments() });
    this.onChange?.();
  }

  /** The environments in use in the panes `layer` takes give those up. */
  private takePanes(layer: EnvironmentLayer, taken: PaneSet): void {
    for (const other of this.environmentLayers()) {
      if (other === layer || !other.visible) continue;
      const left = this.panesOf(other.id) & ~taken;
      if (left) this.panes.set(other.id, left);
      else other.setVisible(false);
    }
  }

  /** Where each environment is in use now, to go back to. */
  private keepEnvironments(): () => void {
    const kept = new Map(this.environmentLayers().map((l) => [l.id, { visible: l.visible, panes: this.panesOf(l.id) }]));
    return () => {
      for (const l of this.environmentLayers()) {
        const was = kept.get(l.id);
        l.setVisible(was?.visible ?? false);
        if (was) this.panes.set(l.id, was.panes);
      }
      this.applyEnvironment();
      this.onChange?.();
    };
  }

  /** Load what an environment's source names. What it had stays until then, and for good if this
   *  one cannot be loaded; with nothing loaded yet, it fails as an item, and those it replaced are
   *  back. `done`: once it is there. */
  private async loadEnvironment(layer: EnvironmentLayer, done?: () => void): Promise<void> {
    const { id, settings } = layer;
    layer.load.abort(); // of what it was loading before
    const { signal } = (layer.load = new AbortController());
    const current = () => !signal.aborted;
    const take = (baked: BakedEnvironment | null) => {
      const old = layer.baked;
      layer.baked = baked;
      layer.loaded = settings;
      this.applyEnvironment();
      old?.dispose(); // once nothing is lit by it
      layer.replaced = undefined;
      done?.();
      if (this.loading.has(id)) this.loaded(id);
      this.onLightsChange?.();
    };
    if (isEnvironmentPreset(settings.source)) {
      this.onProgress?.(id, "", null); // of a file it was loading
      take(null); // baked when used
      return;
    }
    const progress = (u: ProgressUpdate) => current() && this.onProgress?.(id, layer.label, u);
    progress({ phase: "Downloading", fraction: null });
    try {
      const bytes = await fetchBytesWithProgress(settings.source, progress, signal);
      await this.rendererUp;
      if (!current()) return;
      progress({ phase: "Filtering IBL", fraction: null });
      take(bakeEnvironment(this.renderer!, { bytes, name: settings.name ?? settings.source }));
    } catch (err) {
      if (!current()) return;
      this.onProgress?.(id, "", null); // before the message, which it would hide
      const message = `Environment "${environmentName(settings)}": ${err instanceof Error ? err.message : String(err)}`;
      if (layer.loaded) {
        layer.set({ ...layer.loaded, rotation: layer.settings.rotation });
        this.onChange?.();
      } else {
        if (!layer.quiet) this.onEvent?.({ type: "itemFailed", id, message });
        const { visible, replaced } = layer;
        this.removeItem(id);
        if (visible) replaced?.();
      }
      this.onError?.(message);
    } finally {
      if (current()) this.onProgress?.(id, "", null);
    }
  }

  /** The split view in replayable form, for the same hosts: none without a split. */
  savedSplit(): (ConfigureMsg | SetItemPanesMsg)[] | undefined {
    if (this.split === 1) return undefined;
    return [
      { type: "configure", split: this.split, splitMode: this.splitMode, ...(this.splitMode === "slices" ? { splitAt: [...this.splitAt] } : {}) },
      ...[...this.panes].filter(([, set]) => set !== ALL_PANES).map(([id, set]): SetItemPanesMsg => ({ type: "setItemPanes", id, panes: paneNumbers(set) })),
    ];
  }

  /** The environment in use in replayable form (beside savedLights): a preset's only, as a file's
   *  bytes are gone with the panel. */
  savedEnvironment(): AddEnvironmentMsg | undefined {
    const layer = this.environmentInUse();
    if (!layer || !isEnvironmentPreset(layer.settings.source)) return undefined;
    return { type: "addEnvironment", id: layer.id, label: layer.label, ...layer.settings };
  }

  /**
   * Apply an embedding configuration (messages.ts ViewerConfig): the fields given merge into the
   * current ones, a preset first if it names one. The look goes to the setters a person's clicks
   * use; the chrome and what a person may do are kept (ViewerState.ui / .interaction) and acted on
   * where they apply.
   */
  configure(config: ViewerConfig): void {
    const c = expand(config);
    if (c.background !== undefined) this.background = c.background === null ? null : new THREE.Color(c.background);
    if (c.theme || c.background !== undefined) this.setTheme(c.theme ?? this.themeName); // it paints the background
    for (const [name, on] of Object.entries(c.show!)) {
      if (on !== undefined) this.setGlobal(name as ShowName, on);
    }
    if (c.ambient !== undefined) this.setAmbient(c.ambient);
    if (c.toneMapping !== undefined) this.setToneMapping(c.toneMapping);
    whenNumber("exposure", c.exposure, (v) => this.setExposure(v));
    if (c.environment !== undefined || c.envRotation !== undefined) this.configureEnvironment(c.environment, c.envRotation);
    whenNumber("split", c.split, (n) => this.setSplit(Math.round(n), false));
    if (c.splitMode !== undefined) this.setSplitMode(c.splitMode);
    if (Array.isArray(c.splitAt)) this.setSplitLines(c.splitAt);
    if (c.upright !== undefined) this.setOrientation(c.upright ? "upright" : "raw");
    if (c.splatMode) this.setSplatMode(c.splatMode);
    if (c.playbackFps !== undefined) this.setPlaybackFps(c.playbackFps);
    if (c.playbackMode !== undefined) this.playbackMode = c.playbackMode;
    if (c.linkTimelines !== undefined) this.setLinkTimelines(c.linkTimelines);
    if (c.interpolate !== undefined) this.setInterpolate(c.interpolate);
    if (c.adaptivePointSize !== undefined) this.setAdaptivePointSize(c.adaptivePointSize);
    this.configureWorld(c);
    const { panels, open, ...rest } = c.ui!;
    this.ui = { ...this.ui, ...rest, ...(panels !== undefined && { panels: panels || [] }) };
    if (open !== undefined) this.onOpenPanel?.(open);
    this.allowed = { ...this.allowed, ...c.interaction };
    if (!this.allowed.select) this.selectItem(null);
    if (!this.allowed.physics && this.clickMode !== "select") this.setClickMode("select");
    if (!this.allowed.edit) this.dropHeld();
    this.attachGizmo(); // none without `edit`
    this.onChange?.();
  }

  /** The camera and physics settings of a configuration. */
  private configureWorld({ camera, physics }: ViewerConfig): void {
    if (camera?.projection) this.setProjection(camera.projection, false);
    whenNumber("camera.fov", camera?.fov, (v) => this.setFov(v, false));
    whenNumber("camera.roll", camera?.roll, (v) => this.setRoll(v, false));
    whenNumber("physics.gravity", physics?.gravity, (v) => this.setPhysicsGravity(v));
    whenNumber("physics.unit", physics?.unit, (v) => this.setPhysicsUnit(v));
    whenNumber("physics.speed", physics?.speed, (v) => this.setPhysicsSpeed(v));
    if (physics?.floor !== undefined) this.setPhysicsFloor(physics.floor);
    if (physics?.follow !== undefined) this.setPhysicsFollow(physics.follow);
  }

  /** The short form of an environment item (ViewerConfig.environment / envRotation): it changes the
   *  one in use, or adds one called "environment"; that one goes again at Room, unrotated, which is
   *  what the scene has with none. */
  private configureEnvironment(source?: string, rotation?: number): void {
    const layer = this.environmentInUse();
    const next = mergeEnvironment(layer?.settings ?? { source: "room", rotation: 0 }, { source, rotation });
    const room = next.source === "room" && next.rotation === 0;
    if (layer && room && layer.id === "environment") this.removeItem(layer.id);
    else if (layer) this.setEnvironment(layer.id, next, false);
    else if (!room && this.byId.has("environment")) {
      this.setItemVisible("environment", true, false);
      this.setEnvironment("environment", next, false);
    } else if (!room) this.addEnvironment({ id: "environment", quiet: true, ...next });
  }

  /**
   * Add a point, directional sun or spot light (a scene item, lightLayer.ts). `position` / `rotation`
   * (Euler XYZ degrees) are in the scene's frame; omitted, placed above the scene toward the
   * camera (and sun and spot lights auto-aim at the scene center).
   */
  addLight({ id, label, position, rotation, select = false, ...params }: LightParams & {
    id?: string; label?: string; position?: Vec3; rotation?: Vec3; select?: boolean;
  } = {}): void {
    this.lightCount = id ? this.lightCount + 1 : this.freeNumber("light", this.lightCount);
    id ??= `light-${this.lightCount}`;
    if (this.byId.has(id)) return;
    const { center, radius } = this.sceneSphere();
    const settings = mergeLight(DEFAULT_LIGHT, params);
    const defaultLabel = `${{ point: "Light", directional: "Sun", spot: "Spot" }[settings.kind]} ${this.lightCount}`;
    const layer = new LightLayer(id, label ?? defaultLabel, settings, radius * 0.03);
    const worldCenter = center.clone(); // sceneSphere() reuses scratchCenter
    if (position) {
      layer.object.position.fromArray(position);
    } else {
      const cam = this.activeCamera;
      cam.updateMatrixWorld();
      const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
      const back = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2);
      const world = worldCenter.clone().addScaledVector(right, 0.6 * radius).addScaledVector(up, 0.8 * radius)
        .addScaledVector(back, 1.2 * radius);
      layer.object.position.copy(world.applyMatrix4(this.root.matrixWorld.clone().invert()));
    }
    this.attach(layer);
    if (rotation) {
      const [rx, ry, rz] = rotation.map(THREE.MathUtils.degToRad);
      layer.object.rotation.set(rx, ry, rz);
      layer.object.updateMatrix();
    } else if (aimed(settings.kind)) {
      this.root.updateMatrixWorld(true);
      layer.object.lookAt(worldCenter);
      layer.object.updateMatrix();
    }
    this.loaded(id);
    if (select && this.allowed.select) {
      this.selectItem(id);
      if (aimed(settings.kind)) this.setGizmoMode("rotate");
    }
    this.requestRender();
  }

  /** Add a section (sectionLayer.ts), about the middle of what is in the scene. */
  addSection({ id, label, select = false, ...params }: Omit<AddSectionMsg, "type" | "id" | "panes"> & { id?: string; select?: boolean } = {}): void {
    this.sectionCount = id ? this.sectionCount + 1 : this.freeNumber("section", this.sectionCount);
    id ??= `section-${this.sectionCount}`;
    if (this.byId.has(id)) return;
    const layer = new SectionLayer(id, label ?? `Section ${this.sectionCount}`, mergeSection(DEFAULT_SECTION, params));
    if (this.loading.size > 0) this.unplaced.add(id); // it cuts nothing until then
    else this.placeSection(layer);
    this.attach(layer);
    this.loaded(id);
    if (select && this.allowed.select) this.selectItem(id);
  }

  private placeSection({ object }: SectionLayer): void {
    if (this.contentCount() > 0) {
      object.position.copy(middleOfBox(this.bounds));
      object.scale.copy(sizeOfBox(this.bounds, 0.75));
    }
    object.updateMatrix();
  }

  /** Have a section just hold what it cuts: its box, unturned. */
  fitSection(id: string): void {
    const layer = this.byId.get(id);
    if (!(layer instanceof SectionLayer)) return;
    const { items } = layer.settings;
    const of = items && this.withGroups(items);
    const box = boxOf(this.layers.filter((l) => (!of || of.includes(l.id)) && !(l instanceof AssetLayer && l.lightString)));
    if (!box) return;
    const place = new THREE.Matrix4().compose(middleOfBox(box), new THREE.Quaternion(), sizeOfBox(box));
    const frame = this.frameFor(this.parentOf(id) ?? "");
    if (frame) place.premultiply(frame.clone().invert());
    this.changePlace(id, transformOf(place));
  }

  /** Change a section: the fields given merge in. */
  setSection(id: string, params: SectionParams, record = true): void {
    const layer = this.byId.get(id);
    if (!(layer instanceof SectionLayer)) return;
    const before = layer.settings;
    layer.set(params);
    const after = layer.settings;
    this.requestRender();
    if (!record || JSON.stringify(before) === JSON.stringify(after)) return;
    this.onChange?.();
    const put = (to: SectionSettings) => () => {
      this.setSection(id, to, false);
      this.onChange?.();
    };
    this.history.push({ of: itemEdits(id), label: `Edit ${layer.label}`, undo: put(before), redo: put(after) });
  }

  /** Add a camera (shotLayer.ts): at `position`, looking at `target` (in the scene's frame), as a `photo` was taken, or
   *  as the view is now. */
  addCamera({ id, label, position, target, photo, select = false, ...params }: Omit<AddCameraMsg, "type" | "id" | "panes"> & {
    id?: string; select?: boolean;
  } = {}): void {
    this.shotCount = id ? this.shotCount + 1 : this.freeNumber("camera", this.shotCount);
    id ??= `camera-${this.shotCount}`;
    if (this.byId.has(id)) return;
    const shot = this.shotFor(photo);
    const taken = shot && this.drawnShot(shot);
    const seen = !photo ? this.shotOfView() : taken && { ...this.inScene(taken), settings: taken.settings };
    if (!seen) return this.fail(id, noPhoto(photo!));
    if (photo) [label, position, target] = [label ?? shot!.label, undefined, undefined];
    const from = position ? new THREE.Vector3(...position) : seen.position;
    const to = target ? new THREE.Vector3(...target) : position ? this.stage(this.activeCamera).center : undefined;
    const focus = to && from.distanceTo(to) > 0 ? from.distanceTo(to) : seen.settings.focus;
    const lens = position ? { fov: DEFAULT_FOV, orthoHeight: heightAt(focus, DEFAULT_FOV), projection: "perspective" as const, size: DEFAULT_SHOT_SIZE } : {};
    const layer = new ShotLayer(id, label ?? `Camera ${this.shotCount}`, mergeShot({ ...seen.settings, ...lens, focus }, params),
      diagonalOf(this.bounds) / 2 * SHOT_REACH);
    layer.object.position.copy(from);
    if (to) turnTo(layer.object, to, this.upInScene());
    else layer.object.quaternion.copy(seen.quaternion);
    layer.object.updateMatrix();
    this.attach(layer);
    this.loaded(id);
    if (select && this.allowed.select) this.selectItem(id);
  }

  /** Add a camera as the photo selected was taken, and look through it. */
  keepPhoto(): void {
    const { photo } = this.interaction;
    if (!photo) return;
    this.adding(() => this.addCamera({ photo: { item: this.itemOf(photo.layerId), image: photo.image }, select: true }));
    this.lookThrough(this.shotLayers().at(-1)!.id);
  }

  /** A three.js camera's place in the world, as a camera item has it: in the scene's frame. */
  private inScene({ position, quaternion }: Pose): Pose {
    this.root.updateMatrixWorld();
    return {
      position: this.root.worldToLocal(position.clone()),
      quaternion: this.root.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(quaternion).multiply(TURNED),
    };
  }

  /** What the view shows now, as a camera item has it: its place in the scene's frame, and its lens. */
  private shotOfView(): Pose & { settings: ShotSettings } {
    const { position, target } = this.drawnView(), { camera, orthoCamera, projection } = this;
    const through = this.lookedThrough, its = through && this.drawnShot(through).settings; // it sees what is in the frame, then
    // An orthographic view stands far back: the camera goes where a lens would see as much at the target.
    const orthoHeight = projection === "perspective" ? 0
      : its ? its.orthoHeight / orthoCamera.zoom : (orthoCamera.top - orthoCamera.bottom) / orthoCamera.zoom;
    const focus = !orthoHeight ? Math.max(position.distanceTo(target), 1e-6) : its?.focus ?? orthoHeight / heightAt(1, camera.fov);
    const turn = this.asDrawn(() => this.activeCamera.getWorldQuaternion(new THREE.Quaternion()));
    const at = orthoHeight ? target.clone().addScaledVector(new THREE.Vector3(0, 0, 1).applyQuaternion(turn), focus) : position;
    return {
      ...this.inScene({ position: at, quaternion: turn }),
      settings: {
        projection, fov: its?.fov ?? camera.fov, orthoHeight: orthoHeight || heightAt(focus, its?.fov ?? camera.fov),
        size: its?.size ?? DEFAULT_SHOT_SIZE, focus, ...PLAIN_SHOT, blur: its?.blur ?? 0,
      },
    };
  }

  /** Change a camera: the fields given merge in. The panel is not rebuilt, so a slider stays under the pointer. */
  setCamera(id: string, params: CameraParams, record = true): void {
    const layer = this.byId.get(id);
    if (!(layer instanceof ShotLayer)) return;
    const { object, settings: before } = layer, turned = object.quaternion.clone();
    if (before.lookAt && params.lookAt === null) this.keepAim(layer, params);
    layer.set(params);
    const after = layer.settings, turnedNow = object.quaternion.clone();
    if (this.look?.framed && this.look.camera === id) {
      if (before.projection !== after.projection) this.lookThrough(id); // the free view has no place in the other
      this.onFrames?.();
    }
    if (this.selectedId === id && !before.lookAt !== !after.lookAt) this.attachGizmo(); // whether it can be turned
    this.requestRender();
    if (!record || JSON.stringify(before) === JSON.stringify(after)) return;
    const row = before.projection === after.projection && before.lookAt === after.lookAt; // one slider's, perhaps
    this.history.push({
      of: itemEdits(id), key: row ? `camera:${id}` : undefined, label: `Edit ${layer.label}`,
      undo: () => this.aimAgain(id, before, turned), redo: () => this.aimAgain(id, after, turnedNow),
    });
  }

  /** What `frame` has to wait for: the items it is about, or all still loading, as any of them may be in a group. */
  framingWaitsFor({ items, camera }: Omit<FrameItemsMsg, "type">): string[] {
    const all = !items || items.some((id) => this.byId.get(id) instanceof GroupLayer);
    return [...(all ? this.loading.keys() : items), ...(camera === undefined ? [] : [camera])];
  }

  /** Place a camera item, or the view, so that items (default: all that show) just fill its picture (the `frameItems`
   *  message). `person`: a person did it, who can undo it. */
  frame({ items, camera, from, turn = false, margin = 0.05 }: Omit<FrameItemsMsg, "type">, person = false): void {
    const layer = camera === undefined ? undefined : this.byId.get(camera);
    if (camera !== undefined && !(layer instanceof ShotLayer)) return;
    const shot = layer as ShotLayer | undefined, up = this.upInScene();
    const { points, middle, seen, aim } = this.asDrawn(() => {
      const layers = items ? items.flatMap((id) => [this.byId.get(id), ...this.under(id)]) : this.layers.filter((l) => this.shown(l));
      const content = [...new Set(layers)].filter((l): l is SceneLayer => !!l && !l.aside && !(l instanceof GroupLayer));
      const box = boxOf(content), aim = shot && this.lookedAt(shot);
      return {
        points: joined(content.map((l) => outlineOf(l))), middle: aim ?? (box ? middleOfBox(box) : new THREE.Vector3()), aim,
        seen: shot ? this.inScene(this.drawnShot(shot)) : this.shotOfView(),
      };
    });
    const { fov, projection, size } = shot?.settings ?? { fov: this.camera.fov, projection: this.projection, size: [this.camera.aspect, 1] };
    const eye = new THREE.Object3D();
    eye.quaternion.copy(seen.quaternion);
    eye.position.copy(middle).add(from ? new THREE.Vector3(...from) : new THREE.Vector3(0, 0, -1).applyQuaternion(eye.quaternion));
    if (from || aim) turnTo(eye, middle, up);
    const framed = frame(points, {
      turned: eye.quaternion.clone().multiply(TURNED), up, fov: projection === "perspective" ? fov : null, aspect: size[0] / size[1],
      margin: THREE.MathUtils.clamp(margin, 0, 0.45), middle, straight: !!aim, turn,
    });
    if (!framed) return;
    const { position, focus, height } = framed, ahead = new THREE.Vector3(0, 0, 1).applyQuaternion(eye.quaternion);
    if (!shot) {
      const target = position.clone().addScaledVector(ahead, focus);
      if (projection === "orthographic") position.copy(target).addScaledVector(ahead, -height / heightAt(1, fov)); // which shows as much
      return this.setHomeView(position.toArray(), target.toArray(), true);
    }
    const to = { position, quaternion: eye.quaternion, settings: { ...shot.settings, focus, orthoHeight: height } };
    if (person) return this.together(`Frame with ${shot.label}`, () => this.moveShot(shot, false, to));
    putInScene(shot.object, position, eye.quaternion);
    this.setCamera(shot.id, { orthoHeight: height, ...(!shot.settings.autofocus && { focus }) }, false);
    this.placed(shot.id, false, false);
  }

  /** Give a camera back what it was set to, and its own turn. */
  private aimAgain(id: string, settings: ShotSettings, turn: THREE.Quaternion): void {
    const layer = this.byId.get(id), { lookAt, autofocus } = settings;
    if (!(layer instanceof ShotLayer)) return;
    if (lookAt && !isPoint(lookAt) && !this.byId.has(lookAt.item)) { // it is gone: the camera stays as that left it
      this.setCamera(id, { ...settings, lookAt: null, focus: autofocus ? layer.settings.focus : settings.focus }, false);
      return;
    }
    this.setCamera(id, settings, false);
    layer.object.quaternion.copy(turn);
    layer.object.updateMatrix();
  }

  /** A camera is about to look at nothing any more: it stays turned, and sharp, as it is. */
  private keepAim(layer: ShotLayer, { focus }: CameraParams = {}): void {
    const { object } = layer, back = this.aimShots([layer]), turn = object.quaternion.clone(), at = layer.settings.focus;
    for (const turnBack of back) turnBack();
    object.quaternion.copy(turn);
    object.updateMatrix();
    if (focus === undefined) layer.settings = { ...layer.settings, focus: at };
  }

  /** Scene-wide ambient lighting strength (mesh environment intensity & material splat ambient).
   *  Deliberately skips onChange so dragging the Ambient slider never destroys it mid-drag. */
  setAmbient(value: number): void {
    this.lighting.setAmbient(value);
    this.scene.environmentIntensity = this.lighting.ambient;
    this.requestRender();
  }

  /** Scene-wide tone mapping applied identically to meshes and material splats. */
  setToneMapping(mode: ToneMappingMode): void {
    this.lighting.setToneMapping(mode);
    if (this.renderer) this.lighting.tone(this.renderer);
    this.requestRender();
    this.onChange?.();
  }

  /** How bright the whole picture is, in stops (skips onChange, as setAmbient). */
  setExposure(stops: number): void {
    this.lighting.exposure = stops;
    if (this.renderer) this.lighting.tone(this.renderer);
    this.requestRender();
  }

  /** Change a light's parameters: the fields given merge in. Not a light: nothing.
   *  Skips onChange (slider/color picker stays live); notifies onLightsChange for host persistence. */
  setLight(id: string, params: LightParams, record = true): void {
    const layer = this.byId.get(id);
    if (!(layer instanceof LightLayer)) return;
    const before = record ? { ...layer.settings } : null;
    const { kind: prevKind, castShadow: prevCast } = layer.settings;
    layer.set(params);
    const kindChanged = prevKind !== layer.settings.kind;
    if (kindChanged && aimed(layer.settings.kind)) {
      // Aim a light newly switched to sun or spot at the scene center if still at identity rotation.
      const r = layer.object.rotation;
      if (Math.abs(r.x) + Math.abs(r.y) + Math.abs(r.z) < 1e-6) {
        const { center } = this.sceneSphere();
        this.root.updateMatrixWorld(true);
        layer.object.lookAt(center);
        layer.object.updateMatrix();
      }
    }
    if (before && (Object.keys(before) as (keyof LightSettings)[]).some((k) => before[k] !== layer.settings[k])) {
      const after = { ...layer.settings };
      this.history.push({
        of: itemEdits(id),
        key: kindChanged || before.castShadow !== after.castShadow ? undefined : `light:${id}`,
        label: `Edit ${layer.label}`,
        undo: () => this.setLight(id, { ...before, color: hexColor(before.color) }, false),
        redo: () => this.setLight(id, { ...after, color: hexColor(after.color) }, false),
      });
    }
    if (kindChanged && this.selectedId === id && this.rotateLocked() && this.gizmoMode === "rotate") {
      this.setGizmoMode("translate");
    }
    // The Inspector shows other rows (a spot's cone, the shadows' softness).
    if (kindChanged || prevCast !== layer.settings.castShadow) this.onChange?.();
    this.requestRender();
    this.onLightsChange?.();
  }

  /** Change a splat item's material parameters (`wrap`, opt-in `relight`, roughness, metalness), a
   *  mesh's (surface.ts) or a primitive's. Works on lone assets (including while loading) and
   *  sequences. Only fires onChange for a switch or a reset, or when asked to (`refresh`: a button that
   *  sets several), so dragging a slider never rebuilds the Inspector mid-drag. */
  setMaterial(id: string, params: MaterialParams, record = true, refresh = false): void {
    const layer = this.byId.get(id);
    const shape = layer instanceof AssetLayer ? layer.primitive : undefined;
    if (shape) {
      const before = shape.settings;
      shape.set(mergePrimitiveMaterial(before, params));
      const after = shape.settings;
      const toggled = refresh || before.shadowOnly !== after.shadowOnly;
      if (record && Object.entries(after).some(([k, v]) => before[k as keyof PrimitiveMaterial] !== v)) {
        const full = (m: PrimitiveMaterial) => ({ ...m, color: hexColor(m.color) });
        this.history.push({
          of: itemEdits(id),
          key: toggled ? undefined : `mat:${id}`,
          label: `Material ${layer!.label}`,
          undo: () => this.setMaterial(id, full(before), false),
          redo: () => this.setMaterial(id, full(after), false),
        });
      }
      this.requestRender();
      if (toggled) this.onChange?.(); // the Inspector shows other rows, or values
      this.onLightsChange?.();
      return;
    }
    const targets: AssetLayer[] =
      layer instanceof AssetLayer
        ? [layer]
        : layer instanceof TemporalLayer
          ? layer.frames.filter((f): f is AssetLayer => f instanceof AssetLayer)
          : [];
    if (targets.length === 0) return;
    const read = (): MaterialParams => {
      const { wrap, relight, surface } = targets[0];
      return { wrap, relight, ...(surface && surfaceParams(surface)) };
    };
    const before = read();
    const discrete = refresh || params.relight !== undefined || params.textures !== undefined || Object.values(params).includes(null);
    for (const t of targets) {
      if (params.wrap !== undefined) t.setWrap(params.wrap);
      if (params.relight !== undefined) t.setRelight(params.relight);
      t.setSurface(params);
    }
    const after = read();
    if (record && (Object.keys(after) as (keyof MaterialParams)[]).some((k) => before[k] !== after[k])) {
      this.history.push({
        of: itemEdits(id),
        key: discrete ? undefined : `mat:${id}`,
        label: `Material ${layer!.label}`,
        undo: () => this.setMaterial(id, before, false),
        redo: () => this.setMaterial(id, after, false),
      });
    }
    this.requestRender();
    if (discrete) this.onChange?.();
  }

  /** Which GNM model an item is, once loaded; undefined for anything else. */
  figureKind(id: string): "head" | "body" | undefined {
    return this.figureOf(id)?.kind;
  }

  /** Reshape a GNM Head or Body (setHead, setBody): the fields given merge in. Anything else is left alone. The
   *  Inspector is not rebuilt (a slider is being dragged); `refresh` asks for it (a button). An
   *  animation is read first (loadAnimation). */
  setFigure(id: string, params: BodyParams, record = true, refresh = false): void {
    const figure = this.figureOf(id);
    if (!figure) return;
    const { animation, animationName, textures, textureNames, ...shape } = params;
    if (animation !== undefined && (animation !== figure.state.animation || this.loads.has(`animation:${id}`))) {
      void this.loadAnimation(id, animation, animationName, record);
    }
    if (textures !== undefined && (JSON.stringify(textures) !== JSON.stringify(figure.state.textures) || this.loads.has(`textures:${id}`))) {
      void this.loadTextures(id, textures, textureNames, record);
    }
    const before = figure.state;
    if (!figure.set(shape)) return;
    if (record) this.recordFigure(id, figure.kind === "head" ? "Head" : "Body", before, refresh ? undefined : `figure:${id}`);
    this.recomputeBounds();
    this.rebuildHelpers(); // requests a render
    if (refresh) this.onChange?.();
  }

  /** Put a change of a figure, from `before` to how it is now, on the undo stack. */
  private recordFigure(id: string, what: string, before: FigureState, key?: string): void {
    const after = this.figureOf(id)!.state;
    this.history.push({
      of: itemEdits(id),
      key,
      label: `${what} ${this.byId.get(id)!.label}`,
      undo: () => this.setFigure(id, fullFigure(before), false, true),
      redo: () => this.setFigure(id, fullFigure(after), false, true),
    });
  }

  /** Read a figure's animation and play it from its first frame (or take it away: null). The last one asked
   *  for wins; a frame or playback asked for meanwhile waits for it. A file that cannot be read leaves the
   *  figure as it was. */
  private async loadAnimation(id: string, url: string | null, name: string | undefined, record: boolean): Promise<void> {
    const held: Held = {};
    const named = name ?? (url && urlName(url)) ?? null;
    const current = await this.figureFile(id, `animation:${id}`, held, named ?? "Animation", record, async (figure, signal) => {
      const clip = url === null ? undefined : new FigureAnimation(await readNpz(await fetchBytesWithProgress(url, undefined, signal)), figure.model);
      return (layer) => {
        figure.setAnimation(clip, url, named);
        if (!clip) this.playingLayers.delete(layer);
        else this.alignTimelines(layer);
      };
    });
    if (!current) return; // removed, or another one asked for since
    if (held.frame !== undefined) this.setItemFrame(id, held.frame);
    if (held.playing !== undefined) this.setItemPlaying(id, held.playing);
    if (held.frame !== undefined || held.playing !== undefined) this.onChange?.(); // its row's playhead and button
  }

  /** Read a figure's texture tiles into its atlas (or take them away: null), as loadAnimation does a clip. */
  private async loadTextures(
    id: string, textures: Record<string, string> | null, names: Record<string, string> | undefined, record: boolean
  ): Promise<void> {
    const given = textures && Object.entries(textures).filter(([tile, url]) => typeof url === "string" && UDIM_TILES.includes(Number(tile)));
    const tiles = given?.length ? Object.fromEntries(given) : null; // none is no textures
    const named = tiles && Object.fromEntries(Object.keys(tiles).map((tile) => [tile, names?.[tile] ?? urlName(tiles[tile])]));
    await this.figureFile(id, `textures:${id}`, {}, "Textures", record, async (_, signal) => {
      const atlas = tiles ? await buildAtlas(tiles, signal) : undefined;
      return (layer) => {
        layer.figure?.setTextures(tiles, named);
        layer.setAtlas(atlas);
      };
    });
  }

  /**
   * Read one of a figure's files (`read`), then apply what it read (the function it returns), recorded
   * for undo. The last one asked for under `key` (`token`) wins; a figure removed meanwhile takes nothing.
   * A file that cannot be read leaves the figure as it was, and says so. False when superseded or removed.
   */
  private async figureFile(
    id: string, key: string, token: Held, what: string, record: boolean,
    read: (figure: GnmFigure, signal: AbortSignal) => Promise<(layer: AssetLayer) => void>
  ): Promise<boolean> {
    this.loads.get(key)?.stop?.abort();
    const { signal } = (token.stop = new AbortController());
    this.loads.set(key, token);
    const figure = this.figureOf(id);
    let apply: ((layer: AssetLayer) => void) | undefined;
    let error: unknown;
    try {
      if (figure) apply = await read(figure, signal);
    } catch (e) {
      error = e;
    }
    if (this.loads.get(key) !== token) return false;
    this.loads.delete(key);
    const layer = this.byId.get(id);
    if (!figure || !(layer instanceof AssetLayer) || layer.figure !== figure) return false;
    if (apply) {
      const before = figure.state;
      apply(layer);
      if (record) this.recordFigure(id, what, before);
      this.recomputeBounds(); // an animation's first frame; not again as it plays
      this.rebuildHelpers(); // requests a render
    }
    this.onChange?.();
    if (!apply) this.onError?.(`${what}: ${error instanceof Error ? error.message : String(error)}`); // last: a change hides it
    return true;
  }

  private figureOf(id: string): GnmFigure | undefined {
    const layer = this.byId.get(id);
    return layer instanceof AssetLayer ? layer.figure : undefined;
  }

  /** The asset an item draws: itself, or a sequence's frame. */
  private drawnAsset(l: SceneLayer): AssetLayer | undefined {
    const drawn = l instanceof TemporalLayer ? l.drawnFrame : l;
    return drawn instanceof AssetLayer ? drawn : undefined;
  }

  /** Material inspector state for a splat layer (or splat sequence); undefined for non-splats. */
  private itemMaterialState(l: SceneLayer): SceneItem["material"] {
    const asset = this.drawnAsset(l);
    if (!asset?.isSplat) return undefined;
    return { wrap: asset.wrap, relight: asset.relight, native: asset.isLit };
  }

  /** While on (the L key held), the pointer moves a light: the selected one, else the first.
   *  It goes where the pointer points on the plane through the scene's centre that faces the
   *  camera, pulled back along the pointer's ray (so it stays under it) by a fifth of the
   *  scene's size. */
  setPlacingLight(on: boolean): void {
    if (on && this.gizmo.dragging) return;
    const was = this.placingLight;
    const lights = this.lightLayers();
    const selected = lights.find((l) => l.id === this.selectedId);
    const next = on ? (selected ?? lights[0] ?? null) : null;
    if (next && !was) {
      this.hold([next]);
      if (this.timeline.places(next.id)) this.pauseForKey();
    }
    this.placingLight = next;
    this.gizmo.enabled = !next; // it is under the pointer
    if (next) this.placeLight();
    else if (was && this.held) this.letGo();
  }

  private stopPlacing(): void {
    this.placingLight = null;
    this.gizmo.enabled = true;
  }

  private placeLight(): void {
    const light = this.placingLight!;
    const { center, radius } = this.sceneSphere();
    const at = this.locate(this.pointer.x, this.pointer.y);
    if (!at) return;
    const ray = new THREE.Raycaster();
    this.asDrawn(() => ray.setFromCamera(at.ndc, this.activeCamera));
    const facing = this.activeCamera.getWorldDirection(new THREE.Vector3());
    const hit = ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(facing, center), new THREE.Vector3());
    if (!hit) return;
    hit.addScaledVector(ray.ray.direction, -0.4 * radius).applyMatrix4(this.root.matrixWorld.clone().invert());
    // Just the light's own matrix: it is not in the scene's bounds, grid or textures (placed()
    // runs once, on release, for the Inspector).
    putInScene(light.object, hit);
    if (aimed(light.settings.kind)) {
      this.root.updateMatrixWorld(true);
      light.object.lookAt(center);
    }
    light.object.updateMatrix();
    this.requestRender();
  }

  /** The scene's bounding sphere, in the world (the Upright turn applied). Reuses scratch
   *  vectors to stay allocation-free in the per-frame render loop; callers must not retain `center`. */
  private sceneSphere(): { center: THREE.Vector3; radius: number } {
    this.root.updateWorldMatrix(false, false); // the root's own: no walk over the scene (every frame)
    const { min, max } = transformBounds(this.bounds, this.root.matrixWorld);
    this.scratchLo.set(min[0], min[1], min[2]);
    this.scratchHi.set(max[0], max[1], max[2]);
    this.scratchCenter.addVectors(this.scratchLo, this.scratchHi).multiplyScalar(0.5);
    return { center: this.scratchCenter, radius: Math.max(this.scratchLo.distanceTo(this.scratchHi) / 2, 1e-9) };
  }

  /** Current scene lights in replayable form (for hosts with syncsLights). */
  savedLights(): SavedLight[] {
    return this.lightLayers().map((l) => {
      const { position, rotation } = transformOf(this.ownPlace(l));
      return {
        id: l.id, label: l.label, ...lightFields(l.settings),
        position, ...(aimed(l.settings.kind) && { rotation }),
        visible: l.visible,
      };
    });
  }

  /** The state an embedding host reads (messages.ts ViewerSnapshot, the `getState` reply). */
  snapshot(): ViewerSnapshot {
    return this.atOwn(() => this.readSnapshot());
  }

  private readSnapshot(): ViewerSnapshot {
    const view = this.timelineView, own = this.look?.before;
    this.root.updateMatrixWorld(true);
    const toScene = this.root.matrixWorld.clone().invert(); // undo the Upright turn
    const environment = this.environmentInUse()?.settings;
    const inScene = (p: THREE.Vector3) => p.clone().applyMatrix4(toScene).toArray() as Vec3;
    return {
      version: __APP_VERSION__,
      apiVersion: API_VERSION,
      items: this.layers.map((l) => {
        const physics = this.physicsModes(l);
        const timeline = timelineOf(l);
        const fields = this.appearanceFields(l);
        const bounds = this.boundsOf(l), parent = this.parentOf(l.id);
        l.object.updateMatrix();
        return {
          id: l.id,
          label: l.label,
          type: itemType(l),
          visible: l.visible,
          panes: paneNumbers(this.panesOf(l.id)),
          matrix: rowMajor(l.object.matrix),
          ...(parent !== null && { parent, sceneMatrix: [...this.ownPlace(l).transpose().elements] }),
          bounds,
          frameCount: timeline?.frameCount ?? 0,
          frame: timeline?.frame ?? 0,
          playing: !!timeline && this.playingLayers.has(timeline),
          physics: physics && { mode: physics.mode, modes: physics.modes, ...this.physicsParams(l) },
          ...(l instanceof EnvironmentLayer && { environment: { ...l.settings } }),
          ...(l instanceof LightLayer && { light: lightFields(l.settings) }),
          ...(l instanceof TextLayer && { text: { text: l.label, ...textFields(l.settings) } }),
          ...(l instanceof ShotLayer && { camera: { ...l.settings } }),
          ...(l instanceof SectionLayer && { section: { ...l.settings } }),
          ...(l instanceof AssetLayer && l.lightString && { lightString: lightStringFields(l.lightString.settings) }),
          ...(l instanceof AssetLayer && l.primitive && {
            primitive: { shape: l.primitive.shape },
            material: primitiveFields(l.primitive.settings),
          }),
          ...(l instanceof AssetLayer && l.figure && { [l.figure.kind]: l.figure.fields }),
          ...(l instanceof AssetLayer && l.clipNames && { clips: l.clipNames, clip: l.clip }),
          ...(l instanceof AssetLayer && l.duration !== undefined && { duration: l.duration }),
          ...(l instanceof AssetLayer && l.facing && { facing: l.facing }),
          ...(() => {
            const surface = this.drawnAsset(l)?.surface;
            const own = surface ? surfaceFields(surface) : {};
            const mat = this.itemMaterialState(l);
            if (!mat) return Object.keys(own).length > 0 ? { material: own } : {};
            if (!mat.native && !mat.relight) return {};
            return { material: { wrap: mat.wrap, ...(!mat.native && { relight: true }), ...own } };
          })(),
          ...(this.valueFiles.has(l.id) && { valuesFile: { ...this.valueFiles.get(l.id)! } }),
          ...(valuesIn(l).size > 0 && { values: [...valuesIn(l).keys()] }),
          ...(fields.length > 0 && { appearance: writeAppearance(this.lookOf(l.id), fields) }),
        };
      }),
      selected: this.selectedId,
      selection: [...this.picked],
      camera: {
        position: inScene(this.projection === "orthographic" ? this.syncedPerspPosition() : this.camera.position),
        target: inScene(this.controls.target),
        fov: this.camera.fov,
      },
      config: {
        theme: this.themeName,
        background: this.background ? `#${this.background.getHexString()}` : null,
        show: {
          grid: this.showGrid, axes: this.showAxes, box: this.opts.box, points: this.opts.points,
          frustums: this.opts.frustums, images: this.opts.images, shaded: this.shaded, wireframe: this.wireframe,
          studio: this.lighting.studio, lightMarkers: this.lightMarkers, skybox: this.showSkybox,
        },
        ambient: this.lighting.ambient,
        toneMapping: this.lighting.toneMapping,
        exposure: this.lighting.exposure,
        environment: environment?.source ?? "room",
        envRotation: environment?.rotation ?? 0,
        split: this.split,
        splitMode: this.splitMode,
        splitAt: [...this.splitAt],
        upright: this.orientation === "upright",
        splatMode: this.splatMode,
        playbackFps: this.playbackFps,
        playbackMode: this.playbackMode,
        linkTimelines: this.linkTimelines,
        interpolate: this.interpolate,
        adaptivePointSize: this.adaptivePointSize,
        camera: { fov: own?.fov ?? this.camera.fov, roll: own?.roll ?? this.rollDeg, projection: own?.projection ?? this.projection },
        physics: {
          gravity: this.physics.gravity,
          unit: this.unitWanted,
          floor: this.floorOn,
          speed: this.physics.speed,
          follow: this.followPhysics,
        },
        ui: { ...this.ui, panels: [...this.ui.panels] },
        interaction: { ...this.allowed },
      },
      lookingThrough: this.look?.framed && this.look.held ? this.look.camera : null,
      physics: this.physics.runs.length > 0 ? { running: this.physics.running } : null,
      timeline: this.timeline.timeline && { ...this.timeline.timeline, time: this.timeline.time, playing: this.timeline.playing, ...(view && { view }) },
    };
  }

  /** How many times a person changed something: more than before, if they did meanwhile. */
  get edits(): number {
    return this.history.edits;
  }

  /** What is in the items (default: all of them) and what is wrong with them (the `getReport` reply). */
  report(ids?: readonly string[]): ItemReport[] {
    return this.atOwn(() => {
      const far = farOff(this.layers.map((l) => (l.aside || l instanceof GroupLayer ? null : itemBounds(l))));
      return this.layers.flatMap((l, i): ItemReport[] => {
        if (ids && !ids.includes(l.id)) return [];
        const drawn = drawnOf(l), parent = this.parentOf(l.id);
        const { contents, problems } = drawn instanceof AssetLayer || drawn instanceof ReconstructionLayer ? drawn.facts : NO_FACTS;
        return [{
          id: l.id, label: l.label, type: itemType(l), visible: l.visible, ...(parent !== null && { parent }),
          bounds: this.boundsOf(l), contents,
          problems: far[i] ? [...problems, { kind: "farOff", message: "It is far off all the others" }] : problems,
          ...(drawn instanceof ReconstructionLayer && { photos: drawn.photos(this.ownPlace(l)) }),
        }];
      });
    });
  }

  /** The chrome and what a person may do, as configured (configure). */
  get settings(): { ui: UiConfig; interaction: InteractionConfig } {
    return { ui: this.ui, interaction: this.allowed };
  }

  requestAdd(kind: AddKind): void {
    this.onRequestAdd?.(kind);
  }

  /** `person`: a person did it, not the page, which leaves the view with the timeline's camera. */
  resetView(person = true): void {
    this.stopLooking();
    if (person) this.takeView();
    if (this.homeView?.once) this.homeView = null;
    this.fitCamera();
  }

  /** Currently active rendering camera (Perspective or Orthographic). */
  private get activeCamera(): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    return this.projection === "orthographic" ? this.orthoCamera : this.camera;
  }

  /** Equivalent perspective camera position when orthographic mode is active (for getState). */
  private syncedPerspPosition(): THREE.Vector3 {
    const tmp = this.camera.clone();
    syncPerspectiveFromOrtho(tmp, this.orthoCamera, this.controls.target);
    return tmp.position;
  }

  /** Last known pointer coordinates in viewport pixels (for centering the `~` View Pie Menu). */
  get pointerScreen(): { x: number; y: number } {
    return {
      x: this.pointer.x || window.innerWidth / 2,
      y: this.pointer.y || window.innerHeight / 2,
    };
  }

  get isWalking(): boolean {
    return this.walk.active;
  }

  get projectionMode(): ProjectionMode {
    return this.projection;
  }

  /** Switch between Perspective and Orthographic projection without jumping the framing (Numpad 5). */
  setProjection(mode: ProjectionMode, person = true): void {
    if (!this.takeLens(person)) return;
    delete this.away?.projection; // the timeline's camera takes it too
    if (mode === this.projection) return;
    const swap = (pose: ViewPose) => {
      this.projection = mode === "orthographic" ? "perspective" : "orthographic";
      this.takePose(pose);
      if (mode === "orthographic") {
        syncOrthoFromPerspective(this.orthoCamera, this.camera, this.controls.target, diagonalOf(this.bounds));
      } else {
        syncPerspectiveFromOrtho(this.camera, this.orthoCamera, this.controls.target);
      }
      this.projection = mode;
      return this.pose();
    };
    // The view's own pose too, while it is free; what the view shows last, as that stays.
    const seen = this.pose(), { away } = this;
    if (away) this.away = { ...swap(away), roll: away.roll };
    swap(seen);
    this.useProjection(mode);
    this.controls.update();
    this.onChange?.();
    this.requestRender();
  }

  /** Have the view drawn, and moved, by the camera of that projection. */
  private useProjection(mode: ProjectionMode): void {
    this.projection = mode;
    this.controls.object = this.activeCamera;
    this.gizmo.camera = this.activeCamera;
  }

  toggleProjection(): void {
    this.setProjection(this.projection === "perspective" ? "orthographic" : "perspective");
  }

  /** Flush any pending OrbitControls damping inertia, run `apply` to place the camera,
   *  then orient OrbitControls cleanly at the new pose with zero residual glide. */
  private snapControls(apply?: () => void): void {
    const prev = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update(); // consume & zero any residual _sphericalDelta / _panOffset
    apply?.();
    this.controls.update(); // orient camera cleanly at the new pose
    this.controls.enableDamping = prev;
    // As it is drawn: the press that moved it goes on to the gizmo, which takes its ray from there.
    this.activeCamera.rotateZ(THREE.MathUtils.degToRad(this.rollDeg));
    this.activeCamera.updateMatrixWorld();
  }

  /** Jump to one of Blender's 6 cardinal views (Numpad 1/3/7 and Ctrl+1/3/7). */
  setStandardView(view: StandardView, person = true): void {
    if (person) this.takeView();
    else this.stopLooking();
    if (person && this.riding) return; // the timeline keeps it
    const cam = this.activeCamera;
    const dir = standardViewDirection(view);
    const wasRolled = this.rollDeg !== 0;
    this.keepShot();
    this.rollDeg = 0;
    this.snapControls(() => {
      const dist = Math.max(cam.position.distanceTo(this.controls.target), 1e-4);
      cam.up.set(0, 1, 0);
      cam.position.copy(this.controls.target).addScaledVector(dir, dist);
    });
    this.refreshTextures();
    if (wasRolled) this.onChange?.();
    this.requestRender();
  }

  /** Snap the current orbit view to the nearest cardinal axis (Alt+orbit). */
  private snapToNearestCardinal(): void {
    this.snapControls();
    const offset = this.activeCamera.position.clone().sub(this.controls.target);
    if (offset.lengthSq() < 1e-12) return;
    this.setStandardView(nearestCardinalView(offset));
  }

  /** Flip 180° to the opposite side of the pivot (Numpad 9). */
  flipView(): void {
    this.takeView();
    const cam = this.activeCamera;
    this.snapControls(() => {
      const offset = cam.position.clone().sub(this.controls.target);
      cam.position.copy(this.controls.target).sub(offset);
    });
    this.refreshTextures();
    this.requestRender();
  }

  /** Step-orbit by 15° increments around the pivot (Numpad 4/6/2/8). */
  stepOrbit(yawSteps: number, pitchSteps: number): void {
    this.takeView();
    const cam = this.activeCamera;
    this.snapControls(() => {
      const offset = cam.position.clone().sub(this.controls.target);
      const next = stepOrbitOffset(offset, yawSteps * STEP_ANGLE_RAD, pitchSteps * STEP_ANGLE_RAD);
      cam.position.copy(this.controls.target).add(next);
    });
    this.refreshTextures();
    this.requestRender();
  }

  /** Step camera roll by `deltaDeg` degrees, wrapped into [-180, 180] (Shift+Numpad 4/6). */
  stepRoll(deltaDeg: number): void {
    let next = ((this.rollDeg + deltaDeg + 180) % 360 + 360) % 360 - 180;
    if (next === -180 && deltaDeg > 0) next = 180;
    this.setRoll(Math.round(next));
    this.onChange?.();
  }

  /** Discrete zoom in (+1) or out (-1) (Numpad + / -). */
  stepZoom(dir: 1 | -1): void {
    this.takeView();
    this.snapControls(() => {
      if (this.projection === "orthographic") {
        const factor = dir > 0 ? ZOOM_STEP_FACTOR : 1 / ZOOM_STEP_FACTOR;
        this.orthoCamera.zoom = Math.max(1e-3, Math.min(1e4, this.orthoCamera.zoom * factor));
        this.orthoCamera.updateProjectionMatrix();
      } else {
        const factor = dir > 0 ? 1 / ZOOM_STEP_FACTOR : ZOOM_STEP_FACTOR;
        const offset = this.camera.position.clone().sub(this.controls.target).multiplyScalar(factor);
        this.camera.position.copy(this.controls.target).add(offset);
      }
    });
    this.refreshTextures();
    this.requestRender();
  }

  /** Frame the currently selected item (Numpad .), or the entire scene when nothing is selected. */
  frameSelected(): void {
    this.frameItems(this.picked);
  }

  /** Frame an item, preserving the viewing direction; falls back to framing the entire scene. */
  frameItem(id: string | null, person = true): void {
    this.frameItems(id === null ? [] : [id], person);
  }

  private frameItems(ids: readonly string[], person = true): void {
    if (!this.takeLens(person)) return;
    if (person) this.takeView();
    const boxes = this.asDrawn(() => ids.map((id) => this.byId.get(id)).map((l) => l && this.boundsOf(l)).filter((b): b is Bounds => !!b));
    if (boxes.length === 0) {
      this.fitCamera();
      return;
    }
    const local = unionBounds(boxes);
    this.root.updateMatrixWorld(true);
    const world = transformBounds(local, this.root.matrixWorld);
    const wMin = new THREE.Vector3().fromArray(world.min);
    const wMax = new THREE.Vector3().fromArray(world.max);
    const center = wMin.clone().add(wMax).multiplyScalar(0.5);
    const diag = Math.max(wMin.distanceTo(wMax), 1e-3);
    this.snapControls(() => {
      const cam = this.activeCamera;
      const dir = cam.position.clone().sub(this.controls.target);
      if (dir.lengthSq() < 1e-12) dir.set(1, 1, 1);
      dir.normalize();
      const dist = (diag * 0.9) / Math.min(1, this.camera.aspect);
      this.controls.target.copy(center);
      this.camera.position.copy(center).addScaledVector(dir, dist);
      this.camera.updateProjectionMatrix();
      if (this.projection === "orthographic") {
        syncOrthoFromPerspective(this.orthoCamera, this.camera, center, Math.max(diagonalOf(this.bounds), diag));
      }
    });
    this.refreshTextures();
    this.requestRender();
  }

  /** The free view is about to lose its tilt: the timeline's camera keeps it. */
  private keepShot(): void {
    if (this.away) this.away.roll ??= this.rollDeg;
  }

  /** Enter Blender-style first-person Walk / Fly mode (Shift+~). */
  enterWalkMode(): void {
    if (this.walk.active || this.videoRender) return;
    if (this.projection === "orthographic" && !this.takeLens(true)) return; // a walk is in perspective
    this.takeView();
    if (this.riding) return; // the timeline keeps it
    const prevProjection = this.projection;
    if (this.projection === "orthographic") {
      this.setProjection("perspective");
      if (this.away) this.away.projection = prevProjection;
    }
    this.keepShot();
    const saved = {
      position: this.camera.position.clone(),
      target: this.controls.target.clone(),
      projection: prevProjection,
      rollDeg: this.rollDeg,
      distance: Math.max(this.camera.position.distanceTo(this.controls.target), diagonalOf(this.bounds) * 0.2),
    };
    this.rollDeg = 0;
    this.controls.enabled = false;
    this.gizmo.enabled = false;
    this.walk.enter(saved, diagonalOf(this.bounds));
    this.requestRender();
  }

  /** Make `position` looking at `target` (scene frame) the home view, and go there. */
  setHomeView(position: Vec3, target: Vec3, once = false): void {
    this.walk.cancel(); // or its end would undo this
    this.stopLooking();
    this.homeView = { position, target, once };
    this.fitCamera(true);
  }

  exitCamera(): void {
    if (this.look?.framed) return this.stopLooking();
    if (this.timelineView !== "camera") this.fitCamera(); // else the view is not the person's
  }

  /** No photo is selected, nor looked through. */
  clearSelection(): void {
    if (this.look && typeof this.look.camera !== "string") this.stopLooking();
    else this.interaction.clearSelection();
  }

  // --- Scene maintenance ----------------------------------------------------
  /** An item of a new id comes in: the last of the list, unless undo has a place for it, and no other's edits are its. */
  private enters(id: string): void {
    this.history.drop(itemEdits(id));
    if (!this.order.includes(id)) this.order.push(id);
  }

  /** An id is no item's any more, for good: what a person can bring back is no longer of it. */
  private leaves(id: string): void {
    this.history.drop(itemEdits(id));
    this.order = this.order.filter((other) => other !== id);
  }

  private list(layer: SceneLayer): void {
    this.byId.set(layer.id, layer);
    this.layers.push(layer);
    this.sortLayers();
  }

  private sortLayers(): void {
    const at = new Map(this.order.map((id, i) => [id, i]));
    this.layers = [...this.layers].sort((a, b) => at.get(a.id)! - at.get(b.id)!);
  }

  /** Put an item right before another in the Scene list, among those that are attached to the same (null: last). */
  orderItems(ids: readonly string[], before: string | null, record = true): void {
    if (before !== null && !this.order.includes(before)) return;
    const was = this.order, to = tree.moveBefore(was, ids, before);
    if (to.every((id, i) => id === was[i])) return;
    // Those that came since stay where they are, by what is before them.
    const put = (order: readonly string[]) => {
      const here = this.order;
      this.order = tree.putBack(order.filter((id) => here.includes(id)), here, here.filter((id) => !order.includes(id)));
      this.sortLayers();
    };
    put(to);
    if (record) this.history.push({ label: `Order ${this.nameOf(ids[0])}`, of: ids.map(itemEdits), undo: () => put(was), redo: () => put(to) });
    this.onChange?.();
  }

  /** What is selected one `down` or up in the list, among those that are attached to the same. */
  stepItems(down: boolean): void {
    if (this.selectedId === null) return;
    const parent = this.parentOf(this.selectedId), beside = this.order.filter((id) => this.byId.has(id) && this.parentOf(id) === parent);
    const ids = beside.filter((id) => this.picked.includes(id)), rest = beside.filter((id) => !ids.includes(id));
    const at = rest.filter((id) => beside.indexOf(id) < beside.indexOf(ids[down ? ids.length - 1 : 0])).length + (down ? 1 : -1);
    if (at >= 0 && at <= rest.length) this.orderItems(ids, rest[at] ?? null);
  }

  /** What `placeInList` takes: `parent` null is always a place. */
  canPlace(ids: readonly string[], parent: string | null): boolean {
    return ids.every((id) => this.parentOf(id) === parent || parent === null || this.canHost(parent, id));
  }

  /** A person puts items somewhere in the Scene list: attached to `parent` (null: to nothing), before the item `before` there. */
  placeInList(ids: readonly string[], parent: string | null, before: string | null): void {
    if (!this.canPlace(ids, parent)) return;
    this.together(`Move ${this.named(ids)} in the list`, () => {
      for (const id of ids) this.setParent(id, parent, { keys: true });
      this.orderItems(ids, before);
    });
  }

  /** The colour of an item's points if they have none: its own for as long as the scene is open, also back from undo. */
  private colorFor(id: string): number {
    const turn = this.colorTurns.get(id) ?? this.colorTurns.size;
    this.colorTurns.set(id, turn);
    return cloudColor(turn);
  }

  private attach(layer: SceneLayer): void {
    const first = this.counts(layer) && this.contentCount() === 0 && !this.inPlace.has(layer.id);
    if (!this.loading.has(layer.id)) this.enters(layer.id);
    this.list(layer);
    this.hang(layer);
    if (!isQuiet(layer)) this.onEvent?.({ type: "itemAdded", id: layer.id, label: layer.label });
    this.refreshScene(first);
  }

  /** Tell the host an item is all drawn, with its box; nothing when it was removed meanwhile. */
  private loaded(id: string): void {
    const layer = this.byId.get(id);
    if (layer instanceof TemporalLayer) {
      if (this.pendingPlaying.get(id) && layer.frameCount > 1) this.playingLayers.add(layer);
      this.alignTimelines(layer);
    }
    // Before itemLoaded, whose bounds include a placement held back.
    this.byItself(() => this.asOne(() => this.settleLoad(id, layer !== undefined)));
    if (layer && !isQuiet(layer)) this.onEvent?.({ type: "itemLoaded", id, bounds: this.boundsOf(layer) });
  }

  /**
   * Bring one layer of the item `item` up to the current display + asset state — the single
   * owner of "what the scene state is". Needed wherever a layer joins the scene
   * later than the state it must obey: an asset whose load finished after a toggle
   * moved, or a temporal frame that was hidden while one did. Idempotent, and cheap
   * to repeat: both layer kinds rebuild only what actually changed.
   */
  private syncLayerState(layer: SceneLayer, item: string): void {
    if (layer instanceof AssetLayer) layer.setRate(this.playbackFps);
    layer.setBoxVisible(this.opts.box);
    layer.setWireframe(this.wireframe);
    layer.setShaded(this.shaded);
    this.applyAppearance(layer, item);
  }

  /** Recompute bounds/helpers after a content change; only re-fit when asked
   * (so adding to an existing scene doesn't move the user's view). */
  private refreshScene(fit: boolean): void {
    this.recomputeBounds();
    this.rebuildHelpers(); // requests a render
    if (fit) {
      this.fitCamera(true);
    }
    this.refreshTextures();
    this.byItself(() => this.onChange?.());
  }

  /**
   * Every layer the scene actually DRAWS: the top-level layers, with a temporal item
   * replaced by its drawn frame. The kind filters below go through this, so a
   * sequence's frames — real layers nested inside it, invisible to a top-level kind
   * test — are reachable, while the frames waiting off-screen stay out of the
   * texture budget, the derived state flags and camera picking.
   */
  private drawnLayers(pane?: number): SceneLayer[] {
    return this.layers.flatMap((l) => (pane === undefined || this.shown(l, pane) ? drawnOf(l) ?? [] : []));
  }

  private reconstructionLayers(pane?: number): ReconstructionLayer[] {
    return this.drawnLayers(pane).filter(
      (l): l is ReconstructionLayer => l.kind === "reconstruction"
    );
  }

  /** Items the view can be fitted to: what is about the scene (a light, a camera…) is not,
   *  and a primitive waiting to be placed is not where it will be. */
  private contentCount(): number {
    return this.layers.filter((l) => this.counts(l)).length;
  }

  private counts(layer: SceneLayer): boolean {
    // A string of lights is put on something: what still loads is the content.
    const waits = this.loading.size > 0 && layer instanceof AssetLayer && !!layer.lightString;
    return !layer.aside && layer.kind !== "group" && !this.unplaced.has(layer.id) && !waits;
  }

  private lightLayers(): LightLayer[] {
    return this.layers.filter((l): l is LightLayer => l instanceof LightLayer);
  }

  private textLayers(): TextLayer[] {
    return this.layers.filter((l) => l instanceof TextLayer);
  }

  private shotLayers(): ShotLayer[] {
    return this.layers.filter((l) => l instanceof ShotLayer);
  }

  private assetLayers(): AssetLayer[] {
    return this.drawnLayers().filter((l): l is AssetLayer => l.kind === "asset");
  }

  /** Scene bounds in root space: each layer's local bounds under its own placement. */
  private recomputeBounds(): void {
    // The scene's extent is its content: a light or a camera may be well outside it.
    const parts = this.layers.filter((l) => !l.aside && !this.unplaced.has(l.id)).map(itemBounds).filter((b): b is Bounds => b != null);
    this.bounds = unionBounds(parts);
    const radius = Math.max(diagonalOf(this.bounds) / 2, 1e-9);
    this.lightLayers().forEach((l) => l.setSize(radius * 0.03));
    this.shotLayers().forEach((l) => l.setSize(radius * SHOT_REACH));
    this.splats?.setSceneScale(radius);
    this.placeFloor(); // the floor follows the scene's bottom
  }

  private rebuildHelpers(): void {
    if (this.pending) {
      this.pending.helpers = true;
      return;
    }
    disposeObject(this.grid);
    disposeObject(this.axes);
    this.axes = new THREE.AxesHelper(diagonalOf(this.bounds) * 0.5);
    this.axes.visible = this.showAxes;
    // Drawn after the grid, whose center lines it lies exactly on: at equal depth the
    // later draw wins, and the WebGPU renderer's own order would let the grid win.
    this.axes.renderOrder = 1;
    this.root.add(this.axes);
    this.grid = buildGrid(this.bounds);
    this.grid.visible = this.showGrid;
    this.root.add(this.grid);
    this.requestRender();
  }

  private refreshTextures(): void {
    this.root.updateMatrixWorld(true); // also refreshes each layer's matrixWorld
    this.reconstructionLayers().forEach((l) => l.refreshTextures(this.activeCamera.position));
  }

  private applyOrientation(): void {
    // COLMAP is +y down / +z forward; "upright" flips 180° about x to read y-up.
    this.root.rotation.set(this.orientation === "upright" ? Math.PI : 0, 0, 0);
    this.fitCamera(true);
  }

  /** `own`: the view's own pose too, while a person has the view elsewhere. */
  private fitCamera(own = false): void {
    const through = own && this.look?.framed && this.look.camera, { photo } = this.interaction;
    if (through || this.riding) this.stopLooking();
    this.root.updateMatrixWorld(true);
    const world = transformBounds(this.bounds, this.root.matrixWorld);
    const wMin = new THREE.Vector3().fromArray(world.min);
    const wMax = new THREE.Vector3().fromArray(world.max);
    const center = wMin.clone().add(wMax).multiplyScalar(0.5);
    const diag = wMin.distanceTo(wMax) || 1;
    this.camera.near = diag / 1000;
    this.camera.far = diag * 100;
    this.snapControls(() => {
      if (this.homeView) {
        // The home view is in the scene's frame; the root carries the Upright flip.
        this.camera.position.fromArray(this.homeView.position).applyMatrix4(this.root.matrixWorld);
        this.controls.target.fromArray(this.homeView.target).applyMatrix4(this.root.matrixWorld);
      } else {
        // The FOV is vertical, so a portrait screen (a phone) sees a narrower slice
        // across: back off by 1/aspect there to keep the scene's width in view too.
        const off = (diag * 0.6) / Math.min(1, this.camera.aspect);
        this.camera.position.set(center.x + off, center.y + off, center.z + off);
        this.controls.target.copy(center);
      }
      this.camera.updateProjectionMatrix();
      if (this.projection === "orthographic") {
        syncOrthoFromPerspective(this.orthoCamera, this.camera, this.controls.target, diag);
      }
    });
    if (own) Object.assign(this.roams ?? this.away ?? {}, this.pose());
    if (photo && through) this.interaction.selectPhoto(photo.layerId, photo.image);
    else if (through) this.lookThrough(through);
    this.requestRender();
  }

  /** The scene as the messages that rebuild it; `asRead`: its files named by the URLs they were read from, to be read again now. */
  manifest(asRead = false): SceneManifest {
    if (this.look) {
      const { camera, held, framed } = this.look, { sources, ...rest } = this.notLooking(() => this.manifest(asRead));
      return { ...rest, sources: held && framed ? [...sources, { type: "lookThrough", camera }] : sources };
    }
    const meta = new Map<string, ManifestItemSource>();
    const read = (id: string) => {
      const { from, name } = this.readFrom.get(id) ?? {};
      return typeof from === "string" ? { uri: from, name } : { model: from };
    };
    for (const l of this.layers) {
      if (l instanceof TemporalLayer) {
        meta.set(l.id, {
          id: l.id,
          source: l.source,
          frames: l.members.map((f) => ({ id: f.id, label: f.label, source: f.source, ...read(f.id) })),
        });
      } else {
        meta.set(l.id, { id: l.id, source: l.source, ...read(l.id) });
      }
    }
    // Saved, it opens with the timeline's camera, going from where it did.
    const save = () => buildSceneManifest(this.snapshot(), meta, asRead);
    return this.freed ? this.withView(this.freed, save) : save();
  }

  /**
   * Render the current viewpoint at `scale`× the on-screen resolution and hand the
   * resulting PNG (data URL) to `onSaveFile` to save. The 3D canvas
   * only (no UI overlay) is captured, with a fully transparent background (the
   * viewer background color is dropped). Guards against exceeding the GPU's max buffer.
   */
  async saveViewpoint(scale: number): Promise<void> {
    if (this.isRenderingVideo || !this.renderer) {
      return; // the drawing buffer is a video frame until encodeCameraPath is done
    }
    let png: string;
    try {
      png = await this.picture({ scale });
    } catch (err) {
      this.onError?.((err as Error).message);
      return;
    }
    this.onSaveFile?.(png, `viewpoint-${scale}x.png`);
  }

  /** What `capture` asks for, as a PNG data URL. */
  async picture(options: Omit<CaptureMsg, "type" | "requestId">): Promise<string> {
    const { camera, width, height, pane, samples, scale, transparent } = options;
    await this.cutting; // its order is not to be another picture's
    if ([camera, width, height, pane, samples].every((v) => v === undefined)) {
      await this.framesReady();
      this.followShot();
      if (!this.look?.blurs) return this.captureSorted(scale, transparent);
    }
    return this.still(options); // the mean of many drawings, perhaps
  }

  /** `capture`, once the splats it shows are sorted: a draw may only ask for that. */
  private async captureSorted(scale?: number, transparent?: boolean): Promise<string> {
    let png = this.capture(scale, transparent);
    this.settling = true;
    try {
      while (this.splats?.sorting(this.activeCamera)) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (!this.splats?.sorting(this.activeCamera)) png = this.capture(scale, transparent); // which may ask for another
      }
    } finally {
      this.settling = false;
    }
    return png;
  }

  /** While a capture waits for its splats' order the window stands still: its frames would hold that up. */
  private settling = false;

  /** The current view as a PNG data URL, ``scale`` times the view's size, on a transparent
   *  background (``transparent`` false: the viewport's). Throws when it cannot be drawn: no
   *  renderer yet, a camera-path video rendering, or too large for the GPU. */
  private capture(scale = 1, transparent = true): string {
    const renderer = this.renderer;
    if (!renderer) {
      throw new Error("The renderer is not up yet.");
    }
    if (this.videoRender) {
      throw new Error("A video is rendering."); // the drawing buffer is its frame
    }
    const maxDim = getGpuCaps(renderer).maxTextureSize;
    const w = Math.floor(window.innerWidth * scale);
    const h = Math.floor(window.innerHeight * scale);
    if (!(w >= 1 && h >= 1)) {
      throw new Error(`No image at scale ${scale}.`);
    }
    if (w > maxDim || h > maxDim) {
      throw new Error(`Image too large (${w}×${h}px); max ${maxDim}px per side — try a lower scale.`);
    }
    // Enlarge the drawing buffer (keeping CSS size, so layout doesn't jump), render,
    // then read it back with toDataURL() in the same task — on both backends the
    // canvas still holds this render then, not a stale frame.
    // For a transparent PNG drop the opaque scene.background and clear to alpha 0;
    // restore it afterwards so the live view keeps its background color.
    const prevRatio = renderer.getPixelRatio();
    const prevBackground = this.scene.background;
    renderer.setPixelRatio(scale); // what has a size in pixels grows with the picture
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    if (transparent) {
      this.scene.background = null;
      renderer.setClearColor(0x000000, 0);
    }
    const points = this.adaptPoints(1, this.viewRects()[0].height), { covered } = this;
    points.fit(this.activeCamera);
    this.cover(0);
    this.followShot(); // as it is by now, in the whole window
    this.draw(this.activeCamera);
    this.cover(covered.bottom, covered.right);
    points.restore();
    const png = renderer.domElement.toDataURL("image/png");
    this.scene.background = prevBackground;
    renderer.setPixelRatio(prevRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
    this.requestRender();
    return png;
  }

  /**
   * A PNG data URL taken with a camera item, or of the view at a size of its own (`capture` has the window's). With a
   * camera nothing of it depends on the window: what has a size in pixels has it in the picture's, at scale 1.
   * Without one, the view is as tall in it as in the window. In a split view each pane has the camera's size.
   */
  private async still({ pane, ...options }: Omit<CaptureMsg, "type" | "requestId">): Promise<string> {
    if (pane === undefined) return (await this.stills(options))[0];
    if (options.camera === undefined) throw new Error("A pane is captured with a camera.");
    if (!Number.isInteger(pane) || pane < 1 || pane > this.split) throw new Error(`No pane ${pane}.`);
    return (await this.stills(options, true))[pane - 1];
  }

  /** `apart`: each pane's picture, whole; else the one of all. */
  private async stills({ camera: id, width, height, scale = 1, transparent = true, samples }: Omit<CaptureMsg, "type" | "requestId" | "pane">, apart = false): Promise<string[]> {
    const shot = id === undefined ? undefined : this.shotOf(id);
    const [w, h] = sizeOf(shot?.settings.size ?? [window.innerWidth, window.innerHeight], width, height).map(Math.round);
    if (![w, h, scale].every((v) => Number.isFinite(v) && v > 0) || Math.min(w, h) * scale < 1) {
      throw new Error("A picture needs a width, a height and a scale.");
    }
    const seen = shot ? { camera: this.shotCamera(shot, w / h), timed: false, through: shot } : this.viewNow(), { camera, through } = seen;
    const size = shot ? this.sheet(w, h, true, apart) : { width: w, height: h, wide: w >= h };
    return this.offWindow({ ...size, ratio: scale, camera, timed: seen.timed, ownPixels: !!shot, ofView: !shot, whole: apart }, async (renderer) => {
      const { background } = this.scene;
      const points = this.readyPoints(camera, size, !!shot);
      if (transparent) {
        this.scene.background = null;
        renderer.setClearColor(0x000000, 0);
      }
      try {
        await this.renderSettled(camera, this.samplesNow(through, SAMPLES.picture, samples), through);
        // In the task that drew it: the canvas still has it.
        const canvas = renderer.domElement;
        return apart && this.paneCount > 1
          ? await cutOut(canvas, this.rectsIn(size.width, size.height).map((r) => [r.x, r.y, r.width, r.height].map((v) => Math.round(v * scale))))
          : [canvas.toDataURL("image/png")];
      } finally {
        points.restore();
        this.scene.background = background;
      }
    });
  }

  /** Take a picture with each of these cameras (each pane one of its own: `apart`), and hand them to `onSaveFile`: one
   *  as a .png, more as a .zip, as a host asks where to save each file, and a browser stops many downloads. */
  async renderCameras(cameras: readonly CameraRef[], { scale, transparent, apart }: { scale: number; transparent: boolean; apart: boolean }): Promise<void> {
    if (this.isRenderingVideo) return;
    const pictures = (this.pictures = { cancelled: false });
    let done!: () => void;
    this.picturesTaken = new Promise((resolve) => (done = resolve));
    const names = fileNames(cameras.map((c) => this.shotFor(c)?.label ?? "")), files: { name: string; data: string }[] = [];
    let problem = "";
    try {
      let size = 0;
      for (const [i, camera] of cameras.entries()) {
        this.onProgress?.("video", "Taking pictures", { phase: `${i + 1}/${cameras.length}`, fraction: (i + 1) / cameras.length });
        await yieldToPaint();
        const taken = await this.stills({ camera, scale, transparent }, apart);
        if (pictures.cancelled) return;
        files.push(...taken.map((data, k) => ({ name: `${names[i]}${taken.length > 1 ? `-${k + 1}` : ""}.png`, data })));
        size += taken.reduce((sum, data) => sum + data.length * 0.75, 0);
        if (size > MAX_ZIP) throw new Error(`These pictures are over ${MAX_ZIP / 1e6} MB together: choose fewer cameras, or a smaller size.`);
      }
      if (files.length === 1) this.onSaveFile?.(files[0].data, files[0].name);
      else if (files.length > 1) {
        const bytes = files.map(({ name, data }) => ({ name, data: Uint8Array.from(atob(data.slice(data.indexOf(",") + 1)), (c) => c.charCodeAt(0)) }));
        this.onSaveFile?.(await toDataUrl([await zip(bytes)], "application/zip"), "cameras.zip");
      }
    } catch (err) {
      problem = (err as Error).message;
    } finally {
      this.pictures = undefined;
      done();
      this.lastStep = 0; // what plays goes on from here
      this.onProgress?.("video", "Taking pictures", null);
      this.onChange?.();
    }
    if (problem) this.onError?.(problem); // last: the rest would hide it
  }

  private shotOf(camera: CameraRef): Shot {
    const shot = this.shotFor(camera);
    if (!shot) throw new Error(typeof camera === "string" ? `"${camera}" is not a camera.` : noPhoto(camera));
    return shot;
  }

  /** A three.js camera that sees what `shot` does. */
  private shotCamera(shot: Shot, aspect: number): ViewCamera {
    const { projection, fov, orthoHeight } = this.drawnShot(shot).settings, half = orthoHeight / 2;
    const { radius } = this.sceneSphere(), near = radius / 500, far = radius * 200;
    const camera = projection === "orthographic"
      ? new THREE.OrthographicCamera(-half * aspect, half * aspect, half, -half, near, far)
      : new THREE.PerspectiveCamera(fov, aspect, near, far);
    this.placeShot(camera, shot);
    return camera;
  }

  /** A camera as it is drawn now: where the timeline has it, turned to what it looks at, with the lens it has by now. */
  private drawnShot(shot: Shot): Pose & { settings: ShotSettings } {
    return this.asDrawn(() => ({ ...shot.pose(), settings: shot.settings }));
  }

  /** How many drawings a picture with `shot` is the mean of, as it is drawn now (lens.ts). */
  private samplesNow(shot: Shot | undefined, blurred: number, given?: number): number {
    return samplesOf(shot && this.drawnShot(shot), blurred, given);
  }

  /** Put `camera` where `shot` is now, with its field of view; returns the point at its focus. */
  private placeShot(camera: ViewCamera, shot: Shot): THREE.Vector3 {
    const { position, quaternion, settings } = this.drawnShot(shot);
    if (camera instanceof THREE.PerspectiveCamera && camera.fov !== settings.fov) {
      camera.fov = settings.fov;
      camera.updateProjectionMatrix();
    }
    camera.position.copy(position);
    camera.quaternion.copy(quaternion);
    const about = new THREE.Vector3(0, 0, -settings.focus).applyQuaternion(camera.quaternion).add(camera.position);
    if (camera instanceof THREE.OrthographicCamera) {
      // It sees the same from anywhere along its axis: from where the whole scene is before it, as Radix leaves out
      // the splats behind the eye.
      const { center, radius } = this.sceneSphere(), back = new THREE.Vector3(0, 0, 1).applyQuaternion(camera.quaternion);
      camera.position.addScaledVector(back, center.clone().sub(camera.position).dot(back) + 4 * radius);
    }
    return about;
  }

  /** The size of a drawing whose panes have this size each (slices: they share it), and how they lie. */
  private sheet(w: number, h: number, wide: boolean, whole = false): { width: number; height: number; wide: boolean } {
    const [columns, rows] = this.sliced && !whole ? [1, 1] : gridOf(this.split, wide);
    return { width: w * columns + PANE_GAP * (columns - 1), height: h * rows + PANE_GAP * (rows - 1), wide };
  }

  /** Ready `camera` and the points for a drawing of that size (offWindow). `ownPixels`: sizes in pixels are the
   *  drawing's; else what they are in the window grows with the view. */
  private readyPoints(camera: ViewCamera, { width, height }: { width: number; height: number }, ownPixels: boolean): ReturnType<Viewer["adaptPoints"]> {
    const view = this.viewRects(width, height)[0];
    if (camera instanceof THREE.PerspectiveCamera) {
      camera.aspect = view.width / view.height;
      camera.updateProjectionMatrix();
    } else resizeOrthoCamera(camera, view.width / view.height);
    const points = this.adaptPoints(ownPixels ? 1 : view.height / this.viewRects()[0].height, view.height);
    points.fit(camera);
    return points;
  }

  /** Whether a figure's animation or pictures are still being read: its item is there without them. */
  get isReading(): boolean {
    return this.loads.size > 0;
  }

  /** Whether a video, or a camera's picture, is being rendered. */
  get isRenderingVideo(): boolean {
    return (this.videoRender ?? this.pictures) !== undefined;
  }

  /** Stop what is being rendered; nothing is saved. */
  cancelVideo(): void {
    if (this.pictures) this.pictures.cancelled = true;
    if (this.videoRender) {
      this.videoRender.cancelled = true;
    }
  }

  /** Render a camera-path video and hand it to `onSaveFile` (Capture > Camera fly-through). */
  async renderCameraPath(video: CameraPathVideo): Promise<void> {
    if (this.isRenderingVideo) return; // one at a time
    await this.saveVideo(() => this.encodeCameraPath(video), "camera-path");
  }

  private async saveVideo(encode: () => Promise<EncodedVideo | null>, name: string): Promise<void> {
    try {
      const result = await encode();
      if (result) this.onSaveFile?.(result.dataUrl, `${name}.${result.extension}`);
    } catch (err) {
      this.onError?.(`Video render failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Render a video flying through a reconstruction's cameras; null when cancelled, throws when it
   * cannot be rendered. Frames are the cameras' own views (their pose and vertical FOV,
   * unless `fov` overrides it; principal point assumed centered) at `scale`× the
   * first camera's image size (each pane of a split view),
   * drawn with a camera of its own so the interactive view is left as it was.
   * Frustums and their images are hidden meanwhile: at a camera's own pose, its
   * image plane would fill the frame. Progress goes to `onProgress`, and to `onFrame`.
   */
  async encodeCameraPath(
    video: CameraPathVideo,
    onFrame?: (frame: number, frames: number) => void
  ): Promise<EncodedVideo | null> {
    const layer = this.byId.get(video.itemId);
    this.filmRenderer();
    if (!(layer instanceof ReconstructionLayer) || layer.cameraCount === 0) {
      throw new Error(`"${video.itemId}" is not a reconstruction with cameras.`);
    }
    const cameras = orderCameras(layer.data.cameras);
    this.root.updateMatrixWorld(true); // also refreshes layer.object.matrixWorld
    const keys = cameras.map((c) => cameraPose(c, layer.object.matrixWorld, DEFAULT_FOV));
    const frames = samplePath(keys, video.framesPerCamera, video.loop);
    const w = even(cameras[0].width * video.scale);
    const h = even(cameras[0].height * video.scale);
    const size = this.sheet(w, h, window.innerWidth >= window.innerHeight);
    const camera = new THREE.PerspectiveCamera(DEFAULT_FOV, w / h, this.camera.near, this.camera.far);
    // Frustums and their images are hidden meanwhile: at a camera's own pose, its image plane would fill the frame.
    const frustums = this.reconstructionLayers().map((l) => l.cameras.object);
    const frustumsShown = frustums.map((o) => o.visible);
    const points = this.adaptPoints(h / this.viewRects()[0].height, h);
    const played = this.timeline.playing ? this.timeline.time : undefined;
    frustums.forEach((o) => (o.visible = false));
    try {
      return await this.film({ ...size, fps: video.fps, frames: frames.length, camera, onFrame }, (i) => {
        if (played !== undefined) this.timeline.seek(played + i / video.fps);
        camera.position.copy(frames[i].position);
        camera.quaternion.copy(frames[i].quaternion);
        camera.fov = video.fov ?? frames[i].fov;
        camera.updateProjectionMatrix();
        points.fit(camera);
      });
    } finally {
      if (played !== undefined) this.timeline.seek(played);
      points.restore();
      frustums.forEach((o, i) => (o.visible = frustumsShown[i]));
      this.requestRender();
    }
  }

  /** Render the timeline as a video and hand it to `onSaveFile` (Capture > Timeline). */
  async renderTimeline(video: TimelineVideoOptions): Promise<void> {
    if (this.isRenderingVideo) return; // one at a time
    await this.saveVideo(() => this.encodeTimeline(video), "timeline");
  }

  /**
   * Render a video of the scene's timeline, from its start to its end, once; null when cancelled, throws when
   * it cannot be rendered. It is the current view, as tall in the frame as in the window, or what the timeline's
   * camera makes of it, or with `camera` that item's, which the timeline may move. The frame at the end is left out: it is the first one again, and a loop would stop on it.
   */
  async encodeTimeline(
    { camera: id, width: givenWidth, height: givenHeight, fps = TIMELINE_VIDEO_DEFAULTS.fps, samples }: TimelineVideoOptions,
    onFrame?: (frame: number, frames: number) => void
  ): Promise<EncodedVideo | null> {
    const { timeline } = this.timeline;
    this.filmRenderer();
    if (!timeline) throw new Error("The scene has no timeline.");
    const fixed = id === undefined ? undefined : this.shotOf(id), shot = fixed ?? this.starAt(0); // whose size it has
    const [width, height] = shot
      ? sizeOf(shot.settings.size, givenWidth, givenHeight)
      : [givenWidth ?? TIMELINE_VIDEO_DEFAULTS.width, givenHeight ?? TIMELINE_VIDEO_DEFAULTS.height];
    if (![width, height, fps].every((v) => Number.isFinite(v) && v >= 1)) {
      throw new Error("A video needs a width, a height and an fps.");
    }
    const [w, h] = [even(width), even(height)];
    const size = shot ? this.sheet(w, h, true) : { width: w, height: h, wide: width >= height };
    const { time, playing } = this.timeline;
    const cameras = new Map<Shot | undefined, ViewCamera>();
    const cameraOf = (its: Shot | undefined) => {
      const eye = cameras.get(its) ?? (its ? this.shotCamera(its, w / h) : this.timelineCamera());
      cameras.set(its, eye);
      return eye;
    };
    const camera = cameraOf(shot);
    const now = performance.now();
    let points: ReturnType<Viewer["adaptPoints"]> | undefined;
    try {
      await this.simulated(timeline.duration);
      const frames = Math.max(1, Math.round(timeline.duration * fps));
      return await this.film({ ...size, fps, frames, camera, onFrame, samples, timed: !shot, ownPixels: !!shot }, (i) => {
        points ??= this.readyPoints(camera, size, !!shot);
        this.timeline.seek(i / fps);
        const its = fixed ?? (shot && (this.star ?? shot)), eye = cameraOf(its);
        if (its) {
          this.placeShot(eye, its); // where it is by now
          points.fit(eye);
        }
        // What plays by itself goes on at its own pace, by the video's clock.
        const steps = Math.ceil(this.playbackFps / fps);
        for (let k = 1; k <= steps; k++) this.advancePlayback(now + (1000 * (i + k / steps)) / fps);
        return { camera: eye, shot: its };
      });
    } finally {
      points?.restore();
      for (const other of cameras.values()) this.splats?.endVideo(other);
      this.lastStep = 0; // the window's clock again
      this.timeline.play(playing);
      this.seekTimeline(time);
      this.onChange?.();
    }
  }

  /** The renderer a video can be drawn with; throws while there is none, or another video has it. */
  private filmRenderer(): WebGPURenderer {
    if (this.videoRender) throw new Error("A video is already rendering.");
    if (!this.renderer) throw new Error("The renderer is not up yet.");
    return this.renderer;
  }

  /** Draw `frames` frames, each once `place(i)` made the scene and the camera ready (or gave another), into a video; null when
   *  cancelled. */
  private async film(
    { fps, frames, onFrame, samples, ...drawing }: OffWindow & { fps: number; frames: number; samples?: number; onFrame?: (frame: number, frames: number) => void },
    place: (i: number) => { camera: ViewCamera; shot?: Shot } | void
  ): Promise<EncodedVideo | null> {
    try {
      return await this.offWindow(drawing, (renderer, render) => encodeVideo(
        renderer.domElement,
        frames,
        fps,
        async (i) => {
          this.onProgress?.("video", "Rendering video", { phase: `Frame ${i + 1}/${frames}`, fraction: (i + 1) / frames });
          onFrame?.(i + 1, frames);
          const { camera, shot }: { camera: ViewCamera; shot?: Shot } = place(i) ?? drawing;
          await this.renderSettled(camera, this.samplesNow(shot, SAMPLES.video, samples), shot);
        },
        () => render.cancelled
      ));
    } finally {
      this.onProgress?.("video", "Rendering video", null);
      this.onChange?.(); // clears the progress status
    }
  }

  /** Have the canvas for `shoot`, at a size of its own: until it is done, the window is not drawn. */
  private async offWindow<T>(
    { width, height, wide, camera, ratio = 1, timed = false, ownPixels = false, ofView = false, whole = false }: OffWindow,
    shoot: (renderer: WebGPURenderer, render: { cancelled: boolean }) => Promise<T>
  ): Promise<T> {
    const renderer = this.filmRenderer();
    const maxDim = getGpuCaps(renderer).maxTextureSize, [w, h] = [width, height].map((v) => Math.floor(v * ratio));
    if (w > maxDim || h > maxDim) {
      throw new Error(`Too large (${w}×${h}px); max ${maxDim}px per side — try a smaller size or scale.`);
    }
    const render = (this.videoRender = {
      cancelled: false, split: this.split, wide, sliced: this.sliced && !whole, at: this.splitAt, timed: timed ? camera : undefined, ownPixels, ofView,
    });
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    try {
      return await shoot(renderer, render);
    } finally {
      this.splats?.endVideo(camera);
      this.dropAverager();
      this.videoRender = undefined;
      this.onResize(); // the window's size again, whatever it and the split became meanwhile
    }
  }

  /**
   * For a render at `renderScale`× the on-screen pixel size (by height): swap every
   * point cloud's material for one sized by the cloud's own spacing (PointCloud.adapt),
   * so the render fills in instead of thinning out at its higher resolution. Each
   * cloud is never drawn thinner than it looks on screen. `fit` sizes the points for
   * a camera; `restore` puts the live materials back. A no-op when adaptive
   * sizing is off.
   */
  private adaptPoints(renderScale: number, height: number): { fit(camera: ViewCamera): void; restore(): void } {
    const swapped: { fit(camera: ViewCamera): void; restore(): void }[] = [];
    if (this.adaptivePointSize) {
      this.root.updateMatrixWorld(true);
      const adapt = (object: THREE.Object3D, scale = 1) => {
        if (!(object instanceof PointCloud)) {
          return;
        }
        let spacing = this.pointSpacing.get(object.points);
        if (spacing === undefined) {
          spacing = estimatePointSpacing(object.points.getAttribute("position").array);
          this.pointSpacing.set(object.points, spacing);
        }
        const adaptive = object.adapt(spacing * scale * object.matrixWorld.getMaxScaleOnAxis());
        const minPx = object.pointSize * renderScale;
        // Cap: a point at the lens at most 1/20 of the frame height.
        const maxPx = Math.max(minPx, height / 20);
        swapped.push({ fit: (camera) => adaptive.fit(camera, minPx, maxPx), restore: adaptive.restore });
      };
      this.root.traverse((object) => adapt(object));
      for (const l of this.layers) {
        if (!(l instanceof TemporalLayer)) continue;
        // The frames it may play meanwhile, which hang nowhere until they are drawn.
        for (const { object } of l.frames) {
          if (object.parent) continue;
          object.updateMatrixWorld(true);
          object.traverse((o) => adapt(o, l.object.matrixWorld.getMaxScaleOnAxis()));
        }
      }
    }
    return {
      fit: (camera) => swapped.forEach((s) => s.fit(camera)),
      restore: () => swapped.forEach((s) => s.restore()),
    };
  }

  /** The view has cut to another camera, and was not drawn since; `cutting`: that waits for the splats' order. */
  private cut = false;
  private cutting?: Promise<void>;

  /** Whether the window keeps its last picture for now. Where splats are sorted later, the first one after a cut would have
   *  them in the order of the camera before: it waits for its own. */
  private holdsCut(): boolean {
    if (this.cutting || !this.cut) return !!this.cutting;
    this.cut = false;
    if (!this.splats?.sortsLater) return false;
    this.cutting = this.sortNow(this.activeCamera).catch(() => undefined).then(() => {
      this.splats?.sortAsNeeded();
      this.cutting = undefined;
      this.requestRender();
    });
    return true;
  }

  /** Have the splats in the order of each pane as `camera` sees it: worked out before the first wait, with the scene and the
   *  camera as they are now. */
  private async sortNow(camera: THREE.Camera): Promise<void> {
    const back = this.showTimeline(camera);
    let sorted: Promise<void>;
    try {
      camera.updateMatrixWorld();
      this.root.updateMatrixWorld();
      this.gatherSplats(); // what is there at this time
      sorted = this.splats!.sortFor(camera, (pane) => {
        this.enterPane(pane);
        if (this.physics.apart) this.root.updateMatrixWorld();
      });
    } finally {
      this.leavePanes();
      back();
    }
    await sorted;
  }

  /** How many wait for `framesReady`. */
  private awaited = 0;

  /** Resolves once every video item shows its frame for now, where the timeline has it: a decoder gives it later. What
   *  plays stands still meanwhile, or that frame would be another one by then. */
  async framesReady(camera: THREE.Camera = this.activeCamera): Promise<void> {
    this.awaited++;
    try {
      await this.simulated(this.timeline.time);
      this.showTimeline(camera)(); // asks for them; where an item is in its animation is not taken back
      await Promise.all(this.layers.map((l) => (l instanceof AssetLayer ? l.ready() : undefined)));
    } finally {
      this.awaited--;
    }
  }

  /** Render `camera`'s view, in each pane of a split, as the timeline has it; `sample`: as one drawing of many. */
  private draw(camera: THREE.Camera, live = false, sample?: Sample): void {
    if (this.paths) {
      if (live) this.updatePaths();
      this.paths.group.visible = live;
    }
    const back = this.showTimeline(camera);
    for (const l of this.layers) if (l instanceof AssetLayer) l.lightString?.update();
    const eye = camera.position.clone(); // not where on the lens it is drawn from
    const toMiddle = sample && this.toLensPoint(camera, sample);
    try {
      this.drawPanes(camera, live, eye);
    } finally {
      toMiddle?.();
      back();
    }
  }

  private get onWebGPU(): boolean {
    return (this.renderer?.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true;
  }

  private toLensPoint(camera: THREE.Camera, { index, shot }: Sample): () => void {
    const { x, y } = this.renderer!.getSize(new THREE.Vector2()), view = this.viewRects(x, y)[0], ratio = this.renderer!.getPixelRatio();
    return toLensPoint(camera, lensPoint(index), shot && lensOf(shot.settings), { width: view.width * ratio, height: view.height * ratio });
  }

  /** Add `count` drawings of `camera`'s view, through the lens of `shot`, to the mean of them, and draw that. */
  private drawMean(camera: THREE.Camera, count: number, shot: Shot | undefined, live = false): void {
    const averager = (this.averager ??= new Averager(this.renderer!));
    this.splats?.holdOrder(true); // from any point of the lens it is the one from its middle
    try {
      for (let i = 0; i < count; i++) averager.add(() => this.draw(camera, live, { index: averager.count, shot }));
    } finally {
      this.splats?.holdOrder(false);
    }
    averager.show();
  }

  /** While nothing changes, the view through a camera that blurs gets there over the next frames. */
  private refine(): void {
    if (this.look?.blurs && this.renderer && (this.averager?.count ?? 0) < SAMPLES.picture) {
      this.drawMean(this.activeCamera, 2, this.lookedThrough, true);
    }
  }

  private dropAverager(): void {
    this.averager?.dispose();
    this.averager = undefined;
  }

  /** Whether something was ever cut: materials have to be given their sides back, those not drawn just then as well. */
  private sectioned = false;

  /** Give the materials of all that a section may cut what that takes. */
  private bindSections(): void {
    const used = this.sectionsUsed();
    this.sectioned ||= used.length > 0;
    if (this.sectioned) for (const { id, object } of this.cuttable()) this.sections.bind(object, used.some((s) => this.cuts(s, id)));
  }

  /** How each item is coloured by data, by its id, and the panes that show it, as last drawn. */
  private painted = new Map<string, Paint & { panes: number[] }>();

  /** Have the items in the colours of their data, as `camera` sees them. */
  private paint(camera: THREE.Camera): void {
    const paints = new Map<THREE.Object3D, Paint>();
    this.painted = new Map();
    for (const [id, { object, ...paint }] of this.paintsFor(camera)) {
      this.data.bind(object);
      paints.set(object, paint);
      const layer = this.byId.get(id)!; // as the timeline has it now
      this.painted.set(id, { ...paint, panes: Array.from({ length: this.split }, (_, pane) => pane).filter((pane) => this.shown(layer, pane)) });
    }
    this.data.show(paints, this.root, camera);
  }

  /** What each item that is coloured by data is coloured with. Those that share a range have it from the lowest value to the
   *  highest of all of them, hidden ones too: showing one changes no other's colours. */
  private paintsFor(camera: THREE.Camera): Map<string, Paint & { object: THREE.Object3D }> {
    const out = new Map<string, Paint & { object: THREE.Object3D }>();
    const shared = new Map<string, { range: [number, number]; ids: string[] }>();
    for (const { id, object } of this.cuttable()) {
      const { colorBy: by, colorMap: map, colorRange } = this.lookOf(id), name = valueOf(by), drawn = drawnOf(this.byId.get(id)!);
      if (!by || (name !== undefined && !valuesIn(drawn).has(name))) continue;
      if (drawn instanceof ReconstructionLayer && !drawn.points?.visible) continue;
      const own = Array.isArray(colorRange) ? colorRange : this.rangeIn(id, by, camera);
      out.set(id, { object, by, map, range: own ?? [0, 1] });
      if (colorRange !== "shared") continue;
      const key = JSON.stringify(by), all = shared.get(key) ?? { range: [Infinity, -Infinity], ids: [] };
      shared.set(key, { range: own ? [Math.min(all.range[0], own[0]), Math.max(all.range[1], own[1])] : all.range, ids: [...all.ids, id] });
    }
    for (const { range, ids } of shared.values()) if (range[0] <= range[1]) for (const id of ids) out.get(id)!.range = range;
    return out;
  }

  /** What the colours stand for in each pane, as last drawn. */
  legends(): Legend[][] {
    if (!this.ui.legend) return [];
    return Array.from({ length: this.split }, (_, pane) => {
      const rows = new Map<string, Legend>();
      for (const [id, { by, map, range, panes }] of this.painted) {
        const layer = this.byId.get(id);
        if (by === "normal" || !layer || !panes.includes(pane)) continue;
        const values = valuesIn(layer).get(valueOf(by) ?? ""), classes = map === "classes" ? classesIn(values, CLASSES_NAMED) : undefined;
        const key = JSON.stringify([by, map, classes ?? range]);
        const row = rows.get(key) ?? { by, map, range, classes, of: [] };
        row.of.push(layer.label);
        rows.set(key, row);
      }
      return [...rows.values()];
    });
  }

  /** Points of what items hold (`pointsMeasured`). */
  private readonly measured = new WeakMap<SceneLayer, THREE.Vector3[]>();

  /** Points of what is in an item, in the frame of its `carrier`: of all it has, once, or, where that changes shape, the
   *  corners of its box as it is now. */
  private pointsMeasured(layer: SceneLayer, drawn: SceneLayer, carrier: THREE.Object3D): THREE.Vector3[] {
    const kept = this.measured.get(layer);
    if (kept) return kept;
    const asset = drawn instanceof AssetLayer ? drawn : undefined;
    const own = asset?.figure || asset?.physics ? null : ownPointsOf(drawn);
    if (!own?.length) return sampleOf(cornersOf(asset?.physics?.extent() ?? drawn.bounds()));
    const toCarrier = carrier.matrixWorld.clone().invert().multiply(drawn.object.matrixWorld); // a body may have moved already
    const points = sampleOf(own).map((p) => p.applyMatrix4(toCarrier));
    this.measured.set(layer, points);
    return points;
  }

  /** The values that the ends of an item's colours stand for now. */
  rangeShown(id: string): [number, number] {
    return this.asDrawn(() => this.paintsFor(this.activeCamera).get(id)?.range ?? [0, 1]);
  }

  /** Where the values that items were given are from, by item (setValues). */
  private readonly valueFiles = new Map<string, { uri: string; name: string }>();

  /** An item's frames that can be coloured by values. */
  private valued(id: string): (AssetLayer | ReconstructionLayer)[] {
    const layer = this.byId.get(id);
    return (layer instanceof TemporalLayer ? layer.frames : [layer]).filter((l) => l instanceof AssetLayer || l instanceof ReconstructionLayer);
  }

  /** Whether an item can be given the values of a file, which are then to be read by `setValues`. */
  async fitsValues(id: string, name: string, file: Blob): Promise<boolean> {
    const bytes = new Uint8Array(await file.arrayBuffer()), counts = this.valued(id).flatMap((l) => l.valueCounts);
    return counts.length > 0 && valuesFrom(bytes, name, counts).then(() => true, () => false);
  }

  /** Give an item values to be coloured by from a file beside its own (null: none any more). The last one asked for wins; one
   *  that cannot be read, or is not of this item, leaves it as it was. A person's are shown at once. */
  async setValues(id: string, uri: string | null, name = uri === null ? "" : urlName(uri), record = true): Promise<void> {
    const key = `values:${id}`, token: Held = { stop: new AbortController() };
    const frames = this.valued(id).filter((l) => l.valueCounts.length > 0); // a sequence may have some that take none
    this.loads.get(key)?.stop?.abort();
    this.loads.set(key, token);
    // A scene keeps the file that it names though it cannot be read now: saved again, it still has it.
    if (!record && uri !== null && frames.length > 0 && !this.valueFiles.has(id)) this.valueFiles.set(id, { uri, name });
    let given: Values[] | null = null, error: unknown;
    try {
      const counts = frames.flatMap((l) => l.valueCounts);
      if (counts.length === 0) throw new Error("only meshes, points, splats and reconstructions can be given values");
      if (uri !== null) given = await valuesFrom(await fetchBytesWithProgress(uri, undefined, token.stop!.signal), name, counts);
    } catch (e) {
      error = e;
    }
    if (this.loads.get(key) !== token) return; // another was asked for since, or the item is gone
    this.loads.delete(key);
    if (error === undefined) {
      let at = 0;
      const before = this.valueFiles.get(id) ?? null, layer = this.byId.get(id)!;
      for (const l of frames) l.giveValues(given && given.slice(at, (at += l.valueCounts.length)));
      if (uri === null) this.valueFiles.delete(id);
      else this.valueFiles.set(id, { uri, name });
      this.valueRanges.delete(layer);
      if (record) this.together(`Values of ${layer.label}`, () => {
        const give = (file: { uri: string; name: string } | null) => () => void this.setValues(id, file?.uri ?? null, file?.name, false);
        this.history.push({ of: itemEdits(id), label: `Values of ${layer.label}`, undo: give(before), redo: give(uri === null ? null : { uri, name }) });
        const [first] = given?.[0] ?? [];
        if (first) this.setAppearance(id, { colorBy: { value: first[0] }, colorRange: null, colorMap: areClasses(...first) ? "classes" : "viridis" });
      });
      this.requestRender();
    }
    this.onChange?.();
    if (error !== undefined) this.onError?.(`${name || "Values"}: ${error instanceof Error ? error.message : String(error)}`); // last: a change hides it
  }

  private readonly valueRanges = new WeakMap<SceneLayer, Map<string, [number, number] | null>>();

  /** The values in an item, without its strays: of its file, one range for all the frames of a sequence. Null: there are none. */
  private rangeIn(id: string, by: ColorBy, camera: THREE.Camera): [number, number] | null {
    const layer = this.byId.get(id)!, drawn = drawnOf(layer), name = valueOf(by);
    if (!drawn || by === "normal") return null;
    if (name !== undefined) {
      const known = this.valueRanges.get(layer) ?? new Map<string, [number, number] | null>();
      this.valueRanges.set(layer, known);
      if (!known.has(name)) known.set(name, rangeOfValues(this.valued(id).flatMap((l) => l.valuesOf(name))));
      return known.get(name)!;
    }
    const carrier = drawn === layer ? this.carrierOf(layer) : drawn.object;
    for (const o of [drawn.object, carrier]) o.updateWorldMatrix(true, false);
    const points = this.pointsMeasured(layer, drawn, carrier);
    const seen = this.root.matrixWorld.clone().invert(); // the scene's height, or the depth in the camera's view
    if (by === "depth") seen.copy(camera.matrixWorldInverse);
    seen.multiply(carrier.matrixWorld);
    const values = points.map((p) => p.clone().applyMatrix4(seen)).map(({ y, z }) => (by === "depth" ? -z : -y));
    return rangeOf(by === "depth" ? values.filter((v) => v > 0) : values, 1e-4 * this.sceneSphere().radius);
  }

  /** Have the sections of a pane cut what is drawn next, or asked for, as they are now. */
  private cutPane(pane: number): void {
    const used = this.sectionsUsed();
    for (const l of used) l.object.updateWorldMatrix(true, false);
    const here = (id: string) => used.reduce((bits, s, i) => bits | (this.shown(s, pane) && this.cuts(s, id) ? 1 << i : 0), 0);
    this.sections.show(used.map((l) => l.cut), new Map(used.length > 0 ? this.cuttable().map(({ id, object }) => [object, here(id)]) : []));
  }

  /** What sections can cut and data can colour, by its item: not what is about the scene, nor frustums or strings of lights. */
  private cuttable(): { id: string; object: THREE.Object3D }[] {
    return this.drawnLayers().flatMap((l) => {
      const object = l instanceof ReconstructionLayer ? l.points : l instanceof AssetLayer && !l.lightString ? l.object : undefined;
      return object ? [{ id: this.itemOf(l.id), object }] : [];
    });
  }

  /** Whether a section is to cut an item: by itself, or in a group. */
  private cuts({ settings: { items } }: SectionLayer, id: string): boolean {
    return !items || this.withGroups(items).includes(id);
  }

  /** The first of those that some pane shows, once they have a place. */
  private sectionsUsed(): SectionLayer[] {
    return this.sectionLayers().filter((l) => this.shown(l) && !this.unplaced.has(l.id)).slice(0, MAX_SECTIONS);
  }

  private sectionLayers(): SectionLayer[] {
    return this.layers.filter((l) => l instanceof SectionLayer);
  }

  /** Unlit, nothing has a shadow. */
  private casts(l: LightLayer): boolean {
    return this.shaded && this.shown(l) && l.settings.castShadow;
  }

  /** Have the scene as `pane` shows it, until `leavePanes`. */
  private enterPane(pane: number): void {
    if (this.physics.apart) this.placePhysics(pane);
    // But a light: in another pane, it is there at no strength (SceneLighting.update).
    for (const l of this.layers) if (l.kind !== "light") l.object.visible = this.shown(l, pane);
    this.cutPane(pane);
  }

  private leavePanes(): void {
    for (const l of this.layers) l.object.visible = l.kind === "light" ? l.visible : this.shown(l);
    if (this.physics.apart) this.placePhysics(0);
  }

  /** Hand the drawer the splats that each pane shows: all first, as they share the GPU arrays. */
  private gatherSplats(): void {
    const panes = Array.from({ length: this.paneCount }, (_, pane) => {
      this.enterPane(pane);
      const objects = splatsIn(this.root);
      return { objects, cuts: this.sections.keyOf(objects) };
    });
    // A hidden section counts: the timeline may show and hide it, which is not to sort the splats anew.
    this.splats?.gather(panes, this.sectionLayers().length > 0 || [...this.looks.values()].some((l) => l.colorBy) || this.lightLayers().some((l) => this.casts(l)), this.physics.apart);
  }

  private drawPanes(camera: THREE.Camera, live: boolean, eye: THREE.Vector3): void {
    const renderer = this.renderer!;
    camera.updateMatrixWorld(); // the timeline or a video's path has moved it; what faces it reads where it is
    const count = this.paneCount;
    const panes = [...Array(count).keys()];
    const lights = this.lightLayers();

    // A photo's own frustum would fill its picture.
    const { videoRender } = this, ofView = !videoRender || videoRender.ofView;
    const through = videoRender?.ownPixels || (this.look?.held && ofView);
    for (const l of this.reconstructionLayers()) l.cameras.hideAt(through ? l.object.worldToLocal(eye.clone()) : null, 1e-4 * diagonalOf(this.bounds));

    const environments = panes.map((pane) => this.environmentInUse(pane));
    const mixed = this.mixEnvironments(environments);
    const maps = mixed ? environments.map((e) => this.bakedOf(e)) : [];
    const splats = this.splats;
    this.gatherSplats();
    this.bindSections();
    this.paint(camera);
    if (lights.some((l) => this.casts(l))) this.shadows ??= new LightShadows(this.scene, this.sections);
    const { center } = this.sceneSphere();
    const { x: width, y: height } = renderer.getSize(new THREE.Vector2());
    const rects = this.rectsIn(width, height), views = this.viewRects(width, height);
    const selected = this.byId.get(this.selectedId ?? ""), moves = live ? this.movable() : [];
    if (moves.length > 1 && !this.gizmo.dragging) { // where the timeline has them now
      this.pivot.position.copy(this.middleOf(moves));
      this.pivot.quaternion.identity();
      this.pivot.scale.setScalar(1);
      this.pivot.updateMatrix();
      this.pivot.updateWorldMatrix(false, false);
    }

    // A text keeps its size on screen, so in any other picture its share of it; in a camera item's, its size there.
    const tall = videoRender?.ownPixels ? views[0].height : ofView ? this.textHeight() : this.viewRects()[0].height;
    const ratio = (views[0].height * renderer.getPixelRatio()) / tall;

    if (count > 1 && !live && this.scene.background !== null) {
      // Between the panes, where on screen the stylesheet draws lines.
      renderer.setClearColor(this.backgroundColor(), 1);
      renderer.clear();
    }
    const background = this.scene.background;
    if (mixed && background !== null) this.scene.background = this.backgroundColor(); // where no sky is shown
    for (const pane of panes) {
      if (count > 1) {
        const r = rects[pane];
        renderer.setScissorTest(true);
        const view = views[pane];
        renderer.setViewport(view.x, view.y, view.width, view.height);
        renderer.setScissor(r.x, r.y, r.width, r.height);
        intoTarget(renderer, view, r);
        // Each pane clears its own part, but WebGPU a whole target: once.
        renderer.autoClearColor = renderer.autoClearDepth = pane === 0 || !renderer.getRenderTarget() || !this.onWebGPU;
        this.enterPane(pane);
      }
      if (mixed) {
        // A transparent capture has no backdrop.
        this.paneEnvironments!.show(this.scene, maps[pane], background !== null && this.showsSky(environments[pane]));
        this.turnEnvironment(maps[pane], environments[pane]);
      }
      // Never in a capture.
      this.gizmo.getHelper().visible = this.gizmo.object !== undefined && moves.some((l) => this.shown(l, pane)) && !this.movesEye();
      if (this.paths) this.paths.item.visible = !!selected && this.shown(selected, pane);
      const here = lights.filter((l) => this.shown(l, pane));
      this.bullets.show(live ? this.physics.shots.filter((shot) => shot.pane === pane) : []);
      this.lighting.update(lights, center, live && this.lightMarkers, (l) => here.includes(l));
      for (const l of this.sectionLayers()) l.showMarker(live);
      for (const l of this.shotLayers()) l.showMarker(live && !(this.look?.held && l.id === this.look.camera)); // around the eye
      this.poseTexts(camera, pane, tall, ratio);
      for (const l of this.layers) if (l instanceof AssetLayer) l.face(camera);
      splats?.show(pane);
      if (this.shadows) {
        const casting = lights.filter((l) => this.casts(l) && l.shining.visible);
        this.shadows.update(renderer, this.root, lights, casting, casting.filter((l) => here.includes(l)), splats?.visible ?? new Map(), (o) => splats?.holds(o) ?? false);
        this.lighting.bindShadows(here);
      }
      renderer.render(this.scene, camera);
    }
    this.scene.background = background;
    this.leavePanes();
    if (count > 1) {
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, width, height);
      intoTarget(renderer, { x: 0, y: 0, width, height });
      renderer.autoClearColor = renderer.autoClearDepth = true;
    }
  }

  /** Ready the scene for panes under `environments`; whether they differ. */
  private mixEnvironments(environments: (EnvironmentLayer | undefined)[]): boolean {
    const mixed = environments.some((e) => e !== environments[0]);
    if (mixed) {
      this.paneEnvironments ??= new PaneEnvironments(this.bakedEnv!);
      this.paneEnvironments.bind(this.root);
    } else if (this.paneEnvironments) {
      this.paneEnvironments.release(this.scene);
      this.paneEnvironments = undefined;
      this.turnEnvironment(this.bakedEnv!, environments[0]);
    }
    return mixed;
  }

  /**
   * Draw `camera`'s view. On the WebGL2 backend splats are sorted per viewpoint on a
   * worker, so a first draw from a new viewpoint uses the previous order: sort every
   * pane's and draw again. WebGPU sorts within the frame, so its first draw is already settled.
   * With more than one of `samples` it is the mean of so many, through the lens of `shot`.
   */
  private async renderSettled(camera: THREE.Camera, samples = 1, shot?: Shot): Promise<void> {
    await this.cutting;
    await this.framesReady(camera);
    this.draw(camera);
    if (this.splats?.sortsLater) {
      await this.sortNow(camera);
      if (samples === 1) this.draw(camera);
    }
    if (samples === 1) return;
    this.averager?.reset();
    this.drawMean(camera, samples, shot);
  }

  private onResize(): void {
    if (this.videoRender) {
      return; // the drawing buffer is the video's size; encodeCameraPath restores it after
    }
    this.fitAspect();
    this.renderer?.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    this.renderer?.setSize(window.innerWidth, window.innerHeight);
    this.requestRender();
  }

  /** The view is covered to this height from the bottom (the timeline's editor): it is centred and fitted
   *  above, and drawn on under what covers it. Not in a capture or a video. */
  cover(bottom: number, right = 0): void {
    if (bottom === this.covered.bottom && right === this.covered.right) return;
    this.covered = { bottom, right };
    this.fitAspect();
  }

  /** Give the cameras the shape of a pane: of the whole view, without a split; of what is not covered of it. */
  private fitAspect(): void {
    const [pane] = this.viewRects(), { width, height } = this.openPart(pane);
    // Both go by the whole canvas' height.
    const share = window.innerHeight / height;
    this.controls.panSpeed = share;
    this.orthoPanX = window.innerWidth / width / share;
    this.gizmo.size = GIZMO_SIZE * share;
    this.camera.aspect = width / height;
    resizeOrthoCamera(this.orthoCamera, this.camera.aspect);
    for (const camera of [this.camera, this.orthoCamera]) camera.setViewOffset(width, height, 0, 0, pane.width, pane.height);
    if (this.look) this.onFrames?.();
    this.requestRender();
  }

  /** What is not covered of a pane, from its top left. */
  private openPart({ width, height }: PaneRect): { width: number; height: number } {
    // With panes beside or on top of each other, one camera cannot make way in the covered ones alone.
    return {
      width: width - (width >= window.innerWidth ? this.covered.right : 0),
      height: height - (height >= window.innerHeight ? this.covered.bottom : 0),
    };
  }

  /** The panes as laid out in the window. */
  private paneRects(): PaneRect[] {
    return this.rectsIn(window.innerWidth, Math.max(window.innerHeight, 1));
  }

  /** The panes in a drawing of that size, laid out as in the window (a video: as when it began). */
  private rectsIn(width: number, height: number): PaneRect[] {
    const video = this.videoRender;
    const gap = video ? PANE_GAP : (PANE_GAP * width) / window.innerWidth;
    const wide = video?.wide ?? window.innerWidth >= window.innerHeight;
    return this.sliced ? slices(this.paneCount, video?.at ?? this.splitAt, width, height, gap, wide)
      : layout(this.paneCount, width, height, gap, wide);
  }

  private get sliced(): boolean {
    return this.paneCount > 1 && (this.videoRender?.sliced ?? this.splitMode === "slices");
  }

  /** The rectangle the camera's view fills in each pane: the pane's, or everything when a pane shows
   *  its slice of it (rectsIn then says which). */
  private viewRects(width = window.innerWidth, height = Math.max(window.innerHeight, 1)): PaneRect[] {
    const rects = this.rectsIn(width, height);
    return this.sliced ? rects.map(() => ({ x: 0, y: 0, width, height })) : rects;
  }

  /** The pane at a point of the window, and where in it. */
  private locate(clientX: number, clientY: number): PanePoint | null {
    const box = this.canvas.getBoundingClientRect();
    const [x, y] = [clientX - box.left, clientY - box.top];
    const rects = this.paneRects();
    const pane = paneAt(rects, x, y);
    if (pane < 0) return null;
    const r = this.viewRects()[pane];
    return { pane, ndc: new THREE.Vector2(((x - r.x) / r.width) * 2 - 1, 1 - ((y - r.y) / r.height) * 2) };
  }

  /** The view is a selected camera's: moving that would move the gizmo under the pointer. */
  private movesEye(): boolean {
    return !!this.look?.held && this.picked.includes(this.look.camera as string);
  }

  /** Have the gizmo take the pointer in the pane it is in, and stay with that one through a drag. */
  private aimGizmo(e: PointerEvent): void {
    if (this.gizmo.object) this.asDrawn(() => {}); // it takes its ray from the camera's matrix, which stays the timeline's
    if (this.gizmo.dragging) return;
    this.gizmo.viewport = null;
    if (this.movesEye()) this.gizmo.viewport = new THREE.Vector4(1e6, 1e6, 1, 1); // it is in the eye
    if (this.split === 1) return;
    const at = this.locate(e.clientX, e.clientY);
    // Where nothing selected is, neither is the gizmo: a viewport out of reach.
    if (!at || !this.movable().some((l) => this.shown(l, at.pane))) this.gizmo.viewport = new THREE.Vector4(1e6, 1e6, 1, 1);
    else {
      const r = this.viewRects()[at.pane];
      this.gizmo.viewport = new THREE.Vector4(r.x, this.canvas.clientHeight - r.y - r.height, r.width, r.height); // y up
    }
  }

  /** Request a redraw on the next frame (for changes that don't move the camera). */
  private requestRender = (): void => {
    this.needsRender = true;
  };

  /**
   * Step every playing temporal item, at most once per 1/fps. Rides the animation
   * loop rather than a timer of its own, so it can't outlive the viewer or fire
   * while the tab is hidden; the frame it advances to is what requestRender draws.
   */
  private advancePlayback(now = performance.now()): void {
    const playing = this.playingLayers.size > 0 ? [...this.playingLayers].filter((l) => !this.timeline.drives(l.id)) : [];
    if (playing.length === 0) {
      this.lastStep = 0;
      return;
    }
    const step = 1000 / this.playbackFps;
    // Linked, the longest one has the clock: a shorter one waits at its end.
    const lead = this.linkTimelines ? longest(this.sequences()) : undefined;
    if (now - this.lastStep >= step) {
      // On the fps's own cadence (a step that lands on a later display frame does not slow the next),
      // from now after a stall.
      this.lastStep = now - this.lastStep < 2 * step ? this.lastStep + step : now;
      for (const layer of lead ? [lead] : playing) {
        const next = this.nextFrame(layer);
        if (this.playbackMode === "bounce") this.playDirs.set(layer, next < layer.frame ? -1 : 1);
        for (const l of this.linkedWith(layer)) {
          this.showFrame(l, next, false);
          this.onFrame?.(l.id, l.frame);
        }
      }
    } else {
      // Between two steps, what can be drawn between its frames is: toward the frame the next step
      // gives it (linked, the lead's next one, held at its own end).
      const f = (now - this.lastStep) / step;
      const leadNext = lead && this.nextFrame(lead);
      for (const layer of playing) {
        if (!(layer instanceof AssetLayer) || !(this.interpolate || layer.keepsTime)) continue;
        const next = leadNext === undefined ? this.nextFrame(layer) : Math.min(leadNext, layer.frameCount - 1);
        if (Math.abs(next - layer.frame) !== 1) continue;
        layer.drawAt(layer.frame + f * (next - layer.frame));
        this.requestRender();
      }
    }
  }

  /** The frame playback goes to after `layer`'s: wrapping round, or turning back at an end. */
  private nextFrame(layer: Timeline): number {
    const { frame, frameCount } = layer;
    if (this.playbackMode !== "bounce" || frameCount < 2) return (frame + 1) % frameCount;
    const dir = this.playDirs.get(layer) ?? 1;
    const next = frame + dir;
    return next >= frameCount ? frameCount - 2 : next < 0 ? 1 : next;
  }

  /**
   * Step the physics (physics/run.ts keeps its own fixed clock). Draws, and
   * re-sorts the splats (the chunks moved relative to each other), only while something moves:
   * once every body sleeps the loop is idle again.
   */
  private advancePhysics(): void {
    if (this.physics.tick(performance.now())) {
      this.splats?.requestSort();
      this.needsRender = true;
      this.physicsMoving = true;
      this.physicsChanged();
      if (this.followPhysics && this.followRun) {
        if (this.physics.apart) this.physics.place(this.followPane);
        // Ease the view toward its median piece, keeping the camera's offset (the prototype's).
        this.shiftView(this.followRun.middleWorld().sub(this.controls.target).multiplyScalar(0.05));
      }
    } else if (this.physicsMoving) {
      this.physicsMoving = false;
      this.physicsChanged(); // it just came to rest: say so once
    }
  }

  private async tellShown(shown: () => void): Promise<void> {
    this.onShown = undefined;
    // WebGPU draws after `draw` returned, and compiles the first frame's shaders before.
    const { device } = this.renderer!.backend as { device?: { queue: { onSubmittedWorkDone(): Promise<unknown> } } };
    await device?.queue.onSubmittedWorkDone().catch(() => undefined);
    requestAnimationFrame(shown);
  }

  private animate = (): void => {
    requestAnimationFrame(this.animate);
    if (this.videoRender || this.settling) {
      return; // a video or a capture has the canvas until it's done
    }
    const now = performance.now();
    const dtSec = this.lastAnimTime ? Math.min((now - this.lastAnimTime) / 1000, 0.1) : 0;
    this.lastAnimTime = now;

    const plays = !this.pictures; // all of them are of one moment
    if (plays && this.awaited === 0) this.advancePlayback();
    if (plays) this.advancePhysics();
    const { timeline: { timeline, time, playing } } = this;
    // It does not run ahead of its simulation.
    const taken = !plays || this.takeTo(Math.min(time + (playing ? dtSec : 0), timeline?.duration ?? 0), TAKE_MS);
    if (plays && taken && this.awaited === 0 && this.timeline.tick(dtSec)) {
      this.needsRender = true;
      if (this.physics.timed) this.splats?.requestSort();
      this.tellTimeline(); // its end too, without the panel being built anew: something may be typed or dragged there
    }
    if (this.needsRender) this.followShot();
    let moving: boolean;
    if (this.walk.active) {
      moving = this.walk.tick(dtSec);
    } else {
      // OrbitControls.update() returns true while the camera is still moving
      // (incl. damping glide); render then, or whenever a redraw was requested.
      moving = this.controls.update();
      if (moving) this.viewTurned();
      // Roll is a pure tilt about the view axis, layered on top of the orientation
      // OrbitControls just wrote. Re-applied every frame (update() re-derives the
      // un-rolled orientation from target + up each call, so this never accumulates),
      // which also keeps the camera consistently rolled for pointer picking.
      if (this.rollDeg !== 0) {
        this.activeCamera.rotateZ(THREE.MathUtils.degToRad(this.rollDeg));
      }
    }
    if ((moving || this.needsRender) && !this.holdsCut()) {
      this.draw(this.activeCamera, !this.walk.active);
      this.averager?.reset();
      this.needsRender = false;
      this.fpsFrames++;
      this.onDrawn?.();
      if (this.onShown) void this.tellShown(this.onShown);
      if (this.staleTextures && !this.timeline.playing) {
        this.staleTextures = false;
        this.refreshTextures();
      }
    } else if (!this.cutting) this.refine();
    if (now - this.fpsSince >= 500) {
      this.onFps?.(this.fpsFrames ? Math.round((1000 * this.fpsFrames) / (now - this.fpsSince)) : null);
      this.fpsFrames = 0;
      this.fpsSince = now;
    }
  };
}

/** Parts of a canvas (x, y, width, height) as PNG data URLs. Out of a picture of it: Chrome may draw a WebGPU canvas
 *  into another one empty. */
async function cutOut(canvas: HTMLCanvasElement, parts: number[][]): Promise<string[]> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
  if (!blob) throw new Error("The picture could not be read.");
  const picture = await createImageBitmap(blob);
  return parts.map(([x, y, width, height]) => {
    const part = Object.assign(document.createElement("canvas"), { width, height });
    part.getContext("2d")!.drawImage(picture, -x, -y);
    return part.toDataURL("image/png");
  });
}

/** Of what is about the scene, and has no geometry of its own. */
const NO_FACTS: Facts = { contents: {}, problems: [] };

/** The layer an item draws: itself, or a temporal item's frame on screen. */
function drawnOf(item: SceneLayer): SceneLayer | undefined {
  return item instanceof TemporalLayer ? item.drawnFrame : item;
}

/** What has a timeline: a sequence, or an asset with frames of its own (a head playing an animation, a
 *  glTF with clips: one layer, reshaped per frame). */
type Timeline = TemporalLayer | AssetLayer;

/** What waits for a head's file (Viewer.loads): its identity is the request; an animation's also holds
 *  the frame and playback asked for meanwhile. */
interface Held {
  stop?: AbortController;
  frame?: number;
  playing?: boolean;
}

const UNTURNED = new THREE.Quaternion();
/** How far a camera's marker reaches, as a share of the scene's radius. */
const SHOT_REACH = 0.15;
const UNSCALED = new THREE.Vector3(1, 1, 1);

/** The render target that is drawn into, if any, has a viewport of its own: the pane's too (without `cut`, all of it). */
function intoTarget(renderer: WebGPURenderer, view: PaneRect, cut?: PaneRect): void {
  const target = renderer.getRenderTarget(), ratio = renderer.getPixelRatio();
  if (!target) return;
  const put = (to: THREE.Vector4, r: PaneRect) => to.set(r.x, r.y, r.width, r.height).multiplyScalar(ratio).floor();
  put(target.viewport, view);
  put(target.scissor, cut ?? view);
  target.scissorTest = cut !== undefined;
}

/** A URL's file name. */
function urlName(url: string): string {
  const name = url.split(/[?#]/)[0].split("/").pop() ?? "";
  try {
    return decodeURIComponent(name);
  } catch {
    return name; // a stray "%"
  }
}

function timelineOf(l: SceneLayer | undefined): Timeline | undefined {
  return l instanceof TemporalLayer || (l instanceof AssetLayer && l.hasTimeline) ? l : undefined;
}

/** The sequence with the most frames, the first of them in a tie. */
function longest(sequences: readonly Timeline[]): Timeline | undefined {
  return sequences.reduce<Timeline | undefined>((best, l) => (best && best.frameCount >= l.frameCount ? best : l), undefined);
}

/** An object's placement in the units the transform fields edit: metres and degrees. */
function readTransform(object: THREE.Object3D): ItemTransform {
  const { x, y, z } = object.rotation;
  return {
    position: object.position.toArray() as Vec3,
    rotation: [x, y, z].map(THREE.MathUtils.radToDeg) as Vec3,
    scale: object.scale.toArray() as Vec3,
  };
}

function transformOf(place: THREE.Matrix4): ItemTransform {
  const object = new THREE.Object3D();
  place.decompose(object.position, object.quaternion, object.scale);
  return readTransform(object);
}

/** The least an item is scaled to: at 0 it has no shape to come back from. */
const MIN_SCALE = 1e-3;

/** A camera's place and what it looks at, in the world, and how much an orthographic one sees (its half height, `top`,
 *  over `zoom`). */
interface ViewPose {
  position: THREE.Vector3; target: THREE.Vector3; zoom: number; top: number;
  /** Of `away`: what a standard view or a walk, which have none of their own, took off the free view. */
  roll?: number; projection?: ProjectionMode;
}
/** The view outside a camera item: its pose, and its lens. */
type OwnView = ViewPose & { fov: number; roll: number; projection: ProjectionMode };
/** The view looks through a camera item: `held` until a person turns it, though the frame stays. */
interface Look {
  camera: CameraRef;
  shot: Shot;
  /** Its picture is shown whole, in a frame; else (the timeline's camera item) it fills the view, over its height. */
  framed: boolean;
  held: boolean;
  /** The view from before, to go back to. */
  before: OwnView;
  /** Where it was put last, and by what. */
  at?: ViewPose;
  seen: string;
  /** Whether its picture has a blur now. */
  blurs: boolean;
}
const sameCamera = (a: CameraRef, b: CameraRef): boolean =>
  typeof a === "string" || typeof b === "string" ? a === b : a.item === b.item && a.image === b.image;
const noPhoto = ({ item, image }: PhotoRef): string => `No photo "${image}" in "${item}".`;
/** What an asset is said to come from, and is saved as: of a dropped or picked file only its name says it. */
const fileOf = ({ uri, name }: { uri: string; name: string }): string => (uri.startsWith("blob:") ? name : uri);
/** What the undo entries of an item are dropped by. */
const itemEdits = (id: string): string => EDITS + id;
const EDITS = "item:";
/** The messages that add an item. */
const ADDS = /^(add[A-Z]|load[A-Z]|groupItems$)/;

/** Where an object is, exactly. */
interface Place { position: THREE.Vector3; quaternion: THREE.Quaternion; scale: THREE.Vector3 }
const samePlace = (a: Place, b: Place): boolean =>
  a.position.equals(b.position) && a.quaternion.equals(b.quaternion) && a.scale.equals(b.scale);
const placeOf = ({ position, quaternion, scale }: THREE.Object3D): Place =>
  ({ position: position.clone(), quaternion: quaternion.clone(), scale: scale.clone() });
function putPlace(object: THREE.Object3D, { position, quaternion, scale }: Place): void {
  object.position.copy(position);
  object.quaternion.copy(quaternion);
  object.scale.copy(scale);
  object.updateMatrix();
}

function sameVec3(a: Vec3, b: Vec3): boolean {
  return Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6 && Math.abs(a[2] - b[2]) < 1e-6;
}

function sameTransform(a: ItemTransform, b: ItemTransform): boolean {
  return sameVec3(a.position, b.position) && sameVec3(a.rotation, b.rotation) && sameVec3(a.scale, b.scale);
}

/** Round down to the nearest power of ten (1, 0.1, 0.01, …), so a nudge step reads
 *  as a round number whatever the scene's scale. Zero-safe. */
function roundToPowerOfTen(value: number): number {
  return value > 0 ? 10 ** Math.floor(Math.log10(value)) : 0.01;
}

/** Whether the host is not told of an item: the environment `configure`'s short form added. */
function isQuiet(layer: SceneLayer): boolean {
  return layer instanceof EnvironmentLayer && layer.quiet;
}
