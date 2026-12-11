# Copilot instructions for CubeVision

Follow [AGENTS.md](../AGENTS.md); it contains the permanent project rules. Key points:

- Scanning and solving come from **rubik_solver** (MIT), vendored in `upstream/rubik_solver`.
  Reuse it directly; do not reimplement it. Keep its licence and attribution (docs/UPSTREAM.md).
- Change vendored files only when necessary: keep the change small, mark it `CubeVision:` and list
  it in docs/UPSTREAM.md. Put CubeVision code in `src/` (camera layer, diagnostics, cube-state
  interface).
- Vanilla TypeScript (strict, TypeScript 5.9.3), Vite 8, ESLint, Vitest. Validate with
  `npm run lint`, `npx tsc -b`, `npm test`, `npm run build` and `npm run test:e2e`, each with its
  own exit code.
- The camera starts only through `CameraController`: serialised requests, a 640×480 fallback,
  remembered settings, never audio, and no retry after a denied permission. Vision-worker failures
  never stop the camera. Tabs share it via `src/camera/sharedCamera.ts`, one at a time.
- Live Cube (`src/live/`): the logical state, pose and observations stay separate. Tracking never
  changes the cube state, and pose quality is never overstated. Layer turns are not tracked. Do not
  copy code from the GPL, AGPL or unlicensed reference repositories (docs/LIVE_TRACKING_RESEARCH.md).
- Never fabricate results. A simulated camera does not prove a physical webcam works. Use the
  parity evidence levels in docs/PARITY.md.
- `D:\Github\example\rubik_solver` is a read-only clone: do not modify, install into or build in it.
- Do not commit, push or deploy without approval.
