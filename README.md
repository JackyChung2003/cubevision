# CubeVision

A camera-based speedcubing workspace: smart-cube functionality with an ordinary 3×3 cube and a
webcam. Everything runs locally in the browser; no footage is uploaded.

**Current state (Task 004):** CubeVision runs the scanner, solvers and views of
[rubik_solver](https://github.com/ductm54/rubik_solver) by ductm54 (MIT), vendored in
[upstream/rubik_solver](upstream/rubik_solver). It adds:

- a more reliable camera layer: fallback to 640×480, remembered working settings, a camera picker,
  compatibility and camera-only modes, Retry, and diagnostics;
- a **Live Cube** tab: your exact cube in 3D, turned the way the webcam sees you holding it
  (experimental whole-cube pose tracking).

The tabs:

- **Cube:** scan your cube free-hand (any order, any rotation), import photos or a video, review
  and correct, or paint or randomise a cube. Then generate a scramble that reproduces it, or open it
  in Live Cube at once.
- **Solve:** a CFOP solve (cross, XCross, F2L standard or advanced, 2-look or full OLL/PLL) or the
  beginner method, step by step with recognition tips, inspection guidance, and 3D playback
  (cubing.js).
- **Live Cube:** the validated cube rendered sticker for sticker (Three.js). With the camera on,
  its orientation follows the physical cube, with a measured pose quality.
  - Layer turns are **not** tracked yet. A turned layer is reported as "does not match the loaded
    cube".
  - See [docs/LIVE_TRACKING.md](docs/LIVE_TRACKING.md).
- **Learn, Algorithms, Timer:** included from upstream unchanged, not yet verified by CubeVision.

Layer-turn recognition and the rest are planned ([docs/ROADMAP.md](docs/ROADMAP.md)).

## Run

```bash
npm install
npm run dev        # http://localhost:5173 (the camera needs localhost or HTTPS)
npm run lint
npx tsc -b
npm test           # CubeVision + upstream unit tests
npm run test:e2e   # headless Chrome with a fake camera (see docs/TESTING.md)
npm run build
```

## Scanning your cube

1. Open the **Cube** tab and choose **Scan**. Optionally pick your camera in the **Camera** list.
2. Press **Start camera**. If your webcam cannot start at the preferred settings, CubeVision falls
   back to 640×480 by itself and remembers what worked.
3. Show each of the 6 faces, in any order and rotation. A face is read as soon as its reading
   holds steady; follow the turn hints. Show a mixed face before a solved white side.
4. After 6 faces, the **Edit** tab shows the review. Fix any sticker, then press **How to solve
   it →** to open the Solve tab.

If the camera fails, open **Camera settings & diagnostics**. From there you can:

- turn on **Compatibility mode** or **Camera only (no detection)**;
- press **Retry camera**;
- copy the diagnostic report.

## Docs

- [AGENTS.md](AGENTS.md): project rules
- [docs/UPSTREAM.md](docs/UPSTREAM.md): what comes from rubik_solver, licences, how to update
- [docs/PARITY.md](docs/PARITY.md): feature-parity checklist with evidence
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · [docs/TESTING.md](docs/TESTING.md) ·
  [docs/LIVE_TRACKING.md](docs/LIVE_TRACKING.md) · [docs/LIVE_TRACKING_RESEARCH.md](docs/LIVE_TRACKING_RESEARCH.md) ·
  [docs/VISION.md](docs/VISION.md) · [docs/PROGRESS.md](docs/PROGRESS.md) ·
  [docs/ROADMAP.md](docs/ROADMAP.md)

## Licence and credits

Scanner, cube logic, solvers, translations and views: rubik_solver, Copyright (c) 2026 ductm54,
MIT ([licence](upstream/rubik_solver/LICENSE)). Solver: cubejs (MIT). Viewer: cubing.js
(MPL-2.0). All third-party notices: [public/third-party-notices.txt](public/third-party-notices.txt),
also linked from the app footer.
