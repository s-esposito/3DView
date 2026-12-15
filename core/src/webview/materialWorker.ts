// Self-contained Web Worker entry for off-main-thread material PLY decoding.
// Bundled as an inline IIFE string by core/esbuild.js (`material-worker-source`) and spawned
// via a `blob:` URL (covered by VS Code CSP `worker-src blob:`). Transfers raw PLY bytes in
// and Radix `ArrayData` buffers out with zero copy.
import { ArrayData } from "@sparkjsdev/radix/core";
import { decodeMaterialSync } from "./materialDecode";

interface WorkerScope {
  onmessage: ((e: MessageEvent<{ id: number; buffer: ArrayBuffer }>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = async (e) => {
  const { id, buffer } = e.data;
  try {
    const { material, count, bounds } = await decodeMaterialSync(new Uint8Array(buffer));
    const transferable = material.toTransferable();
    const xfers = ArrayData.transferables(transferable);
    scope.postMessage({ id, transferable, count, bounds }, xfers);
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
