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
