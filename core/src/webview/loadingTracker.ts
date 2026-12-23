// Unified loading-progress state machine and streaming fetch helper for all asset types
// (meshes, point clouds, 3DGS splats, material PLYs, point tracks, physics objects, COLMAP
// models, temporal sequences, and video renders). Pure (no DOM/Three), so node tests run it.

/** A single progress update reported by a loader. */
export interface ProgressUpdate {
  /** Short human-readable phase ("Downloading", "Decoding", "Parsing", "Reading material"). */
  phase: string;
  /** 0..1 when determinate (download bytes, frame k/N); null when indeterminate (decoding). */
  fraction: number | null;
  /** Optional detail shown beside the phase (e.g. "24.3 / 78.0 MB" or "12.4 MB"). */
  detail?: string;
}

export type ProgressCallback = (update: ProgressUpdate) => void;

export interface LoadTask extends ProgressUpdate {
  id: string;
  label: string;
}

export interface LoadSummary {
  /** Primary display text, e.g. "marble.ply — Downloading 45% (35.1 / 78.0 MB)". */
  text: string;
  /** 0..1 for a determinate progress bar, or null for an indeterminate animated bar. */
  fraction: number | null;
  /** Number of concurrent active load tasks. */
  count: number;
}

/** Format byte counts cleanly ("12.4 / 78.0 MB", "512 KB", "12.4 MB"). */
export function formatBytes(loaded: number, total = 0): string {
  const fmt = (b: number) =>
    b >= 1_000_000 ? `${(b / 1_000_000).toFixed(1)} MB` : b >= 1_000 ? `${Math.round(b / 1_000)} KB` : `${b} B`;
  if (total > 0) {
    if (total >= 1_000_000) {
      return `${(loaded / 1_000_000).toFixed(1)} / ${(total / 1_000_000).toFixed(1)} MB`;
    }
    if (total >= 1_000) {
      return `${Math.round(loaded / 1_000)} / ${Math.round(total / 1_000)} KB`;
    }
    return `${loaded} / ${total} B`;
  }
  return loaded > 0 ? fmt(loaded) : "";
}

/** Build a download ProgressUpdate from byte counts (determinate when total > 0). */
export function downloadProgress(loaded: number, total: number): ProgressUpdate {
  const fraction = total > 0 ? Math.max(0, Math.min(1, loaded / total)) : null;
  const detail = formatBytes(loaded, total);
  return { phase: "Downloading", fraction, detail: detail || undefined };
}

/** Clamp a numeric fraction into [0, 1], preserving null. */
function clampFraction(f: number | null): number | null {
  return f === null || !Number.isFinite(f) ? null : Math.max(0, Math.min(1, f));
}

/** Format a single task's status line. */
function formatTask(t: LoadTask): string {
  const pct = t.fraction !== null ? ` ${Math.round(t.fraction * 100)}%` : "";
  const detail = t.detail ? ` (${t.detail})` : "";
  const body = `${t.phase}${pct}${detail}`;
  return t.label ? `${t.label} — ${body}` : body;
}

/**
 * Tracks all in-flight loading tasks concurrently so the UI never hides the progress bar
 * while another item finishes or an unrelated `onChange` fires (e.g. a light added or the
 * renderer coming up while a large asset is still downloading).
 */
export class LoadingTracker {
  private readonly tasks = new Map<string, LoadTask>();

  get active(): boolean {
    return this.tasks.size > 0;
  }

  get count(): number {
    return this.tasks.size;
  }

  start(id: string, label: string, phase = "Loading", fraction: number | null = null, detail?: string): void {
    this.tasks.set(id, { id, label, phase, fraction: clampFraction(fraction), detail });
  }

  update(id: string, update: ProgressUpdate, label?: string): void {
    const prev = this.tasks.get(id);
    if (!prev && label === undefined) {
      return; // ignore late progress after done()/cancel()
    }
    this.tasks.set(id, {
      id,
      label: label ?? prev?.label ?? "",
      phase: update.phase,
      fraction: clampFraction(update.fraction),
      detail: update.detail,
    });
  }

