// Message contract between the extension host and the webview.
// This is the only module imported by BOTH runtimes, so it must stay free of
// any `vscode`, Node, or DOM/Three.js dependency.

/** A camera placed in world space, with the intrinsics needed to draw a frustum. */
export interface CameraView {
  imageId: number;
  cameraId: number;
  name: string;
  /** Human-readable COLMAP camera model name (e.g. "PINHOLE"). */
  model: string;
  /** Camera center in world coordinates. */
  center: [number, number, number];
  /** World-from-camera rotation R^T, row-major (9 elements). */
  worldFromCamera: number[];
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  width: number;
  height: number;
  /**
   * Webview-resolvable URI of the source image, if it was found on disk.
   * Undefined when no images directory was located or the file is missing.
   */
  imageUri?: string;
}

/** Axis-aligned bounds of the point cloud, for fit-to-view. */
export interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

/**
 * A render-ready model. Typed arrays are sent as-is (VS Code's webview channel
 * structured-clones them — there is no transfer-list arg on `postMessage`).
 * Axes are COLMAP's native frame (+x right, +y down, +z forward); no up-flip.
 */
export interface ModelData {
  count: number;
  positions: Float32Array; // length 3 * count, interleaved xyz
  colors: Uint8Array; // length 3 * count, interleaved rgb
  /** What else is known of each point, by name: count numbers each. */
  values?: Record<string, Float32Array>;
  cameras: CameraView[];
  bounds: Bounds;
}

/**
 * An asset to load in the webview, identified by a webview-resolvable URI. An
 * asset is a mesh (glTF/GLB/OBJ/PLY), a bare point cloud (PLY), a 3D Gaussian
 * Splatting cloud (.ply / .splat / .spz / .ksplat), 3D point tracks or a
 * voxel grid (.npz / .npy), or a picture or a video on a plane (.png / .jpg / .webp / .mp4 / .webm); the loader is picked by file extension.
 */
export interface AssetRef {
  /** Webview URI of the asset file (mesh siblings resolve relative to it). */
  uri: string;
  /** File name, used for display and to pick a loader by extension. */
  name: string;
}

/** The asset families a host offers separately in its "add" menu and file picker. */
export type AssetKind = "mesh" | "cloud" | "splat" | "tracks" | "picture";

/** What kind of content the "+" add action should pick — a COLMAP *folder*, an
 *  asset *file* of one family, or a *folder of asset files* (`"assetFolder"`: every
 *  asset in it, offered as one temporal item — the way to load a per-frame capture
 *  where a host's dialog cannot select several files, as VS Code's cannot over a
 *  remote connection). The kind only chooses the picker's filter: what an asset
 *  actually is comes from the file itself (a `.ply` is a mesh, a point cloud or a
 *  splat, by what is in it), so picking the "wrong" menu entry still loads the file
 *  correctly. `"archive"` picks a zipped COLMAP project — offered only by a host
 *  that advertises `HostBridge.opensArchives`, as the browser demo does for phones,
 *  which can't pick the folder a model and its images span. */
export type AddKind = "colmap" | AssetKind | "assetFolder" | "archive";

/** What a person does with the scene as a whole (the menu in the Scene panel's head). */
export type SceneAction = "new" | "open" | "save" | "saveFiles";

/** A scene and its file: just `opened` from there, `saved` to it as the host was last told (`syncScene`), or `changed` since. */
export type SceneFileState = "opened" | "saved" | "changed";

/**
 * File extensions per asset family — the single source every host filters by.
 * `.ply` appears under mesh, cloud and splat on purpose: the three are told apart
 * by what the file holds (a splat header, faces, neither), not by the name.
 */
export const ASSET_KIND_EXTS: Record<AssetKind, readonly string[]> = {
  mesh: ["glb", "gltf", "obj", "ply"],
  cloud: ["ply"],
  splat: ["ply", "splat", "spz", "ksplat"],
  tracks: ["npz", "npy"],
  picture: ["png", "jpg", "jpeg", "webp", "mp4", "webm"],
};

/** Every loadable asset extension, in menu order and without duplicates. */
export const ASSET_EXTS: readonly string[] = [
  ...new Set(Object.values(ASSET_KIND_EXTS).flat()),
];

/** A file name's extension, lower-cased and without the dot ("" when it has none).
 *  The one reader every asset-kind test goes through, so "MODEL.PLY" and "model.ply"
 *  are the same file to all of them. */
export function extOf(name: string): string {
  return name.split(".").pop()?.toLowerCase() ?? "";
}

/** Whether a file is a video, by its name. */
export const isVideo = (name: string): boolean => ["mp4", "webm"].includes(extOf(name));

/** Those of `files` to open as items, when they were found in a folder or dropped together. A picture beside
 *  other assets is a texture, a preview or a capture's photo, not an item; nor is a video in a folder of them. */
export function assetsAmong<T>(files: readonly T[], nameOf: (file: T) => string, inFolder: (file: T) => boolean): T[] {
  const assets = files.filter((f) => ASSET_EXTS.includes(extOf(nameOf(f))));
  const flat = (f: T) => ASSET_KIND_EXTS.picture.includes(extOf(nameOf(f)));
  if (assets.every(flat)) return assets;
  return assets.filter((f) => !flat(f) || (isVideo(nameOf(f)) && !inFolder(f)));
}

/** Human-readable name of an asset family, for picker titles and messages. */
export const ASSET_KIND_LABELS: Record<AssetKind, string> = {
  mesh: "Mesh",
  cloud: "Point cloud",
  splat: "3DGS splat",
  tracks: "3D point tracks",
  picture: "Picture or video",
};

/** What every message that adds an item may say. */
export interface AddOptions {
  /** The panes of a split view it starts in (setItemPanes); left out: all of them. */
  panes?: number[];
}

/**
 * One COLMAP model the webview can fetch + parse from URLs — the `loadColmap`
 * payload minus its message `type`. Reused by `chooseColmap` so a host can offer
 * several discovered models (e.g. `sparse/0`, `sparse/1`) for the user to pick.
 */
export interface ColmapModelRef {
  id: string;
  label: string;
  format: "bin" | "txt";
  urls: { cameras: string; images: string; points3d: string };
  imageBaseUrl?: string;
  source?: string;
  // Optional per-image URL map (COLMAP image name or its basename → URL).
  // For hosts that can't serve images under a single base path — e.g. the
  // web demo, which only has opaque blob: URLs. Takes precedence over
  // `imageBaseUrl` when a name resolves in it.
  imageUrls?: Record<string, string>;
}

/**
 * The host ships a parsed model (the VS Code host, which reads the files itself).
 * `source` is an optional file-system path/location for the Scene-list hover
 * tooltip (the host knows it; the webview only has parsed data). Falls back to
 * `label` when absent.
 */
export interface AddReconstructionMsg extends AddOptions {
  type: "addReconstruction";
  id: string;
  label: string;
  data: ModelData;
  source?: string;
}

/**
 * Like addReconstruction, but the webview fetches + parses the model itself from
 * URLs the host serves (so the host need not parse or ship a big ModelData). The
 * PyCharm/JCEF host + drag-drop use this.
 */
export type LoadColmapMsg = { type: "loadColmap" } & ColmapModelRef & AddOptions;

/** A mesh / point cloud / 3DGS splat / point-track file for the webview to load. */
export interface AddAssetMsg extends AddOptions {
  type: "addAsset";
  id: string;
  label: string;
  asset: AssetRef;
}

/** One item of a multi-item add — literally the message that would have carried it
 *  alone, so a group member and a lone item take the same path in the webview. */
export type AddItem = AddReconstructionMsg | LoadColmapMsg | AddAssetMsg;

/**
 * Several items added by ONE user action: "load all N models", a multi-file asset
 * pick, a drop of several assets. The webview asks — once, in one modal, for every
 * host — whether they are N scene items or one temporal item; `id` is the scene id
 * that temporal item takes (members keep their own ids when loaded separately), and
 * is what `removed` reports so the host can forget the whole group.
 */
export interface AddGroupMsg extends AddOptions {
  type: "addGroup";
  id: string;
  label: string;
  members: AddItem[];
  /** Answer the grouping question in advance, when the host already knows — a host
   *  that discovered the members itself (a per-frame capture directory it walked)
   *  knows they are timesteps, and asking would be a modal in front of content the
   *  user did not choose to assemble. Omitted (the default) still asks, so every
   *  existing host is unchanged. `"cancel"` is deliberately not offerable: it is an
   *  answer to a question, not a way to add nothing. */
  grouping?: GroupingChoice;
}

