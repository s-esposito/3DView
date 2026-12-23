// GltfClips: the box of an item is the whole clip's, wherever the item is.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";

import { GltfClips } from "../src/webview/gltfClips";

const moves = (name: string, to: number[]) =>
  new THREE.AnimationClip(name, 1, [new THREE.VectorKeyframeTrack("box.position", [0, 1], [0, 0, 0, ...to])]);
const near = (v: THREE.Vector3, to: number[]) => v.toArray().forEach((x, i) => assert.ok(Math.abs(x - to[i]) < 1e-6, `${v.toArray()} is not ${to}`));

test("a clip's extent holds its every pose, in the frame of its root", () => {
  const root = new THREE.Group(), box = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
  box.name = "box";
  root.add(box);
  const clips = new GltfClips(root, [moves("x", [3, 0, 0]), moves("y", [0, 5, 0])]);
  near(clips.extent.min, [-1, -1, -1]);
  near(clips.extent.max, [4, 1, 1]);
  near(box.position, [0, 0, 0]);
  const item = new THREE.Group();
  item.position.set(10, 0, 0);
  item.add(root);
  clips.setClip(1, 1);
  near(clips.extent.max, [1, 6, 1]);
  near(box.position, [0, 5, 0]);
  near(box.getWorldPosition(new THREE.Vector3()), [10, 5, 0]);
  assert.equal(root.parent, item);
});

test("a skinned mesh is culled by where its clip takes it", () => {
  const geometry = new THREE.BoxGeometry(2, 2, 2), n = geometry.getAttribute("position").count;
  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Uint16Array(4 * n), 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(Array.from({ length: 4 * n }, (_, i) => (i % 4 ? 0 : 1)), 4));
  const root = new THREE.Group(), mesh = new THREE.SkinnedMesh(geometry), bone = new THREE.Bone();
  bone.name = "box";
  root.add(mesh, bone);
  mesh.bind(new THREE.Skeleton([bone]));
  const clips = new GltfClips(root, [moves("x", [6, 0, 0])]);
  near(clips.extent.max, [7, 1, 1]);
  near(mesh.boundingSphere!.center, [3, 0, 0]);
});
