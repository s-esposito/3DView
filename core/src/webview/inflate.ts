// Files of a .zip unpacked in workers, several at once: a GNM Body is 79 MB packed, seconds on the main thread.
import inflateWorkerCode from "inflate-worker-source";
import { inflate, type ZipEntry } from "../shared/zip";

export interface PackedFile {
  entry: ZipEntry;
  packed: Blob;
}

/** Less than this in all is unpacked faster than a worker starts. */
const WORTH_IT = 2e6;
const MOST_WORKERS = 4;

/** The files as they were, in their order. Without workers (Node, a page that forbids them), here. */
export async function inflateAll(files: readonly PackedFile[]): Promise<Uint8Array<ArrayBuffer>[]> {
  const out: Uint8Array<ArrayBuffer>[] = [];
  // The largest first, so that no worker is left with it at the end.
  const queue = files.map((file, i) => ({ ...file, i })).sort((a, b) => b.entry.size - a.entry.size);
  const lane = async (worker: Worker | null) => {
    try {
      for (let next; (next = queue.shift()); ) out[next.i] = await (worker ? inflateIn(worker, next) : inflate(next.packed, next.entry));
    } finally {
      worker?.terminate();
    }
  };
  const worth = files.reduce((sum, { entry }) => sum + entry.size, 0) > WORTH_IT;
  const count = worth ? Math.min(MOST_WORKERS, files.length, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)) : 0;
  const workers = Array.from({ length: count }, startWorker).filter((worker) => worker !== null);
  await Promise.all((workers.length > 0 ? workers : [null]).map(lane));
  return out;
}

function startWorker(): Worker | null {
  if (typeof Worker === "undefined") return null;
  const url = URL.createObjectURL(new Blob([inflateWorkerCode], { type: "text/javascript" }));
  try {
    return new Worker(url);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function inflateIn(worker: Worker, { packed, entry }: PackedFile): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<{ bytes?: Uint8Array<ArrayBuffer>; error?: string }>) =>
      data.bytes ? resolve(data.bytes) : reject(new Error(data.error));
    // It did not start (a page's policy says so only now), so not this file's fault.
    worker.onerror = () => void inflate(packed, entry).then(resolve, reject);
    worker.postMessage({ packed, entry });
  });
}