/**
 * The host's starting viewpoint for the scene: the camera sits at `position` and
 * orbits `target`. Both are in the scene's own frame — the one reconstructions
 * and assets are loaded in (COLMAP's, +y down) — so the Upright toggle turns them
 * with the content. It becomes the scene's home view: the viewer moves there now
 * and goes back there wherever it would otherwise fit the camera to the scene (the
 * first item landing, Reset view, the Upright toggle, Escape). It
 * may arrive before the content does. With `once` (API 11) it is where the camera
 * starts, for a host bringing a scene back: Reset view then fits the scene again.
 */
export interface SetViewMsg {
  type: "setView";
  position: [number, number, number];
  target: [number, number, number];
  once?: boolean;
}

/**
 * Place a scene item, or one named node inside it (a node of its glTF), by a full
 * 4x4 matrix: rotation, translation AND scale, in the scene's own frame (the one
 * items are loaded in, COLMAP's, +y down). `matrix` is the 16 entries row-major.
 * For a host that owns an item's placement and moves it as it changes (an object's
 * pose being optimised); it replaces the item's own move/rotate fields' placement.
 * An unknown id or node is ignored: the item may still be loading.
 */
export interface SetTransformMsg {
  type: "setTransform";
  id: string;
  node?: string;
  matrix: number[];
}

/** A bar at the bottom of the view: shown, "hidden" until the person presses its button on the rail, or
 *  (false) not offered at all. */
export type BarState = boolean | "hidden";

/** The panels the icon rail can open. Where "split" (API 5) is not offered, "display" has its switch. */
export type PanelName = "scene" | "display" | "split" | "physics" | "capture";

/** Built-in procedural environment presets (0 KB bundle overhead, works offline). */
export const ENVIRONMENT_PRESETS = ["room", "studio", "outdoor", "sunset"] as const;
export type EnvironmentPreset = (typeof ENVIRONMENT_PRESETS)[number];

export function isEnvironmentPreset(value: string): value is EnvironmentPreset {
  return (ENVIRONMENT_PRESETS as readonly string[]).includes(value);
}

/** A helper or display switch (the Display panel's Show / Lighting / Meshes toggles). */
export type ShowName = "grid" | "axes" | "box" | "points" | "frustums" | "images" | "shaded" | "wireframe" | "studio" | "lightMarkers" | "skybox";

/** Scene-wide tone mapping applied identically to meshes and material splats. */
export type ToneMappingMode = "none" | "aces" | "agx" | "neutral";

/** Temporal sequence playback direction: wrap back to frame 0 ("loop") or reverse at ends ("bounce"). */
export type PlaybackMode = "loop" | "bounce";

/**
 * How the viewer looks and what a person may do in it. Every field is optional: one left out
 * keeps its current value (at startup: the preset's, else the full UI). Given at startup as
 * `window.__viewerHost.config` (read before anything is drawn, so nothing flashes) or at any
 * time with a `configure` message, which merges into what is there.
 */
export interface ViewerConfig {
  /** Start from a preset, then apply the other fields: "full" (default: every panel and
   *  control, as in VS Code) or "presentation" (a showcase: only the Scene panel, no footer, no
   *  selecting / editing / physics, grid, axes and box off). */
  preset?: "full" | "presentation";
  /** The UI and viewport colour scheme. */
  theme?: "light" | "dark" | "dim";
  /** The viewport's background, any CSS colour ("#fff"); null = the theme's. */
  background?: string | null;
  /** Helpers and display switches, each on or off. */
  show?: Partial<Record<ShowName, boolean>>;
  /** Scene-wide ambient lighting strength (mesh environment intensity & material splat ambient; default 0.6). */
  ambient?: number;
  /** Scene-wide tone mapping ("none" default for v2.0.2 parity, or "aces"; API 18: "agx", "neutral"). */
  toneMapping?: ToneMappingMode;
  /** How much brighter the whole picture is, in stops (API 18): 1 twice as bright, -1 half, 0 (the default) as it is. */
  exposure?: number;
  /** The environment in use: a built-in preset ("room" by default) or a `.hdr` / `.exr` URL. The
   *  short form of an environment item: it changes the one in use, or adds one called
   *  "environment" (and takes it away again at "room", unrotated). */
  environment?: EnvironmentPreset | string;
  /** Its turn about the vertical axis, in degrees (0–360, default 0). */
  envRotation?: number;
  /** How many panes the view is split into, side by side under one camera: 1 (the default, no split)
   *  to 4. Every item is in all of them until `setItemPanes`. */
  split?: number;
  /** What each pane of a split shows: "panes" (the default), the whole view, smaller; "slices", its own
   *  part of one view over the window, so the picture runs on across the lines. API 5. */
  splitMode?: SplitMode;
  /** Where the lines between the slices lie, as shares (0 to 1) of the view: one for 2, two for 3, and for 4
   *  the upright one, then the level one. Even when left out, or when `split` changes. API 5. */
  splitAt?: number[];
  /** Show the scene Y-up (true, the default) or in its raw COLMAP frame (+y down). */
  upright?: boolean;
  /** How 3D Gaussian splats are drawn. */
  splatMode?: "splatting" | "ellipsoids" | "points";
  /** Temporal sequence playback rate, in frames per second (1–60; default 10). */
  playbackFps?: number;
  /** Temporal sequence playback direction ("loop" wraps to start; "bounce" ping-pongs). */
  playbackMode?: PlaybackMode;
  /** Every sequence plays, pauses and scrubs with the others, on the same frame (a shorter one
   *  stays on its last). */
  linkTimelines?: boolean;
  /** Playback draws between frames what can be drawn there: a glTF's animation, a GNM Head's (API 8). */
  interpolate?: boolean;
  /** Captures and videos size points by the cloud's own spacing, so it fills in at their resolution. */
  adaptivePointSize?: boolean;
  /** The camera's lens and tilt; `setView` places it. */
  camera?: {
    /** Vertical field of view, in degrees. */
    fov?: number;
    /** Tilt about the view axis, in degrees. */
    roll?: number;
    projection?: "perspective" | "orthographic";
  };
  /** The simulation's world, shared by every item in the physics. */
  physics?: {
    /** m/s^2, down. */
    gravity?: number;
    /** Metres per scene unit. Changing it puts every object back at rest. */
    unit?: number;
    /** A floor at the scene's bottom. */
    floor?: boolean;
    /** Simulated seconds per real second. */
    speed?: number;
    /** The camera follows the object last acted on. */
    follow?: boolean;
  };
  /** The viewer's chrome. */
  ui?: {
    /** Which panels the icon rail offers, in rail order; false = no rail and no panels. */
    panels?: PanelName[] | false;
    /** The panel to open now (null: none, the rail alone). */
    open?: PanelName | null;
    /** The footer (frame rate, backend, version, help, theme switcher), and its parts. */
    footer?: boolean;
    fps?: boolean;
    themeSwitcher?: boolean;
    help?: boolean;
    /** Keyboard shortcuts (off: keys do nothing in the viewer). */
    keyboard?: boolean;
    /** The number in each pane of a split view. */
    paneLabels?: boolean;
    /** What the colours of items coloured by data stand for (API 23), in each pane that has some. */
    legend?: boolean;
    /** The bar that plays and scrubs the scene's timeline, while there is one (API 12). */
    timeline?: BarState;
    /** The simulation's playback bar, while an item is in the physics (API 12). */
    simulation?: BarState;
  };
  /** What a person may do. */
  interaction?: {
    /** Clicking an item (in the view or the Scene list) selects it and opens its Inspector. */
    select?: boolean;
    /** Change the scene: the gizmo and placement fields, rename, remove, the "+" add menu. */
    edit?: boolean;
    /** Physics: the Physics panel, the playback bar, Shoot / Blast, an item's physics mode. */
    physics?: boolean;
  };
}

/** Change the configuration at runtime: the fields given merge into the current one. */
export type ConfigureMsg = { type: "configure" } & ViewerConfig;

/** What a scene item holds: a COLMAP reconstruction, a sequence of frames, or one asset. */
export type ItemType = "reconstruction" | "sequence" | "mesh" | "splats" | "points" | "tracks" | "voxels" | "image" | "video" | "physics" | "light" | "environment" | "head" | "body" | "lightString" | "text" | "camera" | "section" | "group";

