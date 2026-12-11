# Architecture

## Layers

```
src/
  main.tsx                 entry: mounts <App/>, loads styles
  app/                     shell: App, Sidebar, navigation, pages (LiveTimerPage, PlannedPage)
  components/              UI primitives: Panel, Badge, Icon
  features/
    camera/                useCamera (MediaStream lifecycle), CameraPanel, settings, error mapping
    scanner/               worker + frame loop (useFaceScanner), overlay, preview, diagnostics, captures
    timer/                 ScrambleBar, TimerPanel, SessionHistory — placeholders, labelled Planned
    cube/                  CubeDisplay — unknown-state placeholder, labelled Not synchronised
  lib/                     framework-free TypeScript
    cube/                  StickerColor, display colours, planned domain types (model.ts)
    vision/                detector and everything it needs (see VISION.md)
      testing/             procedural synthetic scenes for unit tests
  styles/                  global.css (tokens, base), app.css (layout, components)
tests/real/                opt-in evaluation on external real images (not committed)
```

`lib/` never imports React or `features/`. `features/` may import `lib/`. Pages compose features.

## Data flow (Live Timer)

```
getUserMedia ─► <video> ─► useFaceScanner
                             │  requestVideoFrameCallback (rAF fallback), one frame in flight
                             │  drawImage → canvas (≤ analysis size) → getImageData
                             ▼  postMessage(buffer, transfer)
                        scanner.worker.ts ─► FaceScanner.process()
                             │  detectFace() or sampleGuidedFace() + FaceStabilizer
                             ▼  postMessage({observation, buffer}, transfer back)
                        React state: FaceObservation ─► ScanOverlay / DiagnosticsPanel
                        latest {observation, pixels} kept in a ref ─► Capture
```

- One pixel copy per frame (`getImageData`); the buffer is transferred to the worker and back, so the
  captured frame is exactly the frame that produced the observation.
- Backpressure: a new frame is grabbed only after the previous observation arrived. Slow analysis
  lowers the processed frame rate; it never queues.
- Processed FPS is measured from observation arrival times over a 1 s window; latency is grab→result.
- The camera stops when the Live Timer page unmounts, on Stop, and before switching device or settings.
  Camera lifecycle lives in `features/camera/cameraSession.ts` (React-free): `getUserMedia` calls are
  serialized, each start has a generation number so stale results are stopped, and a constraint
  ladder falls back (remembered → preferred → 640×480 → device only → default camera, announced).
  Stages: getUserMedia → attach → metadata → play → first presented frame → live.
  `useCamera` binds it via `useSyncExternalStore`.
- Last-known-working settings (`features/camera/knownCameraConfigs.ts`, localStorage
  `cubevision.camera.known.v1`) are saved per selected camera only after real frames arrived, tried
  first next time, forgotten when they fail, bypassed by a manual resolution/FPS change or "Try
  preferred settings", and resettable.
- The scanner (`features/scanner/scannerClient.ts`, React-free) owns one worker: factory → ready
  handshake (timeout) → frames with session ids. Factory/construct, load, runtime, messageerror,
  invalid response, transfer and repeated analysis failures become `ScannerFailure` state; the
  worker is terminated and can be retried alone. `useFaceScanner` starts it only when the camera is
  live and not in Camera-only mode. Scanner views are wrapped in an `ErrorBoundary`; the page that
  owns the camera is never unmounted by scanner failures.
- The worker is constructed only in `features/scanner/createScannerWorker.ts` using Vite's literal
  `new Worker(new URL('./scanner.worker.ts', import.meta.url), { type: 'module' })` pattern.
- Lifecycle logs (`[CubeVision Camera|Scanner|Worker]`) also go to an in-memory ring buffer
  (`features/diagnostics/diagnosticLog.ts`) from which "Copy diagnostic report" builds a text report.

## Separated concepts

| Concept | Type | Status |
| --- | --- | --- |
| Camera frame | `RgbaImage` (`lib/vision/image.ts`) | implemented |
| Detected face geometry | `FaceGeometry` (corners, lattice→image homography, pitch, residual) | implemented |
| Raw sticker colours | `CellMeasurement` (mean RGB, Lab, spread, purity, glare) | implemented |
| Classified sticker colours | `StickerLabel` (colour, alternative, margin, ambiguous) | implemented |
| Timestamped observation | `FaceObservation` | implemented |
| Logical cube state | `LogicalCubeState` (`lib/cube/model.ts`) | type only, planned |
| Continuous physical pose | `PhysicalPose` | type only, planned |
| Discrete orientation | `DiscreteOrientation` | type only, planned |
| Move event | `MoveEvent` (with `certain` flag) | type only, planned |
| Timer state | — | planned |

## Dependencies

| Package | Kind | Licence | Purpose |
| --- | --- | --- | --- |
| react, react-dom | runtime | MIT | UI (pre-existing) |
| vite, @vitejs/plugin-react, typescript, eslint + plugins | dev | MIT / Apache-2.0 | build & lint (pre-existing) |
| vitest | dev | MIT | unit tests (added) |
| jpeg-js | dev | BSD-3-Clause | decode JPEGs for the opt-in real-image evaluation (added) |
| playwright-core | dev | Apache-2.0 | drive an installed Chrome for `npm run test:e2e` (no browser download) |

No computer-vision or ML library is used: the detector is ~1,900 lines of plain TypeScript, the
worker bundle is ~24 kB. OpenCV.js / TensorFlow were not needed for the single-face task.

## Persistence

Camera preferences (device id, resolution, frame rate, mirror) are stored in `localStorage` under
`cubevision.camera.v1`. Captures live in memory only. Nothing is sent over the network.
