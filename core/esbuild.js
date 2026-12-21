// Build script for @3dview/core. Produces the host-agnostic webview bundle:
//   out/webview.js   – the Three.js viewer UI (browser, IIFE), shipped as-is by
//                      every host (VS Code copies it; the PyCharm plugin copies it).
// Test mode (--test) bundles the pure COLMAP unit tests to out/test/.
const esbuild = require("esbuild");
const fs = require("node:fs");
const path = require("node:path");

const watch = process.argv.includes("--watch");
const buildTests = process.argv.includes("--test");

// Inject the package version so the webview can show which build is running. Read
// from package.json here so there's one source of truth (no hand-kept constant).
const version = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")).version;
const define = { __APP_VERSION__: JSON.stringify(version) };

// The bundles are also served and copied on their own, away from the license files beside them.
const banner = {
  js: `/*! 3DView ${version} | MIT License, Copyright (c) 2026 Stefano Esposito | Contains third-party software: https://github.com/s-esposito/3DView/blob/main/THIRD_PARTY_LICENSES.txt */`,
};

// Every npm package in the bundle must be in THIRD_PARTY_LICENSES.txt, which every host ships.
function checkLicenses(metafile) {
  const listed = fs.readFileSync(path.join(__dirname, "..", "THIRD_PARTY_LICENSES.txt"), "utf8");
  for (const input of Object.keys(metafile.inputs)) {
    // A plugin's input has its namespace in front, a stubbed-out one "(disabled)".
    const dir = input.replace(/^[\w()-]+:/, "").match(/^.*node_modules\/(@[^/]+\/)?[^/]+/)?.[0];
    if (!dir) continue;
    const { name, version } = JSON.parse(fs.readFileSync(path.resolve(__dirname, dir, "package.json"), "utf8"));
    if (!listed.includes(`npm: ${name}@${version}\n`)) {
      throw new Error(`${name}@${version} is bundled but not in THIRD_PARTY_LICENSES.txt: update it there`);
    }
  }
}

// Every webview build is minified to keep the shipped bundle lean. Watch builds
// (`npm run watch`) still emit a sourcemap so the minified output is debuggable;
// production builds (`npm run build`, used for the VSIX + Pages demo) drop it.
const prod = !watch;

// box3d-wasm exports its JS entry points but not its .wasm: physics/box3d.ts imports the
// bytes as "box3d-wasm-binary", read here from the package's own folder and embedded.
const box3dWasm = {
  name: "box3d-wasm-binary",
  setup(build) {
    build.onResolve({ filter: /^box3d-wasm-binary$/ }, () => ({
      path: path.join(path.dirname(require.resolve("box3d-wasm/package.json")), "dist", "box3d.wasm"),
      namespace: "box3d-wasm-binary",
    }));
    build.onLoad({ filter: /.*/, namespace: "box3d-wasm-binary" }, (args) => ({
      contents: fs.readFileSync(args.path),
      loader: "binary",
    }));
  },
};

// GNM's expression decoder (vendor/gnm, Apache-2.0), embedded as bytes: "gnm-expression-decoder".
const gnmExpressionDecoder = {
  name: "gnm-expression-decoder",
  setup(build) {
    build.onResolve({ filter: /^gnm-expression-decoder$/ }, () => ({
      path: path.join(__dirname, "vendor/gnm/expression_decoder_model.npz"),
      namespace: "gnm-expression-decoder",
    }));
    build.onLoad({ filter: /.*/, namespace: "gnm-expression-decoder" }, (args) => ({
      contents: fs.readFileSync(args.path),
      loader: "binary",
    }));
  },
};

// Off-main-thread material PLY decoder worker, compiled into a self-contained IIFE string
// and imported as "material-worker-source" (launched via a `blob:` Worker URL so VS Code
// CSP `worker-src blob:` allows it and the single-file bundle stays host-agnostic).
const materialWorkerSource = {
  name: "material-worker-source",
  setup(build) {
    const entry = path.join(__dirname, "src/webview/materialWorker.ts");
    build.onResolve({ filter: /^material-worker-source$/ }, () => ({
      path: entry,
      namespace: "material-worker-source",
    }));
    build.onLoad({ filter: /.*/, namespace: "material-worker-source" }, async () => {
      const result = await esbuild.build({
        entryPoints: [entry],
        bundle: true,
        write: false,
        platform: "browser",
        format: "iife",
        target: "es2020",
        minify: prod,
      });
      return {
        contents: result.outputFiles[0].text,
        loader: "text",
        watchFiles: [entry, path.join(__dirname, "src/webview/materialDecode.ts")],
      };
    });
  },
};

/** @type {import('esbuild').BuildOptions} */
const webviewConfig = {
  entryPoints: ["src/webview/main.ts"],
  bundle: true,
  outfile: "out/webview.js",
  platform: "browser",
  format: "iife",
  target: "es2020",
  minify: true,
  sourcemap: !prod,
  metafile: true,
  banner,
  define,
  plugins: [box3dWasm, gnmExpressionDecoder, materialWorkerSource],
  // box3d's loader imports node's "module" only when it runs under Node, never here.
  external: ["node:module"],
};

// The embedding kit (src/embed): embed.js, the SDK a web page loads, and embed-frame.js, the
// host bridge embed.html installs before webview.js. Both plain scripts, like the viewer.
const embedConfig = {
  entryPoints: { embed: "src/embed/sdk.ts", "embed-frame": "src/embed/frame.ts" },
  bundle: true,
  outdir: "out",
  platform: "browser",
  format: "iife",
  target: "es2020",
  minify: true,
  sourcemap: !prod,
  banner,
  define,
};

// Bundle each test/*.test.ts into out/test/ as a Node CJS module (node builtins
// are auto-externalized for platform "node"), so `node --test` runs them directly.
function testConfig() {
  const dir = "test";
  const entryPoints = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".test.ts"))
    .map((f) => path.join(dir, f));
  return {
    entryPoints,
    bundle: true,
    outdir: "out/test",
    platform: "node",
    format: "cjs",
    target: "node18",
    sourcemap: true,
    // __APP_VERSION__ in case a test bundles a module referencing it; import.meta.url for
    // box3d's loader, which a CJS bundle does not have, from the banner below.
    define: { ...define, "import.meta.url": "__importMetaUrl" },
    banner: { js: 'const __importMetaUrl = require("url").pathToFileURL(__filename).href;' },
    plugins: [box3dWasm, gnmExpressionDecoder, materialWorkerSource],
  };
}

async function run() {
  if (buildTests) {
    await esbuild.build(testConfig());
    console.log("[core] tests built");
    return;
  }
  if (watch) {
    const ctx = await esbuild.context(webviewConfig);
    await ctx.watch();
    console.log("[core] watching webview for changes...");
  } else {
    const [webview] = await Promise.all([esbuild.build(webviewConfig), esbuild.build(embedConfig)]);
    checkLicenses(webview.metafile);
    console.log("[core] webview + embed built");
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
