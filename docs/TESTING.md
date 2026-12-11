# Testing

| Command | What it runs | Notes |
| --- | --- | --- |
| `npm run lint` | ESLint over the repo | must exit 0 |
| `npx tsc -b` | type-checks app (`src`), node config and `tests/` projects | must exit 0 |
| `npm test` | Vitest unit tests (`src/**/*.test.ts`, `tests/real` skipped unless configured) | synthetic images, camera/scanner lifecycle with fakes, in-process worker with the real detector |
| `npm run build` | `tsc -b && vite build` | must exit 0 |
| `npm run test:e2e` | browser integration (`tests/e2e/*.e2e.ts`) | real Chrome, fake camera, real worker; see below |
| `npm run test:real` | detector on external real photos/videos | needs `CUBEVISION_REAL_FIXTURES` (see VISION.md) |

Check each command's exit code individually. Do not judge success from filtered output
(e.g. PowerShell `| Select-String`), which can hide failures.

## Browser integration (`npm run test:e2e`)

- Needs an installed Chrome, Chromium or Edge. Auto-detected on Windows/Linux/macOS; override with
  `CHROME_PATH`. Skipped (not failed) when none is found.
- Starts its own Vite dev server on a free port (programmatic API, independent of any `npm run dev`
  you have open), and a production build served by `vite preview` for scenario F.
- Chrome's fake camera plays an original synthetic cube-face clip that the test renders into
  `%TEMP%/cubevision-e2e/synthetic-face.y4m`. Set `CUBEVISION_FAKE_VIDEO=<file.y4m>` to use your own
  local clip (never commit footage).
- Failure injection wraps only browser APIs from an init script (`getUserMedia`, `Worker`); the app
  code is unchanged. Any `pageerror` or non-CubeVision `console.error` fails a test.

Scenarios: A normal start (frames, worker, real detector result), B preferred-settings timeout →
fallback → remembered and reused, C worker construction failure (camera stays live, camera-only,
scanner retry), D worker runtime failure (only scanner stops, retry), E start/stop/restart/switch/
pause/resume/navigate, F production build (bundled worker loads, detection works).

A simulated camera passing does not prove a physical webcam works.

## Dev-server staleness

Vite serves modules from its in-memory transform cache and relies on file-watcher events. If a file
is changed in several quick, partial writes, a running dev server can keep an intermediate version
(this caused the Task 001.2 `createScannerWorker is not defined` crash). After pulling or after
large refactors, restart `npm run dev` and hard-reload the page (Ctrl+Shift+R).
