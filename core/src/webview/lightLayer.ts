// A scene light (point or directional sun) as a scene item: selected, moved/rotated (the
// gizmo, setTransform), hidden, renamed and removed like any other, with its own parameters.
// Carries both a three.js PointLight and DirectionalLight (only the active one is visible,
// synced every frame by SceneLighting) plus a colour-tinted marker (sphere, and an arrow along
// local +Z showing the travel direction for directional/sun lights). Hidden in captures or
// when `show.lightMarkers` is off.
import * as THREE from "three";
import { renderGroup, uniform } from "three/tsl";
import type { Bounds, LightKind, LightParams } from "../shared/messages";
import { hexColor } from "./config";
import type { AssetOptions, SceneLayer } from "./sceneLayer";

/** A light's parameters, every one set (messages.ts LightParams, the colour as 0xRRGGBB). */
export interface LightSettings {
  kind: LightKind;
  color: number;
  intensity: number;
  /** A directional light only (kept, without effect, on a point light). */
  castShadow: boolean;
}

export const DEFAULT_LIGHT: LightSettings = { kind: "point", color: 0xffffff, intensity: 3, castShadow: false };

/** `params` over `base`: a CSS colour becomes 0xRRGGBB. */
export function mergeLight(base: LightSettings, params: LightParams): LightSettings {
  const { color, ...rest } = params;
  const defined = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
  return { ...base, ...defined, ...(color !== undefined && { color: new THREE.Color(color).getHex() }) };
}

/** The other way: the settings as the API gives them, without those at their default. */
export function lightFields({ kind, color, intensity, castShadow }: LightSettings): LightParams & { color: string; intensity: number } {
  return {
    ...(kind !== "point" && { kind }),
    color: hexColor(color),
    intensity,
    ...(castShadow && { castShadow }),
  };
}

const _origin = new THREE.Vector3();
const _target = new THREE.Vector3();

export class LightLayer implements SceneLayer {
  readonly kind = "light" as const;
  readonly object = new THREE.Group();
  /** Analytic lights for meshes and ellipsoids; SceneLighting enables the active one each frame. */
  readonly pointLight: THREE.PointLight;
  readonly directionalLight: THREE.DirectionalLight;
  /** Child at local (0, 0, 1) so `directionalLight` always shines along local +Z (`lookAt` faces it). */
  readonly directionalTarget = new THREE.Object3D();
  visible = true;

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
    // three's own colour uniform is brought up to date once per browser frame, so it would give every
    // pane of a split view the first one's: this one is, every render.
    for (const light of [this.pointLight, this.directionalLight] as (THREE.Light & { colorNode?: unknown })[]) {
      light.colorNode = uniform(new THREE.Color())
        .setGroup(renderGroup)
        .onRenderUpdate((_frame, { value }) => void value.copy(light.color).multiplyScalar(light.intensity));
    }

    this.object.add(this.markerGroup, this.pointLight, this.directionalLight, this.directionalTarget);
    this.set({});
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
    this.pointLight.color.setHex(this.settings.color);
    this.directionalLight.color.setHex(this.settings.color);
    this.arrowGroup.visible = this.settings.kind === "directional";
  }

  /** Unit vector in world space pointing TOWARD the sun light (opposite its +Z travel direction). */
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
    this.pointLight.dispose();
    this.directionalLight.dispose();
  }
}
