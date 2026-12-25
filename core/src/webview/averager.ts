// The mean of many drawings of one scene, before tone mapping: a lens' blur and smooth edges come out of it (lens.ts
// says from where each is drawn). The mean so far can be shown after any of them.
import * as THREE from "three";
import { float, texture, uniform } from "three/tsl";
import { NodeMaterial, QuadMesh, type WebGPURenderer } from "three/webgpu";

const target = (samples: number, depthBuffer: boolean) =>
  new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, samples, depthBuffer, generateMipmaps: false });

export class Averager {
  /** What a drawing goes into. */
  private readonly drawing: THREE.RenderTarget;
  /** The mean so far, and the one before it. */
  private means = [target(0, false), target(0, false)];
  private readonly last = texture(new THREE.Texture());
  private readonly before = texture(new THREE.Texture());
  private readonly weight = uniform(1);
  private readonly mix = quad();
  private readonly copy = quad();
  private readonly shown = texture(new THREE.Texture());
  /** How many drawings the mean is of. */
  count = 0;

  constructor(private readonly renderer: WebGPURenderer) {
    this.drawing = target(renderer.samples, true);
    this.last.value = this.drawing.texture;
    this.mix.material.fragmentNode = this.last.mul(this.weight).add(this.before.mul(float(1).sub(this.weight)));
    this.copy.material.fragmentNode = this.shown;
  }

  /** Begin a new mean. */
  reset(): void {
    this.count = 0;
  }

  /** Add what `draw` draws; a new mean has the size of what the renderer draws to now. */
  add(draw: () => void): void {
    const { renderer } = this;
    if (this.count === 0) {
      const { x, y } = renderer.getDrawingBufferSize(new THREE.Vector2());
      for (const t of [this.drawing, ...this.means]) t.setSize(x, y);
    }
    const [to, from] = this.means;
    renderer.setRenderTarget(this.drawing);
    draw();
    this.weight.value = 1 / ++this.count;
    this.before.value = from.texture;
    renderer.setRenderTarget(to);
    this.mix.render(renderer);
    renderer.setRenderTarget(null);
    this.means = [from, to];
  }

  /** Draw the mean where the renderer draws to, tone mapped as any picture. */
  show(): void {
    this.shown.value = this.means[1].texture;
    this.copy.render(this.renderer);
  }

  dispose(): void {
    for (const t of [this.drawing, ...this.means]) t.dispose();
    for (const { material } of [this.mix, this.copy]) material.dispose();
  }
}

function quad(): QuadMesh & { material: NodeMaterial } {
  const material = new NodeMaterial();
  Object.assign(material, { depthTest: false, depthWrite: false, blending: THREE.NoBlending });
  return new QuadMesh(material) as QuadMesh & { material: NodeMaterial };
}
