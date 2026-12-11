# CubeVision — agent rules

Permanent rules for anyone (human or AI) changing this repository.

## Direction (since Task 003)
- CubeVision's scanning and solving are rubik_solver's (https://github.com/ductm54/rubik_solver,
  MIT), vendored in `upstream/rubik_solver` and reused directly. Do not reimplement what upstream
  already does; reuse it and integrate it with thin adapters.
- Direct reuse, copying and adaptation of rubik_solver's MIT source is allowed. It supersedes the
  earlier "implement independently" rule. Keep the copyright and licence notices, keep attribution,
  and never present upstream code as independently written.
- Upstream algorithms, thresholds, data structures and behaviour are preserved unless a change is
  necessary and documented.
- CubeVision's own work goes in `src/`: camera reliability, diagnostics, the cube-state interface,
  and later its own synchronised 3D cube and tracking.

## Project
- Vanilla TypeScript (strict) + Vite 8 + ESLint, as upstream. Tests: Vitest. Node 24.
  TypeScript is pinned to upstream's 5.9.3.
- Commands: `npm run dev`, `npm run lint`, `npx tsc -b`, `npm test`, `npm run build`,
  `npm run test:e2e`, `npm run test:upstream-scan` (needs `RUBIK_SOLVER_FIXTURES`),
  `npm run upstream:check` (needs `RUBIK_SOLVER_DIR`) and `npm run notices`. See
  docs/TESTING.md.
- Run each verification command separately and report its actual exit code. Never infer success
  from filtered output.
- When a dev server may be running, avoid leaving source files in intermediate states (write whole
  files, or rename finished files into place). After large refactors, tell the user to restart
  the dev server.

## Working with upstream code (`upstream/rubik_solver`)
- Read docs/UPSTREAM.md first. It lists the upstream commit, the verbatim files, the adapted files
  and the update procedure.
- Prefer adapters in `src/` over edits to vendored files. When an edit is unavoidable, keep it
  small, mark it with a `CubeVision:` comment and list it in docs/UPSTREAM.md.
- Never reformat vendored files. ESLint ignores `upstream/`; type checking and tests still cover
  it.
- Keep `upstream/rubik_solver/UPSTREAM.json` current. After an update, run
  `npm run upstream:check`, `npm run notices` and the parity tests.
- Do not commit upstream's binary fixtures. Read them in place through `RUBIK_SOLVER_FIXTURES`.

## Architecture boundaries
- `src/camera/**` and `src/diagnostics/**` are framework-free and unit-tested with fakes.
- The scanner (`upstream/.../demo/scan.ts`) starts the camera only through `CameraController`. A
  vision-worker failure must never stop the camera.
- Never request the microphone. Never retry after a permission or security failure. Never switch
  cameras without telling the user.
- The validated cube state is exposed through `src/cube/cubeStateStore.ts`. It is a cube the user
  set up (scanned, painted, typed or random), not a live physical pose. Never infer unseen
  stickers or claim real-time synchronisation.
- Live Cube (`src/live/**`): the logical state, the physical pose (camera frame R, t; display
  quaternion D·R) and camera observations stay separate types. Tracking never changes the logical
  state; mouse orbit changes only the view. Pose quality is constrained / estimated / ambiguous and
  must never be shown as more certain than measured. Conventions are in `geometry.ts` and
  docs/LIVE_TRACKING.md. Layer turns are not tracked: a changed cube is reported, never guessed.
- The camera is shared between tabs through `src/camera/sharedCamera.ts`: claim it before
  starting, release it when the tab is left, and never stop another tab's camera.
- Code from GPL/AGPL or unlicensed reference repositories (RubikPI, cubed-core,
  Rubik-Cube-Wizard, rubiks_cube_3dcv) must not be copied; see docs/LIVE_TRACKING_RESEARCH.md.

## Honesty rules
- Never fabricate statistics, confidence values, move events, detection results or performance
  numbers.
- Report synthetic, fixture-based and physical-camera results separately. A simulated camera does
  not prove a physical webcam works.
- Do not mark a feature as matching upstream because a button exists. Use the evidence levels in
  docs/PARITY.md.

## Privacy and dependencies
- No camera footage is uploaded, stored remotely or committed. No telemetry, no backend.
- Document every dependency and its licence in docs/UPSTREAM.md (third-party) or
  docs/ARCHITECTURE.md. Regenerate `public/third-party-notices.txt` with `npm run notices`.
- Avoid heavy CV/ML dependencies without a demonstrated need.

## Reference repositories
- `D:\Github\example\rubik_solver`, `RubikPI`, `cubed-core`, `rubiks_cube_3dcv`, `Rubik-cube-3d`
  and `Rubik-Cube-Wizard` are read-only local clones: never modify, install into, or build in them.
  Use `git archive` into a temporary directory to run or build the original app.

## Git
- Do not commit, push or deploy without the product owner's approval.
- Do not force-push or rewrite history. Preserve uncommitted work (back it up or stash it) before
  switching direction.

## Documentation
- Keep docs/PROGRESS.md, docs/ARCHITECTURE.md, docs/UPSTREAM.md, docs/PARITY.md, docs/TESTING.md
  and docs/ROADMAP.md current when behaviour changes.
