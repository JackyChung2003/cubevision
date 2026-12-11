# Upstream: rubik_solver

Since Task 003, CubeVision's scanning and solving come from
[rubik_solver](https://github.com/ductm54/rubik_solver) by ductm54, MIT licence. The source is
vendored and reused directly, not reimplemented. This file records:

- which code comes from upstream, and at which commit;
- what CubeVision changed in it, and why;
- how to take in future upstream updates.

## Upstream version

| | |
| --- | --- |
| Repository | https://github.com/ductm54/rubik_solver |
| Branch | `claude/awesome-galileo-y6ze3s` (the repository's default branch) |
| Commit | `74b66ff2182d101805f38bca18dcc5276c3cb90c` (2026-11-19, "Merge pull request #46 from ductm54/claude/gifted-mendel-56soh0") |
| Licence | MIT, Copyright (c) 2026 ductm54: [upstream/rubik_solver/LICENSE](../upstream/rubik_solver/LICENSE) |
| Machine-readable record | [upstream/rubik_solver/UPSTREAM.json](../upstream/rubik_solver/UPSTREAM.json) |

The local reference clone (`D:\Github\example\rubik_solver`) stays read-only. The files were taken
with `git archive` of that commit; nothing was written to the clone.

## What is where

### Copied directly (83 files, byte-identical to upstream after line-ending normalisation)

Everything under [upstream/rubik_solver/](../upstream/rubik_solver) except the files listed under
"Adapted":

- `src/**`: cube model, validation, orientation, scrambles, the vision pipeline, whole-cube reading,
  CFOP and beginner solvers with their algorithm tables, learn content, timer logic and
  9 translations.
- `demo/**`: the Cube, Solve, Learn, Algorithms and Timer views, net editor, solver settings, tour,
  i18n bootstrap, both Web Workers, and `style.css`. It also includes upstream's `index.html`,
  kept for reference and diffing; CubeVision serves its own root `index.html`.
- `tests/**` without `tests/fixtures`: upstream's tests, run by CubeVision's Vitest.
- `docs/move-cost-research.md`, `docs/experiments/…`, `README.md` and `LICENSE`.

Check this at any time with `RUBIK_SOLVER_DIR=<rubik_solver checkout> npm run upstream:check`.

### Adapted (each change marked `CubeVision:` in the code)

| File | Change | Why |
| --- | --- | --- |
| `demo/scan.ts` | The camera starts and stops through CubeVision's `CameraController`; the vision worker is created by a function that replaces it if it fails or hangs; adds Camera-only mode, `pauseScanner` cancels a pending start, and the panel is wired up. Task 004: claims and releases the shared camera (`src/camera/sharedCamera.ts`) and never stops another tab's camera | Physical webcam failed at 1280×720 and works at 640×480 (Task 001.1/001.2); camera and scanner failures stay isolated; one stream shared with Live Cube |
| `demo/main.ts` | Publishes the cube to `src/cube/cubeStateStore.ts` (3 lines). Task 004: generates the scramble when the solver becomes ready after a scan finished first; dims the scramble viewer with the reason while it does not show the current cube (`src/cube/cubeViewNote.ts`) | Validated cube-state interface; fixes the reported "6/6 faces, empty scramble, solved viewer" hand-off |
| `demo/solve.ts` | Same publication from the Solve view (3 lines) | Same |
| `demo/app.ts` | Adds "· CubeVision" to the page title; Task 004: loads the Live Cube view for `#live` (2 lines) | Branding; Live Cube tab |
| `demo/route.ts` | Task 004: `live` route (2 lines) | Live Cube tab |
| `tests/helpers/image.ts` | The fixtures folder comes from `RUBIK_SOLVER_FIXTURES` (1 line) | Binary fixtures are not vendored; they are read in place |
| [index.html](../index.html) (root) | Adapted from `demo/index.html`: CubeVision brand and title, favicon, mount point for the camera controls in the Scan panel, footer links, attribution and licences link, entry script. Task 004: Live Cube nav link and page, scramble-viewer note and "See it in Live Cube" link | CubeVision page |
| [vite.config.ts](../vite.config.ts) | Upstream's `cubejsThisFix` plugin copied, and also applied to dependency pre-bundling. Task 004: `cubejs` and the Live Cube's `three/src` modules are pre-bundled at start-up | Without that, the solver worker fails in dev mode on some Vite versions (upstream's own dev server on its locked Vite 8.3.8 does), and a fresh dev server reloads the page once, or answers 504 on the first Live Cube visit |

### Not copied

- `tests/fixtures/**`: upstream's real photos and videos, one set of which is under its own MIT
  licence from dwalton76/rubiks-cube-tracker. They are read in place through
  `RUBIK_SOLVER_FIXTURES` and never committed here.
- `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts` and `.github/workflows`.
  CubeVision has its own, with the same runtime dependency versions (see below).

### Original CubeVision code

| Path | What |
| --- | --- |
| `src/main.ts` | Entry: styles, upstream app shell, `window.cubevision` debugging hooks |
| `src/camera/` | `CameraSession` (serialised `getUserMedia`, constraint ladder, first-frame check), settings, error mapping, last-known-working configurations, and the framework-free `CameraController` (Tasks 001.1/001.2 and 003) |
| `src/camera/sharedCamera.ts` | The one camera controller, claimed by one tab at a time |
| `src/scanner/cameraPanel.ts`, `visionHealth.ts` | Camera picker, settings, Camera-only mode, Retry and diagnostics (Scan panel and Live Cube); worker health |
| `src/cube/cubeViewNote.ts` | Cube tab: honest scramble viewer, "See it in Live Cube" |
| `src/live/` | Live Cube: renderer (Three.js), pose estimation and tracking worker, geometry, future move interfaces (docs/LIVE_TRACKING.md) |
| `src/cube/cubeStateStore.ts` | Validated cube-state interface (`publishCube`, `currentValidCube`, `subscribeCube`) |
| `src/diagnostics/diagnosticLog.ts` | `[CubeVision …]` console logs, ring buffer and text report |
| `src/styles/cubevision.css` | Styles for the `cv-*` controls only |
| `tests/e2e/app.e2e.ts` | Browser integration and upstream-parity tests |
| `scripts/` | `build-notices.mjs` and `check-upstream.mjs` |

The earlier CubeVision React dashboard and its own detector (Tasks 001 and 002) are retired from the
app. They remain in Git history: `main` / `feature/vision-foundation` hold Task 001. Task 002 was
never committed and is kept in the `stash@{0}` entry "Task 002 scanner robustness".

## Dependencies

| Package | Version | Licence | Used for |
| --- | --- | --- | --- |
| `cubejs` | 1.3.2 (same as upstream's lockfile) | MIT | Kociemba two-phase solve behind scrambles, in the solver worker |
| `cubing` | 0.66.1 (same as upstream's lockfile) | MPL-2.0 OR GPL-3.0-or-later, used under MPL-2.0, unmodified | `twisty-player` 3D viewer and playback |
| `three` | 0.170.0 (cubing.js's version; imported from the same `three/src` modules, so one shared copy ships) | MIT | Live Cube renderer (Task 004) |
| ↳ `@cubing/lazy-promise`, `random-uint-below` | from cubing | MIT, Unlicense | bundled with cubing.js |
| `typescript` | 5.9.3 (upstream's version) | Apache-2.0 | dev: TypeScript 6 changes DOM typings (`HTMLElement.hidden`) that upstream's code relies on |

Full licence texts ship with the app: `public/third-party-notices.txt` is generated by
`npm run notices` and linked from the footer as "Licences". Upstream's README credits SpeedCubeDB
for the most-voted F2L algorithms in `src/solve/cfop/algs/f2l.ts`. Upstream states no separate
licence for that table; the credit is kept here and in the vendored README.

`cubejs` declares `npm@6` as a runtime dependency, so `npm install` pulls it in. Only
`cubejs/lib/*.js` is bundled.

## Taking in upstream updates

1. In the read-only reference clone, fetch upstream into a temporary copy, or use `git fetch` in a
   separate clone; never edit the reference itself.
2. Produce upstream's changes since the recorded commit, limited to vendored paths:

   ```bash
   git -C <rubik_solver> diff 74b66ff2182d101805f38bca18dcc5276c3cb90c <new> -- src demo tests docs README.md LICENSE ':!tests/fixtures' > upstream.patch
   git apply --3way --directory=upstream/rubik_solver upstream.patch
   ```

   Conflicts can only occur in the adapted files above; resolve them by keeping the `CubeVision:`
   blocks.
3. Update `upstream/rubik_solver/UPSTREAM.json` and this file, then run
   `RUBIK_SOLVER_DIR=<checkout at the new commit> npm run upstream:check`.
4. If upstream's `package.json` changed runtime dependencies, match them, then run `npm run notices`.
5. Run the full verification (docs/TESTING.md), including `npm run test:upstream-scan` and
   `npm run test:e2e` with `RUBIK_SOLVER_FIXTURES` and `RUBIK_SOLVER_APP` set.
