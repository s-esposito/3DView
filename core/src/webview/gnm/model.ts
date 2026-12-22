// Reads Google's Generative aNthropometric Model (GNM, github.com/google/GNM, Apache-2.0): the
// parametric head a `gnm_head.npz` holds, or the body of a `gnm_body.npz`, as the ParametricModel that
// gives what GNM's own NumPy implementation does (gnm/shape/gnm_xnp.py). The body's rotations are given
// in each bone's own frame, and its limbs' twist is spread over helper joints (`deformation_rig/`).
// Tested against GNM's outputs: test/gnm.test.ts, fixtures/gnm.
import type { NpyArray } from "../npz";
import { ParametricModel, type ModelData } from "../parametric/model";

/** Whether an .npz's arrays are a GNM model (and not point tracks or a chunked object). */
export function isGnmModel(arrays: Map<string, NpyArray>): boolean {
  return arrays.has("vertex_identity_basis") && arrays.has("expression_basis");
}

/** Whether a GNM model's arrays are its body. */
export function isGnmBody(arrays: Map<string, NpyArray>): boolean {
  return text(arrays, "variant") === "body";
}

export function readGnmModel(arrays: Map<string, NpyArray>): ParametricModel {
  const get = (name: string, dtype: string, shape: (number | undefined)[]): NpyArray["data"] => {
    const array = arrays.get(name);
    if (!array) throw new Error(`Not a GNM model: no ${name}`);
    if (array.dtype !== dtype || array.shape.length !== shape.length || shape.some((d, i) => d !== undefined && d !== array.shape[i])) {
      throw new Error(`GNM model: ${name} is ${array.dtype} (${array.shape}), expected ${dtype} (${shape.map((d) => d ?? "n")})`);
    }
    return array.data;
  };
  const floats = (name: string, shape: (number | undefined)[]) => get(name, "f4", shape) as Float32Array;
  const ints = (name: string, shape: (number | undefined)[]) => get(name, "i4", shape) as Int32Array;

  const template = floats("template_vertex_positions", [undefined, 3]);
  const V = template.length / 3;
  const templateJoints = floats("template_joint_positions", [undefined, 3]);
  const J = templateJoints.length / 3;
  const identityBasis = floats("vertex_identity_basis", [undefined, V, 3]);

  const frame = text(arrays, "rotation_frame") ?? "world_aligned";
  if (frame !== "world_aligned" && frame !== "bone_aligned") {
    throw new Error(`GNM model: rotation frame "${frame}" is not supported`);
  }
  if (arrays.has("deformation_rig")) { // GNM's in-memory dictionary, saved as it is
    throw new Error("GNM model: its deformation rig is pickled; save it as deformation_rig/ arrays (DeformationRig.to_flat_dict)");
  }
  let rig: ModelData["rig"];
  let weights = "skinning_weights";
  let D = J;
  if ([...arrays.keys()].some((k) => k.startsWith("deformation_rig/"))) {
    if (frame !== "bone_aligned") throw new Error("GNM model: a deformation rig without bone-aligned rotations is not supported");
    const follows = ints("deformation_rig/control_joint_indices", [undefined]);
    D = follows.length;
    const twistOf = ints("deformation_rig/twist_driver_indices", [D]);
    if (follows.some((j) => j < 0 || j >= J) || twistOf.some((j) => j < -1 || j >= J)) {
      throw new Error("GNM model: its deformation rig names a joint it does not have");
    }
    rig = { follows, twistOf, fraction: floats("deformation_rig/twist_fractions", [D]) };
    weights = "deformation_rig/skinning_weights";
  }

  const triangles = ints("triangles", [undefined, 3]);
  const uvs = arrays.get("triangle_uvs");
  const groups = new Map<string, Float32Array>();
  const groupNames = arrays.get("vertex_group_names")?.data;
  const groupWeights = arrays.get("vertex_groups");
  if (Array.isArray(groupNames) && groupWeights?.dtype === "f4" && groupWeights.data.length === groupNames.length * V) {
    groupNames.forEach((name, g) => groups.set(name, (groupWeights.data as Float32Array).subarray(g * V, (g + 1) * V)));
  }
  const names = arrays.get("joint_names")?.data;

  return new ParametricModel({
    template,
    identityBasis,
    expressionBasis: floats("expression_basis", [undefined, V, 3]),
    templateJoints,
    jointIdentityBasis: floats("joint_identity_basis", [identityBasis.length / (3 * V), J, 3]),
    jointNames: Array.isArray(names) ? names : Array.from({ length: J }, (_, j) => `joint ${j}`),
    parents: ints("joint_parent_indices", [J]),
    weights: floats(weights, [D, V]),
    // The first bodies come without them.
    correctives: arrays.has("pose_correctives_regressor") ? floats("pose_correctives_regressor", [9 * J, 3 * V]) : undefined,
    boneFrames: frame === "bone_aligned" ? floats("bone_aligned_template_joint_orientations", [J, 3, 3]) : undefined,
    rig,
    triangles: new Uint32Array(triangles), // a negative index wraps past the last vertex: refused there
    triangleUvs: uvs?.dtype === "f4" && uvs.data.length === 2 * triangles.length ? (uvs.data as Float32Array) : undefined,
    groups,
    identityFrom: skeletonSampler(arrays),
  });
}

/** A body's bone lengths (its `skel_` coefficients) vary together: GNM draws them through a matrix, z · M. */
function skeletonSampler(arrays: Map<string, NpyArray>): ModelData["identityFrom"] {
  const map = arrays.get("skeletal_pca_mapping");
  const names = arrays.get("identity_names")?.data;
  if (map?.dtype !== "f4" || !Array.isArray(names)) return undefined;
  const bones = (names as string[]).flatMap((name, k) => (name.startsWith("skel_") ? [k] : []));
  const m = map.data as Float32Array, n = bones.length;
  if (m.length !== n * n) throw new Error(`GNM model: skeletal_pca_mapping is (${map.shape}), expected (${n}, ${n})`);
  return (draws) => {
    const out = [...draws];
    bones.forEach((k, c) => { out[k] = bones.reduce((sum, z, r) => sum + draws[z] * m[r * n + c], 0); });
    return out;
  };
}

/** A single string an archive holds (a 0-d array), if it does. */
function text(arrays: Map<string, NpyArray>, name: string): string | undefined {
  const data = arrays.get(name)?.data;
  return Array.isArray(data) ? data[0] : undefined;
}
