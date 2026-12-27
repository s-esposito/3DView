import assert from "node:assert/strict";
import { test } from "node:test";
import { verdict } from "./release.mjs";

test("a release needs CI's newest run on its commit to have passed", () => {
  const run = (conclusion, status = "completed") => ({ status, conclusion, html_url: "url" });
  assert.equal(verdict([run("success"), run("failure")]), "passed");
  assert.equal(verdict([run(null, "in_progress"), run("success")]), "running");
  for (const no of ["failure", "cancelled", "timed_out", "skipped"]) assert.match(verdict([run(no), run("success")]), new RegExp(no));
  assert.match(verdict([]), /never ran/);
});
