# CubeVision — agent rules

Permanent rules for anyone (human or AI) changing this repository.

## Project
- React 19 + TypeScript (strict) + Vite + ESLint. Tests: Vitest. Node 24.
- Commands: `npm run dev`, `npm run lint`, `npm test`, `npm run build`, `npm run test:e2e` (browser integration), `npm run test:real` (opt-in, see docs/VISION.md).
- Run lint, tests and build before reporting work as done. Report actual output, never assumed results.
- Check each command's exit code on its own; never infer success from filtered output. Run
  `npm run test:e2e` for camera/scanner runtime changes (see docs/TESTING.md).
- When a dev server may be running, avoid leaving source files in intermediate states (write whole
  files, or rename finished files into place); tell the user to restart the dev server after large
  refactors.

## Architecture boundaries
- `src/lib/**` is framework-free TypeScript (no React, no DOM APIs beyond types). Computer vision lives in `src/lib/vision`, cube domain types in `src/lib/cube`.
- `src/features/**` holds React features (camera, scanner, timer, cube); `src/app` holds the shell and pages; `src/components` holds shared UI primitives.
- Keep these concepts in separate types: camera frame, face geometry, raw sticker colours, classified labels, logical cube state, continuous pose, discrete orientation, move events, timer state.
- The scanner produces timestamped `FaceObservation`s. It never writes cube state and is never coupled to the renderer.
- Uncertain observations must be representable and must not corrupt cube state.
- Frame analysis runs in a Web Worker with at most one frame in flight. Do not copy large frame buffers unnecessarily (transfer them).

## Honesty rules
- Never fabricate statistics, confidence values, move events, detection results or performance numbers. Unimplemented features are labelled "Planned" in the UI.
- Confidence/quality values must be derived from measurements and documented (see `QualityBreakdown`).
- Separate synthetic test results from real-camera validation in reports. Do not claim real-world accuracy without real footage.
- Never present the manual scan guide as automatic detection. Never present the static scanner as a move tracker.

## Privacy & dependencies
- No camera footage is uploaded, stored remotely or committed. No telemetry, no backend, no auth, no paid services.
- Do not commit private recordings or secrets. Real-image evaluation reads fixtures from an external directory.
- Prefer browser-native TypeScript. Do not add OpenCV.js, TensorFlow, YOLO or similar heavy dependencies without a demonstrated need, documented in docs/ARCHITECTURE.md.
- Document every new dependency and its licence in docs/ARCHITECTURE.md.

## Reference project
- `D:\Github\example\rubik_solver` is read-only reference material (MIT). Do not modify it, and do not copy its code, comments, tests, assets or fixtures. Implement independently.

## Git
- Do not commit, push or deploy without the product owner's approval.

## Documentation
- Keep docs/PROGRESS.md, docs/ARCHITECTURE.md, docs/VISION.md and docs/ROADMAP.md current when behaviour changes.
