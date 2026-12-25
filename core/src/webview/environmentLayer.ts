// An environment map as a scene item: what meshes and material splats reflect, and the skybox. It
// has no place in the scene, so no gizmo, no bounds and nothing to pick; `visible` means in use,
// and the Viewer keeps at most one in use in a pane (useEnvironment). With none, the scene has the built-in
// Room: metallic surfaces reflect something or render black.
import * as THREE from "three";
import { isEnvironmentPreset, type EnvironmentParams, type EnvironmentPreset } from "../shared/messages";
import type { BakedEnvironment } from "./environments";
import type { SceneLayer } from "./sceneLayer";

/** An environment's parameters (messages.ts EnvironmentParams); `name` only where a file has one. */
export interface EnvironmentSettings {
  source: string;
  name?: string;
  rotation: number;
}

export const DEFAULT_ENVIRONMENT: EnvironmentSettings = { source: "studio", rotation: 0 };

export const PRESET_NAMES: Record<EnvironmentPreset, string> = {
  room: "Room",
  studio: "Studio",
  outdoor: "Day",
  sunset: "Sunset",
};

/** `params` over `base`: a new source takes its own name along; the rotation wraps at 360. */
export function mergeEnvironment(base: EnvironmentSettings, params: EnvironmentParams): EnvironmentSettings {
  const { source = base.source, rotation = base.rotation } = params;
  const name = params.name ?? (source === base.source ? base.name : undefined);
  return {
    source,
    rotation: Number.isFinite(rotation) ? ((rotation % 360) + 360) % 360 : base.rotation,
    ...(name !== undefined && { name }),
  };
}

/** What to call it: the preset's name, or the file's. */
export function environmentName({ source, name }: EnvironmentSettings): string {
  if (isEnvironmentPreset(source)) return PRESET_NAMES[source];
  if (name) return name;
  const file = source.startsWith("blob:") ? "" : source.split("?")[0].split("/").filter(Boolean).pop();
  return file ? decodeURIComponent(file) : "Custom HDRI";
}

export class EnvironmentLayer implements SceneLayer {
  readonly kind = "environment" as const;
  readonly aside = true;
  readonly object = new THREE.Group(); // empty
  label: string;
  visible = true;
  /** Its maps on the GPU, once loaded: a preset's when first used, a file's when fetched. */
  baked: BakedEnvironment | null = null;
  /** The settings whose source is what it has: where a file that cannot be loaded goes back to. */
  loaded?: EnvironmentSettings;
  /** Stops the last load begun. */
  load = new AbortController();
  /** Added by `configure`'s short form: the host is not told of it. */
  quiet = false;
  /** Puts those it replaced when it was added back in use; until it has loaded. */
  replaced?: () => void;

  constructor(readonly id: string, label: string | undefined, public settings: EnvironmentSettings) {
    this.label = label ?? environmentName(settings);
  }

  get source(): string {
    return environmentName(this.settings);
  }

  /** Change the settings; a label nobody changed follows the source. */
  set(settings: EnvironmentSettings): void {
    if (this.label === environmentName(this.settings)) this.label = environmentName(settings);
    this.settings = settings;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
  }

  bounds(): undefined {
    return undefined;
  }

  setBoxVisible(): void {}
  setWireframe(): void {}
  setShaded(): void {}
  applyAssetOptions(): void {}

  dispose(): void {
    this.load.abort();
    this.baked?.dispose();
  }
}
