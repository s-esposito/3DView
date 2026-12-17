// Panes of one frame under different environment maps. Swapping `scene.environment` between their
// renders would have three build every lit mesh's shader again (~27 ms a pane), so while the panes
// differ the maps are read through nodes made once, whose textures are swapped. They sit on the
// materials: with the node on the scene, three does not refresh a mesh that did not move.
import * as THREE from "three";
import { backgroundRotation, equirectUV, float, normalWorldGeometry, pmremTexture, texture, uniform } from "three/tsl";
import type { MeshStandardNodeMaterial, Node, TextureNode } from "three/webgpu";
import type { BakedEnvironment } from "./environments";

/** The blur of a backdrop drawn from a filtered map, which is coarse. */
export const SKY_BLUR = 0.08;

type MapNode = Node & { value: THREE.Texture };

export class PaneEnvironments {
  private readonly reflected: MapNode;
  private readonly soft: MapNode;
  private readonly sharp: TextureNode;
  private readonly isSoft = uniform(1);
  private readonly sky: Node;
  private readonly none = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  private readonly lit = new Set<MeshStandardNodeMaterial>();

  constructor(first: BakedEnvironment) {
    this.reflected = pmremTexture(first.envMap) as unknown as MapNode;
    // The backdrop as three draws it: a preset's from its filtered map, a file's as it is.
    const direction = backgroundRotation.mul(normalWorldGeometry).xyz;
    this.soft = pmremTexture(first.envMap, direction, float(SKY_BLUR)) as unknown as MapNode;
    this.none.needsUpdate = true;
    this.sharp = texture(this.none, equirectUV(direction));
    this.sky = this.isSoft.greaterThan(0.5).select(this.soft, this.sharp.rgb);
  }

  /** Have what `root` shows reflect these maps, and with `sky` the scene's backdrop show them. */
  bind(scene: THREE.Scene, root: THREE.Object3D, sky: boolean): void {
    (scene as { backgroundNode?: Node | null }).backgroundNode = sky ? this.sky : null;
    root.traverseVisible((o) => {
      for (const m of [(o as THREE.Mesh).material].flat() as (MeshStandardNodeMaterial | undefined)[]) {
        if (m && "isMeshStandardMaterial" in m && m.envNode !== this.reflected) {
          m.envNode = this.reflected;
          m.needsUpdate = true;
          this.lit.add(m);
        }
      }
    });
  }

  /** The environment of the pane rendered next. */
  show({ envMap, background, isPmremBackground }: BakedEnvironment): void {
    this.reflected.value = envMap;
    this.soft.value = envMap;
    this.sharp.value = isPmremBackground ? this.none : background;
    this.isSoft.value = isPmremBackground ? 1 : 0;
  }

  /** The panes share one environment again: back to the scene's own. */
  release(scene: THREE.Scene): void {
    (scene as { backgroundNode?: Node | null }).backgroundNode = null;
    for (const m of this.lit) {
      m.envNode = null;
      m.needsUpdate = true;
    }
    this.none.dispose();
  }
}
