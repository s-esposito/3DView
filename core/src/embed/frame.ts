// embed.html's host: the viewer in an iframe, set up from the page's URL parameters (items.ts
// parseEmbedParams) and talking to the page that embeds it. Loaded before webview.js, it installs
// the host bridge: everything the viewer says goes to the parent window, and the parent's messages
// reach the viewer directly (it listens on its window). Not a module: a plain script, run first.
import type { HostBridge } from "../shared/hostBridge";
import type { HostToWebview, WebviewToHost } from "../shared/messages";
import { parseEmbedParams, parseManifest, type EmbedSetup } from "./items";

let setup: EmbedSetup;
try {
  setup = parseEmbedParams(location.search, location.href);
} catch (err) {
  setup = { messages: [{ type: "error", message: `embed.html: ${(err as Error).message}` }] };
}

async function fetchManifest(url: string): Promise<HostToWebview[]> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`manifest fetch responded with ${res.status} (${url})`);
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new Error(`manifest is not valid JSON (${url})`);
  }
  return parseManifest(json, res.url || url);
}

// Start fetching the manifest immediately in parallel with webview.js loading.
// A .zip is for the viewer to read, whose later messages wait for it.
const manifestPromise: Promise<HostToWebview[]> | null = !setup.manifest ? null
  : /\.zip$/i.test(new URL(setup.manifest).pathname) ? Promise.resolve([{ type: "openScene", url: setup.manifest }]) : fetchManifest(setup.manifest);

const send = (msg: HostToWebview) => window.postMessage(msg, "*");
const bridge: HostBridge = {
  config: setup.config,
  postMessage(msg: WebviewToHost) {
    if (window.parent !== window) {
      window.parent.postMessage(msg, "*"); // the embedding page; nothing when opened on its own
    }
    if (msg.type === "ready") {
      if (!manifestPromise) {
        setup.messages.forEach(send); // the URL's items, now that the viewer listens
        return;
      }
      send({ type: "loading", message: "Loading scene" });
      manifestPromise.then(
        (manifestMsgs) => {
          manifestMsgs.forEach(send);
          // Re-apply explicit URL config overrides on top of the manifest's own configure, if any.
          if (setup.config) send({ type: "configure", ...setup.config });
          setup.messages.forEach(send);
        },
        (err: unknown) => {
          send({ type: "error", message: `embed.html: ${err instanceof Error ? err.message : String(err)}` });
        }
      );
    }
  },
};
(globalThis as { __viewerHost?: HostBridge }).__viewerHost = bridge;
