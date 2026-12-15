// Procedural environment presets (Room, Studio, Outdoor, Sunset — zero external assets,
// works offline) plus equirectangular `.hdr` (Radiance RGBE) and `.exr` (OpenEXR) loading
// into Three.js PMREMGenerator so meshes, ellipsoids, and material/relit splats share one
// environment map and optional skybox backdrop.
import * as THREE from "three";
import { PMREMGenerator, type WebGPURenderer } from "three/webgpu";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import { EXRLoader } from "three/examples/jsm/loaders/EXRLoader.js";
import { ENVIRONMENT_PRESETS, type EnvironmentPreset } from "../shared/messages";

export { ENVIRONMENT_PRESETS, type EnvironmentPreset };

export interface BakedEnvironment {
  /** Prefiltered CubeUV PMREM texture bound to `scene.environment` and `SceneLighting.setEnvironment`. */
  readonly envMap: THREE.Texture;
  /** Texture shown when `show.skybox` is on (crisp equirectangular for HDR/EXR; PMREM for presets). */
  readonly background: THREE.Texture;
  /** True when `background` is a PMREM cubemap (benefits from slight backgroundBlurriness). */
  readonly isPmremBackground: boolean;
  /** Free all GPU render targets / textures owned by this environment. */
  dispose(): void;
}

const PRESET_SET: ReadonlySet<string> = new Set(ENVIRONMENT_PRESETS);

export function isEnvironmentPreset(value: string): value is EnvironmentPreset {
  return PRESET_SET.has(value);
}

/**
 * Identify an environment file's binary format from its magic bytes so extension-less URLs
 * (such as `blob:` URLs from drag-and-drop or signed cloud URLs) decode reliably.
 */
export function sniffEnvironmentFormat(bytes: Uint8Array): "exr" | "hdr" | null {
  if (bytes.length >= 4 && bytes[0] === 0x76 && bytes[1] === 0x2f && bytes[2] === 0x31 && bytes[3] === 0x01) {
    return "exr";
  }
  if (bytes.length >= 6) {
    const head = String.fromCharCode(...bytes.subarray(0, Math.min(bytes.length, 16)));
    if (head.startsWith("#?RADIANCE") || head.startsWith("#?RGBE")) {
      return "hdr";
    }
  }
  return null;
}

/** Build a procedural environment scene for PMREM baking. `"room"` is Three's exact
 *  `RoomEnvironment` so the default look stays bit-identical to `v2.0.2`. */
export function buildPresetScene(preset: EnvironmentPreset): THREE.Scene {
  switch (preset) {
    case "room":
      return new RoomEnvironment();
    case "studio":
      return buildStudioScene();
    case "outdoor":
      return buildSkyScene({
        zenith: 0x2563c4,
        midSky: 0x6ea8e8,
        horizon: 0xd8eaf8,
        groundUpper: 0x786d5e,
        groundLower: 0x302b25,
        sunColor: 0xfff5e0,
        sunStrength: 22,
        sunDir: new THREE.Vector3(0.55, 0.72, 0.42).normalize(),
        sunRadius: 2.2,
        fillColor: 0xc2ddff,
        fillStrength: 3.5,
      });
    case "sunset":
      return buildSkyScene({
        zenith: 0x16204f,
        midSky: 0x7c3e68,
        horizon: 0xff8c42,
        groundUpper: 0x4b2a22,
        groundLower: 0x1c1312,
        sunColor: 0xffa64d,
        sunStrength: 26,
        sunDir: new THREE.Vector3(0.78, 0.24, 0.58).normalize(),
        sunRadius: 2.8,
        fillColor: 0x5c74cc,
        fillStrength: 3.0,
      });
  }
}

