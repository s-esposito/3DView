// A GNM Head or Body as a mesh: ParametricModel's vertices in a three.js geometry, rewritten in place when the head
// changes (positions, normals, bounds), so the asset keeps one mesh, one material and its shading
// pairs. Neutral grey, as every uncoloured mesh, in metres with +y up (the Viewer turns it upright).
// An animation (animation.ts) gives it frames: what the clip holds for the frame drawn, the head's
// own parameters for the rest.
import * as THREE from "three";
import type { BodyParams } from "../../shared/messages";
import type { FigureAnimation } from "./animation";
import type { GnmDecoder } from "./decoder";
import type { ParametricModel } from "../parametric/model";
import { atlasUvs, triangleTiles } from "./udim";
import {
  HEAD_JOINTS, NEUTRAL, expressionCoefficients, figureFields, identityCoefficients, jointRotations, mergeFigure,
  type FigureState,
} from "./params";

export class GnmFigure {
  readonly mesh: THREE.Mesh;
  /** The model's vertices as drawn (x y z each), and the normal at each. */
  readonly vertices: Float32Array;
  private readonly normals: Float32Array;
  /** Which of them each vertex of the mesh is: one on a seam of the texture is there once per side. */
  private readonly drawn: Uint32Array;
  private current: FigureState = NEUTRAL;
  /** The expression coefficients of `current`'s named expressions (decoded once per change). */
  private face: ArrayLike<number> = [];
  private clip?: FigureAnimation;
  private index = 0;
  /** The joints `joints` may turn: those without fields of their own (a head has none). */
  private readonly posable: Set<string>;
  /** Where in the animation it is drawn: at `index`, or between two frames (drawAt). */
  private position = 0;

  constructor(readonly kind: "head" | "body", readonly model: ParametricModel, private readonly decoder: GnmDecoder) {
    this.posable = new Set(model.jointNames.filter((n) => !HEAD_JOINTS.includes(n)));
    this.vertices = new Float32Array(3 * model.vertexCount);
    this.normals = new Float32Array(3 * model.vertexCount);
    const { index, drawn, uvs } = splitSeams(model.triangles, textureCoordinates(model), model.vertexCount);
    this.drawn = drawn;
    const geometry = new THREE.BufferGeometry();
    for (const name of ["position", "normal"]) {
      geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(3 * drawn.length), 3).setUsage(THREE.DynamicDrawUsage));
    }
    if (uvs) geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    geometry.boundingBox = new THREE.Box3();
    geometry.boundingSphere = new THREE.Sphere();
    this.mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({ color: 0xcccccc, metalness: 0, roughness: 1 })
    );
    this.update();
  }

  /** Its parameters, every field filled. */
  get state(): FigureState {
    return this.current;
  }

  /** Its parameters not at their default (ItemState.head / .body, the manifest). */
  get fields(): BodyParams {
    return figureFields(this.current);
  }

  /** The animation playing, if any. */
  get animation(): FigureAnimation | undefined {
    return this.clip;
  }

  /** The animation's frame drawn. */
  get frame(): number {
    return this.index;
  }

  /** Merge `params` in and reshape the head; false when nothing changed. */
  set(params: BodyParams): boolean {
    const next = mergeFigure(this.current, params);
    if (params.joints) next.joints = Object.fromEntries(Object.entries(next.joints).filter(([name]) => this.posable.has(name)));
    if (JSON.stringify(next) === JSON.stringify(this.current)) return false;
    const face = (s: FigureState) => JSON.stringify([s.expressions, s.variation, s.expression]);
    if (face(next) !== face(this.current)) this.face = expressionCoefficients(next, this.decoder);
    this.current = next;
    this.apply();
    return true;
  }

  /** Play `clip` (from `url`, called `name`) from its first frame, or none. */
  setAnimation(clip: FigureAnimation | undefined, url: string | null, name: string | null): void {
    this.clip = clip;
    this.index = 0;
    this.current = { ...this.current, animation: clip ? url : null, animationName: clip ? name : null };
    this.apply();
  }

  /** Note the texture tiles in use (their atlas is the material's: AssetLayer.setAtlas). */
  setTextures(textures: Record<string, string> | null, names: Record<string, string> | null): void {
    this.current = { ...this.current, textures, textureNames: textures && names };
  }

  /** Draw the animation's frame `frame`, clamped to it. */
  setFrame(frame: number): void {
    const index = Math.min(Math.max(Math.round(frame), 0), Math.max((this.clip?.frameCount ?? 1) - 1, 0));
    if (index === this.index && this.position === index) return;
    this.index = index;
    this.apply();
  }

  /** Draw the animation at a position between two frames: its parameters interpolated, linearly (the
   *  rotations too, as axis-angle: fine between neighbouring frames). */
  drawAt(position: number): void {
    if (!this.clip) return;
    this.apply(Math.min(Math.max(position, 0), this.clip.frameCount - 1));
  }

  /** Be at a position, between two frames or on one: `frame` is then the nearest. */
  goTo(position: number): void {
    if (!this.clip || position === this.position) return;
    this.index = Math.round(position);
    this.apply(position);
  }

  /** Set the model from the animation at `position` (a frame, or between two), and the head's own
   *  parameters where it says nothing. */
  private apply(position = this.index): void {
    const { model, clip, current: s } = this;
    this.position = position;
    const a = Math.floor(position), f = position - a;
    const at = (rows: Float32Array[] | undefined): ArrayLike<number> | undefined => {
      if (!rows) return undefined;
      const r0 = rows[Math.min(a, rows.length - 1)], r1 = rows[Math.min(a + 1, rows.length - 1)];
      return f === 0 || r0 === r1 ? r0 : r0.map((v, i) => v + f * (r1[i] - v));
    };
    model.setIdentity(at(clip?.identity) ?? identityCoefficients(s, model));
    model.setExpression(at(clip?.expression) ?? this.face);
    model.setPose(at(clip?.rotations) ?? jointRotations(s, model), at(clip?.translation));
    this.update();
  }

  /** Rewrite the mesh from the model's current identity, expression and pose. Plain loops: it is done for each
   *  frame of an animation, and three's own ways to normals and bounds take several times as long. */
  update(): void {
    const { vertices, normals, drawn } = this;
    const { geometry } = this.mesh;
    this.model.vertices(vertices);
    vertexNormals(vertices, this.model.triangles, normals);
    const position = geometry.getAttribute("position"), normal = geometry.getAttribute("normal");
    const p = position.array, n = normal.array;
    for (let i = 0, k = 0; i < drawn.length; i++) {
      const v = 3 * drawn[i];
      for (let c = 0; c < 3; c++, k++) {
        p[k] = vertices[v + c];
        n[k] = normals[v + c];
      }
    }
    position.needsUpdate = true; // bumps its version: shadows.ts redraws the maps
    normal.needsUpdate = true;
    setBounds(vertices, geometry.boundingBox!, geometry.boundingSphere!);
  }
}

