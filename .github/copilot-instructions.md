# Copilot instructions for CubeVision

Follow [AGENTS.md](../AGENTS.md) — it contains the permanent project rules. Key points:

- Strict TypeScript, React 19, Vite, ESLint, Vitest. Validate with `npm run lint`, `npm test`, `npm run build`.
- Computer vision code lives in `src/lib/vision` and must stay independent of React and the DOM.
- The scanner emits timestamped `FaceObservation`s; it never mutates cube state or talks to the renderer.
- Never fabricate results, statistics, confidence values or move events. Label unimplemented features "Planned".
- No uploads, telemetry, backend or heavy CV/ML dependencies without documented justification.
- `D:\Github\example\rubik_solver` is a read-only reference: do not modify it or copy from it.
- Do not commit, push or deploy without approval.
