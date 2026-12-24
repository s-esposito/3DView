// A picture or a video as an item: a flat plane of its proportions, one unit high, about its origin. It stands as
// what a camera there sees: +x to the right, -y up, facing -z (the scene's axes are COLMAP's). Its material is
// unlit in both shading modes: it keeps the file's colours, and neither casts nor receives a shadow. What a picture
// has see-through is cut out, not blended, so it writes depth and sorts with splats and meshes.
import * as THREE from "three";
import type { Bounds, Facing } from "../shared/messages";

/** The longest side of a picture's texture, in pixels: more is scaled down. */
const MAX_SIDE = 8192;
/** Below this alpha a pixel is not there. */
const CUT = 0.5;

/** The plane that shows `texture`, `aspect` times as wide as it is high. */
export function pictureMesh(texture: THREE.Texture, aspect: number, cutOut: boolean): THREE.Mesh {
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8; // read from the side too
  const geometry = new THREE.PlaneGeometry(aspect, 1).rotateX(Math.PI);
  const material = new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide, alphaTest: cutOut ? CUT : 0 });
  return new THREE.Mesh(geometry, material);
}

/** The mesh of a picture file (.png / .jpg / .webp). */
export async function loadPicture(bytes: Uint8Array<ArrayBuffer>, name: string): Promise<THREE.Mesh> {
  const blob = new Blob([bytes]);
  const options: ImageBitmapOptions = { imageOrientation: "flipY", premultiplyAlpha: "none" };
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(blob, options);
  } catch {
    throw new Error(`${name} could not be read as a picture.`);
  }
  const { width, height } = image, side = Math.max(width, height);
  if (side > MAX_SIDE) {
    image.close();
    image = await createImageBitmap(blob, {
      ...options, resizeQuality: "high",
      resizeWidth: Math.max(1, Math.round((width * MAX_SIDE) / side)), resizeHeight: Math.max(1, Math.round((height * MAX_SIDE) / side)),
    });
  }
  const texture = new THREE.Texture(image);
  texture.flipY = false; // baked in: an ImageBitmap ignores it
  texture.needsUpdate = true;
  return pictureMesh(texture, width / height, !/\.jpe?g$/i.test(name));
}

const _at = new THREE.Vector3(), _scale = new THREE.Vector3(), _turn = new THREE.Quaternion(), _camera = new THREE.Vector3();
const _right = new THREE.Vector3(), _down = new THREE.Vector3(), _back = new THREE.Vector3(), _world = new THREE.Matrix4();

/** Turn `mesh`, a picture right under `item`, to `camera` for the next draw (each pane has its own): about the item's
 *  own vertical, or wholly. The item keeps its place, turn and scale. The camera's matrices are up to date. */
export function turnToCamera(mesh: THREE.Mesh, item: THREE.Object3D, facing: Exclude<Facing, "fixed">, camera: THREE.Camera): void {
  item.updateWorldMatrix(true, false);
  item.matrixWorld.decompose(_at, _turn, _scale);
  camera.matrixWorld.extractBasis(_right, _down, _back);
  if (facing === "camera") _down.negate();
  else {
    const ortho = camera.projectionMatrix.elements[15] === 1;
    if (!ortho) _back.copy(_camera.setFromMatrixPosition(camera.matrixWorld)).sub(_at);
    _down.set(0, 1, 0).applyQuaternion(_turn);
    _back.addScaledVector(_down, -_back.dot(_down));
    if (_back.lengthSq() < 1e-12) _back.set(0, 0, -1).applyQuaternion(_turn); // seen from right above: as it stands
  }
  _back.normalize().negate(); // its +z, away from the camera
  _right.crossVectors(_down, _back);
  _world.makeBasis(_right, _down, _back).scale(_scale).setPosition(_at);
  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(item.matrixWorld).invert().multiply(_world);
  mesh.matrixWorldNeedsUpdate = true;
}

/** What a picture `aspect` wide and one high may fill, whichever way it is turned. */
export function pictureBounds(aspect: number, facing: Facing): Bounds {
  const x = aspect / 2, y = 0.5, r = Math.hypot(x, y);
  const [a, b, c] = facing === "fixed" ? [x, y, 0] : facing === "vertical" ? [x, y, x] : [r, r, r];
  return { min: [-a, -b, -c], max: [a, b, c] };
}