/** Whether an item takes part in the physics: not at all, as a static body (an environment that
 *  only stops others), or as a dynamic one that moves (a breakable object is always the last). */
export type PhysicsMode = "off" | "static" | "dynamic";

/** One scene item, in `state`. */
export interface ItemState {
  id: string;
  label: string;
  type: ItemType;
  visible: boolean;
  /** The panes it is in (setItemPanes). */
  panes?: number[];
  /** Its placement: the 4x4 matrix row-major, in the scene's frame (as setTransform takes it), or, attached to
   *  another item, in that one's. */
  matrix: number[];
  /** The item it is attached to (setParent, API 19); undefined: none. */
  parent?: string;
  /** Of an attached item: its placement in the scene's frame (API 19). */
  sceneMatrix?: number[];
  /** The values that it can be coloured by (setAppearance's `colorBy`, API 23); undefined: none. */
  values?: string[];
  /** The file that some of them are from (setValues, API 23). */
  valuesFile?: { uri: string; name: string };
  /** Its box in the scene's frame, placement included; null while it has nothing to measure. */
  bounds: Bounds | null;
  /** A sequence's frames (0 for anything else), the one shown (0-based), and whether it plays. */
  frameCount: number;
  frame: number;
  playing: boolean;
  /** Its physics mode, and the modes it can take; null when it cannot take part. While it takes
   *  part, also its parameters (setPhysics). */
  physics: ({ mode: PhysicsMode; modes: PhysicsMode[] } & PhysicsParams) | null;
  /** A light item's parameters (LightParams, `color` as "#rrggbb"; those at their default left out but
   *  `color` and `intensity`); undefined for anything else. */
  light?: {
    kind?: LightKind; color: string; intensity: number; castShadow?: boolean;
    angle?: number; penumbra?: number; shadowSoftness?: number;
  };
  /** An environment item's parameters; undefined for anything else. `visible` says whether it is the one in use. */
  environment?: { source: string; name?: string; rotation: number };
  /** A string of lights' parameters, those not at their default (API 12); undefined for anything else. */
  lightString?: LightStringParams;
  /** A text's parameters, those not at their default, and what it says, which is its `label` too (API 14);
   *  undefined for anything else. */
  text?: TextParams;
  /** A camera's parameters, every one (API 17); undefined for anything else. */
  camera?: Required<CameraParams>;
  /** A section's settings (API 23). */
  section?: SectionSettings;
  /** A primitive's shape (API 7); undefined for anything else. */
  primitive?: { shape: PrimitiveShape };
  /** A lit or relit splat item's material parameters (`wrap`; `relight`, and from API 9 `roughness` and
   *  `metalness`, where set), a primitive's
   *  (`color` as "#rrggbb", the others left out at their default), or what setMaterial changed of a
   *  mesh's (API 9); undefined for anything else. */
  material?: MaterialParams;
  /** How it is drawn (setAppearance), the fields that apply to it; undefined when none does. */
  appearance?: AppearanceParams;
  /** A GNM Head's shape and pose (setHead), those not at their default (API 8); undefined for anything else. */
  head?: HeadParams;
  /** A GNM Body's (setBody), as `head` is a head's (API 10). */
  body?: BodyParams;
  /** A glTF's animations, by name (API 8); undefined without any. */
  clips?: string[];
  /** The one on its timeline (setClip), an index into `clips`. */
  clip?: number;
  /** How long a glTF's animation or a video plays, in seconds, from its first frame to its last (API 16). */
  duration?: number;
  /** Which way a picture or a video faces (setFacing, API 16); undefined for anything else. */
  facing?: Facing;
}

/** The viewer's state, in `state`. Positions are in the scene's frame (COLMAP's, +y down). */
export interface ViewerSnapshot {
  version: string;
  apiVersion: number;
  items: ItemState[];
  selected: string | null;
  /** All the selected items, `selected` last. */
  selection: string[];
  camera: { position: [number, number, number]; target: [number, number, number]; fov: number };
  /** The configuration in force, every field filled: a `configure` with it restores this look. */
  config: ViewerConfig;
  /** The camera the view looks through; null: none, or a person has turned the view since (API 17). */
  lookingThrough?: CameraRef | null;
  /** The simulation; null while no item takes part in it. */
  physics: { running: boolean } | null;
  /** The scene's timeline (setTimeline), where it is, in seconds, and whether it plays; null without one (API 12). */
  timeline?: (SceneTimeline & { time: number; playing: boolean; view?: TimelineView }) | null;
}

/** How much is in an item: what applies to it. Of a sequence, in the frame it shows. */
export interface ItemContents {
  triangles?: number;
  vertices?: number;
  points?: number;
  splats?: number;
  tracks?: number;
  voxels?: number;
  photos?: number;
}

/** Something wrong with an item: nothing in it; positions that are NaN or infinite; a closed mesh whose faces look
 *  inwards; or it is far off all the others. */
export interface ItemProblem {
  kind: "empty" | "notFinite" | "insideOut" | "farOff";
  message: string;
}

/** An item as `getReport` tells of it. */
export interface ItemReport {
  id: string;
  label: string;
  type: ItemType;
  visible: boolean;
  parent?: string;
  /** Its box in the scene's frame; null: it has none. */
  bounds: Bounds | null;
  contents: ItemContents;
  problems: ItemProblem[];
  /** A reconstruction's photos: where each was taken and which way it looks, in the scene's frame. */
  photos?: { image: string; position: [number, number, number]; direction: [number, number, number] }[];
}

/** The embedding API's version, in `ready`: raised whenever a message, event or field is added
 *  (additions only; an embedder feature-detects with it). */
export const API_VERSION = 25;

/** Remove an item from the scene, or one still loading (it never appears); answered by `removed`. What is attached
 *  to it stays where it is (its texts go), or goes too: `withChildren` (API 19). */
export interface RemoveItemMsg {
  type: "removeItem";
  id: string;
  withChildren?: boolean;
  /** Another item of that id is added next, in its place (API 22): the selection, the view, what is attached to it and what
   *  looks at it stay. */
  replaced?: boolean;
}

/** Handle `messages` in their order, as one step that a person can undo (Ctrl+Z), which handles `undo` (API 22). */
export interface StepMsg {
  type: "step";
  /** What the undo button calls it (default "Changes"). */
  label?: string;
  messages: HostToWebview[];
  /** What puts back what `messages` change. */
  undo: HostToWebview[];
}

/** Attach an item to another, or to none (`null`): it moves, shows and hides with it (API 19). */
export interface SetParentMsg {
  type: "setParent";
  id: string;
  parent: string | null;
  /** It stays where it is (default). `false`: its placement stays the same numbers, now in the other's frame. */
  keepPlace?: boolean;
}

/** A group, at the scene's origin: an item with nothing of its own, for others to be attached to. `items` are, where
 *  they are. One with that id already there takes them in (API 19). */
export interface GroupItemsMsg {
  type: "groupItems";
  id: string;
  label?: string;
  items?: string[];
}

/** Add a copy of an item, with what is attached to it, its look, physics and timeline keys, beside it: by its own width
 *  along the scene's x. `as`: the copy's id, if that is free. Not of an environment (API 21). */
export interface DuplicateItemMsg {
  type: "duplicateItem";
  id: string;
  as?: string;
}

/** Put an item right before the item `before` in the Scene list, among those attached to the same one; null: last. A scene
 *  is saved in the list's order (API 21). */
export interface OrderItemMsg {
  type: "orderItem";
  id: string;
  before: string | null;
}

/** Show or hide an item. A hidden physics item leaves the simulation: nothing hits it. */
export interface SetItemVisibleMsg {
  type: "setItemVisible";
  id: string;
  visible: boolean;
}

/** What each pane of a split shows (ViewerConfig.splitMode). */
export type SplitMode = "panes" | "slices";

/** The most panes a split view has. */
export const MAX_PANES = 4;

/** Which panes of a split view (`configure`'s `split`) an item is in. A pane has one environment: an
 *  environment item replaces the one each of them has, and with none it is out of use. */
export interface SetItemPanesMsg {
  type: "setItemPanes";
  id: string;
  /** By number, 1 to 4: columns or rows in order, 2 x 2 in reading order. */
  panes: number[];
}

/** Close one pane of a split view: those after it move up, with what each shows. With one pane left,
 *  the items that were not in it are hidden. No such pane, or no split: nothing. API 4. */