/** Clean photographic cyclorama studio: dark enclosure + overhead, warm key, cool fill, and rim softboxes. */
function buildStudioScene(): THREE.Scene {
  const scene = new THREE.Scene();
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);

  const shell = new THREE.Mesh(
    boxGeo,
    new THREE.MeshBasicMaterial({ color: 0x1b1e24, side: THREE.BackSide })
  );
  shell.scale.set(28, 20, 28);
  scene.add(shell);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(28, 28),
    new THREE.MeshBasicMaterial({ color: 0x2a2d34 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -9.9;
  scene.add(floor);

  const addPanel = (
    pos: [number, number, number],
    scale: [number, number, number],
    hex: number,
    strength: number
  ) => {
    const col = new THREE.Color(hex).multiplyScalar(strength);
    const mat = new THREE.MeshBasicMaterial({ color: col, toneMapped: false });
    const panel = new THREE.Mesh(boxGeo, mat);
    panel.position.set(...pos);
    panel.scale.set(...scale);
    panel.lookAt(0, 0, 0);
    scene.add(panel);
  };

  // Overhead softbox
  addPanel([0, 9.2, 0], [10, 10, 0.2], 0xfffdf9, 4.2);
  // Warm key softbox (front-left)
  addPanel([-10, 3.5, 7], [7, 5.5, 0.2], 0xffe9cf, 7.5);
  // Cool fill softbox (right)
  addPanel([11, 2.0, 4], [7, 6, 0.2], 0xcce2ff, 4.0);
  // Crisp back rim strip
  addPanel([2, 5.5, -11], [11, 2.2, 0.2], 0xffffff, 6.5);
  // Subtle lower bounce strip
  addPanel([0, -6.5, 9], [9, 2.5, 0.2], 0xd8dce4, 1.4);

  return scene;
}

interface SkySpec {
  zenith: number;
  midSky: number;
  horizon: number;
  groundUpper: number;
  groundLower: number;
  sunColor: number;
  sunStrength: number;
  sunDir: THREE.Vector3;
  sunRadius: number;
  fillColor: number;
  fillStrength: number;
}

/** Procedural gradient sky dome + bright HDR sun disc for crisp directional specular reflections. */
function buildSkyScene(spec: SkySpec): THREE.Scene {
  const scene = new THREE.Scene();
  const radius = 24;
  const domeGeo = new THREE.SphereGeometry(radius, 40, 24);
  const pos = domeGeo.getAttribute("position");
  const colors = new Float32Array(pos.count * 3);

  const cZenith = new THREE.Color(spec.zenith);
  const cMid = new THREE.Color(spec.midSky);
  const cHorizon = new THREE.Color(spec.horizon);
  const cGroundHi = new THREE.Color(spec.groundUpper);
  const cGroundLo = new THREE.Color(spec.groundLower);
  const tmp = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const ny = pos.getY(i) / radius; // -1..1
    if (ny >= 0) {
      if (ny < 0.35) {
        tmp.copy(cHorizon).lerp(cMid, ny / 0.35);
      } else {
        tmp.copy(cMid).lerp(cZenith, (ny - 0.35) / 0.65);
      }
      // Subtle HDR lift near horizon and sky so ambient feels bright and natural
      tmp.multiplyScalar(1.35);
    } else {
      tmp.copy(cGroundHi).lerp(cGroundLo, Math.min(1, -ny * 2.2));
    }
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  domeGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const dome = new THREE.Mesh(
    domeGeo,
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, toneMapped: false })
  );
  scene.add(dome);

  // Bright HDR sun disc + soft halo
  const sunGeo = new THREE.CircleGeometry(spec.sunRadius, 24);
  const sunCol = new THREE.Color(spec.sunColor).multiplyScalar(spec.sunStrength);
  const sun = new THREE.Mesh(sunGeo, new THREE.MeshBasicMaterial({ color: sunCol, toneMapped: false }));
  sun.position.copy(spec.sunDir).multiplyScalar(radius - 1.5);
  sun.lookAt(0, 0, 0);
  scene.add(sun);

  const haloGeo = new THREE.CircleGeometry(spec.sunRadius * 3.2, 24);
  const haloCol = new THREE.Color(spec.sunColor).multiplyScalar(spec.sunStrength * 0.14);
  const halo = new THREE.Mesh(
    haloGeo,
    new THREE.MeshBasicMaterial({ color: haloCol, transparent: true, opacity: 0.45, toneMapped: false })
  );
  halo.position.copy(spec.sunDir).multiplyScalar(radius - 1.2);
  halo.lookAt(0, 0, 0);
  scene.add(halo);

  // Opposite sky fill glow
  const fillGeo = new THREE.CircleGeometry(7, 20);
  const fillCol = new THREE.Color(spec.fillColor).multiplyScalar(spec.fillStrength);
  const fill = new THREE.Mesh(
    fillGeo,
    new THREE.MeshBasicMaterial({ color: fillCol, transparent: true, opacity: 0.35, toneMapped: false })
  );
  fill.position.set(-spec.sunDir.x * 16, 8, -spec.sunDir.z * 16);
  fill.lookAt(0, 0, 0);
  scene.add(fill);

  return scene;
}

