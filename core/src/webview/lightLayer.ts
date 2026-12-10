// A point light as a scene item: selected, moved (the gizmo, setTransform), hidden, renamed
// and removed like any other, with its own parameters. It lights the splats whose file carries
// a material (lighting.ts); meshes keep the scene's own lights. Drawn as a small ball in its
// colour, which a capture leaves out.
import * as THREE from "three";
import type { Bounds, LightParams } from "../shared/messages";
import type { AssetOptions, SceneLayer } from "./sceneLayer";

/** A light's parameters, every one set (messages.ts LightParams, the colour as 0xRRGGBB). */
export interface LightSettings {
  color: number;
  intensity: number;
  ambient: number;
  wrap: number;
}

export const DEFAULT_LIGHT: LightSettings = { color: 0xffffff, intensity: 3, ambient: 0.05, wrap: 0 };

/** `params` over `base`: a CSS colour becomes 0xRRGGBB. */
export function mergeLight(base: LightSettings, params: LightParams): LightSettings {
  const { color, ...rest } = params;
  const defined = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
  return { ...base, ...defined, ...(color !== undefined && { color: new THREE.Color(color).getHex() }) };
}

export class LightLayer implements SceneLayer {
  readonly kind = "light" as const;
  readonly object = new THREE.Group();
  visible = true;
  private readonly marker: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;

  /** `size`: the ball's radius, in the scene's units (it is picked and drawn by it). */
  constructor(
    readonly id: string,
    public label: string,
    public settings: LightSettings,
    private readonly size: number
  ) {
    this.marker = new THREE.Mesh(new THREE.SphereGeometry(size, 16, 12), new THREE.MeshBasicMaterial());
    this.object.add(this.marker);
    this.set({});
  }

  /** Change its parameters: the fields given merge in. */
  set(params: LightParams): void {
    this.settings = mergeLight(this.settings, params);
    this.marker.material.color.setHex(this.settings.color);
  }

  /** The ball on or off (off in a capture), without changing whether the light shines. */
  showMarker(on: boolean): void {
    this.marker.visible = on;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.object.visible = visible;
  }

  bounds(): Bounds {
    const r = this.size;
    return { min: [-r, -r, -r], max: [r, r, r] };
  }

  setBoxVisible(): void {}
  setWireframe(): void {}
  setShaded(): void {}
  applyAssetOptions(_opts: AssetOptions): void {}

  dispose(): void {
    this.marker.geometry.dispose();
    this.marker.material.dispose();
  }
}
