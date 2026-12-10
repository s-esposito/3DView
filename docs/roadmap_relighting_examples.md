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
and wrap per light; no shadows; no way to open a scene from a link; nothing released or public.

## Decisions (2026-12-10)

| # | Decision | Decided |
|---|----------|---------|
| D1 | The built-in mesh lights (hemisphere + key) beside light items | One visible **Studio lights** switch (Display, on by default): the built-ins light meshes AND material splats alike; light items add on top; off leaves only the items. No automatic light with a material file |
| D2 | Where ambient and wrap live | **Ambient**: one scene value, beside the Studio switch (the environment map's strength too). **Wrap**: per asset, "Translucency" in a lit splat's Inspector. Lights keep colour + intensity |
| D3 | Shadows | **Shadow maps first** (any scene); height-field shadows for reliefs only if still wanted after |
| D4 | The public example | **Our own relief** (maps from an image we own, through BananaGauss). The marble stays private |
| D5 | Version of the release | open; proposed 2.1.0 (the API only grows) |
| D6 | Tone mapping | open; proposed: one scene setting (None, as today, or ACES), not a hidden switch. Blocks M2 |

## Milestones

### M1. One lighting model (D1)
A **Studio lights** switch in the Display panel (`configure`: `show.studio`), on by default: the
built-in hemisphere + key light. Everything that can be lit takes every light:
- material splats take the studio lights too (two fixed terms in `lighting.ts`: a directional
  key, a hemisphere ambient), so a material file looks lit as it loads; the light added
  automatically with the first material file is removed;
- each `LightLayer` also holds a three.js `PointLight` (decay 2) scaled to give the splat
  shading's irradiance (`intensity · reach / d²`), so meshes and the Ellipsoids view of a
  material file (Lambert) take the light items.
- **Test**: a grey glTF sphere + the marble + one light item: moving it moves the highlight on
  both; Studio off darkens both away from the item (screenshot pairs). With no light item and
  Studio on, renders of a mesh scene are pixel-identical to v2.0.2 (headless capture, diff = 0).
- **Unit**: the PointLight's intensity matches the splat irradiance at the scene centre.

### M2. One tone mapping (D6)
Lit splats output linear colour; the renderer tone-maps everything by one scene setting
(`renderer.toneMapping`), not per content type.
- **Test**: at the setting's default, unlit scenes are pixel-identical to v2.0.2. A white Lambert
  mesh and a white material splat facing the same light at the same distance render within 2%.

### M3. Settings where they belong (D2)
- **Ambient**: one scene value, a slider beside the Studio switch (`configure.ambient`): the
  environment map's intensity for meshes, the ambient term for material splats.
- **Wrap**: per asset, "Translucency" in a lit splat's Inspector, one uniform bound per object
  (the generator's `bind`), and a message (e.g. `setMaterial { id, wrap }`) so a manifest sets it.
- Lights keep colour and intensity: `addLight` / `setLight` drop ambient / wrap (unreleased: no
  migration); the Inspector's Light section loses those two sliders.
- **Test**: two lights no longer change the ambient (render diff vs one light = only the second
  light's direct term); wrap on the marble item leaves a second lit item unchanged. Docs test.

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

### M6. Shadows (D3: shadow maps first)
Per light item, a depth cube map of the scene from the light (meshes by three.js's own point
light shadows; splats by a depth pass of the splat renderer from the light), sampled in the mesh
materials and in `lighting.ts`. A per-light "Shadows" switch (cost: one scene pass per face per
light, per frame the scene or light moves). Height-field shadows for single-view reliefs stay a
possible follow-up.
- **Test**: the marble with a light from the upper left darkens the wall to its right (mean
  luminance there drops by > 30% vs shadows off); a mesh casts onto a splat and a splat onto a
  mesh (screenshot pair); shadows off renders as before (diff = 0).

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

### M10. Examples go public (D4: our own relief)
- **The relief**: albedo, normal and depth maps of an image we own (a capture of ours or a GenIA
  result, through an image model as the banana page did), converted by BananaGauss; a scene
  manifest for it. The marble stays private in the bucket.
- Compact files (a smaller stride, or SPZ with its PBR extension if Radix reads it lit), an
  `examples.json` index, a budget alert on `threedview-examples`, then public read (`allUsers`
  objectViewer, lifting public access prevention) after the user's own test.
- **Test**: anonymous `GET` of every listed file returns 200 with `Access-Control-Allow-Origin`
  from `https://s-esposito.github.io`; each example link opens in the deployed demo; the budget
  alert exists; nothing third-party is listed.

## Order

M4 → M1 → M3 → M2 (one lighting model, its settings, its tone mapping) → M8 → M10's preparation
(the relief, compact files) → M9 → M10 public. M5, M6, M7 are independent and can follow any time
after M3.
