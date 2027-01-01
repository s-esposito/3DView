// Built-in showcase examples for the standalone GitHub Pages demo ONLY (never loaded in
// VS Code, PyCharm, or embed.html iframes). Renders a top-left frosted-glass pill + dropdown
// matching the viewer's own theme tokens, and wires `?example=<id>` shareable links.
import type { HostToWebview, OpenSceneMsg, SceneManifest, WebviewToHost } from "@3dview/core";
import type { LastScene } from "./lastScene";

export interface DemoExample {
  readonly id: string;
  readonly title: string;
  readonly tag: string;
  /** What opening it downloads. */
  readonly size: string;
  readonly manifest: string;
}

const BUCKET = "https://storage.googleapis.com/3dview-examples-public";

export const DEMO_EXAMPLES: readonly DemoExample[] = [
  {
    id: "christmas",
    title: "Christmas Tree",
    tag: "Timeline · 700 lights · Northern lights",
    size: "16 MB",
    manifest: `${BUCKET}/christmas/scene-2.21.json`,
  },
  {
    id: "bust",
    title: "Marble Bust",
    tag: "Material 3DGS · Portrait camera, lens blur · Slices",
    size: "20 MB",
    manifest: `${BUCKET}/bust/scene-2.21.1.json`,
  },
  {
    id: "street",
    title: "Voxel Street",
    tag: "Film of 3 shots · Physics on the timeline · Voxel grids · Colors | classes",
    size: "1 MB",
    manifest: `${BUCKET}/street/scene-crash.json`,
  },
  {
    id: "garden",
    title: "Garden (COLMAP)",
    tag: "185 photos | colors by height · Moving section",
    size: "14 MB",
    manifest: `${BUCKET}/garden/scene-heights.json`,
  },
  {
    id: "sloth",
    title: "Breakable Sloth",
    tag: "3DGS Physics",
    size: "17 MB",
    manifest: `${BUCKET}/sloth/scene.json`,
  },
  {
    id: "camel",
    title: "Walking Camel",
    tag: "4DGS on a timeline · Moving lights",
    size: "24 MB",
    manifest: `${BUCKET}/camel/scene.json`,
  },
  {
    id: "helmet",
    title: "Damaged Helmet, Four Skies",
    tag: "PBR mesh · 4 environments · Text labels",
    size: "5 MB",
    manifest: `${BUCKET}/helmet/scene-2.17.json`,
  },
  {
    id: "body",
    title: "Living Bronze (GNM Body)",
    tag: "Parametric body · Timeline · Metal",
    size: "79 MB",
    manifest: `${BUCKET}/body/scene-timeline.json`,
  },
  {
    id: "face",
    title: "Face Tracking (GNM Head)",
    tag: "Video in 3D · Slices · Timeline",
    size: "58 MB",
    manifest: `${BUCKET}/face/scene.json`,
  },
];

/** Examples since merged into another or replaced, by their old id: shared links to them keep working. */
const MERGED_INTO: Readonly<Record<string, string>> = { relight: "bust", lamps: "camel", basketball: "camel", skies: "helmet", head: "body" };