/** Dispose all geometries and materials inside a temporary procedural preset scene. */
function disposeScene(scene: THREE.Scene): void {
  const seenGeo = new Set<THREE.BufferGeometry>();
  const seenMat = new Set<THREE.Material>();
  scene.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      if (obj.geometry && !seenGeo.has(obj.geometry)) {
        seenGeo.add(obj.geometry);
        obj.geometry.dispose();
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m && !seenMat.has(m)) {
          seenMat.add(m);
          m.dispose();
        }
      }
    }
  });
}

/** Parse raw `.hdr` (Radiance RGBE) or `.exr` (OpenEXR) bytes into an equirectangular DataTexture. */
export function parseEnvironmentBytes(bytes: Uint8Array, nameHint = ""): THREE.DataTexture {
  const fmt = sniffEnvironmentFormat(bytes) ?? (/\.exr(\?|$)/i.test(nameHint) ? "exr" : "hdr");
  const buffer =
    bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? (bytes.buffer as ArrayBuffer)
      : bytes.slice().buffer;

  let parsed: {
    data: Float32Array | Uint16Array | Uint8Array;
    width: number;
    height: number;
    type?: THREE.TextureDataType;
    format?: THREE.PixelFormat;
    flipY?: boolean;
  };
  if (fmt === "exr") {
    const loader = new EXRLoader();
    loader.setDataType(THREE.HalfFloatType);
    parsed = loader.parse(buffer) as typeof parsed;
  } else {
    const loader = new HDRLoader();
    loader.setDataType(THREE.HalfFloatType);
    parsed = loader.parse(buffer) as typeof parsed;
  }

  const tex = new THREE.DataTexture(
    parsed.data,
    parsed.width,
    parsed.height,
    (parsed.format ?? THREE.RGBAFormat) as THREE.PixelFormat,
    parsed.type ?? THREE.HalfFloatType
  );
  if (parsed.flipY !== undefined) {
    tex.flipY = parsed.flipY;
  }
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** Bake either a procedural preset or raw `.hdr`/`.exr` bytes into a PMREM + skybox pair. */
export function bakeEnvironment(
  renderer: WebGPURenderer,
  source: EnvironmentPreset | { bytes: Uint8Array; name?: string }
): BakedEnvironment {
  const pmrem = new PMREMGenerator(renderer);
  try {
    if (typeof source === "string") {
      const envScene = buildPresetScene(source);
      const target = pmrem.fromScene(envScene, 0.04);
      disposeScene(envScene);
      return {
        envMap: target.texture,
        background: target.texture,
        isPmremBackground: true,
        dispose: () => target.dispose(),
      };
    }
    const rawTex = parseEnvironmentBytes(source.bytes, source.name);
    const target = pmrem.fromEquirectangular(rawTex);
    return {
      envMap: target.texture,
      background: rawTex,
      isPmremBackground: false,
      dispose: () => {
        target.dispose();
        rawTex.dispose();
      },
    };
  } finally {
    pmrem.dispose();
  }
}