  /** Whether it was loading. */
  done(id: string): boolean {
    return this.tasks.delete(id);
  }

  clear(): void {
    this.tasks.clear();
  }

  /** Aggregate active tasks into one status bar summary; null when nothing is loading. */
  summary(): LoadSummary | null {
    if (this.tasks.size === 0) {
      return null;
    }
    const list = [...this.tasks.values()];
    const primary = list[0];
    if (list.length === 1) {
      return { text: formatTask(primary), fraction: primary.fraction, count: 1 };
    }
    // Multiple concurrent loads: average fraction when all are determinate, else indeterminate.
    const allDeterminate = list.every((t) => t.fraction !== null);
    const fraction = allDeterminate
      ? list.reduce((sum, t) => sum + t.fraction!, 0) / list.length
      : null;
    return {
      text: `${formatTask(primary)} (+${list.length - 1} more)`,
      fraction,
      count: list.length,
    };
  }
}

/**
 * Read a `ReadableStream<Uint8Array>` into a single `Uint8Array<ArrayBuffer>` with minimal
 * peak RAM: when `total > 0` (`Content-Length` known), pre-allocates one buffer and copies
 * chunks straight into it (halving peak memory vs. chunk-list + concat). Seamlessly falls
 * back to a chunk list when `total` is unknown or underestimated (e.g. compressed responses).
 */
export async function readStreamBytes(
  body: ReadableStream<Uint8Array>,
  total: number,
  onBytes?: (loaded: number) => void
): Promise<Uint8Array<ArrayBuffer>> {
  const reader = body.getReader();
  let buf: Uint8Array<ArrayBuffer> | null = total > 0 ? new Uint8Array(total) : null;
  let chunks: Uint8Array[] | null = buf ? null : [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (buf !== null) {
      if (loaded + value.length <= buf.length) {
        buf.set(value, loaded);
      } else {
        // Underestimated Content-Length (e.g. transparent gzip): spill into chunk list.
        chunks = [buf.subarray(0, loaded), value];
        buf = null;
      }
    } else {
      chunks!.push(value);
    }
    loaded += value.length;
    onBytes?.(loaded);
  }
  if (buf !== null) {
    return loaded === buf.length ? buf : buf.slice(0, loaded);
  }
  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks!) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Fetch a URL's raw bytes, streaming download progress via `ReadableStream` whenever a body
 * is available — even when `Content-Length` is absent (reports running MB + indeterminate bar).
 * Throttles updates so fast local fetches don't flood the UI. `signal` stops the download.
 */
export async function fetchBytesWithProgress(
  uri: string,
  onProgress?: ProgressCallback,
  signal?: AbortSignal
): Promise<Uint8Array<ArrayBuffer>> {
  const res = await fetch(uri, { signal });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${uri}: ${res.status} ${res.statusText}`);
  }
  const total = Number(res.headers.get("Content-Length")) || 0;
  if (!onProgress || !res.body) {
    return new Uint8Array(await res.arrayBuffer());
  }
  let lastEmit = 0;
  onProgress(downloadProgress(0, total));
  const out = await readStreamBytes(res.body, total, (loaded) => {
    const now = Date.now();
    if (now - lastEmit >= 40 || (total > 0 && loaded >= total)) {
      lastEmit = now;
      onProgress(downloadProgress(loaded, total));
    }
  });
  onProgress(downloadProgress(out.byteLength, total || out.byteLength));
  return out;
}

/** Let the browser actually paint a newly-reported phase ("Decoding", "Reading material",
 *  "Parsing") before synchronous CPU work blocks the main thread. Waits for an animation
 *  frame + macrotask when visible, with a bounded fallback for hidden tabs and Node tests. */
export function yieldToPaint(): Promise<void> {
  if (typeof requestAnimationFrame !== "function") {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const fallback = setTimeout(finish, 50);
    requestAnimationFrame(() => {
      clearTimeout(fallback);
      setTimeout(finish, 0);
    });
  });
}
