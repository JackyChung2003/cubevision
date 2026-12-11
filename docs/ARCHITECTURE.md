# Architecture

Since Task 003, CubeVision uses **rubik_solver** (MIT, vendored in `upstream/rubik_solver`) as its
functional base. It provides the scanner, cube model, solvers and views. CubeVision adds a reliable
camera layer, diagnostics and a cube-state interface. Provenance and update procedure are in
[UPSTREAM.md](UPSTREAM.md); parity evidence is in [PARITY.md](PARITY.md).

## Why this integration approach

The original app is plain TypeScript: hash-routed views that find fixed element ids and set
themselves up when first imported. Mounting those views inside the previous React dashboard would
have needed scoped CSS, rewritten DOM lookups and wrappers for the views' module state, which
means rewriting working code. Approach C was chosen instead: adopt the original app as the base,
vendor it almost unchanged, and keep CubeVision's useful work (the React-free camera session) as
adapters. The React shell and the experimental CubeVision detector were retired from the app; they
remain in Git history.

## Layout

```
index.html                    CubeVision page (adapted from upstream demo/index.html; cv-* camera controls)
public/                       favicon, third-party-notices.txt (npm run notices)
src/                          CubeVision code
  main.ts                     entry: upstream style.css + cubevision.css, upstream app shell, window.cubevision
  camera/                     CameraSession, settings, errors, known configs, CameraController, sharedCamera (+ unit tests)
  scanner/                    cameraPanel.ts (camera controls, mounted per tab), visionHealth.ts
  cube/                       cubeStateStore.ts: the validated cube-state interface (+ unit test); cubeViewNote.ts
  live/                       Live Cube tab: renderer.ts (Three.js), estimate/pose/refine/tracker (pose), live.worker.ts,
                              liveView.ts (page), geometry.ts + math.ts (conventions), moves.ts (future interfaces),
                              testing/ (synthetic ground-truth images) — see LIVE_TRACKING.md
  diagnostics/                diagnosticLog.ts: [CubeVision …] logs, ring buffer, report
  styles/cubevision.css       styles for the cv-* controls only
upstream/rubik_solver/        vendored upstream @ 74b66ff (84 files verbatim, 5 adapted)
  src/core|vision|scan|solve|learn|timer|i18n
  demo/                       views: app (router), main (Cube), scan, solve, learn, algs, timer, tour; workers
  tests/                      upstream tests (run by CubeVision's Vitest)
tests/e2e/app.e2e.ts          browser integration and upstream-parity tests
scripts/                      build-notices.mjs, check-upstream.mjs
```

## Runtime flow

```
index.html → src/main.ts → upstream demo/app.ts (hash router: #cube #scan #solve #learn #algs #timer)
  Cube view (demo/main.ts)
    ├─ Scan panel (demo/scan.ts, loaded on first use)
    │    Start camera ─► CameraController (src/camera) ─► CameraSession ─► getUserMedia ladder ─► <video>
    │    rAF loop: video → canvas (≤ 480 px) → vision.worker (FaceFollower: detect + follow) → reading
    │    CaptureTracker (steady reading) → findDuplicate → 6 slots → setKnown(faces) back to the worker
    │    6 faces → readCube (centres matched, whole-cube colours, strips / 4,096 rotations) → review
    ├─ Edit (net painter + validation) / Random
    └─ solver.worker (cubejs Kociemba) → scramble → "How to solve it" → #solve&scramble=…
  Solve view (demo/solve.ts)
    scramble / painted / random cube → solver.worker: method.solve(state, settings) → plan
    → step list, step cards (case, hints, tips), cubing.js twisty-player playback
  Cube and Solve views ─► publishCube() ─► src/cube/cubeStateStore.ts ─► subscribers
  Live Cube view (src/live/liveView.ts, #live)
    Load validated cube ─► CubeRenderer (Three.js, 54 stickers from CubeState)
    Start camera ─► shared CameraController (claimed from the scanner) ─► <video> ─► canvas (≤ 480 px)
    ─► live.worker: LiveTracker (follow from last pose | upstream FaceFollower + estimatePose) ─► PoseFilter
    ─► display quaternion ─► CubeRenderer (eased); overlay, measurements, events
```

