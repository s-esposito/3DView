// A scene light (point, directional sun or spot) as a scene item: selected, moved/rotated (the
// gizmo, setTransform), hidden, renamed and removed like any other, with its own parameters.
// Carries a three.js PointLight, DirectionalLight and SpotLight (only the one of its kind is
// visible, synced every frame by SceneLighting) plus a colour-tinted marker (sphere, and an arrow
// along local +Z showing where a sun's or a spot's light goes). Hidden in captures or when
// `show.lightMarkers` is off.
import * as THREE from "three";
import { renderGroup, uniform } from "three/tsl";
import { SpotLightNode, type WebGPURenderer } from "three/webgpu";
import type { Bounds, LightKind, LightParams } from "../shared/messages";
import { hexColor } from "./config";
import type { AssetOptions, SceneLayer } from "./sceneLayer";

/** A light's parameters, every one set (messages.ts LightParams, the colour as 0xRRGGBB). */
export interface LightSettings {
  kind: LightKind;
  color: number;
  intensity: number;
  castShadow: boolean;
  /** A spot light's (kept, without effect, on the others): half its cone in degrees, and its edge (0–1). */
  angle: number;
  penumbra: number;
  /** 0 (as sharp as its map allows) to 1. */
  shadowSoftness: number;
}

export const DEFAULT_LIGHT: LightSettings = {
  kind: "point", color: 0xffffff, intensity: 3, castShadow: false, angle: 30, penumbra: 0.2, shadowSoftness: 0,
};

/** Whether its rotation matters: a sun's and a spot's light go along their local +Z. */
export const aimed = (kind: LightKind) => kind !== "point";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** `params` over `base`: a CSS colour becomes 0xRRGGBB, numbers are held to their ranges. */
export function mergeLight(base: LightSettings, params: LightParams): LightSettings {
  const { color, ...rest } = params;
  const defined = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
  const merged = { ...base, ...defined, ...(color !== undefined && { color: new THREE.Color(color).getHex() }) };
  return {
    ...merged,
    angle: clamp(merged.angle, 1, 89),
    penumbra: clamp(merged.penumbra, 0, 1),
    shadowSoftness: clamp(merged.shadowSoftness, 0, 1),
  };
}

/** The other way: the settings as the API gives them, without those at their default. */
export function lightFields(settings: LightSettings): LightParams & { color: string; intensity: number } {
  const { kind, color, intensity, castShadow, angle, penumbra, shadowSoftness } = settings;
  return {
    ...(kind !== "point" && { kind }),
    color: hexColor(color),
    intensity,
    ...(castShadow && { castShadow }),
    ...(angle !== DEFAULT_LIGHT.angle && { angle }),
    ...(penumbra !== DEFAULT_LIGHT.penumbra && { penumbra }),
    ...(shadowSoftness !== DEFAULT_LIGHT.shadowSoftness && { shadowSoftness }),
  };
}

/** A light's colour x intensity, brought up to date every render: three's own is once per browser
 *  frame, which would give every pane of a split view the first one's. */
const paneColor = (light: THREE.Light) =>
  uniform(new THREE.Color())
    .setGroup(renderGroup)
    .onRenderUpdate((_frame, { value }) => void value.copy(light.color).multiplyScalar(light.intensity));

/** A spot light whose node takes its colour from `paneColor`: on a SpotLight, `colorNode` is a
 *  projected texture, so its node has to be another (registered by `registerLightNodes`). */
class PaneSpotLight extends THREE.SpotLight {}
class PaneSpotLightNode extends SpotLightNode {
  constructor(light: PaneSpotLight) {
    super(light);
    this.colorNode = paneColor(light);
  }
}

/** Once, for the renderer: what draws a light item's spot. */
export function registerLightNodes(renderer: WebGPURenderer): void {
  renderer.library.addLight(PaneSpotLightNode, PaneSpotLight);
}

const _origin = new THREE.Vector3();
const _target = new THREE.Vector3();

export class LightLayer implements SceneLayer {
  readonly kind = "light" as const;
  readonly aside = true;
  readonly object = new THREE.Group();
  /** Analytic lights for meshes and ellipsoids; SceneLighting enables the active one each frame. */
  readonly pointLight: THREE.PointLight;
  readonly directionalLight: THREE.DirectionalLight;
  readonly spotLight: THREE.SpotLight;
  /** Child at local (0, 0, 1) so `directionalLight` and `spotLight` shine along local +Z (`lookAt` faces it). */
  readonly directionalTarget = new THREE.Object3D();
  visible = true;
  /** Where it was put, in the world, while the timeline has it elsewhere. */
  home?: THREE.Vector3;