export interface ClosePaneMsg {
  type: "closePane";
  /** By number, 1 to `split`. */
  pane: number;
}

/** Point (omnidirectional, inverse-square), directional (sun, parallel rays steered by rotation) or
 *  spot (a point light's cone, aimed by rotation; API 6). */
export type LightKind = "point" | "directional" | "spot";

/**
 * A scene light's parameters. Lights shade meshes, splat ellipsoids, and splats whose file
 * carries a material (a PLY with `roughness` or `metallic` per Gaussian, beside its normal
 * `nx ny nz`), their colours taken as albedo, per Gaussian. They show while `show.shaded` is on.
 */
export interface LightParams {
  /** "point" (default), "directional" (sun light whose rotation steers parallel rays) or "spot" (a cone,
   *  aimed by rotation like a sun's rays). */
  kind?: LightKind;
  /** Its colour, any CSS colour. */
  color?: string;
  /** How much light it casts on the scene's centre (whatever the scene's units): at 1, a white
   *  surface facing it shows about its albedo before tone mapping. */
  intensity?: number;
  /** Whether it casts shadows (default false), on meshes and splats alike. */
  castShadow?: boolean;
  /** A spot light's cone: half its opening, in degrees (1–89, default 30). API 6. */
  angle?: number;
  /** A spot light's edge: the share of the cone over which it fades out (0–1, default 0.2). API 6. */
  penumbra?: number;
  /** How soft its shadows' edges are (0–1, default 0: as sharp as the map allows). API 6. */
  shadowSoftness?: number;
}

/** An environment map: what meshes and material splats reflect, and the skybox. */
export interface EnvironmentParams {
  /** A built-in preset (default "studio"), or the URL of an equirectangular `.hdr` / `.exr` file. */
  source?: EnvironmentPreset | string;
  /** The file's name, where the URL does not tell it (a `blob:` URL). */
  name?: string;
  /** Turn about the vertical axis, in degrees (0–360, default 0). */
  rotation?: number;
}

/** Add an environment map, as an item. The scene has one in use at a time: the one added last, or
 *  shown last (`setItemVisible`); with none, the built-in "room". */
export type AddEnvironmentMsg = { type: "addEnvironment"; id: string; label?: string } & EnvironmentParams & AddOptions;

/** Change an environment item: the fields given merge in. */
export type SetEnvironmentMsg = { type: "setEnvironment"; id: string } & EnvironmentParams;

/** An item's material: `wrap` and `relight` for a material splat or a plain 3DGS item, `color` for a
 *  primitive (API 7), a loaded mesh or a GNM head (API 9), `roughness` and `metalness` for all of them.
 *  Each field applies to the items it names, and is ignored on the others. */
export interface MaterialParams {
  /** How far diffuse light wraps past the shadow line, softening it as in a translucent
   *  material (0: none; about 0.4 for marble, wax or skin). */
  wrap?: number;
  /** Opt-in relighting for a plain 3DGS item using each Gaussian's thinnest axis as its normal
   *  (file colour as albedo). Ignored on native material PLYs (always lit). */
  relight?: boolean;
  /** Any CSS colour: a primitive's (default "#cccccc"); a mesh's, tinting its colour texture, for all
   *  its materials alike (default null: the file's own). */
  color?: string | null;
  /** 0 (mirror) to 1 (matte): a primitive's (default 0.5); a mesh's, scaling its roughness texture
   *  (default null: the file's own); a relit 3DGS item's (null: 1), or what a material splat's own is
   *  multiplied by (null: 1). */
  roughness?: number | null;
  /** 0 to 1: a primitive's (default 0); a mesh's, scaling its metalness texture (default null: the
   *  file's own); a relit 3DGS item's (null: 0), or what a material splat's own is multiplied by (null: 1). */
  metalness?: number | null;
  /** 0 to 1 (default 1): how opaque a primitive or a mesh is, times its file's own opacity. Below 1 what is behind it
   *  shows, splats too, and it casts no shadow (API 15). */
  opacity?: number | null;
  /** Draw a mesh with its textures (default true). False takes all of them off, the relief and the
   *  glow too: the bare shape in its colour, roughness and metalness (API 9). */
  textures?: boolean;
  /** Draw a primitive as a shadow catcher: nothing but the shadows cast onto it, while it still hides
   *  what is behind it, as a floor would. Its colour, roughness and metalness wait meanwhile. */
  shadowOnly?: boolean;
  /** How dark a shadow catcher's shadows are: their opacity, 0 to 1 (default 0.5). */
  shadowStrength?: number;
}

/** The shapes `addPrimitive` makes. */
export type PrimitiveShape = "plane" | "box" | "sphere" | "cylinder" | "cone";
export const PRIMITIVE_SHAPES: readonly PrimitiveShape[] = ["plane", "box", "sphere", "cylinder", "cone"];

/** Add a geometric primitive (API 7), one unit in size: sized, placed and turned by `setTransform`. The
 *  shape is fixed; its material fields (MaterialParams) as `setMaterial` takes them. Placed, until a
 *  `setTransform` says otherwise: a plane under the scene, as wide as it; another shape standing on that
 *  plane at the scene's centre, a quarter of its radius in size; in an empty scene, at the origin. */
export type AddPrimitiveMsg = {
  type: "addPrimitive";
  id: string;
  label?: string;
  shape: PrimitiveShape;
} & Omit<MaterialParams, "wrap" | "relight" | "textures"> & AddOptions;

/** What an item can be coloured by (API 23): how far it is from the camera, how high in the scene, or which way it faces. */
export const COLOR_BY = ["depth", "height", "normal"] as const;
/** Or a value of its file, by name (`ItemState.values`). */
export type ColorBy = (typeof COLOR_BY)[number] | { value: string };
/** The colours that values are shown in (API 23): "diverging" is for what is on both sides of a middle,
 *  "classes" for whole numbers that name something: a colour each, whatever the range. */
export const COLOR_MAPS = ["viridis", "inferno", "gray", "diverging", "classes"] as const;
export type ColorMap = (typeof COLOR_MAPS)[number];

/** How one item is drawn. Each field applies to the items that have such content, and is ignored
 *  on the others. */
export interface AppearanceParams {
  /** Point size, in screen pixels (a reconstruction's points, a point cloud, splats drawn as points). */
  pointSize?: number;
  /** How far a reconstruction's camera frustums reach, in its own units; null (the default) measures
   *  it from what its cameras see. */
  frustumScale?: number | null;
  /** Frustum line width, in screen pixels. */
  frustumLineWidth?: number;
  /** Frustum line colour, any CSS colour. */
  frustumColor?: string;
  /** Length of point tracks' trails, in time steps; null = all of them. */
  trackTrail?: number | null;
  trackOpacity?: number;
  /** Fraction of the tracks drawn. */
  trackDensity?: number;
  /** Track line width, in screen pixels. */
  trackLineWidth?: number;
  /** Smoothing of the tracks along time, in steps; 0 = raw. */
  trackSmoothing?: number;
  /** What it is coloured by, instead of its own colours and the light on them (API 23); null, the default: nothing. */
  colorBy?: ColorBy | null;
  /** Depth, height and a value: in which colours. */
  colorMap?: ColorMap;
  /** The same: the values (of depth and height, in scene units) that the first colour and the last stand for; null (the
   *  default) measures them, "shared" over all items coloured by the same that have it so. */
  colorRange?: [number, number] | "shared" | null;
}

/** Add a scene light (point or directional sun): a scene item (placed by `setTransform`, hidden,
 *  renamed and removed like any other). `position` / `rotation` (Euler XYZ degrees) are in the
 *  scene's frame; omitted, placed above the scene toward the camera (sun aimed at scene center). */
export type AddLightMsg = {
  type: "addLight";
  id: string;
  label?: string;
  position?: [number, number, number];
  rotation?: [number, number, number];
} & LightParams & AddOptions;

/** A string of lights (API 12, experimental): bulbs in soft halos along a path. They glow whatever the scene's
 *  lighting is, and light nothing themselves: add a light where they should. */
