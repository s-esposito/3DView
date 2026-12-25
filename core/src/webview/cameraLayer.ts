// The camera sub-layer of a reconstruction: one Three.js group per registered
// image, each with a frustum wireframe and (optionally) a textured image plane.
// Owns hover/selection highlighting and lazy texture loading. Picking is done by
// `cameraInteraction.ts` across all layers; each group is stamped with its layer id.
import * as THREE from "three";
import type { Line2NodeMaterial } from "three/webgpu";
import type { ModelData } from "../shared/messages";
import { ThumbnailLoader } from "./textures";
import {
  frustumCorners,
  buildFrustumLines,
  buildImagePlane,
  setImagePlaneImage,
  disposeObject,
  FRUSTUM_COLOR,
} from "./builders";

const FRUSTUM_HOVER = 0x9ad1ff;
const FRUSTUM_SELECTED = 0xffcc00;
// Cap on how many image textures are resident at once (per reconstruction). At 256px
// max edge (~170 KB RGBA8 each, no mipmaps), 256 textures stay under ~43 MB VRAM while
// displaying every image plane simultaneously in typical 100-250 camera captures.
const MAX_RESIDENT_TEXTURES = 256;

/** Identifies a picked camera: which reconstruction layer and which camera. */
export interface CameraHit {
  layerId: string;
  index: number;
}

interface CameraRecord {
  index: number;
  group: THREE.Group;
  lineMaterial: Line2NodeMaterial;
  planeMaterial?: THREE.Material;
  uri?: string;
  width: number;
  height: number;
  centerLocal: THREE.Vector3;
  requested: boolean;
  loaded: boolean;
}

export class CameraLayer {
  readonly object = new THREE.Group();
  private records = new Map<number, CameraRecord>();
  private hovered = -1;
  private selected = -1;
  private baseColor = FRUSTUM_COLOR; // default frustum color; overridden per hover/select
  private lineWidth = 0; // current frustum line width (px); tracked so no-op sweeps are skipped
  private readonly tmp = new THREE.Vector3();

  constructor(
    private readonly loader: ThumbnailLoader,
    private readonly layerId: string,
    // Notified when a texture is applied or evicted (async), so the Viewer can
    // redraw under on-demand rendering. No-op by default.
    private readonly onTextureChange: () => void = () => {}
  ) {}

  /** (Re)build all per-camera objects for a model at the given frustum scale,
   *  line width (screen px), and base color (0xRRGGBB). */
  build(
    data: ModelData,
    scale: number,
    showImages: boolean,
    lineWidth: number,
    color: number
  ): void {
    this.clear();
    this.baseColor = color;
    this.lineWidth = lineWidth;
    data.cameras.forEach((cam, index) => {
      if (!cam.fx || !cam.fy) {
        return; // no usable intrinsics
      }
      const corners = frustumCorners(cam, scale);
      const group = new THREE.Group();
      const lines = buildFrustumLines(cam.center, corners, this.baseColor, lineWidth);
      group.add(lines);

      let planeMaterial: THREE.Material | undefined;
      if (showImages && cam.imageUri) {
        const plane = buildImagePlane(corners);
        planeMaterial = plane.material as THREE.Material;
        group.add(plane);
      }

      group.userData.cameraIndex = index;
      group.userData.layerId = this.layerId;
      this.object.add(group);
      this.records.set(index, {
        index,
        group,
        lineMaterial: lines.material,
        planeMaterial,
        uri: cam.imageUri,
        width: cam.width,
        height: cam.height,
        centerLocal: new THREE.Vector3(...cam.center),
        requested: false,
        loaded: false,
      });
    });
  }

  setVisible(visible: boolean): void {
    this.object.visible = visible;
  }

  /** Hide the frustum whose lens is at `eye` (in this layer's frame; within `reach`), or its picture would fill the view;
   *  null: none. */
  hideAt(eye: THREE.Vector3 | null, reach = 0): void {
    for (const r of this.records.values()) r.group.visible = !eye || r.centerLocal.distanceTo(eye) > reach;
  }

