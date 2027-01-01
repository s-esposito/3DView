// Files that the system hands to the installed web app: opened with it ("Open with 3DView", `file_handlers` in
// manifest.webmanifest), or shared to it on a phone (`share_target`, which sw.js receives and keeps for this page).
import type { HandedFile } from "./host";

/** What Chromium has beyond TypeScript's own types. */
interface LaunchQueue {
  setConsumer(consumer: (launch: { files?: readonly FileSystemFileHandle[] }) => void): void;
}

/** Call `open` with the files that this page was started with, and with those that come later. */
export function takeHanded(open: (files: Promise<HandedFile[]>, handle?: FileSystemFileHandle) => void): void {
  (window as { launchQueue?: LaunchQueue }).launchQueue?.setConsumer(({ files = [] }) => {
    if (files.length === 0) return; // started by its icon
    const read = Promise.all(files.map(async (handle) => ({ path: handle.name, file: await handle.getFile() })));
    open(read, files.length === 1 ? files[0] : undefined);
  });

  const url = new URL(location.href);
  if (!url.searchParams.has("shared")) return;
  url.searchParams.delete("shared"); // or a reload would ask for them again
  history.replaceState(null, "", url.href);
  open(shared());
}

/** What sw.js kept, which is then only here. */
async function shared(): Promise<HandedFile[]> {
  const cache = await caches.open("3dview-shared");
  const files = await Promise.all((await cache.keys()).map(async (key) => ({
    path: decodeURIComponent(new URL(key.url).pathname.split("/").pop()!),
    file: await (await cache.match(key))!.blob(),
  })));
  await caches.delete("3dview-shared");
  return files;
}
