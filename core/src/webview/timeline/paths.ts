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

  /** One object per line, given another geometry each time: three keeps what it made to draw an object until its
   *  material or it is disposed of. */
  private readonly way = this.make(this.group, this.line);
  private readonly wayKeys = this.make(this.group, this.dot);
  private readonly itemWay = this.make(this.item, this.line);
  private readonly itemKeys = this.make(this.item, this.dot);

  constructor() {
    this.group.add(this.item);
  }

  private get lines(): LineSegments2[] {
    return [this.way, this.wayKeys, this.itemWay, this.itemKeys];
  }

  /** Draw the camera's way and the item's, and `camera` if it is to be seen, `size` big; all in the world. */
  show(way: Way | null, item: Way | null, camera: THREE.PerspectiveCamera | THREE.OrthographicCamera | null, size: number, color: THREE.Color): void {
    this.line.color.copy(color);
    this.dot.color.copy(color);
    const line = (w: Way | null) => w?.points.slice(1).flatMap((p, i) => [w.points[i], p]) ?? [];
    // A line of next to no length is its round ends: a dot.
    const next = new THREE.Vector3(1e-3 * size, 0, 0);
    const dots = (w: Way | null) => w?.keys.flatMap((k) => [k, k.clone().add(next)]) ?? [];
    this.put(this.way, [...line(way), ...(camera ? eye(camera, size) : [])]);
    this.put(this.wayKeys, dots(way));
    this.put(this.itemWay, line(item));
    this.put(this.itemKeys, dots(item));
  }

  clear(): void {
    for (const l of this.lines) l.visible = false;
  }

  dispose(): void {
    for (const l of this.lines) l.geometry.dispose();
    this.line.dispose();
    this.dot.dispose();
  }

  private make(to: THREE.Group, material: Line2NodeMaterial): LineSegments2 {
    const lines = new LineSegments2(new LineSegmentsGeometry(), material);
    lines.frustumCulled = false;
    lines.visible = false;
    to.add(lines);
    return lines;
  }

  private put(lines: LineSegments2, segments: readonly THREE.Vector3[]): void {
    lines.visible = segments.length > 0;
    if (!lines.visible) return;
    lines.geometry.dispose();
    lines.geometry = new LineSegmentsGeometry();
    lines.geometry.setPositions(segments.flatMap((p) => p.toArray()));
  }
}
