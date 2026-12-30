// The defaults of the settings the embedding configuration gained with API 3, in one place: the
// Viewer starts from them, a scene manifest leaves out what is still at them, and the demo resets
// to them between examples.
import type { AppearanceParams, VideoOptions, ViewerConfig } from "./messages";

export const CONFIG_DEFAULTS = {
  exposure: 0,
  split: 1,
  splitMode: "panes" as const,
  linkTimelines: false,
  interpolate: false,
  adaptivePointSize: true,
  camera: { fov: 60, roll: 0, projection: "perspective" as const },
  physics: { gravity: 9.81, unit: 1, floor: true, speed: 1, follow: true },
} satisfies ViewerConfig;

/** What a scene starts from, whatever was shown before it (openScene): every setting that is a scene's own. */
export const SCENE_DEFAULTS = {
  background: null,
  show: {
    grid: true, axes: true, box: true, points: true, frustums: true, images: true,
    shaded: false, wireframe: false, studio: false, lightMarkers: false, skybox: false,
  },
  ambient: 0.6,
  toneMapping: "none",
  environment: "room",
  envRotation: 0,
  upright: true,
  splatMode: "splatting",
  playbackFps: 10,
  playbackMode: "loop",
  ...CONFIG_DEFAULTS,
} satisfies ViewerConfig;

/** How an item is drawn (setAppearance) until changed. */
export const APPEARANCE_DEFAULTS: Required<AppearanceParams> = {
  pointSize: 1.5,
  frustumScale: null,
  frustumLineWidth: 3,
  frustumColor: "#6c8ebf",
  trackTrail: null,
  trackOpacity: 1,
  trackDensity: 1,
  trackLineWidth: 3,
  trackSmoothing: 0.5,
  colorBy: null,
  colorMap: "viridis",
  colorRange: null,
};

/** A breakable object's glue (PhysicsParams.strength) until changed. */
export const PHYSICS_DEFAULTS = { strength: 10 };

/** A timeline video's options, for `renderTimeline`: upright, as phones show it. */
export const TIMELINE_VIDEO_DEFAULTS = { width: 1080, height: 1920, fps: 30 } as const;

/** A camera-path video's options, in the Capture panel and for `renderVideo`. */
export const VIDEO_DEFAULTS: Required<Omit<VideoOptions, "fov">> = { framesPerCamera: 4, fps: 24, loop: false, scale: 1 };