export interface LightStringParams {
  /** The path, two points or more, in the item's frame; the string runs smoothly through them. Default: a coil
   *  up a cone one unit in size. */
  points?: [number, number, number][];
  /** Bulbs (default 120, at most 5000), evenly along the path. */
  count?: number;
  /** A bulb's diameter, in the item's units; null (the default): by the path's size. */
  size?: number | null;
  /** CSS colours the bulbs take in turn (default one, a warm white). */
  colors?: string[];
  /** Default 1. */
  intensity?: number;
  /** A halo's diameter, in bulbs' (default 6; 0: none). */
  glow?: number;
  /** The wire's CSS colour (default a dark green); null: no wire. */
  wire?: string | null;
  /** The share of the bulbs that is lit, from the first (default 1). */
  reveal?: number;
  /** How many bulbs along the colours have moved (default 0). */
  shift?: number;
}

/** Add a string of lights. Without `points`, it is placed as a primitive is; with them, at the origin. */
export type AddLightStringMsg = { type: "addLightString"; id: string; label?: string } & LightStringParams & AddOptions;

/** Change a string of lights: the fields given merge in. An unknown id is ignored. */
export type SetLightStringMsg = { type: "setLightString"; id: string } & LightStringParams;

/** A text in the scene (API 14): upright, facing the view, always the same size on screen; captures and videos
 *  have it. */
export interface TextParams {
  /** What it says, over several lines with "\n". It is the item's label too: `setItemLabel` changes both. */
  text?: string;
  /** The height of its letters, in pixels of the view (default 20, 4 to 400): in a capture or a video, the same share of the picture. */
  size?: number;
  /** Any CSS colour (default white). An outline, dark or light, keeps it readable on anything. */
  color?: string;
  /** The id of an item it belongs to: it is placed in that item's own frame, follows it, shows where and while
   *  that one does, and is removed with it. null (the default): placed in the scene. */
  item?: string | null;
  /** Meshes, points and lines in front of it hide it (default false: it is drawn over everything). Splats never do. */
  occluded?: boolean;
}

/** Add a text. `position` is in the scene's frame, or with `item` in that item's; omitted, just above it. */
export type AddTextMsg = {
  type: "addText";
  id: string;
  position?: [number, number, number];
} & TextParams & AddOptions;

/** Change a text: the fields given merge in. With another `item`, its place is then in that one's frame. An unknown id is ignored. */
export type SetTextMsg = { type: "setText"; id: string } & TextParams;

export type ProjectionMode = "perspective" | "orthographic";

/** A camera item: a shot kept with the scene (API 17). */
export interface CameraParams {
  projection?: ProjectionMode;
  /** The vertical field of view of its picture, in degrees (1 to 150; perspective). */
  fov?: number;
  /** How much of the scene its picture shows from top to bottom, in scene units (orthographic). */
  orthoHeight?: number;
  /** Its picture's width and height, in pixels (default 1920 x 1080). */
  size?: [number, number];
  /** How far away is what it is about, in scene units: the point the view turns around when it looks through it. */
  focus?: number;
  /** How blurred is what is not at the focus (API 18; perspective): how wide a far-off point of light is in the picture, as a
   *  share of its height (0 to 0.2). 0, the default: all of it is sharp; 0.02 is strong. */
  blur?: number;
  /** What it keeps looking at, however either of them moves (API 18): a point in the scene's frame, or an item (the
   *  middle of it). Its rotation then does not count, and its picture is upright. Null, the default: nothing. */
  lookAt?: LookAt | null;
  /** Whether `focus` follows the distance to what it looks at (API 18). Default: true once `lookAt` is given, until
   *  `focus` is. */
  autofocus?: boolean;
}

export type LookAt = [number, number, number] | { item: string };

/** Add a camera, at `position`, looking at `target`, in the scene's frame. Without a `position` it is the current view,
 *  its lens included. */
export type AddCameraMsg = {
  type: "addCamera";
  id: string;
  label?: string;
  position?: [number, number, number];
  target?: [number, number, number];
  /** A copy of a reconstruction's photo: its place, field of view and size. */
  photo?: PhotoRef;
} & CameraParams & AddOptions;

/** Change a camera: the fields given merge in. An unknown id is ignored. */
export type SetCameraMsg = { type: "setCamera"; id: string } & CameraParams;

export type SectionShape = "box" | "plane";
export type SectionHide = "outside" | "inside";

/** What a section cuts, and how (API 23). */
export interface SectionParams {
  /** `"box"` (default): one unit wide about the item's place, as its scale has it. `"plane"`: the one through its place, across
   *  its y axis. */
  shape?: SectionShape;
  /** The side that is not drawn: `"outside"` (default) the box, which leaves what is in it, or `"inside"`, which cuts a hole. A
   *  plane's inside is what its y axis points to: below, as the scene's y points down. */
  hide?: SectionHide;
  /** The items it cuts, by id, a group with all in it; null (default): all. */
  items?: string[] | null;
}
export type SectionSettings = Required<SectionParams>;

/** Add a section: a box or a plane that cuts the scene open. Placed, until a `setTransform` says otherwise, about the scene's
 *  middle, three quarters as large as it. At most 4 cut at a time. */
export type AddSectionMsg = { type: "addSection"; id: string; label?: string } & SectionParams & AddOptions;

/** Change a section: the fields given merge in. An unknown id is ignored. */
export type SetSectionMsg = { type: "setSection"; id: string } & SectionParams;

/** A photo of a reconstruction, by its item and its image's name in the model: a camera like a camera item, but for
 *  its place and lens, which are the model's (API 17). */
export interface PhotoRef {
  item: string;
  image: string;
}

/** A camera: a camera item, by its id, or a reconstruction's photo (API 17). */
export type CameraRef = string | PhotoRef;

/** Look through a camera, whose picture is then shown whole and framed (null: no longer). An unknown one is ignored. */
export interface LookThroughMsg {
  type: "lookThrough";
  camera: CameraRef | null;
}

/** Change a light's parameters: the fields given merge in. An unknown id is ignored. */
export type SetLightMsg = { type: "setLight"; id: string } & LightParams;

/** Change an item's material: a splat's, a mesh's, a primitive's. Non-asset / unknown ids are ignored. */
export type SetMaterialMsg = { type: "setMaterial"; id: string } & MaterialParams;

/** GNM's named expressions (API 8): the classes of its semantic expression sampler, in its order. */
export const HEAD_EXPRESSIONS = [
  "surprise", "disgust", "suck", "compress_face", "stretch_face", "happy", "squint", "platysma",
  "blow", "funneler", "smile_wide", "corners_down", "pucker", "wink_left", "wink_right",
  "mouth_left", "mouth_right", "lips_roll_in", "snarl", "tongue_center",
] as const;
export type HeadExpression = (typeof HEAD_EXPRESSIONS)[number];

/** A GNM Head's shape and pose (API 8): an item loaded from GNM's `gnm_head.npz`. Each field left out
 *  keeps what the head has. Angles are in degrees, in the head's own frame: [nod (positive: down),
 *  turn (positive: toward its left), tilt (positive: toward its right shoulder)]. */
export interface HeadParams {
  /** Named expressions, each a weight from 0: their ratios choose the mix, their sum (up to 1) how far
   *  the face goes from neutral toward it. `{}` is the neutral face. */
  expressions?: Partial<Record<HeadExpression, number>>;
  /** Which face of the named expressions: 0 (the default) each mix's average one, another whole number
   *  another face of it. */
  variation?: number;
  /** GNM's 383 expression coefficients (what its fitting gives), in place of the named expressions. */
  expression?: number[];
  /** A random identity: a whole number seeding GNM's 253 identity coefficients, drawn from N(0, 1); 0
   *  (the default) is GNM's average head. */
  identitySeed?: number;
  /** GNM's 253 identity coefficients (what its fitting gives), in place of a seed. */
  identity?: number[];
  /** The neck's and the head's rotations: [nod, turn, tilt]. */
  neck?: [number, number, number];
  head?: [number, number, number];
  /** Where both eyes look: [down, toward the head's left]. */
  eyes?: [number, number];
  /** An animation to play on the head's timeline (the URL of an .npz of GNM's parameters per frame),
   *  or null for none. */
  animation?: string | null;
  /** The animation's file name, when its URL does not say it (a blob: URL). */
  animationName?: string;
  /** Texture images, by GNM's UDIM tile: "1001" the skin, "1002"/"1003" the left eye's interior and
   *  exterior, "1004"/"1005" the right eye's, "1006" the teeth and gums, "1007" the tongue (a URL each;
   *  a tile left out stays grey), or null for none. */
  textures?: Record<string, string> | null;
  /** Their file names, by tile, when the URLs do not say them (blob: URLs). */
  textureNames?: Record<string, string>;
}

