#!/usr/bin/env node
// Publishes a release only when CI passed on its very commit. Needs `gh`, logged in.
//
//   node scripts/release.mjs check <commit, branch or tag on GitHub>     before the tag is pushed: a pushed tag cannot be moved
//   node scripts/release.mjs publish vX.Y.Z [files and options of `gh release create`]
//
// While CI runs, both wait for it. Failed, cancelled or never run: exit code 1, and nothing is published.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const REPO = "s-esposito/3DView";

/** What the runs of ci.yml on one commit, newest first, say of it: "passed", "running", or why it is refused. */
export function verdict(runs) {
  const run = runs[0];
  if (!run) return "CI never ran on it (only pushes to dev and main count; if it was just pushed, try again)";
  if (run.status !== "completed") return "running";
  return run.conclusion === "success" ? "passed" : `CI: ${run.conclusion}, ${run.html_url}`;
}

const api = (path) => JSON.parse(execFileSync("gh", ["api", `repos/${REPO}/${path}`], { encoding: "utf8" }));

/** Wait for CI on `ref`; throws unless it passed. */
async function requirePassed(ref) {
  const { sha } = api(`commits/${encodeURIComponent(ref)}`);
  const name = `${ref} (${sha.slice(0, 7)})`;
  for (let told = false; ; ) {
    // Pushes only: a pull request's run tests its merge with the base, not the commit.
    const said = verdict(api(`actions/workflows/ci.yml/runs?event=push&head_sha=${sha}`).workflow_runs);
    if (said === "passed") return console.log(`CI passed on ${name}`);
    if (said !== "running") throw new Error(`Refused: ${name}. ${said}`);
    if (!told) console.log(`Waiting for CI on ${name}`);
    told = true;
    await new Promise((resolve) => setTimeout(resolve, 15000));
  }
}

async function main([mode, ref, ...rest]) {
  if (!ref || ref.startsWith("-") || (mode !== "check" && mode !== "publish")) {
    throw new Error("Usage: node scripts/release.mjs check <ref> | publish <tag> [files and options of `gh release create`]");
  }
  // As a tag, so that a branch of the same name is not what is checked.
  await requirePassed(mode === "publish" ? `refs/tags/${ref}` : ref);
  // --verify-tag: never make a tag here, on a commit nobody checked.
  if (mode === "publish") execFileSync("gh", ["release", "create", ref, "--repo", REPO, "--verify-tag", ...rest], { stdio: "inherit" });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
