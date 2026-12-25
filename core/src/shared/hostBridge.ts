// The host bridge: the single, host-agnostic seam the webview uses to talk back
// to whatever host embeds it. Each host (VS Code, PyCharm/JCEF) installs a
// `window.__viewerHost` adapter BEFORE the webview bundle runs; the webview never
// references a host-specific API directly. Keep this free of `vscode`, Node,
// DOM-beyond-globalThis, and three.
import type { ViewerConfig, WebviewToHost } from "./messages";

/** Minimal channel the webview needs: post a message to the embedding host. */
export interface HostBridge {
  postMessage(msg: WebviewToHost): void;
  /** Whether this host owns a filesystem and will act on an `openUris` message —
   *  i.e. whether a drag that names files instead of handing over their bytes can
   *  be opened at all. Absent means no, and the drop zone then declines such a
   *  drag rather than accepting one it can't complete. */
  readonly opensUris?: boolean;
  /** Whether this host writes captures itself on a `saveFile` message (a native
   *  save dialog). Absent means no, and the webview downloads them in-page — so a
   *  page embedding the bundle gets working captures without handling anything. */
  readonly savesFiles?: boolean;
  /** Whether this host can open a zipped COLMAP project (the `"archive"` add kind) —
   *  the way to bring a model and its images in where the browser's picker can't
   *  select a folder (phones). Absent means no, and the "+" menu doesn't offer it. */
  readonly opensArchives?: boolean;
  /** Whether this host persists lights across panel recreates via `syncLights` messages.
   *  `syncsScene` gives the whole scene. Absent means no. */
  readonly syncsLights?: boolean;
  /** Whether this host keeps the scene, to bring it back after a reload (VS Code): it is sent
   *  `syncScene` messages. Absent means no. */
  readonly syncsScene?: boolean;
  /** Whether this host opens and saves scenes itself (VS Code, whose files they are): New, Open and Save in the Scene
   *  panel are sent to it as `sceneAction`, and it says which file the scene is in (`sceneFile`). Absent means no, and
   *  the webview does it. */
  readonly savesScenes?: boolean;
  /** The viewer's configuration at startup (messages.ts ViewerConfig), applied before anything
   *  is drawn; a `configure` message changes it later. */
  readonly config?: ViewerConfig;
}

/**
 * Return the host-installed bridge. The host must set `window.__viewerHost` to a
 * `HostBridge` before loading the bundle (the VS Code host wraps its native
 * webview API; PyCharm wires a `JBCefJSQuery`). Throws if missing so
 * misconfiguration is loud.
 */
export function getHostBridge(): HostBridge {
  const bridge = (globalThis as { __viewerHost?: HostBridge }).__viewerHost;
  if (!bridge || typeof bridge.postMessage !== "function") {
    throw new Error(
      "No host bridge: window.__viewerHost must be set before the viewer bundle loads."
    );
  }
  return bridge;
}