/** Change a GNM Head's shape and pose (API 8): the fields given merge in. Held until the head is in;
 *  ignored for anything else. */
export type SetHeadMsg = { type: "setHead"; id: string } & HeadParams;

/** A GNM Body's shape and pose (API 10): an item loaded from GNM's `gnm_body.npz`. What a head has, but
 *  `identity` is the body's 352 coefficients (bone lengths, build, face…), `identitySeed` draws those, and
 *  an animation's rotations are the body's 64 joints'. */
export interface BodyParams extends HeadParams {
  /** The body's joints turned, by GNM's names. Replaces the whole pose; `{}` is the rest pose. The neck,
   *  head and eyes have fields of their own. */
  joints?: JointAngles;
}

/** Joints' rotations by name: each an axis-angle vector in degrees along the axes of its bone's frame
 *  (GNM's own `rotations`, in degrees); the third axis is the bone, so the third number twists it. */
export type JointAngles = Record<string, [number, number, number]>;

/** Change a GNM Body's shape and pose (API 10), as setHead does a head's. */
export type SetBodyMsg = { type: "setBody"; id: string } & BodyParams;

/** Put another of a glTF's animations on its timeline (API 8): an index into ItemState.clips. Its
 *  timeline stays where it is. Held until the item is in; ignored for anything else. */
export interface SetClipMsg { type: "setClip"; id: string; clip: number }

/** Which way a picture or a video faces: as it was placed; to the camera about its own vertical (a tree); or wholly
 *  to the camera (an icon). */
export type Facing = "fixed" | "vertical" | "camera";
export const FACINGS: readonly Facing[] = ["fixed", "vertical", "camera"];

/** Have a picture or a video face the camera, or not (API 16). Held until the item is in; ignored for anything
 *  else. One that turns takes no part in the physics. */
export interface SetFacingMsg { type: "setFacing"; id: string; facing: Facing }

/** Change how an item is drawn: the fields given merge in. A sequence's frames share one appearance. */
export type SetAppearanceMsg = { type: "setAppearance"; id: string } & AppearanceParams;

/** Give an item values to be coloured by (setAppearance's `colorBy`, API 23) from a file beside its own: an .npy, one value
 *  by the file's name, or an .npz, one by each array's; one number for each vertex, point or splat, in its file's order, or
 *  (frames, numbers) for a sequence. Another replaces them; null takes them away. Held until the item is in. */
export interface SetValuesMsg { type: "setValues"; id: string; uri: string | null; name?: string }

/** Change the label an item shows in the Scene list. */
export interface SetItemLabelMsg {
  type: "setItemLabel";
  id: string;
  label: string;
}

/** Select an item, opening its Inspector (null: nothing). Answered by `selected` when the
 *  selection changes. Works whatever `interaction.select` allows the person. */
export interface SelectItemMsg {
  type: "selectItem";
  id: string | null;
  /** Several: all of these, `id` as the last one, which the Inspector and the keys for one item are about. API 21. */
  ids?: string[];
}

/** Show frame `frame` (0-based, clamped) of a sequence item. */
export interface SetFrameMsg {
  type: "setFrame";
  id: string;
  frame: number;
}

/** Play or pause a sequence item; it loops. */
export interface SetPlayingMsg {
  type: "setPlaying";
  id: string;
  playing: boolean;
}

/** An item's part in the physics: "off" (none, the default for all but a breakable object),
 *  "static" (a fixed body others land on and bounce off) or "dynamic" (it falls and is hit). A
 *  breakable object is "off" or "dynamic"; an item that cannot take part (tracks, a sequence)
 *  ignores it. Works whatever `interaction.physics` allows the person. */
export interface SetPhysicsModeMsg {
  type: "setPhysicsMode";
  id: string;
  mode: PhysicsMode;
}

/** How one item behaves in the physics. */
export interface PhysicsParams {
  /** A breakable object's glue: each weld breaks at this many times the load it carries at rest. */
  strength?: number;
  /** A breakable object's piece hit faster than this (m/s) comes loose; null = never. */
  shatterSpeed?: number | null;
  /** Draw its collision shape, as a wireframe. */
  shape?: boolean;
}

/** Change an item's physics parameters: the fields given merge in. Ignored while it is not in the
 *  physics (setPhysicsMode). */
export type SetPhysicsMsg = { type: "setPhysics"; id: string } & PhysicsParams;

/** One of the six axis-aligned views, around the point the camera looks at. */
export type StandardView = "front" | "back" | "right" | "left" | "top" | "bottom";
export interface SetStandardViewMsg {
  type: "setStandardView";
  view: StandardView;
}

/** Place a camera item, or the view, so that items just fill its picture (API 22). It keeps its lens and, without `from`, its
 *  direction. Held until all of them are in. */
export interface FrameItemsMsg {
  type: "frameItems";
  /** Those to be in the picture, with what is attached to them; default: all of the scene that shows. */
  items?: string[];
  /** The camera item; default: the view. One that looks at something (`lookAt`) goes on doing so. */
  camera?: string;
  /** From which side: a direction in the scene's frame, from them to the camera ([0, 0, -1]: from the front). */
  from?: [number, number, number];
  /** They are also to stay in the picture for a whole turn about the upright axis through their middle. */
  turn?: boolean;
  /** What stays free on each side, as a share of the picture (0 to 0.45; default 0.05). */
  margin?: number;
}

/** Go back to the home view (`setView`'s, else the whole scene); with `id`, frame that item
 *  instead, from the current direction. */
export interface ResetViewMsg {
  type: "resetView";
  id?: string;
}

/** Ask for the viewer's state; answered by `state` with the same `requestId`. */
export interface GetStateMsg {
  type: "getState";
  requestId?: string | number;
}

/** Ask what is in the scene's items, or in those of `ids`, and what is wrong with them (API 22). Answered by `report`, in
 *  the Scene list's order. It reads all of their geometry the first time. */
export interface GetReportMsg {
  type: "getReport";
  requestId?: string | number;
  ids?: string[];
}

/** Ask for a PNG of the current view, as Capture > Save viewpoint draws it, or of a camera's: `scale` times its
 *  size (default 1), on a transparent background unless `transparent` is false (then on
 *  the viewport's). Answered by `captured` with the same `requestId`. */
export interface CaptureMsg {
  type: "capture";
  requestId?: string | number;
  scale?: number;
  transparent?: boolean;
  /** The camera it is taken with (API 17): the same picture whatever the window's size. */
  camera?: CameraRef;
  /** Its size in pixels at scale 1 (API 17; default: the camera's `size`, or the view's). One alone keeps that one's
   *  proportions. */
  width?: number;
  height?: number;
  /** With `camera`: only this pane of the split view (1 to 4), whole, at that size. */
  pane?: number;
  /** How many drawings the picture is the mean of (API 18; 1 to 1024): its edges are smoother with more. Default 1, or 64 with a
   *  camera that blurs. */
  samples?: number;
}

/** How a camera-path video is rendered. */
export interface VideoOptions {
  /** Frames from one camera to the next (default 4); 1 renders the cameras' own views. */
  framesPerCamera?: number;
  /** Default 24. */
  fps?: number;
  /** Close the path back to the first camera (default false). */
  loop?: boolean;
  /** Size, as a multiple of the first camera's image (default 1). */
  scale?: number;
  /** Vertical field of view, in degrees, for every frame (default: the cameras' own). */
  fov?: number;
}

/** Render a video flying through reconstruction `id`'s cameras, in image-name order. Reports
 *  `videoProgress`, then `videoRendered`, with the same `requestId`. One at a time. */
export type RenderVideoMsg = { type: "renderVideo"; requestId?: string | number; id: string } & VideoOptions;

export interface TimelineVideoOptions {
  /** The camera it is filmed with, where the timeline has it (API 17; default: the view). */
  camera?: CameraRef;
  /** Size in pixels (default: the camera's, or 1080 x 1920). */
  width?: number;
  height?: number;
  /** Default 30. */
  fps?: number;
  /** How many drawings each frame is the mean of (API 18; 1 to 1024). Default 1, or 16 with a camera that blurs. */
  samples?: number;
}

/** Render the scene's timeline as a video, once from start to end (API 12, experimental): it loops without a stop.
 *  It is the current view, as tall in the frame as in the window, under the timeline's camera if it has one.
 *  Answered as `renderVideo` is. The physics stands still in it, unless the timeline has it (a `physics` track, API 24). */
