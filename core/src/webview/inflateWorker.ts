// Unpacks files of a .zip one after another, off the main thread: see inflate.ts, which starts it.
import { inflate, type ZipEntry } from "../shared/zip";

const scope = self as unknown as { onmessage: (e: MessageEvent<{ packed: Blob; entry: ZipEntry }>) => void; postMessage(message: unknown, transfer?: Transferable[]): void };

scope.onmessage = async ({ data: { packed, entry } }) => {
  try {
    const bytes = await inflate(packed, entry);
    scope.postMessage({ bytes }, [bytes.buffer]);
  } catch (err) {
    scope.postMessage({ error: (err as Error).message });
  }
};
