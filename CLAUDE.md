# CLAUDE.md — internal development guide

Internal architecture/convention reference for working on this codebase. Claude
Code auto-loads this file each session, so it is the single source of truth for
"how this project is built." **Keep it current: whenever you change architecture,
module responsibilities, invariants, build/commands, or conventions, update this
file in the same change.** Roadmap/status lives in [TODO.md](TODO.md); user-facing
docs live in [README.md](README.md) and [docs/](docs/) (embedding, GNM, cameras, rendering from the command line).

Outside contributors and their agents start at [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md), which also
say which parts of this file are the maintainer's alone. CI (`.github/workflows/ci.yml`) runs build, lint and tests on
every pull request and on pushes to `dev`.

## Working Principles

1. **Think before coding.** State assumptions. Surface tradeoffs. If unclear, ask — don't guess.
2. **Simplicity first.** Minimum code that solves the problem. No speculative features, abstractions, or error handling for impossible scenarios.
3. **Surgical changes.** Touch only what the task requires. Don't improve adjacent code/comments/formatting. Remove only orphans YOUR changes created. Every changed line traces to the request.
4. **Goal-driven execution.** Define verifiable success criteria upfront. For multi-step tasks, state a brief plan with checks. Loop until verified.

## Names

- The brand is uniformly **3DView**: display name / command titles **3DView**,
  GitHub repo `s-esposito/3DView`, npm names lowercased to `3dview`. npm is a
  **workspaces monorepo**: root `3dview-monorepo`, packages `@3dview/core`
  (shared), `3dview` (VS Code extension), and `3dview-demo` (GitHub Pages demo);
  VS Code command/view IDs are `3dview.*`. The PyCharm plugin (`jetbrains/`) is a
  separate Gradle build. Two names differ for historical reasons and are
  intentional (don't "fix"): the local folder `colmapview` and the Kotlin package
  `dev.colmapview`.

## Environment / commands

- (The maintainer's machine only.) **Node/npm are not on the system PATH** — they live in a conda env
  (`~/.conda/envs/groundsam3d/bin`). `.vscode/tasks.json` and
  `.vscode/settings.json` prepend it via `${env:HOME}` so VS Code tasks and
  integrated terminals work. In a raw shell, prepend it yourself.

Run from the repo root; npm workspaces orchestrate `@3dview/core`, `3dview`, and `3dview-demo`.
First time: `npm install` at the root (links the workspaces).

```bash
npm run build    # core → out/webview.js (+ check-boundaries); vscode → extension.js; demo → dist/demo.js + copies webview.js
npm run watch    # build core once, then watch-rebuild the extension
npm run lint     # tsc --noEmit in each package, sources AND tests (tsconfig.test.json,
                 # since tsconfig.json scopes the build to src) — MUST be clean:
                 # esbuild type-checks nothing, here or in the test bundle
npm run check    # boundary guard (host-agnostic core); also runs inside core's build
npm test         # esbuild --test per package, then node --test
npm run test:render   # scripts/render.mjs on small scenes (needs the build and a Chrome)
./vscode_build.sh     # build monorepo + vsce package → vscode/*.vsix (then code --install-extension)
./jetbrains_build.sh  # build webview bundle + gradle buildPlugin → jetbrains/build/distributions/*.zip
```


## Architecture — runtime domains

An npm-workspaces monorepo: a host-agnostic **core** (`@3dview/core`) consumed by
thin hosts — the **vscode** extension (`3dview`), the **demo** web page
(`3dview-demo`), and the **jetbrains** PyCharm plugin (a separate Gradle build).
The webview bundle is byte-identical across hosts; each talks to it only via
`postMessage`. Dependencies point inward only. See **The no-mixing boundary** below.

```
core/                  @3dview/core — host-agnostic; builds out/webview.js. No vscode/Node/JVM.
  src/index.ts           public API consumed by hosts (re-exports shared + colmap)
  src/shared/
    messages.ts          host↔webview message contract + DTOs (HostToWebview/WebviewToHost)
    configDefaults.ts    the defaults of the settings `configure` gained with API 3, plus an
                         item's appearance, a video's and the glue's: the Viewer starts from
                         them, a manifest leaves out what is still at them, a scene that is opened resets to them (SCENE_DEFAULTS; config.test.ts holds them
                         equal to the modules' own constants)
    hostBridge.ts        getHostBridge(): the neutral window.__viewerHost channel
                         (+ opensUris: whether this host can open files by path;
                         savesFiles: whether it saves captures itself — VS Code and
                         PyCharm do, via a save dialog; elsewhere the webview
                         downloads them in-page, so an embedding page needs nothing;
                         opensArchives: whether the "+" menu offers "COLMAP (zip)" —
                         the "archive" AddKind — only the demo sets it;
                         syncsLights: whether the host persists lights (and a preset
                         environment, the primitives, the split and the items' panes) via `syncLights`
                         messages — no bundled host sets it any more; syncsScene: whether the host keeps
                         the whole scene: the webview posts it as a manifest (`syncScene`, once a second
                         at most, never while loading) — VS Code sets it; savesScenes: whether it opens and saves
                         scenes itself — VS Code: New / Open / Save go to it as `sceneAction`, it answers with `sceneFile`)
    naming.ts            compareNatural + sharedFolderName: how items opened together
                         are ordered and named, shared by the hosts and the webview
    uriList.ts           text/uri-list: the payload a drag that names files (rather
                         than handing over bytes) carries, decoded once for both the
                         webview's drop zone and a host's own drop targets
    manifest.ts          buildSceneManifest(): pure serializer turning ViewerSnapshot
                         (+ per-item source hints) into a replayable `scene.json`
                         manifest (parseManifest-compatible). `asRead`: its files at the URLs they were
                         read from (blob: too), for who reads them now; mapManifestUris: every file a message names
    sceneFiles.ts        a scene's files, one list for all: packScene (a manifest `asRead` → the files of a .zip,
                         read one at a time by the caller's `ReadFile`; what cannot be read keeps its link, `left`),
                         openScene (a scene.json among files that came with it → messages; `missing`), joining (add
                         a scene to another: its items only, taken ids renamed; a copy of an item uses the same). filesBeside: what an .obj / .mtl /
                         .gltf / .glb names. A new message that names a file goes into mapManifestUris
    sceneTree.ts         who is attached to whom, by id: above, below, canHang (no circles), asTree (the Scene list, and a saved scene's
                         order), moveBefore (a new place in it), putBack (where what comes back was in the list). Pure
    zip.ts               the one .zip reader and writer (NumPy's too), on Blobs: a stored file is a slice, never
                         copied. No zip64: 4 GB
  src/colmap/            Pure COLMAP library: parsing + pose + bounds (byte buffers/strings)
    reader.ts            little-endian binary cursor
    cameras.ts/images.ts/points3d.ts   .bin + .txt parsers
    pose.ts              qvec/tvec → camera center (-R^T t) + worldFromCamera (R^T)
    bounds.ts            computeBounds(positions) → axis-aligned Bounds
    grouping.ts          pure path classification: basename/isImagePath +
                         groupColmapModels (a flat file list → the model trios in
                         it), shared by drag-drop and the demo's folder picker
    types.ts             Camera/Image/PointCloud + model→params, modelName()
    index.ts             pure public surface
  src/embed/             The embedding kit for web pages (2.0): published per major on Pages;
                         its reference is docs/embedding.md, and test/embeddingDocs.test.ts fails
                         on any message, config field, URL parameter or SDK method it lacks
    items.ts             EmbedItem ({url} | {colmap} | {sequence}) → the add messages,
                         parseEmbedParams (embed.html's URL parameters), and parseManifest
                         (validates manifest `sources`, allowlists message types, resolves
                         relative URIs against the manifest URL); pure, node-tested
    frame.ts             → out/embed-frame.js: embed.html's host bridge (config from the URL,
                         optional async `?manifest=<url>` fetch, items sent on ready, every
                         viewer message posted to the parent)
    sdk.ts               → out/embed.js: the SDK, global ThreeDView.mount() → EmbeddedViewer
                         (promises over the same messages; events filtered by iframe window)
  src/webview/           Browser UI (DOM + three) → out/webview.js
    main.ts              entry/glue: host bridge, message channel, keyboard, status &
                         LoadingTracker progress bar
    loadingTracker.ts    LoadingTracker (pure concurrent load-progress state machine),
                         readStreamBytes / fetchBytesWithProgress (pre-allocated buffer
                         when Content-Length is known, chunk-list fallback otherwise),
                         formatBytes, yieldToPaint; node-tested
    colmapLoader.ts      loadColmapFromUrls(): fetch model files (streaming combined byte
                         progress) → pure parsers → ModelData
    sideFiles.ts         the files that came with an .obj or a .gltf, by path or name: a
                         blob: URL has no folder for the loader to look in
    dropZone.ts          drag-and-drop (all hosts): dropped files/folders, by path, to
                         SceneDocument.take, as an `openFiles` message's; a drop carrying only URIs (a drag out
                         of the editor's file explorer) goes back to the host as openUris
    intake.ts            files (dropped, or in a .zip) that are no scene → blob: URLs → host-shaped
                         loadColmap / addAsset / addGroup messages
    sceneDocument.ts     SceneDocument: the scene as something with a name that is opened, changed and saved (openScene,
                         a dropped scene, pack, `unsaved`: contentKey differs from when it was opened or saved; looking
                         around and playing are no change; what a page or host adds is none either, `notMine`; an edit of a person's
                         while an opened scene settles is, `Viewer.edits`)
    viewer.ts            Viewer: scene graph/camera/layers/global display — THE seam
    sceneLayer.ts        SceneLayer interface + ReconstructionLayer + DisplayOptions
                         (a reconstruction's) + AssetOptions (an asset's), both an item's
                         Appearance plus the scene-wide switches they draw under
    assetLayer.ts        AssetLayer (SceneLayer): loads a mesh (GLTF/OBJ/PLY), a bare
                         point cloud (.ply), a
                         3DGS splat (.ply/.splat/.spz/.ksplat) or 3D point tracks
                         (.npz/.npy) into a group, and rebuilds a
                         splat on a render-mode switch from its retained SplatCloud.
                         A .ply is one of three things, told apart by what is in it:
                         `f_dc_0`/`packed_position` in the header → splat, faces →
                         mesh, neither → point cloud (see the palette invariant).
                         An .obj takes its `mtllib`'s materials and textures (next to
                         it, or dropped with it: sideFiles.ts), loaded before it counts
                         as loaded; without the .mtl it is plain grey.
                         Each mesh keeps its loaded (lit PBR, incl. GLB textures)
                         material + a derived unlit-albedo twin; "Shaded" swaps
                         between them (unlit is the default), "Wireframe" sets both
    surface.ts           a loaded mesh's (or head's) material as setMaterial changes it: colour, roughness,
                         metalness (null: the file's), opacity (`fade`, primitives' too: below 1 no depth is written and
                         the mesh is drawn after the splats, SEE_THROUGH_ORDER) and whether its textures are drawn. A value is the
                         material's factor, so three's maps still multiply it; without textures a factor that
                         only carried its map goes neutral (metalness, transmission… 0, no glow). AssetLayer keeps each lit
                         material's FileMaterial in its ShadingPair: whatever changes what the file gave (a
                         head's atlas) writes there, then drawSurface; the file's maps go back on before
                         disposal, which frees only textures a material holds. The panel shows `shownSurface`
                         (the values drawn, the file's too); its presets only set these fields
    picture.ts           a picture (.png / .jpg / .webp) or a video as an item ("image" / "video"): a plane of its proportions, one
                         unit high, facing -z (a COLMAP camera sees it upright). An AssetLayer mesh whose own material is unlit:
                         lights and shadows leave it alone. See-through is cut out (alphaTest, which `fade` scales with the
                         opacity). `turnToCamera` (setFacing) sets the mesh's matrix under the item for each pane's draw. Sprites
                         (many copies, lit, soft edges) are to come here, not as a type of their own. In a folder or a drop
                         a picture beside other assets is no item: `assetsAmong` (messages.ts), for every host
    video.ts             Video: which frame is shown is a function of the time asked for alone (Mediabunny + WebCodecs).
                         FrameReader (pure, node-tested) decodes a few frames ahead and keeps the first ones, so a loop is back
                         without a wait; one that is behind draws the late frames too, and starts again only at a nearer key frame,
                         or a long file never catches up. A frame may come later than its draw: what needs the exact one (captures, videos) awaits
                         `Viewer.framesReady` (playback stands still meanwhile); a new way to take a picture of the scene must too. The same goes
                         for the order of splats, which WebGL2 has only later, and before the first of which they are not drawn at all (`captureSorted`, `renderSettled`). It shows the frame NEAREST to the
                         time, as an animation with a pose per frame rounds to; it is drawn between its item's frames whatever
                         `interpolate` says (`keepsTime`). VS Code decodes H.264 and VP8, not VP9 / AV1 / HEVC
    gltfClips.ts         GltfClips: a glTF's animations (skinned, morph, node) through three's
                         AnimationMixer, one at a time (setClip), posed at a time in seconds:
                         the AssetLayer's own timeline, frame k = k / playbackFps (setRate keeps
                         the time when the rate changes); clips are LoopOnce + clamped, so pose()
                         sets the action's time itself (mixer.setTime cannot leave a finished clip);
                         `extent`: what the whole clip fills, the item's bounds and its skinned meshes' culling
    temporalLayer.ts     TemporalLayer (SceneLayer): N frames — timesteps of one
                         capture — under one container, drawing one at a time, so
                         the Scene list holds one row with a timeline. Frames are
                         ordinary Reconstruction/Asset layers, unchanged — except a
                         3DGS sequence with a stable layout, which is ONE layer
                         swapping its buffer (a FrameSource; see below)
    splats.ts            3DGS: decodeSplats() → SplatCloud, then buildSplatObject() in
                         one of three render modes — "splatting" (default; a SplatObject
                         drawn by the Viewer's SplatDrawer), "ellipsoids" (one instanced
                         icosphere per Gaussian, opacity- and budget-culled), or "points"
                         (centers only). Plain 3DGS decodes via Spark WASM into packed
                         (Radix's packed layout is Spark's byte for byte); material PLYs
                         (hasMaterial(): roughness or metallic) decode off the main thread
                         in a `blob:` Web Worker (`materialWorker.ts` + `materialDecode.ts`,
                         inlined via `core/esbuild.js` `material-worker-source`, zero-copy
                         `ArrayData.toTransferable()` transfer; in-process fallback under
                         Node tests) in a single pass through Radix's PLY reader ("ext"
                         layout) plus a local PER_SPLAT bundle (the weight from optional
                         float `sss`, skipping Spark). Only finite count & AABB are scanned
                         eagerly; CPU arrays materialize lazily via unpackSplatCloud()
                         only for ellipsoids, points, or physics collision geometry.
                         SplatObject.lit flags material splats for SceneLighting
    materialDecode.ts    Pure material PLY decoder (`hasMaterial`, `readMaterial`, `PER_SPLAT`,
                         `scanExtBounds`, `decodeMaterialSync`), zero Three.js/DOM imports
    materialWorker.ts    Self-contained `blob:` Web Worker wrapping `decodeMaterialSync` with
                         zero-copy `ArrayData.toTransferable()` round-trip
    environments.ts      Procedural environment presets (`room`, `studio`, `outdoor`, `sunset`)
                         + magic-byte `.hdr` (HDRLoader) / `.exr` (EXRLoader) equirectangular
                         loader baked via PMREMGenerator for shared mesh + splat IBL and
                         optional `show.skybox` backdrop
    tracks.ts            3D point tracks: decodeTracks() picks (steps, tracks, 3)
                         arrays + their visibility masks out of a NumPy archive,
                         buildTrackLines() draws one polyline per track in a single
                         LineSegments2 — a fat line, so a screen-px thickness takes
                         effect (time-major, so setTrackTrail() reveals a prefix of
                         the trail by capping instanceCount — no rebuild). Opacity
                         and width are material tweaks; density (a stable hashed
                         subset) and smoothTracks() (a Gaussian along time, over the
                         visible samples only) do rebuild
    voxels.ts            voxel grids: a NumPy file whose arrays (`voxels`, `coords`, `colors`… or the names common tools
                         write; the file's one array under any name) say which cells are occupied → one mesh of the
                         outer faces (4 M at most). An AssetLayer mesh in all but its type ("voxels") and its unlit
                         twin (`unlitVoxels`: each side of a cube a shade, or a grid of one colour is a flat shape).
                         Checked before tracks: a new NumPy content that shares its shapes must be told apart in `source`
    splatParts.ts        SplatParts: a SplatObject whose splats move in parts (a breakable object's chunks) is still one object for Radix, as
                         each costs a submission to the GPU (100 chunks: 9 fps on a slow processor). Its splats are in their part's frame: whatever reads
                         them reads `parts` too (pick.ts, `extents`). The shaders place them in the world, by poses in a small texture
                         (`PlacedParts.place`, in the packed generators and SplatCaster), so to those its matrix is the identity
    splatDrawer.ts       SplatDrawer: the one Radix SplatRenderer (sortBits: 16 for 2-pass
                         GPU / 1-pass CPU sorting, scale-invariant WebGL2 autoSort via
                         setSceneScale, sortFor/endVideo: exact orders for a video
                         frame or a cut in the window), fed before each frame with root's visible SplatObjects
                         (uploaded on first draw, re-uploaded in place on sequence swaps —
                         including variable-count 4DGS sequences padded to maxCount with
                         zero-opacity tails); lit SplatObjects bind SceneLighting.generator,
                         and opt-in relit plain SplatObjects rebind SceneLighting.packedGenerator
                         over the same ref-counted GpuArrays without re-uploading
    lighting.ts          SceneLighting: unified scene lighting owning the built-in Studio
                         rig (world-space HemisphereLight + key DirectionalLight, toggled
                         by show.studio), scene-wide Ambient (configure.ambient, default
                         0.6, driving both mesh environmentIntensity and material-splat
                         PMREM IBL), scene-wide tone mapping and exposure (configure.toneMapping:
                         "none" default for v2.0.2 parity, "aces", "agx", "neutral"; configure.exposure,
                         in stops; `tone(renderer)` sets both, the background is mapped too), per-object wrap, roughness and metalness bound in generator.bind()
                         (bindObject: uniforms, never a new program),
                         both `generator` (material PLYs) and `packedGenerator` (opt-in
                         plain 3DGS relighting via `GpuSplats.normalOf` flipped toward
                         viewer, roughness 1 and metallic 0 unless setMaterial says, sss 0), and syncing up to
                         MAX_LIGHTS = 4 visible LightLayers to both their three.js
                         lights (meshes + ellipsoids; a point's or spot's intensity =
                         intensity·π·reach at decay 2, a spot's cone smoothstep(coneCos,
                         penumbraCos) as three's) and the splat GPU shader (Fn-isolated with
                         warp-uniform If branches on shaded/studio/IBL/each point light
                         slot, GGX specular, wrapped Lambert, warm wrapped subsurface
                         `sss`, and compute-safe PMREM CubeUV IBL with single-fetch
                         diffuse mip -2 + Karis DFG + multiscattering; encodes linear HDR
                         via unclamped NaN-proof sRGB OETF clamping pow base >= 0.0031308
                         so Radix's sRGBTransferEOTF round-trips linear HDR into Three's
                         framebuffer for unified tone mapping). show.shaded (Shift+S)
                         toggles lit ↔ unlit albedo on lit/relit splats too
    shadows.ts           shadows of lights whose `castShadow` is on: three's own
                         DirectionalLight map (a sun), SpotLight map (a spot) or PointLight cube
                         map (a point light, six faces), plus SplatCaster (a disc per Gaussian drawn
                         into it from Radix's GPU arrays, no sort) and SplatReceiver
                         (lighting.ts reads it at each Gaussian's centre; plain 3DGS goes
                         through bakedGenerator only while a light casts; a point light's cube
                         and a spot's map are read by textureGatherCompare, the one compare a
                         compute stage has). `shadowSoftness`: three's `shadow.radius` through a
                         filter of ours (`shadow.filterNode`, set before the light first casts:
                         three's own PCF at radius 1, else 16 Vogel taps, each compared with the lit
                         surface's own plane there: `slope`)
                         and the same 16 taps per Gaussian in SplatReceiver. A point or spot light's
                         margin is a share of the distance (`nearer`), never three's fixed `bias`: map
                         depth goes as 1 / z, and with near at 1 cm that bias hid shadows for half a meter
                         What a splat's shader does many times is a TSL `Loop`, and `SplatReceiver.visibility` a function that it calls (`setLayout`), made
                         once per program (three would keep the first one's text, uniform names and all, for every program): written out, one
                         program took 7 s to build. Closures over uniforms in a function with a layout always need this
                         LightShadows (created with the first casting light) redraws the maps only
                         when `note` finds a light, mesh or splat object changed, with a "primer"
                         render before Radix shades, fitted to splatExtent (the bulk of a capture,
                         not its far strays: a sun's box, a point or spot light's near and far). Anything new that changes a silhouette without changing a
                         matrix, geometry, position attribute's version, material's version or SplatObject.version must be `note`d there. Never
                         set light.castShadow back to false: off is shadow.intensity 0. A light that casts in any pane has it set
                         in all (`ever`), or each pane's light would have every lit shader built again. A map is drawn before any pane reads it (`first`): three makes its
                         texture anew at its first drawing, and on WebGPU what did not move keeps the destroyed one (2.28.0: an empty pane)
    split.ts             the split view's pure part: pane sets (bits; numbers 1-4 in the API),
                         layout() (pane rectangles), slices() + splitLines() (the slice mode's) and paneAt()
    paneEnvironments.ts  panes under different environments: one shared PMREM node on every lit
                         material (and the backdrop), its texture swapped per pane. Panes that share one read
                         it through `scene.environmentNode`, made once too (`Viewer.applyEnvironment`): another
                         environment is another texture, no shader built again. A mesh that did not move takes it
                         only as the environment's turn changes, by 0 or a whole one
    environmentLayer.ts  EnvironmentLayer (SceneLayer): an environment map as a scene item
                         ("environment"): source (preset or .hdr/.exr URL; a dropped or picked
                         file is a blob: URL + `name`, never revoked so undo can load it again),
                         rotation, its baked maps. `visible` = in use
    lightLayer.ts        LightLayer (SceneLayer): a point, directional (sun) or spot light as a
                         scene item (gizmo, setTransform, hide, rename, remove, Inspector, hold L
                         to place/aim at pointer). Holds a three.js PointLight, DirectionalLight
                         and SpotLight (sun and spot share a local +Z target so `lookAt` aims
                         them; `shining` is the one of its kind) synced by SceneLighting, plus a
                         colour-tinted marker (sphere + arrow for sun and spot, hidden in
                         captures or when `show.lightMarkers` is off); excluded from scene bounds.
                         Every one of them takes its colour per render (`paneColor`), or split
                         panes would share the first one's: point and sun as `colorNode`, the
                         spot through a node class of its own (`registerLightNodes`), since a
                         SpotLight's `colorNode` is a projected texture
    lightString.ts       LightString: hundreds of glowing bulbs along a path (addLightString), held by an AssetLayer
                         (adoptLightString). Instanced balls + additive halo sprites (no bloom) reading one
                         attribute (colour, strength), which `update` works out before each draw: `factors` is the
                         timeline's per-bulb scale. It lights nothing: MAX_LIGHTS stands, so a scene adds lights
    mount.ts             Mount: what an item attached to another hangs from: a node under the root that takes the other's place, as
                         it is drawn (timeline, physics, another mount), whenever three asks for matrices. So nothing is to be kept in
                         step or in order, and the item is no part of the other's object, which is walked and disposed of whole. It has
                         no scale but its groups'; a text's has all. placeInScene / putInScene / toItsFrame / scaleInScene: an item's
                         place in the scene's frame, its own being `object`'s
    groupLayer.ts        GroupLayer (kind and type "group"): an item with nothing of its own but a place and one even scale
    textLayer.ts         TextLayer (kind and type "text"): a text label, a sprite with a canvas texture. Its label IS what it
                         says. `settings.item` is what it is attached to (Viewer.parentOf reads it there; the others' are in `parents`).
                         Its size is a share of the view's height, set for each pane's draw (`Viewer.poseTexts`): the same in a
                         capture or a video. No part of the scene's bounds; goes with its item (`removeItem`, not when `back`)
    shotLayer.ts         ShotLayer (kind and type "camera", in code a "shot": CameraLayer is a reconstruction's frustums):
                         a kept shot. Its frame is a COLMAP camera's (+z forward, y down; `TURNED` to and from three's);
                         settings = every field of CameraParams, `size` the picture's. Its marker is never in a capture
                         `Viewer.still` draws its picture and `encodeTimeline` its video, both by `offWindow` (the canvas at a
                         size of its own, with a camera of its own: any new way to draw off the window goes through it). With a
                         shot nothing depends on the window: near / far, panes side by side, and sizes in pixels (points,
                         lines, texts: `ownPixels`) are the picture's. A picture at `scale` is drawn at that pixel ratio
                         Looking through one (`Viewer.look`, 0) really moves the view (`followShot`, before each draw), with a
                         lens wide enough for its picture's frame (`frameIn`; DOM, `placeShotFrame`). `held` until a person
                         turns it (`takeView`): the frame then stays, for Set to this view / Back to camera. It wins over the
                         timeline's camera. That one (`Viewer.star`: which one goes by the time) is a look too, but not `framed`: it fills
                         the view (`ride`, taken up again before each draw unless a person has the view: `roams`). What sets the view or its lens ends it (`stopLooking`; `stay`: the view stays where
                         it is); what saves the view reads it through `notLooking`. One kind of camera: a `Shot` is a
                         ShotLayer or a reconstruction's photo (`photoShot`; `CameraRef` names either in the API), and whatever
                         takes a camera goes through `shotFor` / `shotOf`. A photo's `pose()` looks it up by name each time: in
                         the frame a sequence shows, or after a reload, else where it was last. A photo's own frustum is not drawn there (`hideAt`);
                         its popup (InfoPopup) lays the photo over the frame. Only a copy (`addCamera.photo`) can be moved
    sections.ts          Sections: what sections hide, as one test of a point in the world (4 slots of uniforms). Every material of what is cut gets
                         it as `maskNode` (three's shadow pass reads that too) and, while cut, both its sides; a splat as its opacity, by its
                         centre (all three generators of lighting.ts, SplatCaster); a ray through `test` (pick.ts). Which slots cut an object goes
                         by its root (`bitsOf`), set per pane (`Viewer.enterPane` → `cutPane`): a new kind of item goes into `cuttable`. Radix leaves what is
                         hidden out of its order, so another cut is a new sort, and panes share an order only with the same cuts (`keyOf`). A new splat
                         generator multiplies in `keeps`. Without a section no material has the mask and plain splats keep their own generator
    sectionLayer.ts      SectionLayer (kind and type "section"): a box or a plane as an item. In code a "cut" is also a change of camera on the
                         timeline: do not call a section that
    dataColors.ts        DataColors: an item's `colorBy` (depth, height, normal, or a value of its file). As sections, one function of a point in the world over uniforms per
                         object: `outputNode` of every material (after the light, so none falls on it), the colour of a splat in all three
                         generators (`painted`). `Viewer.paint` sets it for each draw; the measured range is of a thousand points of the item
                         (`colorRange`). A splat is coloured, then blended: blending the value was measured no better. No Apache-2.0 map (turbo) without its licence
                         A material's `outputNode` is its (`bind`), but of `userData.overlay` (a box, a collision shape: about the item, not of it).
                         A see-through fat line has what is behind it in its colour already: it writes `solid`, or the page shines through
    values.ts            the numbers that a file has beside its shape (`Values`: by name, one per vertex, point or splat, in the file's order): a PLY's
                         other properties (`plyValues`, read by our own small reader, as neither three nor Spark gives them), ranges, classes. No number
                         is `MISSING`, drawn grey: NaN is not sure on a GPU. A layer's are its `values` (`ItemValues`: its file's, and over them those of
                         a file beside it, `Viewer.setValues`), for each frame; another format's go there too. Pure
    carry.ts             how what is drawn gets the one value it is coloured by: an attribute (`dataValue`), or a bundle beside a splat's data. Whatever
                         rebuilds or swaps what is drawn calls `carry` again (`AssetLayer.carryValue`); what draws only some of the file's says which
                         (`userData.rows`). WebGPU allows 16 textures a stage and the program of lit splats has them all: a value and the subsurface
                         weight share one (`SceneLighting.numbers`). So a new texture there fails, and only on WebGPU: check `data` with `--gpu webgpu`
    lens.ts              a camera's blur as many views: where on its lens each drawing is from (`lensPoint`, the first in its middle),
                         `toLensPoint` (moves a camera there; what is at `focus` stays where it is in the picture), `samplesOf`. Pure
    averager.ts          Averager: the mean of many drawings, in linear light, before tone mapping (blur and smooth edges).
                         `Viewer.drawMean` is the one use of both, for the view (`refine`: a little sharper each frame while
                         nothing changes; any drawn frame resets it), stills and videos (`renderSettled`'s `samples`). One order
                         of the splats for all of a picture's drawings (`SplatDrawer.holdOrder`). So `draw` may go into a render
                         target: it has a viewport of its own (`intoTarget`), WebGPU clears it whole whatever the pane, WebGL2 only the pane's part
    framing.ts           where a camera goes so that points just fill its picture, exactly, also for a whole turn about them (`frameItems`,
                         `Viewer.frame`; a camera's *Fit* button). An item gives its `outline` (its points; of a capture the bulk of them), else
                         its box's corners. A message about several items waits for all of them (`framingWaitsFor`). Pure
    aim.ts               a camera that looks at something (`CameraParams.lookAt`: a point or an item's middle): `aim` turns it there and
                         (`autofocus`) sets its focus, for a draw: a step of its own after the timeline's tracks (`Viewer.showTimeline`),
                         as it needs where both ended up, taken back like them. So its own rotation and focus stay as they were set, and
                         whoever wants a camera as it is drawn (pose and lens: the timeline animates that too) asks `Viewer.drawnShot`,
                         never `shot.settings`. `hold` reads the drawn place without it (`asDrawn(…, false)`): it is no turn of the hand
    contents.ts          what is in an item (triangles, points…) and what is wrong with it: empty, NaN, inside out (a closed mesh of negative
                         volume), far off. `Viewer.report` (the `getReport` message, `render.mjs --report`) and the Inspector's head.
                         Read on demand, once per layer (`facts`), never in `getState`. An empty item has no bounds, one with NaN
                         those of its numbers (`finalize`), so neither spoils the scene's
    pick.ts              surfaceAt(): the point that a ray meets first in what is drawn, whatever it is: meshes by triangle, points, lines
                         and bulbs by reach, 3DGS by what the ray takes from each Gaussian (packed data; 20 ms a million). Where half of all it
                         shows is in front, so no floater counts. `Viewer.surfaceAt` gives it a pane's items, as drawn; the
                         Inspector's *Focus on…* uses it (`pickFocus`: the next click, `CameraInteraction.takesClick`)
    shared/zip.ts's fileNames     names safe on every system: Capture > Cameras
                         (`Viewer.renderCameras`: a still per camera; a file per pane is cut out of one drawing;
                         nothing plays meanwhile, and a page's captures and videos wait for `picturesTaken`). Pure
    primitives.ts        Primitive: a plane / box / sphere / cylinder / cone (addPrimitive), one unit,
                         sized by the item's scale, held by an AssetLayer (adoptPrimitive: no file, no
                         shading pairs; its own lit / unlit materials follow Shaded and Wireframe).
                         "Shadows only": a depth-only material (hides what is behind, like a floor)
                         plus a child catcher (ShadowNodeMaterial, receives, casts nothing, shown only
                         while shaded; userData.overlay keeps it out of collision geometry), which
                         shadows.ts `measure` takes into the maps' depth (far) only: a catcher
                         receives, so widening a map for it would coarsen and detach every shadow.
                         A plane faces -y (up)
    history.ts           HistoryStack: bounded undo/redo stack (Ctrl+Z / Ctrl+Shift+Z) for
                         reversible scene edits (transforms, lights, materials, visibility,
                         renames, items added and removed) with time-windowed key coalescing; stores value snapshots only.
                         An entry about an item still loading waits for it (`later`), but for those that add or remove (`atOnce`);
                         `gone` is called when it is in neither stack any more, `without` when one of its items is another now
    physics/             (exp/physics) a chunked object breaking apart:
      box3d.ts             loadBox3d(): the vendored box3d-wasm, compiled on first use
      sim.ts               World: one box3d world + the ground, stepped as one, holding any
                           number of objects that collide; hits, rays and blasts routed back
                           by tag range. Sim: one object in it — one rigid body per chunk
                           (its voxels merged into boxes), a weld per pair of touching chunks
                           broken by load per area, weld strengths calibrated from the
                           object's own settled loads (alone, in a World of its own);
                           brittle impacts, blasts, shots, unglue. PhysicsScene = the
                           chunked object (what GenerativeReconstruction's export_chunks.py
                           writes). No DOM: test/physics.test.ts runs it under node
      voxelize.ts          any asset's collision shape (roadmap R1): triangles / points /
                           splat centres -> a voxel grid (1.5-voxel margin, so faces sit
                           mid-voxel) -> stray clumps (<1%) dropped -> inside filled (flood
                           from the margin) -> boxes (mergeGrid, flat-array greedy merge) under
                           a box budget (collisionShape coarsens 1.25x until it fits). A voxel grid
                           collides as its own cells (cellShape), where they fit the budget
                           Any item into the physics (R3): Viewer.setPhysicsMode(id, off /
                           static / dynamic) -> the layer's collisionGeometry ->
                           rigidObject.geometryShape -> mountRigid (dynamic: AssetLayer.mountOn
                           hangs content + box on the body's holder) -> a PhysicsRun in the
                           runtime; Viewer.runOf(layer) is the one accessor for "its run".
                           Units (R4): the World runs in scene units; World.unit (metres per
                           unit, the Physics panel's Scene unit) converts everything given in
                           metres / m/s — gravity, lifts, speeds, radii, the creep threshold —
                           at the World/Sim boundary; a new unit rebuilds the World (breakable
                           objects recalibrate). The floor (World.setFloor) follows the
                           scene's bottom (Viewer.placeFloor, on every recomputeBounds), or is
                           off; a body FALL_DEPTH (10 m) under it is lost.
      rigidObject.ts       a rigid asset on one body (roadmap R2): mountRigid puts its content
                           under a node at its shape's centre of mass, under the same 180°
                           turn a chunked object's group has, drawn where it was; the body is a
                           PhysicsScene of one chunk, no welds (so no calibration). Sim's
                           `body: "static"` makes an environment that only stops others
      voxelScene.ts        synthetic PhysicsScenes (blob/tower/wall) + the chunking
                           (farthest-point seeds, greedy box merge, welds per shared face)
      chunkedObject.ts     a chunked object as an asset: export_chunks.py's .npz (arrays
                           physics_scene = the PhysicsScene as JSON bytes, physics_splats =
                           float32 rows of 14), told apart from point tracks by those keys
                           (assetLayer's loadNumpy). Built at rest as one SplatObject turned
                           180° about x, its `parts` a node per chunk (splatParts.ts): the physics runs y-up,
                           the scene's data frame is COLMAP's (y down) and the root's
                           Upright flip turns it back. Always drawn as splats (the layer's
                           isChunked, not isSplat: the 3DGS render mode does not apply)
      run.ts               PhysicsRuntime (the Viewer's): the scene's World, its clock (fixed
                           steps, <= 3 a frame, times Speed), gravity, Play/Pause/Reset all.
                           PhysicsRun (AssetLayer.physics, added to the runtime): one chunked
                           object — on the first action every object calibrates (30 ms
                           slices, progress on its line) and joins the World where its item
                           is placed (pose = T⁻¹ M T, the group's turn T conjugating the
                           item matrix M; scale is not simulated — a host matrix with
                           scale draws the pieces scaled about the item's origin, off
                           their boxes; moving the item resets it
                           there). Bodies' transforms are copied onto the chunks' nodes
                           out of the World's frame. While any body is awake the viewer
                           draws and re-sorts the splats (SplatDrawer.requestSort: Radix
                           re-sorts by itself only on camera motion); asleep, it idles. A
                           second of sim time in which no chunk moved 1 cm / turned 2° puts
                           the World to sleep (box3d can keep a welded piece creeping for
                           ever); a chunk past the ground's edge (Sim.lost) is hidden. A
                           hidden item leaves the World (Sim.setEnabled: box3d's body
                           setEnabled, so it keeps its state); a run removed while it
                           calibrates never joins (join checks its runtime between slices).
                           Per object: Drop, Reset, glue, shatter, presets (shatter/explode/
                           volley/crumble, from rest at the default glue); a click shoots the
                           first chunk on the ray in the Shoot click mode, Blast blows up there
                           (CameraInteraction.onMiss -> Viewer.viewClick, which in Select
                           picks the smallest item box the ray crosses; Viewer.onClickMark ->
                           overlays' showClickMark shows what a click did, as DOM, so never in a
                           capture). A shot is a bullet (runtime.shots, moved by fly() on the sim's
                           clock, so pause and Speed act on it; drawn by bullets.ts in its pane) and
                           hits on arrival: World.shoot's `through` pierces a breakable object
                           (Sim.pierce: every chunk near the line, the first one thrown back, each
                           with filter joints to its old neighbours, or their voxel edges hold it).
                           Split: a World per pane (worlds[], PhysicsRun.sims[]); the nodes are one
                           set, so `place(pane)` puts them where that pane has them: Viewer.draw does
                           so per pane while `apart` (they differ), and so must whatever reads their
                           positions for a pane. A new pane follows the first (Sim.follow). Clicks act
                           in one pane, drop / presets / restore in all that show it.
                           The layer's box follows the pieces;
                           with Follow on the camera eases toward the median chunk of the
                           object last acted on, and snaps back to rest on its Reset/Drop/
                           preset. UI: the playback bar (controlPanel's buildTransport:
                           Play/Pause, Restore all, the line, speed), the Physics panel
                           (buildPhysicsBody: the World — gravity) and, per object, the
                           Scene Inspector's Physics section (buildPhysicsSection); Follow
                           is in Display's View and follows the selected object; lines
                           updated in place via Viewer.onPhysics
      take.ts · takes.ts   the simulation while the timeline has it (a `physics` track: release / explode / crumble). A Take is one new World run once
                           from 0, every step kept, so any time of it can be shown again (only a NEW World repeats itself). What keys move, or waits for its
                           release, is held: a kinematic body that `moveTo` takes along. Takes: one per set of items that panes show, dropped when `Script.key` changes
                           (`Viewer.physicsScript`: ALL that a take depends on goes into it). The live Worlds stand still at rest meanwhile (`PhysicsRuntime.timed`).
                           Bodies are laid over the scene by `showTimeline` and taken back (`run.show(null)`), so bounds and saving see things at rest. The timeline does
                           not run ahead of its take (`takeTo`); what needs a picture of a time waits for it (`framesReady`, `simulated`)
    timeline/            the scene's timeline (`setTimeline` / `timeline` messages; experimental in 2.15), each file
                         knowing only the one before it:
      sources.ts           what gives a value at a time: keys (eases, `hold`, two keys at one time = a jump) and
                           patterns (pulse / blink / flicker, `spread` over the items, fitted to a loop). Functions
                           of the time alone, so a seek, a loop and a video frame agree. Pure
      properties.ts        PROPERTIES: one entry per property (type, which items have it, read, keep, apply), in the
                           order they apply. A new one is an entry here + its name in TimelineProperty
      player.ts            compileTimeline (checks, with errors that name the track and key) + TimelinePlayer: the
                           clock, and `show`, which lays the values over the scene and returns what takes them back
      edit.ts              editing a timeline: pure functions from one SceneTimeline to the next (keys, tracks, length); a KeyRef
                           is a key's place in tracks whose keys are `sorted`. The editor (ui/timelineEditor.ts) and its undo use these
                           A block (`blockOf` / `blockKeys`) is how evenly repeated linear `progress` keys are shown and changed: what is
                           saved is the keys, and keys that do not fit one show as keys
      paths.ts             the way of the timeline's camera (seen from outside it) and of the selected item, drawn in the view while
                           the editor is unfolded; live drawing only, never in a capture
    config.ts            the embedding configuration (messages.ts ViewerConfig: look, chrome,
                         interaction) — presets "full" (default) / "presentation", expand();
                         given as window.__viewerHost.config (read before the first render) or a
                         `configure` message; Viewer.configure applies it, ViewerState.ui /
                         .interaction carry the chrome and what a person may do to the panel
    gnm/                 GNM Head and GNM Body (google/GNM, Apache-2.0; roadmap in TODO.md):
      model.ts             readGnmModel: a gnm_head.npz or gnm_body.npz → ParametricModel (parametric/),
                           giving what GNM's NumPy code does; the body's rotations are in each bone's frame,
                           its limbs' twist spread over helper joints, and a random one's bone lengths are drawn
                           together (`identityFrom`). Pure
      figure.ts            GnmFigure: a head or a body (`kind`), a ParametricModel as one three.js mesh (grey, lit), its positions,
                           normals and bounds rewritten in place by update(), in plain loops (each frame of an animation: three's
                           own took 12 of 21 ms). Its `uv` is the UDIM layout packed into one atlas; a vertex on
                           a seam is there once per side (`drawn`: whose copy each is). An .npz holding
                           GNM's arrays loads as one (assetLayer loadNumpy, before tracks), and
                           the Viewer stands it up when it loads (GNM is +y up), as an item
                           transform, so a host's own setTransform replaces it. Type "head" / "body".
                           set(HeadParams) reshapes it (Viewer.setFigure; the `setHead` / `setBody` messages, each for its kind; the
                           Inspector's Expression / Pose / Identity); decodes only when the face changed
      pose.ts              the Inspector's pose of a body: PoseControls (a slider: joints, an axis of their bones'
                           frames, a sign) and BODY_POSES. Only the panel's: the API takes `joints`, GNM's own
                           rotations in degrees, whose left and right frames mirror each other. Pure
      animation.ts         FigureAnimation: a clip, GNM's call parameters batched over frames in an
                           .npz (expression / rotations / translation / identity, each optional);
                           what it leaves out the head's own parameters give (GnmFigure.apply). Played
                           through setHead's / setBody's `animation` (a URL; read by Viewer.loadAnimation, the
                           last asked for winning; setFrame / setPlaying meanwhile wait). Pure
      udim.ts              GNM's UDIM tiles (1001 skin … 1007 tongue): each triangle's tile (from the
                           vertex groups, as GNM's own gnm_udim does), the atlas cell per tile, the
                           atlas UVs, a file name's tile number. Pure
      atlas.ts             buildAtlas(): setHead's `textures` (an image URL per tile) drawn into one
                           3072x2048 canvas texture (each cell with a gutter: mip-mapping does not
                           bleed); applied by AssetLayer.setAtlas. Read by Viewer.loadTextures, which
                           shares the latest-wins read of loadAnimation (Viewer.figureFile)
      params.ts            HeadParams (messages.ts) → its model's input: mergeFigure, the named
                           expressions decoded (mix = weights/Σ, scaled by min(Σ, 1): {} is neutral),
                           a seed → N(0,1) identity coefficients, degrees → axis-angle. Pure
      decoder.ts           GnmDecoder: GNM's semantic expression sampler (20 named classes +
                           a 64-number latent → 383 coefficients), vendor/gnm. Pure
      expressions.ts       the vendored decoder, bundled (esbuild's `gnm-expression-decoder` plugin,
                           binary loader: +1.5 MB) and read on the first head's load
    parametric/          what GNM Head, GNM Body and SMPL-X share (a reader per family makes the ModelData):
      model.ts             ParametricModel: linear in identity and expression, posed by a skeleton (pose
                           correctives, linear blend skinning, optional twist helper joints). Three sums, by
                           what changes them: identity (kept until it changes; the template added last, for
                           precision), expression (only the vertices it moves), correctives. Pure
      rowSum.ts            RowSum: Σ c·row in a hand-assembled WebAssembly SIMD kernel (f32x4, four
                           rows a pass), rows in its own memory: 9x a JS loop. Needs 'wasm-unsafe-eval'
                           (VS Code's CSP has it). Pure
    smplx/model.ts       readSmplxModel: the authors' SMPLX_*.npz → ParametricModel (not an item yet). Written
                         from the paper: the smplx code and the model files are under a non-commercial
                         licence, so never copy that code, commit a model file, or host one. Its test model
                         is random numbers in the same layout (fixtures/smplx/make_fixture.py)
    inflate.ts           inflateAll(): packed files of a .zip, unpacked in up to four workers at once (inflateWorker.ts), over
                         2 MB in all; on the main thread a GNM Body kept a slow processor from drawing for 3 s
    npz.ts               dependency-free NumPy reader: .npy headers + the ZIP subset
                         np.savez writes (stored / raw-deflate via DecompressionStream); unicode
                         (`U<n>`) arrays as string[]; Fortran order (np.argwhere) put in C order, half floats as float32; pickled entries kept as dtype "O", unread; each array read once, into a
                         buffer of its inflated size, and viewed in place (copied only
                         when misaligned): a GNM head is 150 MB of float32
    cameraLayer.ts       per-camera frustums (fat lines: LineSegments2/Line2NodeMaterial,
                         screen-px linewidth via setLineWidth) + image planes;
                         hover/select; lazy textures (cap)
    cameraInteraction.ts pointer pick/hover/select across layers (LMB/touch only); what a photo's click does is the Viewer's `lookThrough`
    blenderCamera.ts     pure Blender camera math (6 cardinal views, 15° step-orbit, Alt+orbit
                         cardinal snap, Perspective ↔ Orthographic frustum sync keeping Radix
                         splats in front of the eye) + WalkController (Shift+` WASD/Q/E +
                         mouse look, Pointer Lock with relative fallback); node-tested
    cameraPath.ts        pure "Render video" path math: cameras in name order →
                         Three.js poses (CameraView → position/quaternion/fov), then
                         sampled with in-between frames (Catmull-Rom position, slerp)
                         `Viewer.film` is the one loop both videos go through: the fly-through (encodeCameraPath)
                         and the timeline (encodeTimeline: the view, or the timeline's camera, `timed`; its end frame is
                         left out, so it loops). In headless Chrome a WebGPU canvas encodes black: test on webgpu-gl
    videoEncoder.ts      encodeVideo(): frames drawn into the canvas → MP4 (H.264) or
                         WebM (VP9/VP8) via WebCodecs + Mediabunny — with video.ts the only
                         module that imports Mediabunny (MPL-2.0)
    builders.ts          pure three.js geometry builders + scene math (bounds, frustum
                         sizing, dispose; sRGB → linear vertex colors; point spacing;
                         PointCloud: sized points as an instanced sprite, + adapt():
                         render-time world-sized points; setImagePlaneImage)
    textures.ts          ThumbnailLoader: concurrency-limited, downscaling
    theme.ts             theme CSS var → THREE.Color (fallback when the var is unset)
    globals.d.ts         ambient types the bundle needs (__APP_VERSION__)
    ui/                  styles.ts, components.ts (includes `infoTip()` + shared viewport-clamped
                         glassmorphic `.viewer-tooltip`), controlPanel.ts (the icon rail +
                         the ONE panel it has open, built anew by `render`: at once, but while messages and loads change
                         a scene that is still loading (`Viewer.opens`) in a fifth of the time at most — Scene list + per-item timeline + the
                         Inspector of the selected item (what it is, Placement, Material, Physics),
                         Display, Physics, Capture — the footer with the theme, and
                         the bars at the bottom, `#viewer-bars` (BARS: the scene's timeline, `ui.timeline`, over the
                         simulation's playback bar, `ui.simulation`; each has a button on the rail, under the panels', that
                         shows and hides it: true / "hidden" / false = not offered); what else sits down there clears `--viewer-bars`, but the footer, which
                         goes under them (`--foot`) where they take the whole width), timelineEditor.ts (the
                         timeline's bar unfolded, where `interaction.edit`: rows, keys to drag, the side for what is
                         selected; one object across renders. An edit goes through `Viewer.editTimeline` (undo; with a
                         `key`, no rebuild, so a field being typed in stays), a drag through `previewTimeline` until it is
                         let go; selecting changes classes in place, or the key under the pointer would be gone),
                         sceneMenu.ts (SceneMenu: New / Open / Save / Save with its files, in the Scene panel's head, and Ctrl+S / Ctrl+O.
                         Over the same file where the browser has File System Access, else a download. A file dialog opens
                         once per click: pick first, ask after; asks when some files are only here, `SceneDocument.ownFiles`),
                         rowDrag.ts (rows of the Scene list dragged: `dropAt`, pure, says where one goes; the panel is not rebuilt meanwhile, `dragging`),
                         photoRows.ts (a reconstruction's photos under its row in the Scene list, only those in sight built),
                         the legends (`showLegends`: `Viewer.legends`, a list per pane, asked for after each drawn frame, built when it changed),
                         overlays.ts (InfoPopup, model chooser, temporal-grouping prompt, the help dialogs: shortcuts, and the signs of the timeline (a new one there gets its row in timelineEditor.ts `help`))
  test/                  pure unit tests, run under `node --test`: colmap.test.ts
                         (parsers/poses/grouping), builders.test.ts (bounds + scene
                         math), splats.test.ts (3DGS render-mode geometry + material/
                         sss decode), lights.test.ts (light param merge + defaults),
                         tracks.test.ts (NumPy reader + track polylines),
                         split.test.ts, naming.test.ts, uriList.test.ts, temporal.test.ts,
                         cameraPath.test.ts, sideFiles.test.ts, shadows.test.ts, primitives.test.ts, surface.test.ts, text.test.ts, shot.test.ts, lens.test.ts, pick.test.ts, contents.test.ts, framing.test.ts, aim.test.ts, zip.test.ts, sceneFiles.test.ts (a scene packed and opened again), picture.test.ts (pictures and the video reader), values.test.ts, voxels.test.ts (fixtures/voxels: as NumPy saves them), config.test.ts, embed.test.ts,
                         embeddingDocs.test.ts, apiCoverage.test.ts (everything the panel and the keys
                         call on the Viewer has an API counterpart, or a reason), physics.test.ts, take.test.ts, voxelize.test.ts,
                         rigid.test.ts, chunkedObject.test.ts, tree.test.ts (attached items), gnm.test.ts (GNM Head and its decoder vs
                         GNM's NumPy outputs, fixtures/gnm: pruned models, make_fixture.py and make_body_fixture.py write them; SMPL-X's equations)
  scripts/check-boundaries.mjs   boundary guard (run by core's build)
scripts/               render.mjs (a scene → a picture or video, from the command line: docs/render.md; speaks to embed.html
                       by the public messages alone; `npm run test:render`, in CI) · chrome.mjs (the headless Chrome of
                       both) · capture-diff.mjs (captures, verify-embed, verify-photography: every photographic effect
                       on every kind of asset, by photography-page.js and photography-fixtures.mjs; a new kind or effect goes there) · perf.mjs (how fast the gallery's
                       examples open and are drawn on a slow processor, against what was recorded on this machine) + what makes the gallery's own content:
                       make-body-performance.py, make-christmas.py (tree, snowfall, scene.json with its timeline),
                       make-street.py (voxel grids by colour and by class, crates in the physics, scene.json),
                       track-gnm-head.py (a video → a GNM Head animation + its camera, by GNM's own tracker; for anyone's clip)
                       and make-face-tracking.py (that, its video behind it and the mesh drawn as a texture, as a scene)
vscode/                3dview — VS Code extension (Node + vscode) → out/extension.js
  src/host/
    extension.ts         activate(): commands, pickers, quick-pick. What the viewer's own panel offers
                         gets no command, menu or setting here
    scene.ts             the one form a scene has in this host: manifest messages with file URLs (opening
                         and saving a scene.json, restoring, reloading an item). Pure, node-tested
    sceneChanges.ts      a scene.json written by something else while it is open: what differs between two scenes, by item id or
                         setting, as messages (an item whose add message changed, or that lost a setting, is sent anew in its place:
                         `removeItem.replaced`). Three-way in `ViewerPanel.follow`: the file as last read (`inFile`), as it is now, and
                         a person's unsaved changes (`clean` → `whole`); of what both changed they are asked. Pure, node-tested
    saving.ts            a scene to and from the disk, on core's packScene: writeScene (scene.json; what was dropped into the
                         viewer goes to `files/` beside it, never over what is there), writeArchive (.zip), extract. Node-tested
    editors.ts           custom editors: a file in a tab of its own. `3dview.binary` (glb, splat, spz,
                         ksplat: the default), `3dview.file` (the rest: "Reopen With…"), as a view type has one priority,
                         and `3dview.scene` (scene.json), which is edited: dirty dot, Save, Revert, backup are VS Code's; Set as Default Viewer for… writes
                         `workbench.editorAssociations`
    colmapLoad.ts        fs discovery + load: detectFormat/findModelDirs/findImagesDir/loadModel (Node fs)
    panel.ts             ViewerPanel, one per viewer: the shared one (commands, Explorer, Recents; it
                         comes back after a restart by a WebviewPanelSerializer) and one per editor tab.
                         Webview lifecycle, CSP, URIs, the scene as last reported (`syncScene`), sent
                         again when the webview starts over; saves it (`act`): the shared one asks where once and then has its `file`, one of
                         a scene.json's editor (`tab`) goes through VS Code's Save. `whole` is the scene with dropped files, `scene`
                         what can be read again. It always asks the webview for the scene as it is now first (`askScene`), and after all that it sends (`mark`: a `syncScene` from before that is half a scene, and dropped); watches the scene's files and its scene.json (`follow`) (`3dview.autoReload`)
                         and re-adds a changed item; injects the VS Code __viewerHost adapter
    modelData.ts         parsed model → render-ready ModelData DTO
    recents.ts           the Activity Bar view: a recents launcher (workspaceState)
                         + the TreeView drop target that opens dropped URIs
  test/colmapLoad.test.ts · scene.test.ts   fs discovery/load round-trip; the scene's forms
  scripts/verify-vscode.mjs   the extension in a real, isolated VS Code (needs `xvfb-run`; `--shots <folder>`)
  esbuild.js (extension + copies core's webview.js) · tsconfig · .vscodeignore · media/
demo/                  3dview-demo — GitHub Pages web host → dist/
  src/host.ts            installs window.__viewerHost (file-picker bridge; blob-URL loadColmap/addAsset)
  src/examples.ts        top-left frosted-glass Examples gallery (standalone demo only — never
                         in VS Code, PyCharm, or embed.html); auto-opens on desktop (>= 640px)
                         when landing empty; loads curated scenes from GCS with `?example=<id>`
  src/main.ts            entry: install the bridge before the bundle loads; registers sw.js
  src/handed.ts          files that the system hands to the installed web app: opened with it (`file_handlers` + launchQueue) or
                         shared to it (`share_target`: a POST that sw.js takes and keeps for the page). They, and what "+"
                         picks, go to the viewer as `openFiles`, which does with them what a drop does: no sorting of files in a host
  src/lastScene.ts       LastScene: the last scene the visitor changed (`syncScene`'s `unsaved`), in IndexedDB with its dropped files
                         (packScene; written again only when they change, or another tab wrote its own), offered at the top of the Examples menu
  esbuild.js (demo.js + copies core's webview.js, embed.js, embed-frame.js) · index.html ·
  embed.html (the iframe page; Pages serves it at /v<major>/embed.html) · deployed by
  .github/workflows/deploy-demo.yml, which publishes /v<major>/ from package.json's major: bump
  the version BEFORE a new major reaches main (the deploy stops when package.json still names a
  frozen major in its list of older majors)
  social.jpg             the picture of a shared link (index.html's og:image; 1200x630, our own content only)
  manifest.webmanifest · sw.js (network-first offline cache) · icons/ (generated by
                         scripts/make-icons.mjs — re-run it, don't edit the PNGs): the
                         installable web app; the workflow must copy all of them
jetbrains/             PyCharm/JCEF plugin (Kotlin/Gradle) — consumes core/out/webview.js. See its README.
```

### The no-mixing boundary

`core/src/` is **host-agnostic** — no `vscode`, no `node:*`, no JVM, no
host-specific symbols. Each host lives entirely in its own package: VS Code in
`vscode/src/host/`, the web demo in `demo/src/`, PyCharm in `jetbrains/` (Kotlin;
consumes only the built bundle, no TS). The compiled `core/out/webview.js` is
copied byte-identical into every host; each installs its own `window.__viewerHost`
adapter (a `{ postMessage }`) before the bundle loads — VS Code wraps its native
webview API (inline script in `vscode/src/host/panel.ts` `getHtml()`), the demo
installs a file-picker bridge (`demo/src/host.ts`), PyCharm wires a JBCefJSQuery.
Only two things couple a host to the core: the `messages.ts` contract (the Kotlin
side hand-mirrors it in `Messages.kt`) and the `window.__viewerHost` bridge.
`core/scripts/check-boundaries.mjs` (run by the core build) fails if `core/src`
imports `vscode`/Node/`host`, or if `out/webview.js` contains `acquireVsCodeApi`/a
Node `require`. Don't leak host code into core to "make it work" — adapt at the bridge.

**The `Viewer` is the central seam.** A scene is a **list of `SceneLayer`s**
(reconstructions + assets, where an asset is a mesh, a 3DGS splat, or 3D point
tracks) under a single
`root` group; helpers (grid/axes) and fit-to-view union over all layers. The UI
(`webview/ui/`) talks to the scene ONLY through the Viewer API (`addReconstruction`,
`addAsset`, `addPrimitive`, `addText`,
`renameItem`, `setItemVisible`, `setSplit`/`setItemPanes`, `setItemTransform`/`resetItemTransform`, `setItemMatrix`,
`setGlobal`/`toggleGlobal`, `setAppearance`, `setFigure`, `setSplatMode`/`toggleSplatMode`, `setFov`/`setRoll`/`resetCamera`,
`setOrientation`, `setTheme`, `resetView`, `setHomeView`, `exitPov`, `saveViewpoint`, `renderCameraPath`/`cancelVideo`, `setAdaptivePointSize`, `getState`,
`addTemporal`/`setItemFrame`/`setItemPlaying`/`setPlaybackFps`/`setPlaybackMode`, +
`onSelect`/`onChange`/`onError`/`onFrame`/`onRequestAdd`/`onEvent`/`onSaveFile`
callbacks; `onEvent` carries messages.ts `ViewerEvent`s — itemAdded / itemLoaded / itemFailed /
removed / selected — which main.ts posts to the host as they are; `snapshot()` and `capture()`
answer an embedder's `getState` / `capture`: the snapshot is the PUBLIC state, keep it stable
and additive, unlike `getState()`, which is the panel's) — never three.js directly. Adding
a new source = implement `SceneLayer`, add a `Viewer.addX`, and the
Scene list + global toggles adapt automatically. (3DGS arrived as a format inside
the existing `AssetLayer`, not a new layer — see `assetLayer.ts`.)

**A temporal item is one layer holding many** (`temporalLayer.ts`): N frames under
one container, **only the drawn one attached to it** (detached, an undrawn frame is
out of every scene walk — the splat drawer's per-frame gather included — rather
than skipped by each), so a capture's timesteps are a single Scene row
with a timeline instead of N rows drawn on top of each other. Its frames are
ordinary layers, so two rules follow. **`Viewer.drawnLayers()` is what the kind
filters read** — the top-level layers with a temporal item replaced by its drawn
frame — so nested frames stay reachable for picking, the texture budget and the
derived `hasX` flags, while the off-screen ones stay out of all three; `this.layers`
remains the source for the Scene list, bounds and the state fan-outs the container
forwards. And **a frame is re-synced when it becomes the drawn one**
(`syncLayerState` in `setItemFrame`): scene-wide state is pushed to layers when it
changes, and a hidden frame was not there to receive it. That is safe to do on every
switch, playback included, because both layer kinds rebuild only what actually
changed (`AssetLayer.applyAssetOptions` and `ReconstructionLayer.rebuildCameras` both
diff). Playback rides `animate()` rather than a timer of its own — see the
on-demand-rendering invariant. With Link timelines on, whatever moves one sequence moves them
all (`linkedWith`), and the longest has the clock: a shorter one, held at its end, does not say
what the time is. **The timeline is not TemporalLayer's alone**: the Viewer drives a `Timeline`
(viewer.ts `timelineOf`) — a TemporalLayer, or an AssetLayer with frames of its own
(`hasTimeline`: a GNM head playing an animation, a glTF with clips, a video; one layer, reshaped per
frame; its type stays "head" / "mesh", not "sequence"). Playback steps on the fps's own cadence
(`advancePlayback`), not from the frame a step landed on; with `interpolate` on, an AssetLayer
timeline is also drawn between its frames every display frame (`drawAt`), and set back on a frame
when it stops. New animated content joins by giving AssetLayer frames of its own, not a new path.

**A 3DGS sequence plays back only if the splat object never changes.** A new
object per frame changes the set the drawer hands Radix: new GPU arrays, and on the
WebGL2 backend the previous set stays on screen until a worker sort for the new one
lands — one frame per sort, a slideshow. So when every frame of a temporal item is
3DGS **and they share a packed layout** (same splat count, same buffer length), the
item is built as a single `AssetLayer` holding all the decoded clouds
(`adoptSplatFrames`) and scrubbing writes the next frame into that one object's
buffer (`splats.ts swapSplatCloud`, which also carries the frame's encoding and bumps
`version`): the drawer re-uploads and requests a sort. On WebGPU (sorted within the
frame) it re-uploads into the same GPU arrays, so the frame shows at once. On WebGL2
(sorted on a worker, the last order drawn until the next lands) each frame gets arrays
of its own, so the previous frame stays on screen with its own order until the new
one's lands: drawing the new splats in the old order flickered on every frame. The object therefore owns
a buffer of its own (`AssetLayer.buildFrameObject`), or swapping would overwrite a
frame's decoded data. Anything else (mixed layouts, meshes, tracks, reconstructions)
keeps the layer-per-frame shape. The stale ordering is only invisible while
consecutive frames are the same Gaussians in motion; equal counts is evidence of
that, not proof.

**The splat renderer is the Viewer's, not a layer's** (`splatDrawer.ts`). Splats are
drawn by [Radix](https://sparkjs.dev/radix/): one `SplatRenderer` (a `Mesh`) in the
`scene`, created lazily on first use and disposed once no splat asset is left. Radix
does not walk the scene itself — it draws an explicit collection — so
`Viewer.draw()` calls `SplatDrawer.gather` before **every** render: it collects the
visible `SplatObject`s (`traverseVisible`) and hands each over with a `matrixWorld`
getter, so per-item transforms, the upright flip and Scene-list show/hide apply for
free. GPU arrays are freed through Radix's `release`, which fires only once no
pending sort still needs the object. WebGPU sorts on the GPU within the frame; the
WebGL2 backend sorts on a worker and fires `onInvalidate` when it lands — wired to
`requestRender`, and awaited by `renderSettled` for video frames. Splats blend without
writing depth, so a camera's image plane (`buildImagePlane`) is drawn before them
(`renderOrder` -1) and writes depth while it shows an image: splats behind it are hidden,
splats in front blend over it.

**Items are a list; which is attached to which is said beside it** (`Viewer.parentOf` / `setParent`, mount.ts). In new code: take an
item's placement in the scene from `placeInScene` (as drawn) or `Viewer.ownPlace` (as it was set, whatever the timeline does), not from
`object.matrix`, which is in the frame of what it is attached to; give it one by `putInScene`; do not assume `object.parent` is the
root; ask `Viewer.shown(layer, pane)`, not `visible` and `inPane`, as what it is attached to may be hidden. An item in the physics may be
in groups only (`simulable`). An item of the same id read again keeps its parent and what is attached to it; one removed leaves
those where they are, with its own parent (`release`; no undo). A page's `setParent` never changes the timeline's keys, a person's does (`keys`, edit.ts
`reframe`). While one of the two loads it waits, and joins the other as that was then (`main.ts waitsForItem`, `at`).

**Each layer carries its own placement.** `Viewer.setItemTransform` writes position /
rotation onto the layer's root group, so sources that don't share a coordinate frame
can be lined up by hand. Anything that turns layer-local data into world space must
therefore go through *that layer's* matrix, never the `root`'s: scene bounds
(`transformBounds`), fit-to-view, looking through a photo, and the frustum-texture LOD all do.

**A message about an item still loading is held, not dropped** (`main.ts waitsForItem` →
`Viewer.whenLoaded`): a COLMAP model or a sequence is in the scene only once fetched, and a body is
built from loaded content, so a manifest's `setTransform` / `setPhysicsMode` / … arrive too early.
A new message with an item `id` goes into `ITEM_MESSAGES` (and `CONTENT_MESSAGES` when it needs the
content). What waits runs just before `itemLoaded`, and is dropped if the item fails or is removed. Once one
waits, later ones for that item do too (order is kept); a held selection or view is dropped when a
newer one was sent (`LAST_COUNTS`). A scene's or a page's `play` waits for the items still to become bodies (`Viewer.joining`),
which then join in the scene's order: what falls depends on it, and every pane is to show the same.

**Scene-item flow (multiple reconstructions + assets):** the host assigns each item
a stable `id` (VS Code: `nextId` in `panel.ts`). The Scene "+" menu posts
`requestAdd` → host runs the matching command's picker → posts `addReconstruction`/
`addAsset` with the id. Removing an item (Scene list ✕) removes it webview-side; what VS Code keeps is
what `syncScene` reports, so it needs no list of its own. Items opened by one action
(a multi-file pick) travel as one `addGroup`. `addGroup` normally asks the user whether the members are one temporal item
or N separate ones; a host that **discovered** them itself (walking a per-frame
capture directory, so it already knows they are timesteps) answers in advance with
`grouping: "temporal" | "separate"`, and the modal is skipped. Omitted still asks, so
every host that does not set it behaves exactly as before. `OpenTarget` (`scene.ts`) is the persisted Recents schema.

**Appearance belongs to the item** (`Appearance` in `sceneLayer.ts`: point size, frustum size / width /
color, track trail / opacity / density / width / smoothing): the Viewer keeps one per item id (`looks`),
changed only by `setAppearance` (the Inspector's Appearance section, the message of the same name) and
applied by `applyAppearance`; a temporal item has one for all its frames. Scene-wide are the display
switches (points, frustums, images, box, grid, axes), lighting, the 3DGS render mode, the playback rate
and orientation: Display's, and `configure`'s.

**Frustum size is measured, not guessed** (`frustumScaleFromDepth` + `frustumScaleFromSpacing`,
applied once per item in `buildReconstruction`: a sequence's frames share the first one's).
Each camera's frustum reaches `NEAR_FRACTION` of the way to
the nearest thing that camera actually sees: the cloud is projected into every
camera, points behind it or outside the image are dropped, and a low quantile is
taken of the depths — per camera, then across cameras, since one scale is drawn for
all of them. For dense rigs (4+ cameras), `frustumScaleFromSpacing` additionally caps
the image-plane width at 75% of the median nearest-neighbor camera spacing so adjacent
frustums don't pile over one another. Sizing off the scene's diagonal instead (what this used to do) fails in
both directions: one far background point shrinks every frustum to nothing, and a
camera standing close to its subject gets one that buries it. The measurement
returns **0** when a model gives it nothing (no cloud, or cameras pointed away), so
the fallback stays where the policy belongs — at `Viewer.measureFrustums`, which
also caps the result at the slider's own `0.16 · diagonal` so the initial value is
one the slider can express.

**Drag-and-drop is a third, webview-owned intake path** (`dropZone.ts`), separate
from the host pickers — and what a drop carries decides which of two routes it takes.
**Bytes** (an OS file-manager drop): a sandboxed webview can read them but is never
told the filesystem *path*, so the webview reads them into `blob:` URLs and emits the
**same** `loadColmap`/`addAsset`/`addGroup` messages a host would (id self-assigned
`dnd-*`), converging on the same `main.ts` handler — it works identically in every
host with no host code and no CSP change (`blob:` is already allowed on
`connect-src`). Its by-design consequences: such items have no path, so they get no
VS Code Recents entry and don't come back after a restart, and images load in-memory rather than streamed on-demand. **URIs** (a drag
out of the editor's own file explorer, or of an editor tab): there are no bytes at
all, only `text/uri-list` (decoded by `shared/uriList.ts`, the one reader both the
webview and the hosts use), so the webview hands the URIs back to the host
(`openUris` → `ViewerPanel.onOpenUris` → `openDropped` in `extension.ts`, the same
funnel the Recents-tree drop and the Explorer right-click use) and the host opens
them by path — which is what gives Recents, restoring and streamed images, and is
the *only* route that can work over a remote connection, where the dragged file
lives on the extension host and not on the machine running the webview. **A host
opts into that route at the bridge** (`HostBridge.opensUris`): only VS Code sets it,
so in the demo and PyCharm a URI drag isn't accepted at all and the overlay stays
dark — the drop zone never lights for a drop nothing can complete. Two VS Code facts
come with the route: such a drop only reaches a webview while **Shift** is held
(pointer events on the webview are suppressed mid-drag so the editor group wins the
drop — microsoft/vscode#182449, fixed in 1.91; the Explorer's right-click **Open in
3DView** needs no drag at all), and in a remote window the URIs are
`vscode-remote://…`, which `localUri` maps back to a plain path. Bytes win when a
drag somehow carries both, since an OS drag names paths on the machine running the
webview, not the one the host resolves against.
A drop holding several assets sends them as one `addGroup` (dropping a folder of
per-frame splats is how a temporal item is meant to arrive); a drop holding a COLMAP
model still wins outright over any asset files beside it, since a reconstruction tree
routinely carries `dense/fused.ply` and friends.

## Invariants & conventions (do not break)

- **Raw COLMAP axes (upright by default).** Points/poses stay in COLMAP's
  +x-right/+y-down/+z-forward world frame — never mutated. The "upright (U)"
  toggle (defaults **on**) only rotates `root` 180° about X for viewing;
  fit-to-view re-bounds in world space. The Viewer applies the default
  orientation at construction (`applyOrientation`), so the flip is present before
  any content loads.
- **Color theme (light/dark/dim).** `Viewer.setTheme` sets
  `document.body.dataset.viewerTheme`; the `body[data-viewer-theme=…]` blocks in
  `styles.ts` **override the `--vscode-*` vars** the UI reads (so every rule
  retones with no churn) plus the `--glass-reflex-*` rim knobs. The viewer also
  re-reads `--vscode-editor-background` to retint the 3D viewport. The constructor
  applies the default (`dark`) **before** first reading that var. It's webview-only
  state (no host message); the `controlPanel.ts` switcher reads `getState().theme`.
- **On-demand rendering (don't freeze the view).** `viewer.ts animate()` only
  calls `renderer.render` when `controls.update()` reports motion (incl. damping)
  OR `needsRender` is set. Anything that changes what's on screen *without moving
  the camera* MUST call `requestRender()` — every Viewer mutator
  (`setGlobal`/`setAppearance`/`setFov`/`setRoll`/`setItemVisible`/`fitCamera`/`rebuildHelpers`/
  `onResize`), interaction hover/select/deselect (via
  `InteractionDeps.requestRender`), and async texture load/evict (via
  `CameraLayer`'s `onTextureChange` → `Viewer.requestRender`). Forgetting this
  leaves the view frozen until the next interaction. Don't also add an
  OrbitControls `'change'` listener — `update()` already covers damping.
- **Camera roll (tilt) rides on top of OrbitControls.** `animate()` applies the
  roll as `camera.rotateZ` *after* `controls.update()`, every frame. `update()`
  unconditionally rewrites the orientation from target + up (`lookAt`) each call,
  so the roll re-composes fresh and never accumulates, and orbit/pan/zoom are
  untouched (they own the un-rolled orientation). FOV is a plain
  `camera.fov`/`updateProjectionMatrix`. Both are webview-only camera state (no host
  message); `resetCamera` returns them to defaults (`DEFAULT_FOV`, roll 0).
- **Render cost knobs:** pixel ratio is capped at `MAX_PIXEL_RATIO` (1.5) in
  `viewer.ts` (re-applied on resize). The point cloud is never raycast (picking is
  frustums only).
- **The renderer is three's `WebGPURenderer`** (made by Radix's `createRenderer`,
  `directCanvas: false` to keep three's sRGB output): WebGPU where the host has it,
  else its WebGL2 backend — `?gpu=webgpu-gl` in a page URL forces the latter. It
  comes up asynchronously (`Viewer.initRenderer`); nothing renders before, and
  `renderer` is undefined until then; once it is up, `getState().backend` says which
  backend it got, and the panel footer shows it. What follows from it: materials are node
  materials (TSL) — `onBeforeCompile`/`ShaderMaterial` do nothing; fat lines are the
  `lines/webgpu/` ones; and **a `THREE.Points` is always 1px**, so every sized cloud
  is a `PointCloud` (an instanced `Sprite`; size is a uniform, so the slider never
  recompiles; opaque, unlike a sprite's default — in the transparent pass a cloud is
  ordered against the splats by its origin alone and can draw over splats in front of it). A sprite is culled as a unit quad at its origin, so `PointCloud` sets
  `frustumCulled = false`, and its quad carries the cloud's bounding box so
  `Box3.setFromObject` sees the points. Transparent surfaces blend in linear space
  (WebGL blended in sRGB), so translucency reads lighter than it did. The axes draw
  after the grid (`renderOrder`), whose center lines they lie on.
- **PBR meshes need the environment.** Lit meshes are shaded by `scene.environment`
  (a PMREM-filtered `RoomEnvironment`) plus a hemisphere + key light, set once in
  `viewer.ts`. The IBL is not decoration: a `metalness>0` glTF surface (e.g. a GLB
  with a `metallicRoughnessTexture` — its texture feeds both `metalnessMap` and
  `roughnessMap`) reflects the environment and renders black without it. Only
  `MeshStandard`/`Physical` sample `environment`; unlit points/lines/image planes
  and the albedo `MeshBasic` twins ignore it. Don't drop it to "simplify lighting."
- **Everything lit is `MeshStandardMaterial`**, splat ellipsoids and .obj meshes included (`matte` in
  `assetLayer.ts` converts OBJLoader's Phong): Lambert and Phong take no light from `scene.environment`, so
  the Ambient slider and the environment would not touch them. `shadows.ts isLit` relies on it too.
- **Every lighting switch is off by default** (Shaded, Studio, Light markers, Skybox, Relight, Cast
  shadows): a scene opens unlit. Set in `Viewer` / `SceneLighting` / `AssetLayer`, mirrored by the
  `SCENE_DEFAULTS` (configDefaults.ts); a lit demo example sets `show.shaded` in its `scene.json`.
- **The timeline is laid over the scene for a draw, and taken back** (`Viewer.draw` → `showTimeline`): undo,
  saving, getState and bounds see the items as they were set; whatever
  reads the scene for the pointer goes through `Viewer.asDrawn` (OrbitControls puts the camera back every frame). An entry's
  `keep` (`properties.ts`) puts back what its `apply` changes. A light it switches off shines at intensity 0 (never hidden: three would rebuild
  every lit shader), and its reach goes by where it was put (`LightLayer.home`). Camera tracks act on the
  view's own camera only, not a fly-through's.
  What a person changes in the panel (`ControlPanel.keyable`: the row of a setting that can be animated, with its diamond) or by
  hand (`Viewer.hold` / `letGo`: the item takes its drawn place while the gizmo or L has it) goes to `Viewer.writeKeys` first:
  its key at the playhead where it has keys, else the item's own setting. A page's messages always change the item's own.
  A new `PROPERTIES` entry with a row in the panel gets a `keyable` there.
  The exception is `progress` (an item's own animation: `Viewer.timelineOf`): playback, so it really moves the frame
  and is not put back; such an item is `driven`: it leaves its own playback and Link timelines, and has no bar.
  The editor's keys (`TimelineEditor.onKey`) also come to it from `main.ts` (`ControlPanel.timelineKey`): a rebuild takes the
  focus off it. Whether a key press is typing is `isTyping` (components.ts): a slider or checkbox just used does not take the shortcuts away. Selected are `selected` (the side is of it) and `more`; an edit of several keys is one of `edit.ts` (`moveKeys`,
  `retime`, `deleteKeys`, `copyKeys`, `pasteKeys`), and gives their new places, as KeyRefs count on the keys' order.
  What ends such a drag without its release (blur, removal, another timeline) goes through `dropHeld`; what reads or changes the
  item's own place meanwhile through `atOwn`.
  A view that the timeline's camera has goes free when a person turns it: `Viewer.away` is then the view's own pose from before.
  That is for its camera tracks (`tracksCamera`, only in scenes from before 2.21: the editor makes a camera item, and
  `asCameraItem` turns such tracks into one's); from a camera item the view goes free with `roams` (the view's own from before, lens and all;
  `freed` is that or `away`), and what a person changes of the view's lens goes through `takeLens`: false where the timeline keeps the view, and nothing changes then. A new way for a person to move the view calls `takeView` first (a page's messages do not: `person` false); what saves or films the view uses that own pose, not the free one. A `ViewPose` has an orthographic view's `zoom` and height too. What a standard view or a walk takes off the free view (roll, projection) stays with the own pose (`keepShot`). A new way to refit the whole scene (U, the first item) sets both (`fitCamera(true)`).
  Which camera that is goes by the time (`TimelinePlayer.star`: the `camera` track's cuts, else `timeline.camera`; edit.ts `camerasOf` are all of
  them, `starAt` one at a time): never read `timeline.camera` for it. `ride` cuts from one to the next with the view's own kept, and a freed view stays
  free. Where splats are sorted later the window is not drawn until the next camera's order is there (`holdsCut`), or the cut would flash. A video
  has the first camera's size, and a camera of its own per shot. A camera's id in the value of a key is renamed by `renameItems`.
  Unfolded, the editor covers the bottom of the view: `Viewer.cover` has the camera fit and centre what is above
  it (`fitAspect`'s view offset); captures and videos are of the whole view, so a new one must leave it out too.
  A timeline that a page or another example sets (`setTimeline`) drops the edits of the one before from undo.
- **Undo goes by item id** (edits that are one step: `Viewer.together`): an entry about an item has `of: itemEdits(id)`, and a page removing the item, or adding one of an id that is free, drops them (another example's `sun`
  is another item); one that takes its place (`expectItem`) keeps them, and the selection. A new id is one that neither the scene,
  a timeline's track nor an edit has (`freeNumber`). Undo code finds its item by id each time, never by a layer it kept.
- **What a person adds or removes is a step** (`Viewer.itemsStep`): the item is kept as the messages a saved scene has for it
  (`messagesOf`, places exact; a model VS Code sent parsed, as its data), which `back` sends again through `onMessages`, with what of
  the others went with it (what was attached, cameras looking at it, keys, environments replaced, the timeline's camera, selection). So
  a new property of an item is undone with it once the manifest has it. Something new that a person can add goes through
  `Viewer.adding` (`main.ts asPerson` for what comes as messages, also after a question); removing through `discardItems` (a group with
  what is in it; `ungroup` without), which leaves earlier edits undoable (`undoable`). A copy (`duplicateItems`) is the same messages
  under free ids (`takenIds`, sceneFiles.ts `freeIds` / `renameItems`), its keys moved along. What a page, an opened scene or a reload does is no step.
- **What VS Code takes from a scene.json written elsewhere is one step too** (the `step` message, `Viewer.step`, `HistoryStack.take`): its
  messages with those that undo them, both from `sceneChanges`. It is no edit of the person's (`edits`), and while a step runs nothing is dropped
  from undo: it is undone before what came earlier. A save merges the file first (`ViewerPanel.mayReplace` → `follow`), and asks only of what both
  changed (`conflict`, by `clashes`) or what cannot be read; a question closed without an answer is asked again by the next save. An item whose file
  is not there (`failed`) stays in the scene that is saved, and is read once the file is.
- **What changes many items goes through `Viewer.asOne`** (`together`, `discard`, `adding`, undo and redo do): the panel (`panelWaits`) and the grid
  are built once, at the end, not once per item.
- **The selection is a list** (`Viewer.picked`, changed by `select`); `selectedId`, its last one, is what the Inspector, L, 0 and keys for one item
  are about. An action on the selection takes ids and is one step (`discardItems`, `duplicateItems`, `groupItems`, `showItems`), and acts on the
  `topmost` of them, as what is attached to one goes along. The gizmo is on the one item's object, or for several on `pivot`, a node in their
  middle as drawn: `hold` (one item too) keeps where each was, `movePicked` turns and scales them (evenly) about it, `letGo` writes keys or places.
- **The list's order is `Viewer.order`** (ids, given when asked for: `enters`), not the one downloads end in; `layers` follows it. Only `orderItems` changes it (`placeInList`: a dragged row, attached too). An
  uncoloured cloud's colour is its id's (`colorFor`). Both survive undo and a reload.
- **A dropped file stays readable while its item, or a step that could bring it back (`heldFiles`), is there** (`Viewer.rememberFiles` / `forgetFiles`, by item, frames
  included): saving reads it again. Its `blob:` URL is the file on disk, no copy; nothing else revokes it. Messages that come
  while a scene is being opened wait (`main.ts receive`).
- **Saving loses nothing it does not know of.** What is saved is the scene as it was when asked for: a change made meanwhile leaves it
  unsaved (`contentKey`, before and after), and another scene opened meanwhile stops it (`SceneDocument.saving().check`,
  `ViewerPanel.sameScene`). A file is not saved over without a question when it could not be read (`SceneFile.unread`), was opened
  with files missing, or was written by something else since (`ViewerPanel.mayReplace`); VS Code writes a `.part` first. A dropped item is known
  by its `blob:` URL, never by its id, which another session's scene may have too (`localize`). One dialog at a time: a new one answers
  the one before with "cancel" (`cancelDialog`).
- **Removing an item stops its downloads.** `Viewer.expectItem` gives each load an `AbortSignal` (`loading`, by id),
  which `removeItem` aborts: pass it to whatever fetches (`fetchBytesWithProgress`, `loadColmapFromUrls`,
  `AssetLayer.load`), and after any `await` check it before touching the scene or the progress bar, as an item of the same
  id may be loading by then. An environment's source and a figure's files have one of their own (`EnvironmentLayer.load`,
  `Held.stop`), also aborted by the next one asked for; frustum images stop in `ThumbnailLoader.clear`. Never give a
  signal to three's `FileLoader` for an item's main file: it shares one download per URL, so one item's removal would fail another's. A model's side files
  (`.bin`, `.mtl`) do go through it, each asset under a URL of its own (`abortable` in assetLayer.ts). An add with an id in use takes that
  item's place (`expectItem`): without a `removed` if it was still loading, else without fitting the view (`inPlace`: VS Code's reload).
  A stopped load frees its `blob:` URLs, if no other item and no step to undo is of them (`releaseFiles`). Tell an error (`onError`) last: a change more than 4 s later, or a load beside it, hides it.
- **At most one environment is in use in a pane** (`Viewer.useEnvironment`, the one place `visible` changes on
  an `EnvironmentLayer`; `applyEnvironment` binds its maps to the scene and `SceneLighting`). With none,
  or while its file loads, the scene has the built-in Room, which is no item: it lights, but is a backdrop only in a scene
  without environment items (`showsSky`). Environments have no
  bounds, gizmo or placement, and do not count as the scene's first item, or one added before the
  content would take its fit-to-view (`contentCount`). `configure.environment` / `envRotation` are the
  short form (`configureEnvironment`): they change the one in use, or add / remove the item called
  `environment`, of which the host gets no events (`EnvironmentLayer.quiet`: it added no item). One whose
  file cannot be loaded gives its place back to those it replaced.
- **A split view is one scene drawn several times a frame** (`Viewer.draw`): per pane, viewport +
  scissor, the items in it (`panes`, by id; absent = all four), its lights, shadows and environment. The
  item's own `visible` never changes: `draw` sets `object.visible` for a pane and puts it back. What to
  keep in mind: a light of another pane is drawn at intensity 0, not hidden, and a pane's environment goes
  through `PaneEnvironments`, because another set of lights or another `scene.environment` has three rebuild
  every lit shader; uniforms three updates once per browser FRAME (a light's colour) would show every pane
  the first one's, so `LightLayer` has its own per-render one; splats are gathered for all panes first
  (`SplatDrawer.gather`, then `show(pane)`), panes with the same splat objects share one sort, and the
  splat's pixel size comes from the pane (`PaneSplatRenderer`). The camera's aspect is a pane's
  (`fitAspect`). The pointer acts in the pane under it: whatever turns a pointer position into a ray goes
  through `Viewer.locate` (pane + its NDC), never the window's size, and reads only that pane's items; the
  gizmo takes its `viewport` from there too (`aimGizmo`). The Split view panel sets their number (a page whose `ui.panels` lacks `split` has the switch in Display), and the ✕ at a pane's number closes it
  (`closePane`: the later ones move up; only where one of those panels is offered). The lines and numbers are DOM (`buildPanes`), laid
  out by the stylesheet as `layout()` does: change both together. With `splitMode` "slices" every pane is the full
  window cut to its slice: `rectsIn` is what is cut (scissor, hit-testing), `viewRects` what the camera fills (viewport,
  aspect, NDC, gizmo); they are equal in "panes". The lines (`splitAt`) are dragged in `buildPanes`, which moves the DOM
  itself (`placeLines`): `setSplitLines` does not call `onChange`, or the panel would be rebuilt under the pointer.
  A video gives each pane (slices: the whole picture) the cameras' image size, keeps the
  window's layout (`rectsIn`) and the panes it began with; on WebGL2 each frame sorts every pane's splats for
  its own camera (`SplatDrawer.sortFor`).
- **What is about the scene stays out of its bounds** (`SceneLayer.aside`: lights, texts, environments, cameras, sections; no
  scale either, but a section's: `hasScale`): not in `recomputeBounds`, `counts` or the physics. `LightLayer` items (`kind === "light"`) may
  sit well outside the geometry they illuminate, so `Viewer.recomputeBounds` skips
  them — scene extent, grid, fit-to-view, and physics floor follow content only.
  `Viewer.updateLights(live)` hides light marker spheres during captures (`live=false`)
  or when `show.lightMarkers` is off (skipping hidden markers in `viewClick` picking too),
  and reads `root.matrixWorld` without walking the scene graph (`updateWorldMatrix(false, false)`).
- **`shared/messages.ts` is the single source of truth** for the host↔webview
  contract. Extend the `HostToWebview`/`WebviewToHost` unions there and handle in
  `main.ts`. Keep it dependency-free. Reconstructions arrive two ways:
  `addReconstruction` (host ships a parsed `ModelData`; used by VS Code) and
  `loadColmap` (host ships a `ColmapModelRef` — URLs — the webview fetches +
  parses via `colmapLoader.ts`; used by URL-based hosts like PyCharm + drag-drop).
  Both converge on `viewer.addReconstruction`. When several models are found
  (`sparse/0`, `sparse/1`, …) the user picks one/some/all: the **native** hosts
  (VS Code quick-pick, PyCharm JBPopup) choose host-side and open the chosen dirs;
  the **browser** hosts (web demo + drag-drop), lacking a native dialog, send
  `chooseColmap` (a `ColmapModelRef[]`) and the webview shows a modal chooser
  (`overlays.ts showColmapChooser`), loading each picked model via `loadColmap`'s
  path and revoking the unpicked models' blob: URLs. Meshes, point clouds and 3DGS splats all arrive as **`addAsset`**
  (`{ asset: { uri, name } }`); the webview's `assetLayer.ts` picks the loader by
  extension and `viewer.addAsset` adds the layer.
- **Host-agnostic bundle / the host bridge.** The webview never calls a
  host-specific API; it reads `window.__viewerHost` via
  `shared/hostBridge.getHostBridge()`. Each host installs that adapter before the
  bundle loads (VS Code: inline script in `panel.ts` `getHtml`). Keep
  `acquireVsCodeApi` and any Node/`vscode` import out of `shared`/`colmap`/`webview`
  — `npm run check` enforces it.
- **`colmap/` is pure** (no `vscode`, no DOM, **no Node `fs`/`path`**) so it stays
  unit-testable and reusable in the browser. New parsing/pose/bounds logic goes
  here with a test. Filesystem discovery/IO is host code
  (`vscode/src/host/colmapLoad.ts`), not part of this library.
- **CSP** (`vscode/src/host/panel.ts` getHtml; VS Code host only): `default-src
  'none'`; nonce'd script (+ `'wasm-unsafe-eval'`) only;
  `img-src` and `connect-src` scoped to `webview.cspSource`, each also allowing
  `blob:`/`data:`; `worker-src blob:`. Frustum images load via `<img>` (img-src).
  Asset loaders fetch via `connect-src` — and crucially `connect-src` MUST include
  `blob:`: GLTFLoader decodes a GLB's **embedded (bufferView) textures** (e.g. the
  WebP images in this repo's GLBs) by wrapping their bytes in a `blob:` URL that its
  `ImageBitmapLoader` then `fetch`es, so without it those textures silently fail to
  load (img-src's `blob:` is for `<img>`, a different directive). `data:` on
  `connect-src` covers the Spark worker's inlined wasm. The splat decoder ([Spark](https://sparkjs.dev))
  runs WebAssembly inside a `blob:` Web Worker — hence `worker-src blob:` and
  `'wasm-unsafe-eval'` (the worker inherits the page policy). We fetch the splat
  bytes on the main thread and hand them to Spark, so the worker itself never
  fetches. Radix's WebGL2 sort runs in `blob:` module workers too, covered by the
  same `worker-src blob:`. If you add asset types/workers, update the CSP.
- **`localResourceRoots` is fixed at panel creation**, and recreating the panel
  reloads the whole webview ("restart from scratch"). To avoid that on every add,
  `rootsFor` allows the **filesystem/drive root** of each opened path, so adding
  content from any new folder is already covered and the panel is reused (no
  reload). If a new root is needed (another drive on Windows) the webview starts over
  and is sent its scene again. The broad root is safe
  because the host only ever builds URIs for opened content (mesh files; images
  under a model's dir, path-escape-guarded). Don't narrow `rootsFor` back to exact
  folders — it reintroduces the reload-on-add bug.
- **The gizmo and an item's scale.** The selected item carries three's TransformControls
  (Viewer.gizmo; G / R / S; drawn only by the live loop, never in a capture: `draw(camera, live)`);
  a drag ends in `Viewer.placed`, the one path for "an item moved" (bounds, grid, physics reset or
  a rigid body re-voxelized at its new scale). ItemTransform has `scale`, on the layer's object.
  Physics under a scaled item: the group's turn is diagonal, as a scale is, so PhysicsRun.place
  writes each node's matrix as S⁻¹·(its pose) — bodies move in metres, content keeps its scale —
  and geometryShape scales the geometry first. A breakable object's scale is locked while its
  physics is on (its welds are calibrated to its size).
- **The status message** (empty-scene hint, loading, errors) is styled by `.viewer-status` in `styles.ts`, as a
  panel; a host's page only places its `#status`. Hint and errors have a ✕; a closed hint does not come back.
- **The canvas is black until its first picture**: `showStarting` covers it (`Viewer.onShown` takes it off, also when no renderer
  starts), and each host's page has a `#viewer-starting` line for the time before the script is there.
- **No text is cut off with no way to read it.** Wrap it where there is room; what an ellipsis cuts is given whole by
  the shared tooltip (`showCutText`, for the whole page: hover, keyboard focus, tap), so no code is needed per element.
- **Every button says what it does on hover** (`title`; `button()` and the "+" menu's entries require it).
- **One panel at a time, scrolling in its body and nowhere else.** Every host sets
  `html,body{overflow:hidden}`, so anything a panel pushes past the viewport is
  unreachable. The rail opens one panel (`ControlPanel.open`); the column runs from top
  to bottom of the window (above the bottom bars while one is up and the window is narrow), the footer in its lower corner and the open panel's
  `.viewer-body` is its only scroller (a flex child with `min-height:0`). Don't bring
  back stacked panels with a shared height budget: four of them pushed Capture
  off-screen at 1100x800. `ControlPanel.render()` rebuilds the whole UI, so it carries
  each panel's `scrollTop` across — like `playheads` — and the selection lives in the
  Viewer (`selectItem`, `ViewerState.selected`), so it survives the rebuild.
- **Fit-to-view only on the first item.** `Viewer.refreshScene(fit)` re-fits the
  camera only when the scene was empty; adding to an existing scene keeps the
  user's current view. `resetView()` (Home) is the explicit re-fit. A host may set a
  **home view** instead (`setView` message → `setHomeView`, in the scene's own
  COLMAP frame): every fit — first item, R, Upright, Escape — then goes
  there rather than to the bounds' generic diagonal, so it can arrive before the
  content. No bundled host sends it; embedding pages do. Likewise a host may
  **place an item** (`setTransform` message → `setItemMatrix`): a full row-major
  4x4 for the item, or for a named glTF node inside it, so a page can move an
  object live as its pose is optimised.
- **Image-name path guard:** `attachImageUris` rejects names escaping the images
  root (`..`/absolute) before building a webview URI.
- **postMessage has no transfer list** in VS Code webviews — typed arrays are
  structured-cloned (copied), not transferred.
- **Texture budget:** frustum textures decode **at scale** (fetch blob →
  `createImageBitmap(blob, {resizeWidth/Height})`, sized from the camera's pixel
  dims; `<img>` fallback if `fetch` is blocked), downscaled to `maxSize=256`,
  concurrency-limited (8), and only the nearest `MAX_RESIDENT_TEXTURES=256` are
  resident (see `textures.ts`/`cameraLayer.ts`). The flip is baked into the
  bitmap (`imageOrientation:"flipY"` + `texture.flipY=false`) — ImageBitmap
  ignores `flipY`. The click-popup uses the full-res `<img>` (one at a time).
- **Image-plane alpha remap** (`builders.ts buildImagePlane`, `setImagePlaneImage`):
  the frustum image plane blends by the image's **own** alpha, per-pixel — opaque
  pixels keep their color at full opacity; fully-transparent pixels become white at
  `IMAGE_ALPHA_FLOOR` (0.5); in between interpolates. So a masked-out region reads
  as a faint white fill instead of vanishing. Done as the `MeshBasicNodeMaterial`'s
  `colorNode`, set (with the image) by `setImagePlaneImage` — the one way a plane
  gets or loses its image; `map` holds the image only so disposal finds it. The
  texture node decodes sRGB, so the mix is in linear, where `vec3(1)` is white too.
  The material's `opacity` stays the load/evict show-hide gate (1/0) and
  multiplies the result — don't repurpose it for translucency.
- **One palette color per scene ITEM, not per layer** (`builders.ts CLOUD_PALETTE`
  / `cloudColor`). A point cloud with no per-vertex colors of its own is drawn in a
  palette color, so two uncolored clouds in one scene are tellable apart. The turn
  is taken by the **Viewer** (`colorTurn`), once per item, and handed to the
  `AssetLayer` constructor — a temporal item takes ONE and passes it to every frame,
  because its frames are timesteps of one capture and must not change color as it is
  scrubbed. Don't move the counter into `AssetLayer` (a sequence would then strobe)
  and don't key it off the file name (two names can collide; the point is distinctness,
  not stability). An uncolored *mesh* keeps its neutral grey — it is read by its
  shading, not its tint.
- **Point size** is `Appearance.pointSize` for every kind of cloud: a reconstruction's, a plain PLY's, a
  3DGS asset's in `points` mode. Size is **never** a
  build parameter — builders seed the default and `AssetLayer` applies the live value
  in `attachCurrent` (so a rebuild — mode switch, frame swap — comes back right) and
  in `applyAssetOptions` **only when it changed**, since `setPointsSize` walks the
  object where the track setters next to it are O(1). Same rule as `trackTrail` /
  `trackOpacity` / `trackLineWidth`: build parameters are what change which primitives
  exist or where they are (`trackDensity`, `trackSmoothing`, `splatMode`), material
  tweaks are re-applied on attach. Splats show the slider only while drawn as points.
- **Precision caveat:** point positions are downcast float64→float32 in
  `points3d.ts` (~7 sig digits). Fine for normalized scenes; revisit for
  geo-referenced coordinates (would need an origin offset).
- **Multi-file picking isn't available in every host.** VS Code substitutes its own
  file dialog over a **remote connection** (Remote-SSH / WSL / Codespaces), and that
  dialog ignores `canSelectMany` — only one file can be picked. Hence the
  `"assetFolder"` `AddKind`: it picks a *folder* and opens every asset file directly
  inside it (natural order) as one action, which is the only way into a per-frame
  capture in a remote window. Don't "simplify" it by letting the asset dialog accept
  folders too — a **native** dialog on Windows/Linux cannot offer files and folders
  at once (Electron falls back to a directory-only selector), which would break
  single-file picking for local users.
- **Disposal:** removing scene objects must free GPU resources — use
  `builders.disposeObject` (geometry + materials + maps). Rebuilding cameras
  bumps a generation so stale async texture loads are discarded.

## Tests (owner's rule, 2026-12-25)

Fast, complete, not redundant; their number does not grow without control. Before a new test, extend or replace the one that covers the
area. One test per behaviour, at the cheapest level that catches it: unit, else a case in `capture-diff.mjs` or `verify-embed` (its parts
run at once, `--only basics|items|editing|timeline|panel|website`; the last is index.html itself), never both. No more than two of the browser suites at a time: overloaded, they time out. Small inputs: a test over half a second needs a reason. At each release, time the suites and merge what overlaps.

## Embedding API rules

The API is `messages.ts` as embed.html, the SDK and the manifest expose it (reference:
[docs/embedding.md](docs/embedding.md); its "Versions" section carries the public half of these).

1. **Same release.** A capability a person gets in the panel ships with its API counterpart in the same
   release, never later.
2. **Where it goes.** A setting → a `configure` field. An action → a message (with a reply message when it
   produces something). A property of an item → a field on its add message + a `set…` message + `ItemState`
   (`setTransform`, `setMaterial`, `setAppearance`, `setValues`, `setHead`, `setBody` are only a `set…` message: it is held until the item is in).
   Something a person can cause → an event.
3. **Round trip.** What the API can set, `getState` returns, and the scene manifest saves and replays
   (`MANIFEST_MESSAGE_TYPES` in `embed/items.ts`).
4. **Additions only within a major.** Nothing is removed, renamed or changes meaning. A new field is
   optional and its default keeps the previous behaviour.
5. **A changed default is a breaking change.** It waits for the next major, unless the owner approves it;
   then "Versions" lists it as an exception, with the line that restores the old look (as 2.5.0 did).
6. **Old ways stay.** What a new design replaces keeps working for the whole major, as an alias.
7. **`API_VERSION` +1** once per release that adds anything; each addition is marked "API n" in the docs,
   which carry a table of API version per release.
8. **Unknown is ignored**, both ways: the viewer for messages and fields, a page for events and fields.
9. **Docs, SDK and tests in the same change**: the embedding.md entry, the SDK method, a test, and a
   `verify-embed` case when it needs a browser. `embeddingDocs.test.ts` and `apiCoverage.test.ts` fail
   otherwise. Kotlin's `Messages.kt` only if a bundled host sends it.
10. **Panel-only is explicit**: listed in `apiCoverage.test.ts`'s `PANEL_ONLY` with its reason.
11. **Release notes** carry an "Embedding API" section whenever rule 7 applies.

## How to extend

All viewer changes live in `core/src/webview/`; host changes in each host package.
- **New scene element:** add a builder in `builders.ts` (or a layer class like
  `cameraLayer.ts`), wire it into `Viewer` (build/dispose/visibility/bounds), add
  a `Layer` key + a toggle in `controlPanel.ts` and a key in `main.ts`.
- **New host→webview message:** add to the union in `core/src/shared/messages.ts`,
  handle it in `core/src/webview/main.ts`, and post it from the host(s) that need
  it (`vscode/src/host/panel.ts`; `demo/src/host.ts`; PyCharm + its `Messages.kt`).
- **New asset format:** add a loader case in `assetLayer.ts`, the webview drop
  filter `ASSET_EXTS` in `core/src/webview/dropZone.ts` (the drag-and-drop path,
  shared by all hosts), and the picker filter in each host — `ASSET_EXTS` in
  `vscode/src/host/extension.ts` (plus the `explorer/context` `when` clause in
  `vscode/package.json`, which spells the same list out for VS Code's expression
  language), `input.accept` in `demo/src/host.ts`, and
  `ASSET_EXTS` in `jetbrains/.../ColmapViewerService.kt`. Splat formats decode
  through Spark; meshes through three's loaders; NumPy tracks through the local
  `npz.ts` reader. Also add it to `ASSET_KIND_EXTS` in `core/src/shared/messages.ts`
  (the one source every host filters by, and what the Scene "+" entries map to) and
  its Kotlin mirror. The kind only picks a filter: what an asset *is* comes from the
  file, so loading still works whichever entry was used.

## Build internals

- **Workspaces:** root `package.json` orchestrates `@3dview/core` → `3dview`
  → `3dview-demo`; `npm install` once at the root links them. `jetbrains/` is a
  separate Gradle build, not an npm workspace.
- **Dependencies:** `@3dview/core` depends on `three` (**^0.186**, the
  `@sparkjsdev/radix` peer requirement), `@sparkjsdev/spark` (the splat *decoder*
  only) and `@sparkjsdev/radix` (the splat *renderer*). esbuild inlines all of it —
  Spark's embedded WASM decoder + `blob:` worker included — into `out/webview.js`,
  so the bundle is several MB (≈4.6M). The workers are self-contained (no
  `import.meta`/`new URL`, no Node `require`), so the boundary guard stays green; they
  just need the CSP allowances above on the VS Code host.
- **Radix is vendored** as `core/vendor/sparkjsdev-radix-0.0.1.tgz`: the published
  0.0.1 lists its own dev tooling as runtime `dependencies`, including the macOS-only
  `fsevents`, so `npm install` fails on Linux (CI included). The tarball is that
  release repacked with `dependencies`/`devDependencies`/`scripts` and source maps
  removed — the code only imports `three`. Switch back to the registry once upstream
  publishes a clean package.
- **box3d-wasm is vendored** as `core/vendor/box3d-wasm-0.2.0-noeval.tgz` (physics, branch
  `exp/physics`): the published 0.2.0's embind bindings build their invokers with
  `new Function`, which the VS Code panel's CSP (no `'unsafe-eval'`) blocks. The tarball is
  its single-threaded `standard` flavour rebuilt with `-sDYNAMIC_EXECUTION=0` (no eval; same
  physics, checked against the published build), by `core/vendor/box3d-wasm-noeval.sh`
  (~2 min on a CPU). Its wasm is embedded in `webview.js` (esbuild's `box3d-wasm-binary`
  plugin, binary loader) and compiled only on the first `loadBox3d()`
  (`src/webview/physics/box3d.ts`): +0.74 MB of bundle, nothing at startup.
- **A worker's code** is a string in the bundle: `import code from "<name>-worker-source"` is `src/webview/<name>Worker.ts`,
  compiled by esbuild's `worker-source` plugin, to be started from a `blob:` URL (`inflate.ts`, `splats.ts`).
- **GNM's expression decoder is vendored** as `core/vendor/gnm/expression_decoder_model.npz` (1.5 MB,
  from google/GNM, Apache-2.0; its README gives the commit), embedded in `webview.js` by esbuild's
  `gnm-expression-decoder` plugin and read only when a head loads (`gnm/expressions.ts`).
- **`THIRD_PARTY_LICENSES.txt`** (root) holds the license texts of everything compiled into the bundles, and
  ships with each of them: the .vsix and the plugin's jar (copied beside our LICENSE by `vscode/esbuild.js` and
  Gradle's `copyWebview`), Pages (the deploy workflow); each bundle's banner links to it. Core's build fails when
  a bundled npm package is not in it at its version (`checkLicenses`). What the check cannot see is updated by
  hand: code inside a package (three's earcut / fflate / TinyEXR; the Rust crates in Spark's WASM: `cargo tree
  -p spark-rs --target wasm32-unknown-unknown -e normal,no-proc-macro` on its tag; Box3D's headers, Emscripten,
  musl), vendored data, the demo's own dependencies.
- `core/esbuild.js`: webview entry `src/webview/main.ts` → `out/webview.js`
  (browser/iife); `--test` bundles `test/*.test.ts` → `out/test/`. `vscode/esbuild.js`:
  extension entry `src/host/extension.ts` → `out/extension.js` (node/cjs, `vscode`
  external) **and copies** `../core/out/webview.js`. `demo/esbuild.js`: `src/main.ts`
  → `dist/demo.js` (browser/esm, `@3dview/core` external) and copies the bundle.
- tsconfig per package: `module ESNext`, `moduleResolution Bundler` (esbuild is the
  real bundler; needed for three's ESM example loaders). Hosts resolve
  `@3dview/core` via the workspace symlink (its `types: src/index.ts`).
- The marketplace icon `vscode/media/icon.png` is **generated** from `media/icon.svg`
  by `vscode/scripts/make-icon.mjs` (pure Node: scanline-fill the SVG's polygons at 4x,
  box-downsample, write the PNG with `node:zlib`). The SVG stays the source — it is the
  activity-bar icon, themed via `currentColor` — so re-run the script after editing it
  rather than touching the PNG.
- Packaging (`vsce`, run in `vscode/`): `.vscodeignore` excludes `src/`, `test/`,
  **`out/test/`** (the test bundle `npm test` leaves behind — `test/**` alone matches
  only the source dir, and the built tests shipped in the .vsix until it was added),
  `scripts/`,
  maps, `*.vsix`, `esbuild.js`, `tsconfig.json`. `out/` + `media/` +
  README ship. `@3dview/core` is a devDependency (esbuild bundles it in), so it is
  not packaged. `vscode_build.sh` passes `vsce --no-dependencies`: because this is a
  workspace, `@3dview/core` is hoisted to the **root** `node_modules` and symlinked
  to `../../core` (outside the package), so without the flag vsce follows that symlink
  out of `vscode/` and tries to package the whole repo root (failing with `invalid
  relative path: extension/../…`). The flag is safe — esbuild already inlines core, so
  there are no runtime deps to ship. Don't remove it.
- The demo is deployed to GitHub Pages via `.github/workflows/deploy-demo.yml` on
  pushes to the `main` branch.

## Git

- Remote `origin` = `git@github.com:s-esposito/3DView.git`, branch `main`.
- Commit/push only when asked. End commit messages with the Co-Authored-By
  trailer used on existing commits.
- **`CLAUDE.md` is dev-only** — it's removed on `main` (and listed in
  `.gitignore`). It's force-tracked on `dev` despite the ignore entry, so
  promoting `dev`→`main` reintroduces it: the promotion is a real merge, not a
  fast-forward, and you must `git rm CLAUDE.md` on `main` after merging (before
  pushing). The `.gitignore` entry only guards against untracked re-adds, not the
  merge.

## Release protocol

Step-by-step playbook for cutting a release `vX.Y.Z` from `dev` to `main`.

1. **Pre-flight on `dev`** — ensure working tree is clean and all checks pass:
   ```bash
   npm run lint && npm run check && npm run build && npm test && npm run test:render
   node scripts/capture-diff.mjs diff --only mesh,splats,colmap,material-splat,shadows,point-shadows,spot-shadows,room-shadows,light-string,texts,voxels,sections,data,breakable,see-through,pictures,environment,environment-hdr,split,primitives,shadow-catcher,materials,splat-materials,gnm-head,gnm-head-textured,gnm-body,gltf-anim --max-diff 1
   node scripts/capture-diff.mjs verify-embed
   node scripts/capture-diff.mjs verify-photography        # and with --gpu webgpu; GNM_HEAD and GNM_BODY as below
   node scripts/perf.mjs         # after the suites, alone: nothing worse than the last release, on a machine doing nothing else; then --record.
                                 # Fails where the GPU refuses anything in a gallery scene: run it before the merge, as the suites draw on WebGL2
   ```
   (`gnm-head` and `gnm-head-textured` need `GNM_HEAD=<path to GNM's gnm_head.npz>`, 53 MB, from huggingface.co/google/gnm-v3
   `v3_0/`; without it the scene says SKIP. `gnm-body` likewise needs `GNM_BODY`, gnm-v4's `v4_0/gnm_body.npz`, 79 MB.)
   (For a **major** bump, also freeze the outgoing major in `.github/workflows/deploy-demo.yml`'s `MAJORS` table and bump `API_VERSION` in `core/src/shared/messages.ts` if breaking.)

   **Gallery rule (owner, every release):** the release's new features show in the gallery (`demo/src/examples.ts`):
   update an existing example where they fit, else add one. No redundancy: each example shows something the others
   do not. Do it before the bump: scene in the bucket (`gs://3dview-examples-public/<id>/`, a new folder or file rather
   than overwriting what the live demo reads), its entry, its README teaser (`docs/teasers/`), a renamed or merged id in
   `MERGED_INTO`. Then check the example in the built demo, from the bucket.

2. **Bump version to `X.Y.Z`** across all 8 version files (watch out for Kotlin's `version "2.0.21"` in `jetbrains/build.gradle.kts` — only change top-level `version = "..."`):
   - `package.json`
   - `package-lock.json` (all 5 entries: root, `""`, `"core"`, `"demo"`, `"vscode"`)
   - `core/package.json`
   - `vscode/package.json`
   - `demo/package.json`
   - `jetbrains/build.gradle.kts`
   - `jetbrains/src/main/resources/META-INF/plugin.xml`
   - `README.md` (the 1-line `curl …/vX.Y.Z/3dview-X.Y.Z.vsix …` install command)
   Verify with `grep -rn "<old-version>" package*.json */package.json jetbrains/build.gradle.kts jetbrains/src/main/resources/META-INF/plugin.xml README.md`. Sync shortcut tables in `README.md` / `vscode/README.md` if shortcuts changed.

3. **Rebuild, test, and commit the bump on `dev`**:
   ```bash
   npm run lint && npm run check && npm run build && npm test
   git add -A && git commit -m "Bump version to X.Y.Z"
   ```

4. **Package IDE artifacts** (keep `*.vsix` untracked — ignored by `.gitignore`):
   - VS Code: `./vscode_build.sh` (or `cd vscode && npx --yes @vscode/vsce package --no-dependencies --out 3dview-X.Y.Z.vsix`; verify only 10 files ship, both license files among them — no `out/test/`).
   - JetBrains (where Gradle 8.10+ & JDK 21 are installed): `./jetbrains_build.sh` → `jetbrains/build/distributions/colmapview-pycharm-X.Y.Z.zip`.

5. **Merge `dev` → `main` and tag** (real merge, never fast-forward; drop dev-only `CLAUDE.md` on `main`):
   ```bash
   git checkout main
   git merge --ff-only origin/main        # make sure local main isn't stale
   git merge --no-ff --no-commit dev      # expect modify/delete conflict on CLAUDE.md
   git rm -f CLAUDE.md
   git commit -m "Merge dev into main: vX.Y.Z"
   git tag -a vX.Y.Z -m "vX.Y.Z: <one-line summary>"
   npm run lint && npm run check && npm run build && npm test
   git checkout dev
   ```

6. **Push `dev`, `main`, and the tag** (pushing `main` triggers `.github/workflows/deploy-demo.yml`):
   ```bash
   git push origin dev main vX.Y.Z
   ```
   If SSH prompts for a key passphrase in a non-interactive shell and `gh` is logged in (`gh auth status`), push over HTTPS without changing `.git/config`:
   ```bash
   git -c 'credential.helper=!gh auth git-credential' \
       -c 'url.https://github.com/.insteadOf=git@github.com:' \
       push origin dev main vX.Y.Z
   ```

7. **Publish the GitHub Release**:
   ```bash
   gh release create vX.Y.Z vscode/3dview-X.Y.Z.vsix \
     --title "3DView vX.Y.Z" \
     --notes-file <notes.md> \
     --latest
   ```
   (Attach `jetbrains/build/distributions/*.zip` too if built, or upload later via `gh release upload vX.Y.Z <zip>`.)

8. **Verify live deployment**:
   ```bash
   gh run list --workflow deploy-demo.yml --limit 3
   curl -fsSI https://s-esposito.github.io/3DView/v2/embed.html
   ```
   Smoke-test the packaged `.vsix` locally: `code --install-extension vscode/3dview-X.Y.Z.vsix --force`.
