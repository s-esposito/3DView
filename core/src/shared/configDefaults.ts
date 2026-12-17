// The defaults of the settings the embedding configuration gained with API 3, in one place: the
// Viewer starts from them, a scene manifest leaves out what is still at them, and the demo resets
// to them between examples.
import type { VideoOptions, ViewerConfig } from "./messages";

export const CONFIG_DEFAULTS = {
  pointSize: 1.5,
  adaptivePointSize: true,
  frustumScale: null as number | null,
  frustumLineWidth: 3,
  frustumColor: "#6c8ebf",
  tracks: { trail: null as number | null, opacity: 1, density: 1, lineWidth: 3, smoothing: 0.5 },
  camera: { fov: 60, roll: 0, projection: "perspective" as const },
  physics: { gravity: 9.81, unit: 1, floor: true, speed: 1, follow: true },
} satisfies ViewerConfig;

/** A breakable object's glue (PhysicsParams.strength) until changed. */
export const PHYSICS_DEFAULTS = { strength: 10 };

/** A camera-path video's options, in the Capture panel and for `renderVideo`. */
export const VIDEO_DEFAULTS: Required<Omit<VideoOptions, "fov">> = { framesPerCamera: 4, fps: 24, loop: false, scale: 1 };