export type RenderTimelineMsg = { type: "renderTimeline"; requestId?: string | number } & TimelineVideoOptions;

/** Stop the video being rendered: its `videoRendered` then carries an `error`. */
export interface CancelVideoMsg {
  type: "cancelVideo";
}

/** Ask for the scene as a manifest; answered by `manifest` with the same `requestId`. `files` (API 20): also as a .zip,
 *  with a copy of every file that can be read. */
export interface ExportManifestMsg {
  type: "exportManifest";
  requestId?: string | number;
  files?: boolean;
}

/** Open a scene in place of the one there: a `scene.json` or a `.zip` at `url`, or a `manifest`, whose URLs count from `url`
 *  (default: the viewer's page). An empty manifest gives an empty scene. `add`: its items join the scene instead, whose view and
 *  settings stay; one whose id is taken gets another. Messages sent after it wait for it. Answered by `sceneOpened` (API 20). */
export interface OpenSceneMsg {
  type: "openScene";
  requestId?: string | number;
  url?: string;
  manifest?: SceneManifest;
  /** What it is called in the Scene panel (default: its file's name). */
  name?: string;
  add?: boolean;
}

/** Files that the page has itself, such as those a person picked there: opened as if dropped on the viewer. A scene, by itself or in
 *  a .zip, is opened, or added where there is one already (the person is asked); anything else joins what is there. Answered by
 *  `sceneOpened` (API 25). */
export interface OpenFilesMsg {
  type: "openFiles";
  requestId?: string | number;
  /** `path`: its name, with the folders it is in among these files, by which an .obj finds its textures and a model its photos. */
  files: { path: string; file: Blob }[];
  /** A scene among them joins the one there (true) or takes its place (false), without asking. */
  add?: boolean;
  /** Where the one file is, to save a scene over it: only from a page of the viewer's own origin. */
  handle?: FileSystemFileHandle;
}

/** What a timeline can animate. Of its `items`: `visible`, `position`, `rotation` (degrees), `scale`, `orbit`
 *  (degrees about the vertical axis through the track's `center`), a light's or a string of lights' `intensity`
 *  and `color`, a string's `reveal` and `shift`, and the `progress` of a sequence, an animated figure or glTF:
 *  0 its first frame, 1 its last; and of an item in the physics what happens to it, `physics` (API 24: PHYSICS_EVENTS).
 *  With one of these the simulation follows the timeline. Of the scene: `ambient`, `camera` (the camera item that the view goes with: a cut
 *  at each key), `cameraPosition`, `cameraTarget`, and `cameraOrbit` (degrees around what it looks at). */
export type TimelineProperty =
  | "visible" | "position" | "rotation" | "scale" | "orbit" | "intensity" | "color" | "reveal" | "shift" | "progress" | "physics"
  | "lookAt" | "focus" | "fov" | "blur" | "ambient" | "camera" | "cameraPosition" | "cameraTarget" | "cameraOrbit";

/** What a `physics` key does: "release" lets an item go that is held in its place until then, or moved by its keys, at the
 *  speed it has; "explode" is a blast in its middle, and with "crumble" the glue of a breakable one is gone: both let it go too. */
export const PHYSICS_EVENTS = ["release", "explode", "crumble"] as const;
export type PhysicsEvent = (typeof PHYSICS_EVENTS)[number];

export const TIMELINE_EASES = ["linear", "smooth", "in", "out", "hold", "through"] as const;

/** How a value goes from a key to the next one: at one speed, gently at both ends, gently at the start or at the
 *  end only; "hold" stays, then jumps at the next key; four numbers are CSS's `cubic-bezier`. "through" (API 13;
 *  for [x, y, z] but a rotation): the keys that have it are on one curve, run without a stop at each. */
export type TimelineEase = (typeof TIMELINE_EASES)[number] | [number, number, number, number];

export interface TimelineKey {
  /** Seconds from the start. The value stands from this very time on; of two keys at one time, the later one. */
  t: number;
  /** A number, true / false (which always holds), [x, y, z], a CSS colour, or for `camera` the id of a camera item (which
   *  always holds too: a cut), for `physics` what happens then, as the property has it. */
  value: number | boolean | string | [number, number, number];
  /** Default "smooth". */
  ease?: TimelineEase;
}

export const TIMELINE_PATTERNS = ["pulse", "blink", "flicker"] as const;

/** What scales a number over and over: "pulse" fades and swells, "blink" switches, "flicker" is uneven as a flame. */
export interface TimelinePattern {
  kind: (typeof TIMELINE_PATTERNS)[number];
  /** Seconds it takes to come round (0.4 or more, default 2); fitted to a whole number of times in a loop. */
  period?: number;
  /** How much of the value it takes away at the most (0 to 1, default 1). */
  depth?: number;
  /** How many periods the last of the items (of a string of lights: of its bulbs) is behind the first (default
   *  0: all together; a flicker is another for each anyway). */
  spread?: number;
  /** A blink's share of the period with all of the value (0 to 1, default 0.5). */
  duty?: number;
}

/** One property over time: its `keys` give the value (without any, the one it has), a `pattern` scales it. */
export interface TimelineTrack {
  property: TimelineProperty;
  /** The ids of the items it animates; not for the scene's own properties. One that is not there is skipped. */
  items?: string[];
  keys?: TimelineKey[];
  pattern?: TimelinePattern;
  /** A point on the axis of an `orbit`, in the frame the item is placed in (default: the scene's centre). */
  center?: [number, number, number];
}

export interface SceneTimeline {
  /** Seconds. */
  duration: number;
  /** Whether it starts again at its end (default true). */
  loop?: boolean;
  /** The camera item that the view goes with (its place, what it looks at and its lens): filled by it, not framed as by
   *  `lookThrough`. `renderTimeline` films with it unless told another. The way to move the
   *  view: the `cameraPosition` and such tracks, which it stands in for, are of before (API 18). A `camera` track, which
   *  cuts from one to another, wins over it (API 23). */
  camera?: string;
  /** Of two on one property of an item, the later one counts, but patterns multiply. */
  tracks: TimelineTrack[];
}

/** Give the scene a timeline, at its start and paused, or (null) none. It changes what is drawn, never the items
 *  themselves. API 12, experimental: its format may still change. */
export interface SetTimelineMsg {
  type: "setTimeline";
  timeline: SceneTimeline | null;
}

/** Play or pause the scene's timeline, or go to a time in it (seconds). API 12, experimental. */
export interface TimelineMsg {
  type: "timeline";
  action?: "play" | "pause";
  time?: number;
  /** See with the camera the timeline moves, or go freely from there (API 13). Playing goes back to the camera. */
  view?: TimelineView;
}
export type TimelineView = "camera" | "free";

/** What `physics` can do to one item (`id`): put it back at rest, drop it, or break it. */
export const PHYSICS_ITEM_ACTIONS = ["reset", "drop", "shatter", "explode", "volley", "crumble"] as const;
export type PhysicsItemAction = (typeof PHYSICS_ITEM_ACTIONS)[number];

/** Drive the simulation: run its clock, stop it, or put every object back where it started; or,
 *  with `id`, act on one item. */
export interface PhysicsMsg {
  type: "physics";
  action?: "play" | "pause" | "restoreAll" | PhysicsItemAction;
  /** The item a PhysicsItemAction acts on. */
  id?: string;
  /** "drop": from how high, in metres (default 3). */
  height?: number;
  /** Optional click tool ("select" | "shoot" | "blast") to activate once a physics object is ready. */
  clickMode?: "select" | "shoot" | "blast";
}

/** The two ways a multi-item add can resolve. Named as the modal's own answers, so
 *  a host-supplied hint and a user's click are the same value downstream. */
export type GroupingChoice = "temporal" | "separate";

/**
 * Extension host -> webview. A scene holds any number of reconstructions and
 * assets (meshes / point clouds / splats / tracks), each identified by a
 * host-assigned `id` (stable
 * across panel recreations) so the webview can list, toggle, and remove them.
 */
