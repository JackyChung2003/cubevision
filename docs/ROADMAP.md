# Roadmap

Ordered by dependency. Each item is a separate task; nothing here is implemented unless
PROGRESS.md says so.

1. **Physical validation of the Live Cube:** the product owner tracks their own cube with their
   webcam.
   - Record short local clips (kept out of Git) of whole-cube turns.
   - Measure the field of view of their webcam (or add a calibration step).
   - Replay the clips through `tests/real` and the e2e harness.
2. **Layer-turn recognition**, phase 1 (docs/LIVE_TRACKING.md, "Next phase"; `src/live/moves.ts`):
   - per-frame `CubeObservation`;
   - partial-turn detection;
   - legal-move candidates scored on visible facelets only;
   - confirmation with margins over several frames;
   - unknown moves leading to a rescan or correction.
   - Measure false and missed moves on recorded turns before applying any move automatically.
3. **Layer animation in the Live Cube renderer:** confirmed moves turn a layer about a pivot, then
   snap. The logical state is updated through upstream's move engine.
4. **Camera intrinsics:** an optional calibration flow (pattern or cube-based), plus lens
   distortion for wide-angle webcams.
5. **Adopt the remaining upstream tabs formally:** Timer, Learn and Algorithms are present unchanged
   but not parity-verified.
6. **Hand-controlled timing, solve recording and analysis**, built on the upstream timer, CFOP step
   detection and confirmed moves.
7. **Video reconstruction:** run tracking on imported videos.
