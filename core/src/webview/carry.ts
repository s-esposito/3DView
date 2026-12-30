// How what is drawn has the value that it is coloured by (values.ts, dataColors.ts): a geometry as an attribute, splats as a
// bundle beside their data. The order is the file's, over all the meshes of an object as they are walked.
import * as THREE from "three";
import { PointCloud } from "./builders";
import { PER_SPLAT, SplatObject } from "./splats";
import { clean, type Values } from "./values";

/** Where a geometry has it. */
export const VALUE = "dataValue";

/** What of an object has a value for each of its parts, and how many: splats, points, vertices, or `copies` of one mesh. */
function carriers(object: THREE.Object3D): { of: THREE.Object3D; count: number; copies?: boolean }[] {
  const out: { of: THREE.Object3D; count: number; copies?: boolean }[] = [];
  object.traverse((o) => {
    if (o.userData.overlay) return;
    if (o instanceof SplatObject) out.push({ of: o, count: o.data.count });
    else if (o instanceof PointCloud) out.push({ of: o, count: o.points.getAttribute("position").count, copies: true });
    else if (o.userData.rows) out.push({ of: o, count: (o as THREE.InstancedMesh).count, copies: true }); // splats as ellipsoids
    else if (o instanceof THREE.Mesh || o instanceof THREE.Points || o instanceof THREE.Line) out.push({ of: o, count: o.geometry.getAttribute("position").count });
  });
  return out;
}

/** How many values what is drawn needs. */
export const countOf = (object: THREE.Object3D) => carriers(object).reduce((sum, { count }) => sum + count, 0);

/** The values that meshes have as attributes of their own (a glTF's `_NAME`, one number each), taken out of them. */
export function takeValues(object: THREE.Object3D): Values {
  const parts = carriers(object).map(({ of, count }) => ({ count, attributes: (of as THREE.Mesh).geometry.attributes }));
  const names = new Set(parts.flatMap(({ attributes }) => Object.keys(attributes).filter((k) => k.startsWith("_") && attributes[k].itemSize === 1 && !(attributes[k] instanceof THREE.InstancedBufferAttribute))));
  const values = new Map([...names].map((name) => {
    const all = new Float32Array(parts.reduce((sum, { count }) => sum + count, 0)).fill(NaN);
    let at = 0;
    for (const { count, attributes } of parts) {
      for (let i = 0; attributes[name] && i < count; i++) all[at + i] = attributes[name].getX(i);
      at += count;
    }
    return [name.slice(1), clean(all)];
  }));
  for (const { attributes } of parts) for (const name of names) delete attributes[name];
  return values;
}

/** Have what is drawn carry `values`: whether it is new to some geometry, whose materials are then to be compiled anew. What
 *  draws only some of the file's says which: `userData.rows`. */
export function carry(object: THREE.Object3D, values: Float32Array): boolean {
  let start = 0, fresh = false;
  for (const { of, count, copies } of carriers(object)) {
    const rows = of.userData.rows as Uint32Array | undefined;
    const own = rows ? Float32Array.from(rows, (i) => values[i]) : values.subarray(start, start + count);
    start += count;
    if (of instanceof SplatObject) {
      of.data.addBundle("values", PER_SPLAT, { data: { value: own.slice() } });
      of.version++;
      continue;
    }
    const { geometry } = of as THREE.Mesh, had = geometry.getAttribute(VALUE) as THREE.BufferAttribute | undefined;
    if (had) {
      had.copyArray(own);
      had.needsUpdate = true;
      continue;
    }
    const each = copies ? THREE.InstancedBufferAttribute : THREE.BufferAttribute;
    geometry.setAttribute(VALUE, new each(own.slice(), 1));
    for (const material of [(of as THREE.Mesh).material].flat()) material.needsUpdate = true;
    fresh = true;
  }
  return fresh;
}

/** Whether an object carries a value. */
export const carries = (object: THREE.Object3D) =>
  object instanceof SplatObject ? "values" in object.data.bundles : !!(object as THREE.Mesh).geometry?.hasAttribute(VALUE);