  /** Live-update every frustum's line thickness (screen px) without a rebuild.
   *  Skips the O(n) sweep when unchanged — applyOptions re-applies all display
   *  options on unrelated changes (e.g. a point-size drag). */
  setLineWidth(width: number): void {
    if (width === this.lineWidth) {
      return;
    }
    this.lineWidth = width;
    for (const r of this.records.values()) {
      r.lineMaterial.linewidth = width;
    }
  }

  /** Live-update the base frustum color without a rebuild. Hovered/selected
   *  frustums keep their highlight color (colorFor sees this new base). Skips the
   *  O(n) sweep when unchanged (see setLineWidth). */
  setColor(color: number): void {
    if (color === this.baseColor) {
      return;
    }
    this.baseColor = color;
    for (const r of this.records.values()) {
      r.lineMaterial.color.setHex(this.colorFor(r.index));
    }
  }

  /**
   * Load textures for the cameras nearest the viewer (up to the resident cap)
   * and free those that have fallen outside it. Cheap to call on every view
   * change.
   */
  refreshTextures(viewerPosition: THREE.Vector3, layerMatrixWorld: THREE.Matrix4): void {
    const textured = [...this.records.values()].filter((r) => r.planeMaterial && r.uri);
    if (textured.length === 0) {
      return;
    }
    const ranked = textured
      .map((r) => {
        this.tmp.copy(r.centerLocal).applyMatrix4(layerMatrixWorld);
        return { record: r, dist: this.tmp.distanceTo(viewerPosition) };
      })
      .sort((a, b) => a.dist - b.dist);

    const keep = new Set<CameraRecord>();
    for (let i = 0; i < Math.min(MAX_RESIDENT_TEXTURES, ranked.length); i++) {
      const r = ranked[i].record;
      keep.add(r);
      if (!r.requested) {
        this.requestTexture(r);
      }
    }
    for (const r of textured) {
      if (!keep.has(r) && (r.loaded || r.requested)) {
        this.releaseTexture(r);
      }
    }
  }

  private requestTexture(r: CameraRecord): void {
    r.requested = true;
    const uri = r.uri!;
    this.loader.load(uri, { width: r.width, height: r.height }, (texture) => {
      // The record may have been evicted or rebuilt before the load finished.
      if (!r.planeMaterial || !r.requested) {
        texture.dispose();
        return;
      }
      setImagePlaneImage(r.planeMaterial, texture);
      r.loaded = true;
      this.onTextureChange();
    });
  }

  private releaseTexture(r: CameraRecord): void {
    if (r.planeMaterial) {
      setImagePlaneImage(r.planeMaterial, null);
    }
    r.requested = false;
    r.loaded = false;
    this.onTextureChange();
  }

  // --- Hover / selection ----------------------------------------------------
  setHover(index: number): void {
    if (index === this.hovered) {
      return;
    }
    const prev = this.hovered;
    this.hovered = index;
    this.applyColor(prev);
    this.applyColor(index);
  }

  /** Select a camera: highlight its frustum (it stays visible). */
  select(index: number): void {
    this.clearSelection();
    this.selected = index;
    this.applyColor(index);
  }

  clearSelection(): void {
    const prev = this.selected;
    this.selected = -1;
    if (prev >= 0) {
      this.applyColor(prev); // back to hover/default color
    }
  }

  clear(): void {
    this.loader.clear();
    for (const child of [...this.object.children]) {
      disposeObject(child); // detaches from `object` and frees GPU resources
    }
    this.records.clear();
    this.hovered = -1;
    this.selected = -1;
  }

  private colorFor(index: number): number {
    if (index === this.selected) {
      return FRUSTUM_SELECTED;
    }
    if (index === this.hovered) {
      return FRUSTUM_HOVER;
    }
    return this.baseColor;
  }

  private applyColor(index: number): void {
    if (index < 0) {
      return;
    }
    this.records.get(index)?.lineMaterial.color.setHex(this.colorFor(index));
  }
}
