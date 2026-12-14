# Roadmap: relighting and browser examples

Where 3DView's relighting stands (branch `dev`, 2026-12-14) and what is left before it ships, with
the examples people open from their browser. Each milestone is one reviewable change with a test
that says it is done. Work on `dev`; `main` deploys the public demo (`deploy-demo.yml`), so only
M9 touches it.

## Where it stands

- Splats whose PLY declares `roughness` / `metallic` beside `nx ny nz` load through Radix's PLY
  reader with their material (`splats.ts`, `hasMaterial`) and are shaded on the GPU by the
  scene's point lights (`lighting.ts`): GGX + Lambert, per-light wrap and ambient, ACES; plus a
  subsurface term on an optional `sss` weight, read by us into a bundle of its own (the formula is
  checked against BananaGauss's on the CPU; that bundle is NOT yet checked on any GPU backend).
- Lights are scene items (`lightLayer.ts`): gizmo, `setTransform`, hide, rename, remove, "+" →
  Light, an Inspector (colour, intensity, ambient, wrap), hold L to move one to the pointer, a
  light added with the first material file. Messages `addLight` / `setLight` (API 2).
- Demo scenes as manifests: a JSON list of messages a page plays (`docs/embedding.md`, Recipes).
- Examples: bucket `gs://3dview-examples` (project `threedview-examples`, EU, CORS read-only from
  any origin), PRIVATE. Holds `marble/marble.ply` (78 MB, 1M Gaussians) + `marble/scene.json`.
- Material files are made by BananaGauss (`s-esposito/BananaGauss`, private): Gaussians from
  albedo + normal + depth maps, from 360 panoramas, and from Hypersim scenes (fused rooms, 3M
  Gaussians). Its PLY carries `nx ny nz`, `roughness`, `metallic` and `sss`.

Verified only on the WebGL2 backend (headless Chrome, SwiftShader). The WebGPU path (Radix's
compute projection, where the lit generator runs on real GPUs) is NOT verified: headless WebGPU on
the 4090 renders a blank view even for a plain splat file, so it needs a headed browser.

Known gaps (the milestones below): lights reach only material splats; two tone mappings; ambient
and wrap per light; metals dark but for highlights (splats reflect no environment); no shadows; no way to open a scene from a link; `CLAUDE.md` not updated for
any of this; nothing released or public.

## Decisions

| # | Decision | Status |
|---|----------|--------|
| D1 | The built-in mesh lights beside light items | **Decided**: one visible **Studio lights** switch (Display, on by default): the built-in hemisphere + key light, lighting meshes AND material splats alike; light items add on top. No automatic light with a material file. The environment map stays on; "only your lights" is Studio off + Ambient 0 |
| D2 | Where ambient and wrap live | **Decided**: Ambient one scene value beside the Studio switch (the environment map's strength too); Wrap per asset, "Translucency" in a lit splat's Inspector. Lights keep colour + intensity |
| D3 | Shadows | **Decided**: shadow maps first (any scene); height-field for reliefs only if still wanted |
| D4 | The public example | **Decided**: our own relief. The marble stays private |
| D5 | Version of the release | Open; proposed 2.1.0 (the API only grows). Blocks M9 |
| D6 | Tone mapping | Open; proposed: one scene setting (None, as today, or ACES), not a hidden switch. Blocks M2 |
| D7 | This roadmap's home | Open; `CLAUDE.md` puts status in `TODO.md` (git-ignored). Proposed: move it there in M0, or keep it in `docs/` and remove it before M9 (it holds internal notes: bucket names, the private marble) |
| D8 | The Examples list | Open; proposed: built into the demo (versioned with what it can show), not an `examples.json` in the bucket. Blocks M8 |
| D9 | How our own relief's maps are made | Open: an image model, as the banana page did (closest quality), or our own depth backends + the photo as albedo (no external service; lighting stays baked in). Blocks M10a |

## Milestones (in order)

### M0. Baseline
- A committed capture script: headless Chrome (WebGL2) over the DevTools protocol, rendering
  fixed scenes and diffing against reference images taken from v2.0.2 (a mesh, plain splats,
  a COLMAP model, a material splat).
- A manual check of today's lighting on WebGPU in a headed browser.
- `CLAUDE.md` brought up to date: material decode (`readMaterial`, the `SUBSURFACE` bundle beside
  Radix's layout), `lighting.ts` (the subsurface term too), `lightLayer.ts`, lights left
  out of the scene's bounds (its rule: architecture changes update it in the same change).
- D7 applied.
- **Test**: the script reproduces the v2.0.2 references with diff = 0; the lit marble renders on
  WebGPU.

### M1. One lighting model (D1)
- One `SceneLighting` module owning every light the viewer has: the Studio lights (three's
  hemisphere + key), the light items (each `LightLayer` holds a three.js `PointLight`, decay 2,
  scaled to the splat shading's irradiance `intensity · reach / d²`), the splat shader's
  uniforms, and later ambient and tone mapping. The viewer calls it once per frame.
- The Studio switch (`configure`: `show.studio`, on by default); material splats take the Studio
  lights too (two fixed terms in `lighting.ts`); the automatic light is removed.
- Meshes and the Ellipsoids view of a material file (Lambert) take the light items.
- **Test**: with no light item and Studio on, a mesh scene renders with diff = 0 vs M0's
  reference; a grey glTF sphere + the marble + one light: moving it moves the highlight on both,
  Studio off darkens both away from it.
- **Unit**: a PointLight's intensity gives the splat irradiance at the scene centre.

### M3. Settings where they belong (D2)
- **Ambient**: one scene value beside the Studio switch (`configure.ambient`): the environment
  map's intensity for meshes (default = today's 0.6, so meshes stay identical), the ambient term
  for material splats.
- **Translucency** (wrap): per asset, in a lit splat's Inspector, one uniform set per object in the
  generator's `bind` (check first that Radix uploads it between objects, as it does
  `objectToWorld`), and a message (e.g. `setMaterial { id, wrap }`) so a manifest sets it.
- Lights keep colour and intensity: `addLight` / `setLight` drop ambient / wrap (unreleased, no
  migration). Update everything written in the old shape: the bucket's `marble/scene.json`, the
  local test manifests, `docs/embedding.md`'s examples, BananaGauss's README.
- **Test**: the ambient does not change with the number of lights; translucency on one item leaves
  another lit item unchanged; the bucket's scene opens in the old shape nowhere.

### M11. Environment lighting on material splats (after M3)
- Material splats take the scene's environment map, the one meshes already reflect
  (`scene.environment`), instead of the flat ambient term: diffuse by the Gaussian's normal,
  specular by its reflected view direction and roughness, tinted by F0 (a metal's own colour).
  M3's Ambient is its strength, for meshes and splats alike.
- Spike first: whether the generator (a compute pass on WebGPU) can sample three's PMREM texture,
  or needs a small prefiltered map of our own.
- **Test**: a metallic 1, roughness 0.1 splat sphere shows the environment and matches a glTF
  sphere of the same material within 5%; Ambient 0 renders as point lights alone, diff = 0; the
  cost at 3M splats is reported. Scene to look at: BananaGauss's Hypersim room (chrome trim, tray).

### M4. Small fixes
- `getState().items[]` carries a light's parameters (in their M3 shape).
- A light's gizmo offers Move only (Rotate / Scale disabled with a title, like `scaleLocked`).
- The light's ball is sized from the scene as it is now (on `recomputeBounds`), not at creation.
- More than `MAX_LIGHTS` visible: the Scene list marks the ones that do not shine.
- Lights survive a VS Code panel recreate (the host replays its item list; lights added in the
  viewer are not on it).
- The docs test checks configuration fields and message fields themselves (it passed for the
  removed `light` field only because the theme value `"light"` is in the docs).
- **Test**: unit tests for each; an embed test that `addLight` then `getState` returns it.

### M2. One tone mapping (D6)
- Spike first: whether three's `renderer.toneMapping` reaches Radix's splat output (Radix saves /
  restores it in one pass), and how Radix decodes splat colours (sRGB vs linear).
- Then: lit splats output linear colour, the renderer tone-maps everything by one scene setting.
- **Test**: at the default, M0's references with diff = 0; a white Lambert mesh and a white
  material splat facing one light at the same distance render within 2%.

### M8. Open a scene from a link (D8)
- `embed.html?manifest=<url>` plays a scene manifest; URIs inside resolve against the MANIFEST's
  URL (a scene and its files side by side stay portable), not the page's: the Recipe says so.
- `ThreeDView.mount({ manifest })` for parity with the URL.
- The web demo's Examples menu (per D8), each example a shareable link.
- **Test**: `embed.html?manifest=https://storage.googleapis.com/3dview-examples/marble/scene.json`
  opens the lit marble, its light in the Scene list; a malformed manifest shows its error and adds
  nothing; the docs test lists `manifest`.

### M10a. Prepare the examples (D4, D9)
- Our own relief: albedo, normal and depth maps of an image we own (per D9), converted by
  BananaGauss, with a scene manifest.
- Compact files (a coarser BananaGauss stride; `.spz` only after M7 reads materials from it).
- A budget alert on `threedview-examples`.
- **Test**: the relief converts and renders lit locally; the budget exists.

### M9. Release (D5)
- Merge `dev` → `main` as a real merge, then `git rm CLAUDE.md` on `main` before pushing
  (`CLAUDE.md`, Git); this roadmap too if D7 kept it in `docs/`. Version bumps in every
  `package.json`, README.
- Smoke-test the VS Code extension (`vscode_build.sh`) and the PyCharm plugin
  (`jetbrains_build.sh`) with a material file and a light.
- Then the consumers: GenerativeReconstruction's `submodules/3DView`; genia-demo's viewer only on
  the user's go (genia-demo is public).
- **Test**: the deployed `/v2/` demo opens a material PLY lit; existing `/v2/` embeds work
  unchanged; the framework's gradio app still shows a run.

### M10b. Examples go public (after the user's own test)
- Public read on the bucket (`allUsers` objectViewer, lifting public access prevention). Nothing
  third-party listed; the marble stays private.
- **Test**: anonymous `GET` of every listed file returns 200 with `Access-Control-Allow-Origin`
  from `https://s-esposito.github.io`; each example link opens in the deployed demo.

## Later (independent, any time after M3)

### M6. Shadows (D3: shadow maps), in three parts
- **M6a spike**: can splats render into a depth map from a light (Radix has no such pass, splats
  write no depth; a point light needs six faces, each a sorted splat render)? Its cost at 1M
  splats per light.
- **M6b**: splats → splats and meshes → splats (each Gaussian looks its shadow up).
- **M6c**: splats → meshes (three's shadow maps only see meshes).
- **Test**: M6a reports the cost; then the marble lit from the upper left darkens the wall to its
  right (> 30% luminance drop vs off); a mesh casts on a splat and a splat on a mesh; shadows off
  renders with diff = 0.

### M5. Relight a plain 3DGS file (opt-in, per item)
- An item toggle "Relight" for splats without a material: normal = the Gaussian's thinnest axis
  (`GpuSplats.normalOf`), roughness 1, the file's colour as albedo (with its baked lighting).
- **Test**: unchanged until toggled (diff = 0); toggled, moving a light changes it.

### M7. Material files everywhere else
- A breakable (physics) object from a material file keeps its material; a sequence of material
  files swaps in place; one decode per file, off the main thread (Radix's worker), the points /
  ellipsoid arrays built from Radix's ext data; materials read from `.spz` too (it has
  no field for `sss`: dropped there, or carried beside it; decide in this milestone).
- **Test**: memory of a 1M material file drops ~2x; a material sequence plays as fast as a packed
  one; a breakable marble stays lit; a material `.spz` renders lit.
