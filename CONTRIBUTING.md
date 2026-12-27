# Contributing to 3DView

Bug reports, fixes, formats, docs and examples are welcome. Coding agents are welcome too: they start at [AGENTS.md](AGENTS.md).

## Before you start

- **A bug or a small fix:** open a pull request directly.
- **A feature, a new format, a change to the embedding API or to how the viewer looks:** open an issue first, so we agree on the direction before you spend time on it.
- **A security problem:** do not open an issue, see [SECURITY.md](SECURITY.md).

## Set up

You need **Node 22 or newer**.

1. Fork the repository, then branch from **`dev`**. `main` holds releases only.

   ```bash
   git clone https://github.com/<you>/3DView.git && cd 3DView
   git switch dev && git switch -c my-change
   npm ci
   npm run build
   ```

2. See your change:
   - **Web:** `python3 -m http.server 8000 --directory demo`, then open <http://localhost:8000>. Run `npm run build` again after an edit.
   - **VS Code:** open the repository in VS Code and press **F5**.
   - **PyCharm:** see [jetbrains/README.md](jetbrains/README.md) (Gradle 8.10+ and JDK 21).

[CLAUDE.md](https://github.com/s-esposito/3DView/blob/dev/CLAUDE.md), on `dev`, is the architecture guide: where things live and what must not break. Read the parts about the code you change.

## Check it

```bash
npm run build && npm run lint && npm test && npm run test:render
```

CI runs the same on every pull request, with the embedding API's browser tests below and the PyCharm plugin's build. If you changed what the viewer draws, also look at it in a browser and put a before / after picture in the pull request.

The embedding API has browser tests, which need Chrome: `node scripts/capture-diff.mjs verify-embed`. So has what a camera does to a picture (blur, focus, exposure, tone mapping) of each kind of asset: `node scripts/capture-diff.mjs verify-photography`. The pictures in `scripts/baseline/` were made on one machine and can differ on yours; please don't update them in a pull request.

## Open the pull request

- Target **`dev`**, not `main`.
- One topic per pull request, with no unrelated clean-up or reformatting.
- Add a test for a fix or a new behavior where one is possible.
- Update the docs that your change makes wrong.
- Leave version numbers alone: they change at release time.
- Pull requests are squashed, so the title becomes the commit message. Say what changes for the user.

## Files and licenses

- By contributing you agree that your work is released under the [MIT License](LICENSE).
- Only add code, models, images or captures that you have the right to share, and say where they come from. Code under a non-commercial or copyleft license can't be included.
- Don't commit large files. Link a sample in the pull request instead.
- A new runtime dependency needs an entry in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt). Ask in an issue before adding one.

## Using AI tools

You may use them. You are responsible for what you submit: read the whole change, run it, and be able to explain it. Say in the pull request which tool you used and what you checked yourself.
