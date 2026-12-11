# Progress

## Task 001 — Application and computer vision foundation (2026-12-11)

### Done (verified)
- Vite template replaced by a dark dashboard shell: sidebar navigation (Live Timer active, other
  workspaces labelled planned), scramble bar, camera panel, timer panel, digital cube panel,
  detection diagnostics, captured faces, session history. Unimplemented parts are labelled Planned
  and show no invented data.
- Camera: start/stop, permission and error handling, device selection, resolution/frame-rate
  preferences (persisted locally), negotiated settings display, mirror toggle, cleanup on stop /
  switch / unmount, device-change refresh.
- Scanner: Web Worker analysis with one frame in flight and transferred buffers; measured processed
  FPS, detect time and latency; overlay (boundary, sampling regions, labels) aligned under resize and
  mirroring; overlay toggle; pause; capture (C), pause (P), overlay (O) shortcuts; capture inspector
  with exact frame, overlay and per-sticker raw values.
- Detector: segmentation + lattice + homography, verification gates, Lab classification with margins,
  quality breakdown, `detected` / `uncertain` / `none` / `invalid-input`, temporal stability,
  manual-guide fallback.
- Tests: 65 unit tests (synthetic + logic) passing; opt-in real-image evaluation (see VISION.md).
- Verified in headless Chrome with a fake camera feed made from real video frames.

### Not done / unverified
- No physical webcam tested by the implementer.
- No six-face assembly, cube state, pose, move tracking, timer, scrambles, statistics.
- Classifier thresholds tuned on the same real data used to evaluate them.

### Next
See ROADMAP.md item 1 (real webcam validation & calibration) and item 2 (six-face scanning).

## Task 001.1 — Camera initialization fix (2026-12-11)

Reported: on a physical webcam (Web Camera 32e6:9221), Chrome showed "Starting…" and then
"Starting the camera was interrupted. Try again."

- That message was produced only by mapping an `AbortError` **rejected by `getUserMedia()`**
  (`video.play()` errors were silently swallowed). In Chrome this is typically "Timeout starting
  video source": the device opened but delivered no frame in the negotiated format. Not reproduced
  here (no physical camera); the exact exception is now shown in the UI and console.
- Camera lifecycle moved into `features/camera/cameraSession.ts` (framework-free, unit-tested):
  serialized `getUserMedia` (never concurrent), generation-based cancellation of stale requests,
  constraint fallback ladder (preferred → 640×480 → device only → announced default camera),
  no retries on permission/security errors, explicit attach → metadata → play stages, metadata
  timeout treated as a failed attempt, single retry of an interrupted `play()`.
- Compatibility mode (`{ video: true, audio: false }`), Camera-only mode (no CV), Retry camera,
  camera diagnostics panel (stage, track state, video readiness, every attempt with constraints and
  exception), `[CubeVision Camera]` / `[CubeVision Scanner]` console logs.
- Scanner starts only after the camera is live; a worker failure is a scanner error and never stops
  the camera.
- Verified: 15 new unit tests; headless Chrome (dev mode, StrictMode on) with a fake camera:
  normal start, simulated AbortError → fallback, denied (no retry), worker failure, camera-only.
- **Unverified:** the physical webcam. Awaiting the product owner's retest.

## Task 001.2 — Camera and scanner runtime stabilization (2026-12-11)

Physical test after 001.1: preferred 1280×720@30 → `AbortError: Timeout starting video source`;
relaxed 640×480 → live track; then `Uncaught ReferenceError: createScannerWorker is not defined`
crashed LiveTimerPage, which released the camera.

- **Root cause of the ReferenceError:** a stale module in the user's running Vite dev server
  (started 13:14:56, before the 001.1 edits). The 001.1 change was applied as two separate writes
  (call first, definition second); the server kept the intermediate version: the reported stack line
  `useFaceScanner.ts:64` is where the call was *before* the definition was inserted above it (line 73
  in the final file), and fetching the module from that server returned code with the call but no
  definition. Source on disk, `tsc -b`, unit tests and the production build all used the complete
  file, which is why none of them failed.
- **Real design flaw exposed:** an exception in the scanner effect propagated into the page that
  owns the camera. Fixed: `ScannerClient` (factory, load, runtime, messageerror, invalid response,
  ready timeout, transfer, analysis failures → scanner state), guarded frame loop, error boundaries
  around scanner views, independent Retry scanner, scanner starts only after the camera is live.
- **Camera:** "live" now requires a presented video frame; per-camera last-known-working settings
  (saved only after frames, invalidated on failure, manual override, try-preferred, reset);
  separate camera/scanner status; diagnostic report export; lifecycle logs.
- **Verification:** lint, `tsc -b`, 98 unit tests, build, and 6 browser integration scenarios
  (`npm run test:e2e`, real Chrome, fake camera, real worker, dev + production build) pass.
- **Unverified:** the physical webcam. Awaiting the product owner's retest.

## Task 003 — Adopt rubik_solver as the functional foundation (2026-12-11)

Direction change: the product owner authorised direct reuse of rubik_solver (MIT). CubeVision now
runs the original scanner and Solve experience from vendored upstream source instead of
reimplementing it.

- **Git:** Task 002 was uncommitted and approval to commit was not available, so it was preserved
  without a commit, in two places:
  - `stash@{0}` "Task 002 scanner robustness (uncommitted; preserved before Task 003 integration)"
    on `feature/scanner-robustness`, covering 27 tracked and 9 new files;
  - a patch and file backup outside the repository.

  Work continues on `feature/rubik-solver-integration`, branched from `abaa41c`. The nested
  `cubevision/` repository and `cubevision.code-workspace` were left untouched.