const ICON_SPARK = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
const ICON_CHEVRON = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;
const ICON_LINK = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`;

const CSS = `
#demo-examples{--demo-ex-bg:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 80%,transparent);position:fixed;top:calc(12px + env(safe-area-inset-top,0px));left:calc(12px + env(safe-area-inset-left,0px));z-index:40;font:12px/1.4 var(--vscode-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif);color:var(--vscode-foreground,#e0e0e0);user-select:none}
/* No room beside the viewer's panels: they go below the button. */
@media (max-width:720px){body:has(#demo-examples) .viewer-ui{top:calc(52px + env(safe-area-inset-top,0px))}}
.demo-ex-bar{display:flex;align-items:center;gap:6px}
.demo-ex-pill,.demo-ex-share{display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 12px;border:none;border-radius:99em;cursor:pointer;color:inherit;font:inherit;font-weight:500;background:var(--demo-ex-bg);backdrop-filter:var(--glass-blur,blur(14px) saturate(1.4));-webkit-backdrop-filter:var(--glass-blur,blur(14px) saturate(1.4));box-shadow:var(--glass-shadow,0 8px 28px rgba(0,0,0,.45),inset 0 0 0 1px rgba(255,255,255,.12));transition:background .15s ease,transform .1s ease}
.demo-ex-share{padding:0 10px;font-weight:400;font-size:11px;color:var(--vscode-descriptionForeground,#aaa)}
.demo-ex-pill:hover,.demo-ex-share:hover{background:color-mix(in srgb,var(--demo-ex-bg) 78%,var(--vscode-foreground,#fff) 10%);color:var(--vscode-foreground,#fff)}
.demo-ex-chev{display:inline-flex;opacity:.7;transition:transform .18s ease}
#demo-examples.open .demo-ex-chev{transform:rotate(180deg)}
.demo-ex-menu{margin-top:8px;width:290px;box-sizing:border-box;max-width:calc(100vw - 24px);max-height:calc(100vh - 64px);overflow-y:auto;overscroll-behavior:contain;padding:6px;border-radius:12px;background:var(--demo-ex-bg);backdrop-filter:var(--glass-blur,blur(14px) saturate(1.4));-webkit-backdrop-filter:var(--glass-blur,blur(14px) saturate(1.4));box-shadow:var(--glass-shadow,0 12px 32px rgba(0,0,0,.48),inset 0 0 0 1px rgba(255,255,255,.12));display:none;flex-direction:column;gap:2px}
#demo-examples.open .demo-ex-menu{display:flex}
.demo-ex-head{padding:4px 8px 5px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--vscode-descriptionForeground,#999)}
.demo-ex-item{display:flex;align-items:center;gap:8px;width:100%;padding:7px 9px;border:none;border-radius:8px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background .12s ease}
.demo-ex-item:hover{background:color-mix(in srgb,var(--vscode-foreground,#fff) 10%,transparent)}
.demo-ex-item.active{background:color-mix(in srgb,var(--vscode-focusBorder,#0e639c) 24%,transparent)}
.demo-ex-dot{width:6px;height:6px;border-radius:50%;flex:none;background:transparent}
.demo-ex-item.active .demo-ex-dot{background:var(--vscode-focusBorder,#03d5ff)}
.demo-ex-mine{display:flex;margin-bottom:6px}
.demo-ex-forget{width:auto;flex:none;opacity:.7}
.demo-ex-meta{display:flex;flex-direction:column;min-width:0;flex:1}
.demo-ex-title{font-weight:500}
.demo-ex-size{flex:none;font-size:10.5px;color:var(--vscode-descriptionForeground,#999);font-variant-numeric:tabular-nums}
.demo-ex-tag{font-size:10.5px;color:var(--vscode-descriptionForeground,#999)}
`;

export interface ExamplesController {
  /** Called once the webview signals `ready`. */
  onReady(): void;
  onItemAdded(): void;
  /** What the scene is called now, and whether the visitor changed it. */
  onScene(name: string, unsaved: boolean): void;
  /** The scene kept from before is another one, or there is none. */
  showLast(): void;
  /** Collapse the menu when the user opens a local file via `+` or drag-and-drop. */
  collapse(): void;
  /** Files were handed to the page: it starts with those, not with an example or the menu. */
  leave(): void;
}

export function createExamplesController(
  send: (msg: HostToWebview) => void,
  openScene: (msg: Pick<OpenSceneMsg, "url" | "manifest" | "name">) => Promise<WebviewToHost>,
  last: LastScene
): ExamplesController {
  /** The example is there, and the scene its own until another is opened or it is called something else. */
  let opened = false;
  /** The scene there is the one being kept. */
  let current = false;
  let activeExample: DemoExample | null = null;
  let loadSeq = 0;
  let handed = false;

  // Inject styles once.
  if (!document.getElementById("demo-examples-style")) {
    const style = document.createElement("style");
    style.id = "demo-examples-style";
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  const root = document.createElement("div");
  root.id = "demo-examples";

  const bar = document.createElement("div");
  bar.className = "demo-ex-bar";

  const pill = document.createElement("button");
  pill.type = "button";
  pill.className = "demo-ex-pill";
  pill.title = "Open a built-in example scene";
  const pillText = document.createElement("span");
  pillText.textContent = "Examples";
  const chev = document.createElement("span");
  chev.className = "demo-ex-chev";
  chev.innerHTML = ICON_CHEVRON;
  pill.innerHTML = ICON_SPARK;
  pill.append(pillText, chev);

  const share = document.createElement("button");
  share.type = "button";
  share.className = "demo-ex-share";
  share.style.display = "none";
  share.title = "Copy direct link to this example";
  const shareLabel = document.createElement("span");
  shareLabel.textContent = "Share";
  share.innerHTML = ICON_LINK;
  share.append(shareLabel);

  bar.append(pill, share);

  const menu = document.createElement("div");
  menu.className = "demo-ex-menu";
  const head = document.createElement("div");
  head.className = "demo-ex-head";
  head.textContent = "Examples";
  const mine = document.createElement("div"); // the visitor's own last scene
  menu.append(mine, head);

  const buttons = new Map<string, HTMLButtonElement>();
  for (const ex of DEMO_EXAMPLES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "demo-ex-item";
    btn.dataset.example = ex.id;
    const dot = document.createElement("span");
    dot.className = "demo-ex-dot";
    const meta = document.createElement("span");
    meta.className = "demo-ex-meta";
    const title = document.createElement("span");
    title.className = "demo-ex-title";
    title.textContent = ex.title;
    const tag = document.createElement("span");
    tag.className = "demo-ex-tag";
    tag.textContent = ex.tag;
    meta.append(title, tag);
    const size = document.createElement("span");
    size.className = "demo-ex-size";
    size.textContent = ex.size;
    btn.append(dot, meta, size);
    btn.addEventListener("click", () => {
      void loadExample(ex);
    });
    buttons.set(ex.id, btn);
    menu.append(btn);
  }

  root.append(bar, menu);
  document.body.appendChild(root);

  const setOpen = (open: boolean) => {
    root.classList.toggle("open", open);
    pill.setAttribute("aria-expanded", String(open));
  };

  pill.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(!root.classList.contains("open"));
  });

  share.addEventListener("click", async () => {
    if (!activeExample) return;
    const url = new URL(location.href);
    url.searchParams.set("example", activeExample.id);
    try {
      await navigator.clipboard.writeText(url.href);
      shareLabel.textContent = "Copied!";
      setTimeout(() => {
        shareLabel.textContent = "Share";
      }, 1500);
    } catch {
      // Clipboard may be unavailable on non-HTTPS origins; URL bar already holds ?example=...
      shareLabel.textContent = "Link in URL";
      setTimeout(() => {
        shareLabel.textContent = "Share";
      }, 1500);
    }
  });

  document.addEventListener("pointerdown", (e) => {
    if (root.classList.contains("open") && !root.contains(e.target as Node)) {
      setOpen(false);
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && root.classList.contains("open")) {
      setOpen(false);
    }
  });

  function syncHeader(): void {
    pillText.textContent = activeExample ? activeExample.title : "Examples";
    share.style.display = activeExample ? "inline-flex" : "none";
    for (const [id, btn] of buttons) {
      btn.classList.toggle("active", activeExample?.id === id);
    }
  }

  /** Open the scene at `url`, in place of the one there. */
  async function loadManifestUrl(url: string, name: string): Promise<void> {
    const seq = ++loadSeq;
    setOpen(false);
    opened = false;
    send({ type: "loading", message: `Loading ${name || "the scene"}` });
    try {
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`Failed to fetch ${name || url} (${res.status})`);
      }
      const manifest = (await res.json()) as SceneManifest;
      if (seq !== loadSeq) return; // superseded by another click
      for (const m of manifest.sources ?? []) if (m.type === "configure") delete m.theme; // the visitor's choice stays
      await last.settle();
      await openScene({ manifest, url: res.url || url, name });
      opened = seq === loadSeq;
      current = false;
      showLast();
    } catch (err) {
      if (seq === loadSeq) send({ type: "error", message: err instanceof Error ? err.message : String(err) });
    }
  }

  /** Go on with the scene kept from before: it still has changes that are in no file. */
  async function openLast(): Promise<void> {
    const { name } = last.about!, seq = ++loadSeq;
    setOpen(false);
    leaveExample();
    try {
      await last.settle();
      const url = URL.createObjectURL(await last.open());
      await openScene({ url, name });
      URL.revokeObjectURL(url);
      if (seq === loadSeq) send({ type: "sceneFile", path: name, state: "changed" });
    } catch (err) {
      send({ type: "error", message: `your last scene could not be opened: ${(err as Error).message}` });
    }
  }

  /** The scene is no longer the example it was. */
  function leaveExample(): void {
    if (!activeExample) return;
    activeExample = null;
    syncHeader();
    showInUrl(null);
  }

  function showInUrl(example: string | null): void {
    try {
      const url = new URL(location.href);
      if (example) url.searchParams.set("example", example);
      else url.searchParams.delete("example");
      history.replaceState(null, "", url.href);
    } catch {
      // Ignore history errors on file:// or sandboxed origins.
    }
  }

  async function loadExample(ex: DemoExample): Promise<void> {
    activeExample = ex;
    syncHeader();
    showInUrl(ex.id);
    await loadManifestUrl(ex.manifest, ex.title);
  }

  function showLast(): void {
    mine.replaceChildren();
    if (!last.about || current) return;
    const { name, at, items } = last.about;
    const title = head.cloneNode() as HTMLElement;
    title.textContent = "Continue with";
    const row = document.createElement("div");
    row.className = "demo-ex-mine";
    const open = document.createElement("button"), forget = document.createElement("button");
    open.type = forget.type = "button";
    open.className = "demo-ex-item";
    open.title = "Your last scene, as you left it. It is kept in this browser only: nothing is uploaded";
    const meta = document.createElement("span");
    meta.className = "demo-ex-meta";
    for (const [cls, text] of [["demo-ex-title", name || "Your last scene"], ["demo-ex-tag", `${items} item${items === 1 ? "" : "s"} · ${ago(at)}`]]) {
      const line = document.createElement("span");
      line.className = cls;
      line.textContent = text;
      meta.append(line);
    }
    open.append(meta);
    open.addEventListener("click", () => void openLast());
    forget.className = "demo-ex-item demo-ex-forget";
    forget.textContent = "✕";
    forget.title = "Forget it: it is deleted from this browser";
    forget.addEventListener("click", () => void last.forget());
    row.append(open, forget);
    mine.append(title, row);
  }

  return {
    showLast,
    onScene(name, unsaved) {
      if (current !== unsaved) {
        current = unsaved;
        showLast();
      }
      if (activeExample && opened && name !== activeExample.title) leaveExample();
    },
    onReady() {
      void last.find().then(() => last.about && !activeExample && !loadSeq && !handed && setOpen(true));
      if (handed) return;
      const params = new URLSearchParams(location.search);
      const exId = params.get("example");
      const manifestParam = params.get("manifest");
      if (exId) {
        const match = DEMO_EXAMPLES.find((e) => e.id === (MERGED_INTO[exId] ?? exId));
        if (match) {
          void loadExample(match);
          return;
        }
        send({ type: "error", message: `Unknown example "${exId}".` });
      } else if (manifestParam) {
        void loadManifestUrl(new URL(manifestParam, location.href).href, "");
        return;
      }
      // Empty landing on desktop web: open the Examples card so visitors see the demos in 1 click.
      // On narrow mobile screens (< 640px), keep it collapsed to the pill so it never overlaps Scene.
      if (window.innerWidth >= 640) {
        setOpen(true);
      }
    },
    onItemAdded() {
      if (!activeExample) {
        // User dropped or added a local file — get the Examples dropdown out of the way.
        setOpen(false);
      }
    },
    collapse() {
      setOpen(false);
    },
    leave() {
      handed = true;
      setOpen(false);
    },
  };
}

/** How long ago `at` was, in words. */
function ago(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return "just now";
  const [n, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 1440 ? [Math.round(minutes / 60), "hour"] : [Math.round(minutes / 1440), "day"];
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}