- **Camera:** `CameraController` serialises `getUserMedia` (never two at once) and cancels stale
  starts with a token. The constraint ladder is: last-known-working → preferred (1280×720 @ 30,
  rear camera when no device is chosen) → 640×480 → no constraints → default camera, announced.
  - The camera counts as live only after a presented frame.
  - It never asks for audio, and it never retries after a permission or security failure.
  - The working configuration is remembered per camera (`cubevision.camera.known.v1`); settings
    are kept in `cubevision.camera.v1`.
  - Leaving the Scan panel, or another tab, cancels a pending start and releases the camera.
- **Vision worker isolation:** `scan.ts` makes the worker through `createVisionWorker()`.
  - A construction failure, error event, message error, or no answer within 8 s replaces it (at
    most 3 times a minute), then reports "Face detection stopped working" with a "Retry detection"
    button.
  - The camera is never stopped by this.
  - The faces scanned so far are resent to a new worker.
- **Camera-only mode:** frames are shown but not sent to the worker, to tell camera problems from
  detection problems.
- **Persistence (all local):** upstream's solver settings (`learn.settings.v1`), highlight toggle,
  language and timer data; CubeVision's camera settings. Nothing is uploaded.

## Cube-state interface (for a future renderer)

`src/cube/cubeStateStore.ts`, also available as `window.cubevision.cube`:

- `subscribeCube(listener)`
- `currentCube()`
- `currentValidCube()`

Each `CubeSnapshot` contains:

- `facelets`: 54 letters, URFDLB, upstream's encoding;
- `state`: upstream's `CubeState`, as a copy;
- `valid` and `errors`: from upstream's `validate`;
- `view`, `origin` (`scan` | `manual` | `scramble`), `scramble` and `at`.

It changes only when the user sets up a cube. It is not a live physical pose, and nothing in it is
inferred. The Live Cube tab is its first consumer.

## Separate concepts

Each is its own type and never written by another:

- **Logical cube state:** `CubeState`, from a scan or an edit; published validated.
- **Physical pose:**
  - the tracker's camera-frame `Pose` (R, t);
  - the display quaternion D·R;
  - its quality: constrained, estimated or ambiguous.
- **Camera observations:** the per-frame measurement in the Live Cube.
- **Future move events:** `src/live/moves.ts` (types only).

Whole-cube pose tracking is experimental. Layer-turn recognition is not implemented; see
[LIVE_TRACKING.md](LIVE_TRACKING.md) and [ROADMAP.md](ROADMAP.md).

## Dependencies

| Package | Kind | Licence | Purpose |
| --- | --- | --- | --- |
| cubejs 1.3.2 | runtime | MIT | Kociemba solver (upstream) |
| cubing 0.66.1 | runtime | MPL-2.0 OR GPL-3.0-or-later (used under MPL-2.0) | 3D viewer and playback (upstream) |
| three 0.170.0 | runtime | MIT | Live Cube renderer (imported from the same `three/src` modules as cubing.js: one shared chunk) |
| vite, vitest, typescript 5.9.3, eslint + typescript-eslint, globals | dev | MIT / Apache-2.0 | build, tests, lint |
| jpeg-js | dev | BSD-3-Clause | decode fixture JPEGs in upstream's tests and the e2e clips |
| playwright-core | dev | Apache-2.0 | drive an installed Chrome for `npm run test:e2e` |
| @types/node | dev | MIT | types |

React, react-dom and their plugins were removed with the retired dashboard. The full list of
third-party runtime code and its licences is in UPSTREAM.md and `public/third-party-notices.txt`.
