# Roadmap

Ordered by dependency. Each item is a separate task; nothing here is implemented unless PROGRESS.md says so.

1. **Real webcam validation & calibration** — record short local clips (kept out of git) with the
   product owner's cubes/cameras, run them through `tests/real`, tune thresholds on a held-out split.
   Optional per-session colour calibration from shown centres; camera exposure / white-balance
   controls via `MediaStreamTrack.applyConstraints` where supported.
2. **Six-face scanning** — capture sequence with stability gating, duplicate detection (any rotation),
   whole-cube balanced classification (9 per colour), face orientation search and physical validity
   (twist, flip, parity). Produces `LogicalCubeState`.
3. **Timer core** — csTimer-style state machine, inspection, penalties, session storage (local),
   random-state scrambles; hand-zone arming later.
4. **Digital cube renderer** — consumes `LogicalCubeState` only; camera/cuber views.
5. **Frame-to-frame tracking** — follow the face between frames (local refinement instead of full
   search), visible-side strips for orientation, continuous pose estimate (`PhysicalPose`).
6. **Move recognition** — detect layer turns from tracked observations, emit `MoveEvent`s with
   certainty; apply only certain moves to cube state; TPS and live move log.
7. **Solve analysis** — CFOP/XCross/ZBLL phase detection, algorithm identification, inefficiency hints, replay.
8. **Video reconstruction** — run the pipeline on imported videos.
