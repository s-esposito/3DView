// GNM's expression decoder, bundled (vendor/gnm, 1.5 MB, embedded by core/esbuild.js) and read on
// first use: the first GNM Head loaded asks for it.
import bytes from "gnm-expression-decoder";
import { readNpz } from "../npz";
import { GnmDecoder } from "./decoder";

let decoder: Promise<GnmDecoder> | undefined;

export function expressionDecoder(): Promise<GnmDecoder> {
  decoder ??= readNpz(bytes).then((arrays) => new GnmDecoder(arrays));
  return decoder;
}
