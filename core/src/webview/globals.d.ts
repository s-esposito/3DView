// Build-time constants injected by esbuild's `define` (see core/esbuild.js).
// `__APP_VERSION__` is the package version, shown in the viewer UI.
declare const __APP_VERSION__: string;

// The code of src/webview/<name>Worker.ts as a string, for a `blob:` Worker (core/esbuild.js).
declare module "*-worker-source" {
  const source: string;
  export default source;
}

// GNM's expression decoder (core/vendor/gnm), embedded as bytes (core/esbuild.js).
declare module "gnm-expression-decoder" {
  const bytes: Uint8Array;
  export default bytes;
}