export type HostToWebview =
  | { type: "loading"; message: string }
  | AddItem
  // Several discovered models — the webview shows a chooser so the user loads one,
  // some, or all. Used by the browser hosts (web demo + drag-drop), which lack a
  // native picker; the native hosts (VS Code, PyCharm) choose host-side instead.
  | { type: "chooseColmap"; models: ColmapModelRef[] }
  // From a host that saves the scene: which file it is in now ("": none). It names it in the panel (API 20).
  | { type: "sceneFile"; path: string; state: SceneFileState }
  // To a host that keeps the scene: tell it now (`syncScene`), or once what is loading is there (API 20). `mark` (API 23): given
  // back with every `syncScene` from then on, so that one from before what the host sent last can be told.
  | { type: "askScene"; mark?: number }
  // The bytes of a file that only the webview has, as it was dropped there: by its URL in `syncScene`, or by its name
  // as one that came with the file at the URL `beside`; answered by `fileRead` (API 20).
  | { type: "readFile"; requestId: string | number; url: string; beside?: string }
  | AddGroupMsg
  | SetViewMsg
  | SetTransformMsg
  | ConfigureMsg
  | RemoveItemMsg
  | StepMsg
  | SetParentMsg
  | GroupItemsMsg
  | DuplicateItemMsg
  | OrderItemMsg
  | SetItemVisibleMsg
  | SetItemPanesMsg
  | ClosePaneMsg
  | SetItemLabelMsg
  | AddLightMsg
  | SetLightMsg
  | AddPrimitiveMsg
  | AddLightStringMsg
  | SetLightStringMsg
  | AddTextMsg
  | SetTextMsg
  | AddCameraMsg
  | AddSectionMsg
  | SetSectionMsg
  | SetCameraMsg
  | LookThroughMsg
  | AddEnvironmentMsg
  | SetEnvironmentMsg
  | SetMaterialMsg
  | SetHeadMsg
  | SetValuesMsg
  | SetBodyMsg
  | SetClipMsg
  | SetFacingMsg
  | SetAppearanceMsg
  | SelectItemMsg
  | SetFrameMsg
  | SetPlayingMsg
  | SetTimelineMsg
  | TimelineMsg
  | SetPhysicsModeMsg
  | PhysicsMsg
  | SetPhysicsMsg
  | SetStandardViewMsg
  | ResetViewMsg
  | FrameItemsMsg
  | GetStateMsg
  | GetReportMsg
  | CaptureMsg
  | RenderVideoMsg
  | RenderTimelineMsg
  | CancelVideoMsg
  | ExportManifestMsg
  | OpenSceneMsg
  | OpenFilesMsg
  | { type: "error"; message: string };

/**
 * What the viewer tells its host about the scene's items. Every add message (`addAsset`,
 * `addReconstruction`, `loadColmap`, an `addGroup` loaded as one sequence) is answered with
 * `itemAdded` once the item is in the Scene list, then `itemLoaded` when all of it is drawn, or
 * `itemFailed` if it could not be loaded; an item that was in the list is then removed (`removed`
 * follows). A COLMAP model or a sequence joins the list only once fetched, so its `itemFailed` may
 * come without `itemAdded`; one removed before it was added is answered by `removed` alone.
 * `bounds` is the item's box in the scene's own frame (COLMAP's, +y down), its placement
 * included.
 */
export type ViewerEvent =
  | { type: "itemAdded"; id: string; label: string }
  | { type: "itemLoaded"; id: string; bounds: Bounds | null }
  | { type: "itemFailed"; id: string; message: string }
  | { type: "removed"; id: string } // an item left the scene: the host can forget it
  /** The selection changed: by selectItem or a click; by a click in a split view, in which pane (1 to 4). `ids`: all that are
   *  selected, `id` last. */
  | { type: "selected"; id: string | null; ids: string[]; pane?: number };

/** The answers to `getState`, `getReport`, `capture`, `renderVideo`, `exportManifest`, `openScene` and `openFiles`, carrying the request's `requestId`. */
export type ViewerReply =
  | { type: "state"; requestId?: string | number; state: ViewerSnapshot }
  | { type: "report"; requestId?: string | number; items: ItemReport[] }
  // `data`: a PNG data URL; `error` instead when the view could not be drawn.
  | { type: "captured"; requestId?: string | number; data?: string; error?: string }
  | { type: "videoProgress"; requestId?: string | number; frame: number; frames: number }
  // `data`: the file as a data URL, `extension` "mp4" or "webm"; `error` instead when there is none.
  | { type: "videoRendered"; requestId?: string | number; data?: string; extension?: string; error?: string }
  // `archive`, asked for with `files` (API 20): the .zip, `missing` what could not be read for it; `error` instead when there is none.
  | { type: "manifest"; requestId?: string | number; manifest: SceneManifest; archive?: Blob; missing?: string[]; error?: string }
  // To `openScene` (API 20) and `openFiles` (API 25), once its items are on their way in (each has its events): `missing`, the files it names that did
  // not come with it; `error` when it could not be read, and the scene stays as it was.
  | { type: "sceneOpened"; requestId?: string | number; missing: string[]; error?: string };

/** A scene as the messages that build it, in order: a `scene.json`. */
export interface SceneManifest {
  version: 2;
  sources: HostToWebview[];
}

/** A snapshot of one light item, sent to a host that replays lights across panel recreates. */
export interface SavedLight extends LightParams {
  id: string;
  label: string;
  position: [number, number, number];
  rotation?: [number, number, number];
  color: string;
  intensity: number;
  visible: boolean;
}

/** Convert saved lights back into the HostToWebview messages that recreate them. */
export function replayLightMessages(lights: readonly SavedLight[]): HostToWebview[] {
  const out: HostToWebview[] = [];
  for (const { id, label, kind, position, rotation, color, intensity, castShadow, visible, ...rest } of lights) {
    out.push({
      type: "addLight",
      id,
      label,
      ...(kind && kind !== "point" ? { kind } : {}),
      position,
      ...(rotation ? { rotation } : {}),
      color,
      intensity,
      ...(castShadow ? { castShadow: true } : {}),
      ...rest,
    });
    if (!visible) {
      out.push({ type: "setItemVisible", id, visible: false });
    }
  }
  return out;
}

/** Webview -> extension host. */
export type WebviewToHost =
  // The viewer is listening: messages sent before this may be lost. `version` is 3DView's
  // (package.json), `apiVersion` the embedding API's (API_VERSION).
  | { type: "ready"; version: string; apiVersion: number }
  | ViewerEvent
  | ViewerReply
  | { type: "requestAdd"; kind: AddKind } // "+" in the Scene menu
  // A drop the webview could only read as URIs, not bytes — a drag out of the
  // editor's own file explorer. The host owns paths, so it opens them; only a host
  // that advertises `HostBridge.opensUris` is sent this (see dropZone.ts).
  | { type: "openUris"; uris: string[] }
  // A rendered file to save: a viewpoint PNG or a camera-path video. `data` is a
  // data URL ("data:image/png;base64,…"); the host writes it, offering the file type
  // that `suggestedName`'s extension names. Only a host that advertises
  // `HostBridge.savesFiles` is sent this; elsewhere the webview downloads it itself.
  // `what` (API 20): it is the scene, saved once the host says so (`sceneFile`).
  | { type: "saveFile"; what?: "scene"; suggestedName: string; data: string }
  // Current scene lights, and the environment in use when it is a preset (a dropped file is gone
  // with the panel), sent only when the bridge advertises `HostBridge.syncsLights` so
  // they survive a webview panel recreate. `split` (API 5): the messages that bring a split view back,
  // its configuration and the panes of each item not in all of them; absent without a split.
  // `primitives` (API 7): the messages that bring the primitives back.
  | {
      type: "syncLights"; lights: SavedLight[]; environment?: AddEnvironmentMsg;
      primitives?: (AddPrimitiveMsg | SetTransformMsg | SetItemVisibleMsg)[]; split?: (ConfigureMsg | SetItemPanesMsg)[];
    }
  // The whole scene as a manifest (what `exportManifest` gives), at most once a second after it
  // changes and never while something loads: for a host that keeps it, to bring the scene back
  // (API 11). Sent only when the bridge advertises `HostBridge.syncsScene` (VS Code).
  // `name` (API 20): what the scene is called ("": nothing yet); `unsaved`: it has changes that are not in its file.
  | { type: "syncScene"; manifest: SceneManifest; name?: string; unsaved?: boolean; mark?: number }
  // New, Open or Save in the Scene panel, for a host that does them (`HostBridge.savesScenes`), or that a person opened
  // another scene in this one's place by dropping it (API 20).
  | { type: "sceneAction"; action: SceneAction | "opened" }
  // What `readFile` asked for; without `data` if it cannot be read (API 20).
  | { type: "fileRead"; requestId: string | number; data?: ArrayBuffer };