  private readonly markerGroup = new THREE.Group();
  private readonly sphereMat = new THREE.MeshBasicMaterial();
  private readonly sphere: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly arrowGroup = new THREE.Group();
  private readonly shaft: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  private readonly cone: THREE.Mesh<THREE.ConeGeometry, THREE.MeshBasicMaterial>;
  private _size: number;

  /** `size`: the marker sphere's radius, in the scene's units (it is picked and drawn by it). */
  constructor(
    readonly id: string,
    public label: string,
    public settings: LightSettings,
    size: number
  ) {
    this._size = size;
    this.sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), this.sphereMat);

    // Direction arrow along local +Z (travel direction of directional sun rays).
    this.shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 2.2, 8), this.sphereMat);
    this.shaft.rotation.x = Math.PI / 2;
    this.shaft.position.z = 2.0;
    this.cone = new THREE.Mesh(new THREE.ConeGeometry(0.45, 1.1, 12), this.sphereMat);
    this.cone.rotation.x = Math.PI / 2;
    this.cone.position.z = 3.55;
    this.arrowGroup.add(this.shaft, this.cone);

    this.markerGroup.add(this.sphere, this.arrowGroup);
    this.markerGroup.scale.setScalar(size);

    this.pointLight = new THREE.PointLight(0xffffff, 0, 0, 2);
    this.directionalLight = new THREE.DirectionalLight(0xffffff, 0);
    // THREE.DirectionalLight defaults position to Object3D.DEFAULT_UP (0, 1, 0); reset to local origin
    // so light->target is strictly local +Z, matching worldDirectionToward() and the arrow marker.
    this.directionalLight.position.set(0, 0, 0);
    this.directionalTarget.position.set(0, 0, 1);
    this.directionalLight.target = this.directionalTarget;
    this.directionalLight.visible = false;
    this.spotLight = new PaneSpotLight(0xffffff, 0, 0, Math.PI / 6, 0, 2);
    this.spotLight.position.set(0, 0, 0);
    this.spotLight.target = this.directionalTarget;
    this.spotLight.visible = false;
    for (const light of [this.pointLight, this.directionalLight] as (THREE.Light & { colorNode?: unknown })[]) {
      light.colorNode = paneColor(light);
    }

    this.object.add(this.markerGroup, this.pointLight, this.directionalLight, this.spotLight, this.directionalTarget);
    this.set({});
  }

  /** Its three.js lights, one per kind. */
  get threeLights(): [THREE.PointLight, THREE.DirectionalLight, THREE.SpotLight] {
    return [this.pointLight, this.directionalLight, this.spotLight];
  }

  /** The three.js light of its kind: the one that shines, and casts. */
  get shining(): THREE.PointLight | THREE.DirectionalLight | THREE.SpotLight {
    const { kind } = this.settings;
    return kind === "directional" ? this.directionalLight : kind === "spot" ? this.spotLight : this.pointLight;
  }

  /** Resize the light's marker when the scene's bounds change (recomputeBounds). */
  setSize(size: number): void {
    this._size = size;
    this.markerGroup.scale.setScalar(size);
  }

  /** Change its parameters: the fields given merge in. */
  set(params: LightParams): void {
    this.settings = mergeLight(this.settings, params);
    this.sphereMat.color.setHex(this.settings.color);
    for (const light of this.threeLights) light.color.setHex(this.settings.color);
    this.spotLight.angle = THREE.MathUtils.degToRad(this.settings.angle);
    this.spotLight.penumbra = this.settings.penumbra;
    this.arrowGroup.visible = aimed(this.settings.kind);
  }

  /** Unit vector in world space pointing TOWARD the sun light (opposite its +Z travel direction; a
   *  spot's axis too). */
  worldDirectionToward(out: THREE.Vector3): THREE.Vector3 {
    this.object.updateWorldMatrix(true, true);
    _origin.setFromMatrixPosition(this.object.matrixWorld);
    _target.setFromMatrixPosition(this.directionalTarget.matrixWorld);
    out.subVectors(_origin, _target);
    const len = out.length();
    return len > 1e-9 ? out.divideScalar(len) : out.set(0, 1, 0);
  }

  /** The marker on or off (off in captures or when `show.lightMarkers` is off), without affecting lighting. */
  showMarker(on: boolean): void {
    this.markerGroup.visible = on;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.object.visible = visible;
  }

  bounds(): Bounds {
    const r = this._size;
    return { min: [-r, -r, -r], max: [r, r, r] };
  }

  setBoxVisible(): void {}
  setWireframe(): void {}
  setShaded(): void {}
  applyAssetOptions(_opts: AssetOptions): void {}

  dispose(): void {
    this.object.removeFromParent();
    this.sphere.geometry.dispose();
    this.shaft.geometry.dispose();
    this.cone.geometry.dispose();
    this.sphereMat.dispose();
    for (const light of this.threeLights) light.dispose();
  }
}