/** The normal at each vertex: the mean of its triangles', by their area. */
function vertexNormals(at: Float32Array, triangles: ArrayLike<number>, out: Float32Array): void {
  out.fill(0);
  for (let t = 0; t < triangles.length; t += 3) {
    const a = 3 * triangles[t], b = 3 * triangles[t + 1], c = 3 * triangles[t + 2];
    const bx = at[b], by = at[b + 1], bz = at[b + 2];
    const ux = at[c] - bx, uy = at[c + 1] - by, uz = at[c + 2] - bz;
    const vx = at[a] - bx, vy = at[a + 1] - by, vz = at[a + 2] - bz;
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    out[a] += x; out[a + 1] += y; out[a + 2] += z;
    out[b] += x; out[b + 1] += y; out[b + 2] += z;
    out[c] += x; out[c + 1] += y; out[c + 2] += z;
  }
  for (let i = 0; i < out.length; i += 3) {
    const x = out[i], y = out[i + 1], z = out[i + 2];
    const scale = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    out[i] = x * scale; out[i + 1] = y * scale; out[i + 2] = z * scale;
  }
}

function setBounds(at: Float32Array, box: THREE.Box3, sphere: THREE.Sphere): void {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < at.length; i += 3) {
    const x = at[i], y = at[i + 1], z = at[i + 2];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  box.min.set(x0, y0, z0);
  box.max.set(x1, y1, z1);
  const { x, y, z } = box.getCenter(sphere.center);
  let furthest = 0;
  for (let i = 0; i < at.length; i += 3) {
    const dx = at[i] - x, dy = at[i + 1] - y, dz = at[i + 2] - z;
    furthest = Math.max(furthest, dx * dx + dy * dy + dz * dz);
  }
  sphere.radius = Math.sqrt(furthest);
}

/** The model's triangles with their corners' `uvs`: a vertex is there once for each place that it has in the
 *  texture. `drawn`: which of the model's each one is. */
function splitSeams(triangles: Uint32Array, uvs: Float32Array | undefined, count: number): { index: Uint32Array; drawn: Uint32Array; uvs?: Float32Array } {
  if (!uvs) return { index: triangles, drawn: Uint32Array.from({ length: count }, (_, i) => i) };
  const index = new Uint32Array(triangles.length), drawn: number[] = [], places: number[] = [];
  const latest = new Int32Array(count).fill(-1), before: number[] = []; // a vertex's copies so far, each leading to the one before
  for (let c = 0; c < triangles.length; c++) {
    const from = triangles[c], u = uvs[2 * c], v = uvs[2 * c + 1];
    let i = latest[from];
    while (i >= 0 && (places[2 * i] !== u || places[2 * i + 1] !== v)) i = before[i];
    if (i < 0) {
      i = drawn.length;
      before.push(latest[from]);
      latest[from] = i;
      drawn.push(from);
      places.push(u, v);
    }
    index[c] = i;
  }
  return { index, drawn: Uint32Array.from(drawn), uvs: Float32Array.from(places) };
}

/** Each triangle corner's coordinates in the texture atlas; none when the model does not say where its
 *  tiles are (no UVs, or vertex groups that do not cover it): that head is drawn untextured. */
function textureCoordinates(model: ParametricModel): Float32Array | undefined {
  if (!model.triangleUvs) return undefined;
  try {
    return atlasUvs(model.triangleUvs, triangleTiles(model.triangles, model.vertexCount, (name) => model.vertexGroup(name)));
  } catch {
    return undefined;
  }
}
