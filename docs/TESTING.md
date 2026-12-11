# Testing

Run each command on its own and check its exit code. Do not judge success from filtered output.

| Command | What it runs | Needs |
| --- | --- | --- |
| `npm run lint` | ESLint over CubeVision code (`upstream/` is vendored and not linted) | — |
| `npx tsc -b` | Type-checks `src`, the vendored `upstream/rubik_solver/{src,demo,tests}`, configs and `tests/` | — |
| `npm test` | Vitest: CubeVision unit tests (camera session and controller, cube-state store, Live Cube geometry, renderer scene, pose estimation against synthetic ground truth, filter, tracking sequence), plus upstream's 309 unit tests (cube, CFOP, beginner, learn, algorithms, PLL recognition, timer, turn hints) | — |
| `npm run build` | `tsc -b && vite build` | — |
| `npm run test:upstream-scan` | Upstream's real-photo and real-video scanner tests (46), unchanged | `RUBIK_SOLVER_FIXTURES=<rubik_solver>/tests/fixtures` (read in place); `SCAN_TEST_TIMEOUT` optional |
| `npm run test:live-real` | Live Cube tracking on upstream's real photos and videos: coverage, quality, reprojection, face identity, independent agreement with the detector. There is no ground-truth pose, so it gives no degrees | `RUBIK_SOLVER_FIXTURES` |
| `npm run test:e2e` | Browser integration in headless Chrome (below) | installed Chrome / Edge (`CHROME_PATH`); parity scenarios also need the variables below |
| `npm run upstream:check` | Which vendored files differ from the recorded upstream commit | `RUBIK_SOLVER_DIR=<rubik_solver checkout>` |
| `npm run notices` | Regenerates `public/third-party-notices.txt` | — |

PowerShell example for the opt-in suites:

```powershell
$env:RUBIK_SOLVER_FIXTURES='D:\Github\example\rubik_solver\tests\fixtures'
npm run test:upstream-scan
# the original app, installed in a temporary copy, never in the reference clone:
git -C D:\Github\example\rubik_solver archive -o $env:TEMP\rs.tar HEAD; mkdir $env:TEMP\rubik_solver_upstream; tar -xf $env:TEMP\rs.tar -C $env:TEMP\rubik_solver_upstream
cd $env:TEMP\rubik_solver_upstream; npm ci; cd D:\Github\cubevision
$env:RUBIK_SOLVER_APP="$env:TEMP\rubik_solver_upstream"
npm run test:e2e
```

## Browser integration (`tests/e2e/app.e2e.ts`)

The suite starts its own Vite dev server, and a production build for scenario I. Chrome's fake
camera plays a Y4M clip. Failures are injected only by wrapping browser APIs (`getUserMedia`,
`Worker`) from an init script. Any uncaught page error fails a test.

Always run, with an original synthetic stickered-face clip:

- **A:** start, live frames, the real vision worker reads and captures a face; stop releases every
  track.
- **B:** preferred settings fail with `AbortError` → 640×480 fallback → remembered → used first
  next time.
- **C:** denied permission: one request, no retry, exception shown, Retry visible.
- **D:** repeated starts never overlap; leaving during a pending start releases the late stream.
- **E:** switching camera and resolution restarts cleanly; another tab turns the camera off.
- **F:** the vision worker cannot be created → camera stays live, failure shown, Retry detection
  works.
- **G:** the vision worker crashes → replaced automatically, camera unaffected.
- **H:** Camera-only mode: video advances, no frames analysed; turning it off resumes detection.
- **I:** production build: bundled workers, detection, and a Solve plan that solves a typed
  scramble.

With `RUBIK_SOLVER_FIXTURES` set: upstream's real photos, and a hand-held video turned into a
temporary Y4M. Add `RUBIK_SOLVER_APP` and each scenario also runs on the original app (built and
served with `vite preview`) and requires identical results:

- **P1:** photo import → review → scramble → Solve. Same cube and plan as upstream; every step
  applied in turn solves it.
- **P2:** free-hand camera scan of the video → same cube, scramble and plan; playback and step
  mode. `RUBIK_SOLVER_VIDEO` picks the clip (default `moyu-video`).
- **P4:** video file import (the clip recorded to WebM in the page) → same cube.
- **P5:** rescan one face, clear faces, paint a sticker (same validation messages), reset, random
  cube.
- **P6:** Solve tab. Every solver setting and the beginner method give the same plan and the same
  step cards (case, hint, tips, moves). Typed, random and painted input.
- **P3:** solver settings identical to upstream, and remembered.

A simulated camera does not prove a physical webcam works.

## Live Cube in the browser (`tests/e2e/live.e2e.ts`)

The fake camera plays synthetic clips of a scrambled cube in known poses (`src/live/testing`), so
the displayed orientation can be checked against ground truth. Each scenario also fails on
CubeVision's own subsystem errors (failed workers in the logs), not just on page errors.

- **L1:** the tab sits in the navigation; with no cube, all 54 stickers are grey.
- **L2–L3:**
  - The renderer shows exactly the validated cube.
  - Tracking reaches "constrained", and the displayed orientation is within 5° of ground truth
    (measured: 0.06°).
  - Mouse orbit changes neither the orientation nor the state.
  - A screenshot goes to `%TEMP%/cubevision-e2e/live-cube-tracking.png`.
- **L4:** one camera at a time. The Live Cube → Scan → Live Cube hand-over leaves one live track at
  a time, and leaving the tab releases it.
- **L5:** Cube tab: the scramble viewer is dimmed with the reason while the cube is invalid or is a
  valid unsolved cube with no scramble yet; a solved cube (which the empty viewer shows correctly)
  is not dimmed.
- **L6:** a turning clip: every displayed orientation is within 6° of a true one (measured: max
  1.5°).
- **L7** (with `RUBIK_SOLVER_FIXTURES`): six photos scanned before the solver is ready.
  - "See it in Live Cube" shows the exact cube at once.
  - The scramble follows once the solver is ready.

## Dev-server staleness

Vite serves modules from its in-memory cache. After pulling or after large refactors, restart
`npm run dev` and hard-reload (Ctrl+Shift+R).
