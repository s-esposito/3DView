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
  /** The mesh over the model's own vertices, for its normals; drawn itself when the model has no
   *  texture coordinates, else copied out to a vertex per triangle corner (they have their own UVs). */
  private readonly shape: THREE.BufferGeometry;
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
    const dynamic = (count: number) => new THREE.BufferAttribute(new Float32Array(3 * count), 3).setUsage(THREE.DynamicDrawUsage);
    this.shape = new THREE.BufferGeometry();
    // Both rewritten as the head changes (computeVertexNormals reuses the normals it finds).
    this.shape.setAttribute("position", dynamic(model.vertexCount));
    this.shape.setAttribute("normal", dynamic(model.vertexCount));
    this.shape.setIndex(new THREE.BufferAttribute(model.triangles, 1));
    let geometry = this.shape;
    const uvs = textureCoordinates(model);
    if (uvs) {
      geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", dynamic(model.triangles.length));
      geometry.setAttribute("normal", dynamic(model.triangles.length));
      geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    }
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

  /** The model's vertices as drawn (x y z each); the mesh may hold them once per triangle corner. */
  get vertices(): Float32Array {
    return this.shape.getAttribute("position").array as Float32Array;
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

  /** Rewrite the mesh from the model's current identity, expression and pose. */
  update(): void {
    const { shape } = this;
    const position = shape.getAttribute("position") as THREE.BufferAttribute;
    this.model.vertices(position.array as Float32Array);
    shape.computeVertexNormals();
    const { geometry } = this.mesh;
    if (geometry !== shape) {
      // Corner c of the triangles is vertex triangles[c].
      const corners = this.model.triangles;
      for (const name of ["position", "normal"]) {
        const from = shape.getAttribute(name).array as Float32Array;
        const to = geometry.getAttribute(name).array as Float32Array;
        for (let c = 0; c < corners.length; c++) {
          const v = 3 * corners[c];
          to[3 * c] = from[v];
          to[3 * c + 1] = from[v + 1];
          to[3 * c + 2] = from[v + 2];
        }
      }
    }
    (geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true; // bumps its version: shadows.ts redraws the maps
    geometry.getAttribute("normal").needsUpdate = true;
    shape.computeBoundingBox(); // over the vertices, not their copies per corner
    shape.computeBoundingSphere();
    geometry.boundingBox = shape.boundingBox;
    geometry.boundingSphere = shape.boundingSphere;
  }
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
