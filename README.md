# CubeVision

A minimalist, camera-based speedcubing workspace: the goal is smart-cube functionality with an
ordinary 3×3 cube and a webcam. Everything runs locally in the browser; no footage is uploaded.

**Current state (Task 001):** live webcam with single-face detection, colour reading and diagnostics.
Timer, scrambles, six-face scanning, cube state, move tracking and analysis are planned
(see [docs/ROADMAP.md](docs/ROADMAP.md)).

## Run

```bash
npm install
npm run dev        # http://localhost:5173 — camera needs localhost or HTTPS
npm run lint
npm test           # unit tests (synthetic images + logic)
npm run test:e2e   # browser integration with a fake camera (needs Chrome/Edge; see docs/TESTING.md)
npm run build
```

Optional evaluation on real images kept outside the repo:

```bash
# PowerShell: $env:CUBEVISION_REAL_FIXTURES='D:\path\to\fixtures'; npm run test:real
CUBEVISION_REAL_FIXTURES=/path/to/fixtures npm run test:real
```

## Using the scanner

1. Open **Live Timer**, press **Start camera** and allow access.
2. Pick the camera, resolution and frame rate in the camera panel (switching restarts the stream).
3. Hold one face of the cube flat towards the camera, fully inside the frame, filling roughly a
   quarter to half of the picture's height, in even light.
4. The overlay outlines the face (green = detected, amber = uncertain) and labels each sticker;
   the diagnostics panel shows raw colours, labels, margins, quality components and timings.
5. Press **Capture** (or `C`) to freeze the frame for inspection. `P` pauses analysis, `O` toggles overlays.
6. If automatic detection fails, switch **Scan mode** to *Manual guide* and align the face with the
   dashed guide. Guided readings are always labelled as such.

## Docs

- [AGENTS.md](AGENTS.md) — project rules
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — structure, data flow, dependencies
- [docs/VISION.md](docs/VISION.md) — detector design, reference evaluation, measured results, limitations
- [docs/PROGRESS.md](docs/PROGRESS.md) · [docs/ROADMAP.md](docs/ROADMAP.md)
