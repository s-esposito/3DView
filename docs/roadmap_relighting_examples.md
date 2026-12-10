# Roadmap: relighting and browser examples

Where 3DView's relighting stands (branch `dev`, 2026-12-10) and what is left before it ships, with
the examples people open from their browser. Each milestone is one reviewable change with a test
that says it is done. Work on `dev`; `main` deploys the public demo (`deploy-demo.yml`), so only
M9 touches it.

## Where it stands

- Splats whose PLY declares `roughness` / `metallic` beside `nx ny nz` load through Radix's PLY
  reader with their material (`splats.ts`, `hasMaterial`) and are shaded on the GPU by the
  scene's point lights (`lighting.ts`): GGX + Lambert, per-light wrap and ambient, ACES.
- Lights are scene items (`lightLayer.ts`): gizmo, `setTransform`, hide, rename, remove, "+" →
  Light, an Inspector (colour, intensity, ambient, wrap), hold L to move one to the pointer, a
  light added with the first material file. Messages `addLight` / `setLight` (API 2).
- Demo scenes as manifests: a JSON list of messages a page plays (`docs/embedding.md`, Recipes).
- Examples: bucket `gs://3dview-examples` (project `threedview-examples`, EU, CORS read-only from
  any origin), PRIVATE. Holds `marble/marble.ply` (78 MB, 1M Gaussians) + `marble/scene.json`.
- Material files are made by BananaGauss (`s-esposito/BananaGauss`, private): per-pixel
  Gaussians from albedo + normal + depth maps.

Known gaps (the milestones below): lights reach only material splats; two tone mappings; ambient
and wrap per light; no way to open a scene from a link; nothing released or public.

## Decisions needed (before the milestone that names them)

| # | Decision | Default proposed | Blocks |
|---|----------|------------------|--------|
| D1 | Built-in mesh lights (hemisphere + key) off while light items exist? | Yes; environment map stays as ambient | M1 |
| D2 | Ambient scene-wide, wrap per asset (instead of both per light)? | Yes | M3 |
| D3 | Shadows: height-field (reliefs only, cheap) or shadow maps (any scene, costly)? | Height-field first | M6 |
| D4 | The marble public? Its maps are @dominikmartn's (Nano Banana) | Only with his permission; else our own relief | M10 |
| D5 | Version of the release | 2.1.0 (API only grows) | M9 |

## Milestones

### M1. One lighting model: light items light meshes too
Each `LightLayer` also holds a three.js `PointLight` (decay 2) scaled to give the splat shading's
irradiance (`intensity · reach / d²`). While any light item exists, the built-in hemisphere and
key lights are off (D1); the environment map stays. The Ellipsoids view of a material file
(Lambert) is lit by the same lights.
- **Test**: a scene with a grey glTF sphere + the marble + one light: moving the light moves the
  highlight on both (screenshot pair). With no light item, renders of a mesh scene are
  pixel-identical to v2.0.2 (headless capture, diff = 0).
- **Unit**: the PointLight's intensity matches the splat irradiance at the scene centre.

### M2. One tone mapping
Lit splats output linear colour; the renderer applies ACES (`renderer.toneMapping`) only while
light items exist, else stays as today.
- **Test**: unlit scenes pixel-identical to v2.0.2. A white Lambert mesh and a white material
  splat facing the same light at the same distance render within 2% of each other.

### M3. Settings where they belong (D2)
`ambient` becomes one scene value (Display panel + `configure.ambient`, driving the environment
intensity too); `wrap` becomes a per-asset setting in a lit splat's Inspector (+ a message, e.g.
`setMaterial { id, wrap }`). Lights keep colour and intensity. `addLight` / `setLight` drop
ambient / wrap (unreleased: no migration).
- **Test**: two lights no longer double the ambient (render diff vs one light + same ambient);
  wrap on the marble item leaves a second lit item unchanged. Docs test passes.

### M4. Small fixes
- `getState().items[]` carries a light's parameters (`light: {color, intensity}`).
- A light's gizmo offers Move only (Rotate/Scale disabled with a title, as `scaleLocked`).
- The light's ball is sized from the scene as it is now (on `recomputeBounds`), not at creation.
- More than `MAX_LIGHTS` visible: the Scene list marks the ones that do not shine.
- **Test**: unit tests for each; an embed test that `addLight` then `getState` returns its
  parameters.

### M5. Relight a plain 3DGS file (opt-in, per item)
An item toggle "Relight" for splats without a material: normal = the Gaussian's thinnest axis
(`GpuSplats.normalOf`), roughness 1, the file's colour as albedo (with its baked lighting).
- **Test**: a plain 3DGS file is unchanged until toggled (diff = 0); toggled, moving a light
  changes it.

### M6. Shadows (D3)
Height-field shadows for single-view reliefs: BananaGauss writes the depth map with the PLY (or
its path in the PLY header), the lit generator marches it toward each light, as the maps' shader
does. Shadow maps for general scenes later, as their own milestone.
- **Test**: the marble with the key light from the upper left darkens the wall to its right
  (mean luminance there drops by > 30% vs no shadows); a plain scene renders as before.

### M7. Material files everywhere else
A breakable (physics) object from a material file keeps its material; a sequence of material
files swaps in place instead of rebuilding per frame; one decode per file (the points /
ellipsoid arrays built from Radix's ext data, not a second Spark decode).
- **Test**: memory of a 1M material file drops ~2x (heap snapshot); a material sequence plays at
  the same frame rate as a packed one; a breakable marble stays lit.

### M8. Open a scene from a link
`embed.html?manifest=<url>` plays a scene manifest (the Recipes format); the web demo gets an
Examples menu listing manifests from the bucket (`examples.json` index), each with a shareable
link.
- **Test**: `embed.html?manifest=https://storage.googleapis.com/3dview-examples/marble/scene.json`
  opens the lit marble with its key light in the Scene list; a malformed manifest shows its error
  and adds nothing; the docs test lists `manifest`.

### M9. Release (D5)
Merge `dev` → `main` as 2.1.0 (CHANGELOG, README), which deploys the web demo. Then the
consumers: GenerativeReconstruction's `submodules/3DView` and genia-demo's viewer bundle.
- **Test**: the deployed `/v2/` demo opens a material PLY lit; existing `/v2/` embeds work
  unchanged (the 1.x/2.0 recipes in `embedding.md`); the framework's gradio app still shows a run.

### M10. Examples go public (D4)
Compact files (a smaller stride, or SPZ with its PBR extension if Spark/Radix read it lit),
an `examples.json` index, a budget alert on `threedview-examples`, then public read
(`allUsers` objectViewer, lifting public access prevention) after the user's own test.
- **Test**: anonymous `GET` of every listed file returns 200 with `Access-Control-Allow-Origin`
  from `https://s-esposito.github.io`; each example link opens in the deployed demo; the budget
  alert exists.

## Order

M4 → M1 → M2 → M3 (one lighting model, then its settings) → M8 → M10's preparation → M9 → M10
public. M5, M6, M7 are independent and can follow any time after M3.
