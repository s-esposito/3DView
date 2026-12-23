# Instructions for coding agents

For any agent (Claude Code, Codex, Cursor, Gemini, …) that works on a contribution to 3DView. [CONTRIBUTING.md](CONTRIBUTING.md) has the full rules; follow both.

## Workflow

1. Branch from `dev`, never from `main`. Pull requests target `dev`.
2. Read `CLAUDE.md` before editing. It exists on `dev` only (`git show origin/dev:CLAUDE.md`), and has the architecture, the invariants and how to extend each part. Its sections "Git" and "Release protocol", and anything about "the owner", are for the maintainer: skip them.
3. For a feature, a new format, an API change or a visual redesign, check that an issue agrees on it. If there is none, tell the person you work for before writing code.
4. Make the smallest change that does the job. No drive-by refactoring or reformatting.
5. Run the checks below and fix what fails. Never weaken or skip a test to make it pass.
6. Report what you ran and what you could not run. Do not claim a visual change works unless it was seen in a browser.

## Commands

Node 22 or newer, from the repository root:

```bash
npm ci
npm run build    # also checks the core's boundaries and the bundled licenses
npm run lint     # type-checks sources and tests; esbuild does not
npm test
node scripts/capture-diff.mjs verify-embed   # needs Chrome; for changes to the embedding API
```

## Rules that are easy to break

- `core/src/` knows no host: no `vscode`, no Node modules. Host code lives in `vscode/`, `demo/` and `jetbrains/`.
- `core/src/shared/messages.ts` is the only contract between host and viewer. Within a major version it only grows: nothing is removed, renamed or given a new meaning.
- What a person can do in the panel, the embedding API can do too: add the message or field, its SDK method, its entry in `docs/embedding.md` and a test in the same change.
- Rendering is on demand. Whatever changes the picture without moving the camera must call `requestRender()`.
- If you change the architecture or an invariant, update `CLAUDE.md` in the same change.

## Do not

- push to `main` or `dev`, create tags or releases, or bump versions;
- replace the pictures in `scripts/baseline/`;
- commit build output, large files, secrets, or assets whose license is unknown;
- copy code from the `smplx` package, or add SMPL-X model files: their license does not allow it;
- open issues, pull requests or comments unless the person you work for asked you to.
