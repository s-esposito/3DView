import { test } from "node:test";
import assert from "node:assert/strict";
import { setSideFiles, sideFileUrl } from "../src/webview/sideFiles";

test("an .obj's dropped .mtl and textures are found by name, wherever the .mtl says they are", () => {
  setSideFiles("blob:obj-1", new Map([["head.mtl", "blob:mtl"], ["face 1001.png", "blob:png"]]));
  assert.equal(sideFileUrl("blob:obj-1", "head.mtl"), "blob:mtl");
  assert.equal(sideFileUrl("blob:obj-1", "blob:http://x/textures/face%201001.png"), "blob:png");
  assert.equal(sideFileUrl("blob:obj-1", "tex\\face 1001.png"), "blob:png");
  assert.equal(sideFileUrl("blob:obj-1", "other.png"), "other.png"); // not dropped: left as it is
  assert.equal(sideFileUrl("blob:obj-2", "head.mtl"), "head.mtl"); // another asset's
});