- **Upstream** `ductm54/rubik_solver` @ `74b66ff2182d101805f38bca18dcc5276c3cb90c` (default branch
  `claude/awesome-galileo-y6ze3s`) is vendored in `upstream/rubik_solver`.
  - 84 files are verbatim and 5 are adapted (scan, main, solve, app, test helper).
  - The root `index.html` is adapted from upstream's.
  - Details: docs/UPSTREAM.md; check with `npm run upstream:check`.
- **Retired:** the React dashboard and the experimental CubeVision detector, along with React and
  its plugins. They remain in Git history.
- **Kept and adapted:** CubeVision's React-free camera session (Tasks 001.1/001.2), now behind a
  vanilla `CameraController` used by upstream's scanner.
  - Remembered working settings and the 640×480 fallback.
  - A camera picker, resolution and frame rate, compatibility mode, Camera-only mode, Retry and
    diagnostics.
  - Vision-worker failure isolation: replacement, then "Retry detection".
- **New:** `src/cube/cubeStateStore.ts`, a validated cube-state interface for a future renderer.
  Licence notices ship as `public/third-party-notices.txt`, linked from the footer.
- **Fixed relative to upstream:** the solver worker in dev mode. Upstream's own dev server fails
  with "Cannot read properties of undefined (reading 'Cube')" on its locked Vite 8.3.8, because the
  dependency pre-bundler skips its cubejs fix.
- **Toolchain:** TypeScript pinned to upstream's 5.9.3, because TypeScript 6 changes the DOM
  typings upstream's code relies on. `cubejs` 1.3.2 and `cubing` 0.66.1 match upstream's lockfile.
- **Verification**, each command run separately with its exit code:
  - lint, `tsc -b`, build: pass.
  - Unit tests: 341 = 309 upstream + 32 CubeVision.
  - Upstream real-fixture scanner tests: 46/46 inside CubeVision, the same as the original project.
  - Browser suite: 15/15. That is 9 camera-lifecycle and failure scenarios, plus 6 scenarios
    against the original app's production build with the same inputs. The parity scenarios give
    the same cube, scramble, plan, step guidance and settings.
  - The hand-held camera scan reconstructed the same valid cube as upstream on all 5 fixture
    videos.

  See docs/PARITY.md.
- **Unverified:** the physical webcam and cube, pending the product owner's test. The Learn,
  Algorithms and Timer tabs are included unchanged but not parity-verified.

## Task 004 — Live Cube: exact digital cube and whole-cube pose tracking (2026-12-11)

Branch `feature/live-cube`, on top of the committed Task 003 (`6bf5569`). The Task 002 stash and
the backups are untouched.

- **Research:** all six reference repositories were studied and their licences checked in the
  files themselves; see docs/LIVE_TRACKING_RESEARCH.md.
  - No code was copied. RubikPI (GPL-3+), cubed-core (AGPL-3) and Rubik-Cube-Wizard (GPL-3) were
    used for ideas only. rubiks_cube_3dcv states no licence. Rubik-cube-3d (MIT) was not needed.
- **Cube-tab hand-off bug fixed (reproduced first):**
  - **Race:** when six faces were read before the solver worker was ready, upstream never generated
    the scramble. The scramble stayed "—" and the viewer showed a solved cube. It is now generated
    when the solver becomes ready.
  - **Honest viewer:** while the scramble viewer cannot show the current cube (no scramble yet, or
    an invalid cube), it is dimmed and says why. A solved cube, which the empty viewer already shows
    correctly, is not dimmed.
  - **Immediate view:** "See it in Live Cube" shows a valid cube at once, with no scramble needed.
- **Live Cube tab** (Cube | Solve | Live Cube | Learn | Algorithms | Timer):
  - **Left:** camera with picker, Start/Stop, settings and diagnostics, a geometry overlay and the
    tracking status.
  - **Right:** a Three.js cube from the validated state (grey when none is loaded, never a fake
    solved cube), a pose badge, Start/Stop tracking, Reinitialize, Load scanned cube, Reset view,
    and manual quarter-turn alignment.
  - **Bottom:** measured rates and latencies, pose quality, visible faces, last valid observation,
    events, and a placeholder for moves (no fake values).
- **Camera:** one shared controller, claimed by one tab at a time and released when the tab is
  left. Remembered settings, fallback, Camera-only mode, isolation of the tracking worker and
  diagnostics are all kept.
- **Pose:**
  - upstream detector → sticker-centroid perspective refinement → planar candidates (with the
    flip) → identity against the known state → evidence from the neighbouring faces' colours →
    joint multi-face Levenberg–Marquardt;
  - model-based following from the last pose;
  - a quaternion filter with stale and reacquire handling;
  - a state-mismatch report when a layer was turned.

  Approximate intrinsics come from an adjustable FOV. Details and limitations: docs/LIVE_TRACKING.md.
- **Measured:**
  - **Synthetic ground truth, single frame:** 48 of 60 views constrained, 0 wrong, median error
    0.22°, p95 0.31°.
  - **Synthetic sequence:** median 1.79°, p95 3.37°.
  - **Browser with synthetic clips:** 0.06° static; 40/40 samples within 1.5° while turning.
  - **Real fixtures (no ground truth):** the identified face is correct on 6/6 photos; the
    square-on face agrees with upstream's detector in 515/530 video frames; no false
    state-mismatch.
- **Unverified:** the physical webcam and cube, and real-world angular accuracy.
- **Not implemented:** layer-turn recognition (interfaces only, `src/live/moves.ts`).
