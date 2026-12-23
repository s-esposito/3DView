// The ways the timeline has things go, drawn in the scene while it is edited: the camera's, with the camera where
// it is now, and the selected item's. In the world, over the scene's list: in no bounds, shadow or capture.
import * as THREE from "three";
import { Line2NodeMaterial } from "three/webgpu";
import { LineSegments2 } from "three/examples/jsm/lines/webgpu/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";

/** A way: its points in order, and those of its keys. */
export interface Way {
  points: THREE.Vector3[];
  keys: THREE.Vector3[];
}

/** The steps a way is drawn in. */
export const STEPS = 160;

/** The corners of what `camera` sees, `depth` before it, as segments from its eye and around. */
function eye(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, depth: number): THREE.Vector3[] {
  const wide = camera instanceof THREE.PerspectiveCamera;
  const h = wide ? depth * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) : depth / 2;
  const w = h * (wide ? camera.aspect : (camera.right - camera.left) / (camera.top - camera.bottom));
  const at = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(camera.quaternion).add(camera.position);
  const corners = [at(-w, h, -depth), at(w, h, -depth), at(w, -h, -depth), at(-w, -h, -depth)];
  const up = [at(-w / 2, 1.15 * h, -depth), at(0, 1.6 * h, -depth), at(w / 2, 1.15 * h, -depth)];
  return [
    ...corners.flatMap((c, i) => [camera.position.clone(), c, c, corners[(i + 1) % 4]]),
    ...up.flatMap((c, i) => [c, up[(i + 1) % 3]]),
  ];
}

export class TimelinePaths {
  readonly group = new THREE.Group();
  /** Of `group`, the item's way: drawn only in the panes of a split that have the item. */
  readonly item = new THREE.Group();
  /** Kept from one drawing to the next, or their shaders would be built again at every step of a drag. */
  private readonly line = new Line2NodeMaterial({ linewidth: 2, worldUnits: false, alphaToCoverage: true });
  private readonly dot = new Line2NodeMaterial({ linewidth: 9, worldUnits: false, alphaToCoverage: true });

  constructor() {
    this.group.add(this.item);
  }

  /** Draw the camera's way and the item's, and `camera` if it is to be seen, `size` big; all in the world. */
  show(way: Way | null, item: Way | null, camera: THREE.PerspectiveCamera | THREE.OrthographicCamera | null, size: number, color: THREE.Color): void {
    this.clear();
    this.line.color.copy(color);
    this.dot.color.copy(color);
    const line = (w: Way | null) => w?.points.slice(1).flatMap((p, i) => [w.points[i], p]) ?? [];
    // A line of next to no length is its round ends: a dot.
    const next = new THREE.Vector3(1e-3 * size, 0, 0);
    const dots = (w: Way | null) => w?.keys.flatMap((k) => [k, k.clone().add(next)]) ?? [];
    this.add(this.group, [...line(way), ...(camera ? eye(camera, size) : [])], this.line);
    this.add(this.group, dots(way), this.dot);
    this.add(this.item, line(item), this.line);
    this.add(this.item, dots(item), this.dot);
  }

  clear(): void {
    for (const o of [...this.group.children, ...this.item.children]) {
      if (!(o instanceof LineSegments2)) continue;
      o.removeFromParent();
      o.geometry.dispose();
    }
  }

  private add(to: THREE.Group, segments: readonly THREE.Vector3[], material: Line2NodeMaterial): void {
    if (segments.length === 0) return;
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(segments.flatMap((p) => p.toArray()));
    const lines = new LineSegments2(geometry, material);
    lines.frustumCulled = false;
    to.add(lines);
  }
}
