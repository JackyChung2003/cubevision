# Live Cube: digital cube and whole-cube pose tracking

The **Live Cube** tab shows the exact cube you set up: scanned, painted, typed or random. When you
hold it in front of the webcam, the digital cube turns the way the camera estimates the physical
cube is turned.

This is **experimental whole-cube pose tracking** only. Layer turns are not tracked; when one is
detected, the tab says the cube no longer matches instead of pretending it does.

## Coordinate systems

All frames are right-handed. Defined in `src/live/geometry.ts`.

| Frame | Definition |
| --- | --- |
| Cube C | Origin at the cube's centre; +X through R, +Y through U, +Z through F (upstream `STICKERS`). One unit = one cubie pitch, so the faces lie at ±1.5. Facelets keep upstream's URFDLB, row-by-row order |
| Camera K | OpenCV: +X right in the image, +Y down, +Z along the optical axis. Pose (R, t): X_K = R·X_C + t, with t in cube units |
| Image | Pixels of the analysed frame (≤ 480 px on the long side), origin top-left |
| Display W | Three.js: +X right, +Y up, +Z towards the viewer. W = D·K with D = diag(1, −1, −1), so the cube's display rotation is D·R (det = +1). Seen from +Z, it looks the way the webcam sees the cube |

- **Logical state:** a whole-cube rotation changes only R, never the logical state (tested).
- **Mouse orbit:** moves only the viewing camera; it changes neither R nor the state (tested).
- **Reset view:** returns to the straight-on, webcam-like view.

## From a scan to the digital cube

1. The Cube tab (scan, Edit or Random) and the Solve tab publish every cube they set up to
   `src/cube/cubeStateStore.ts`. Each snapshot is a full 54-sticker `CubeState`, a defensive copy,
   with upstream's `validate` result.
2. **Load scanned cube** (and the automatic first load) take `currentValidCube()`.
   - Only a **validated** cube is shown.
   - Without one, all 54 stickers are grey ("unknown") and the tab says why.
   - If the newest cube is invalid, the tab says so and keeps the last valid one.
   - A solved cube is never shown in place of a missing one.
3. **Cube tab hand-off:** once a scanned or painted cube is valid, **See it in Live Cube** opens it
   at once; no scramble is needed. Until a scramble exists, the cubing.js scramble viewer, which
   can only show a cube by playing its scramble, is dimmed and says why.

## Renderer (`src/live/renderer.ts`)

cubing.js's `twisty-player` takes a setup algorithm, not a facelet state or a continuous
orientation, so the Live Cube has its own Three.js renderer. Three.js 0.170.0 is imported from the
same `three/src/...` modules cubing.js uses (`src/live/three.ts`), so the app ships one shared
copy.

- 26 cubie groups on the integer lattice. Every sticker is coloured from the `CubeState` and placed
  with upstream's facelet geometry. This is ready for layer turns about a pivot.
- One quaternion on the cube group, eased at render rate (60 ms time constant).
- A small orbit control (`orbit.ts`: drag to orbit, wheel or pinch to zoom) moves only the viewing
  camera. **Reset view** is provided.
- `pause()` when the tab is hidden; `dispose()` releases the RAF loop, observers, pointer
  listeners, geometries, materials and the WebGL renderer.

## Pose estimation (`src/live/`, worker `live.worker.ts`)

Per frame (≤ 480 px, one frame in flight, buffer transferred):

1. **Following** (`trackPose`), when a recent pose exists.
   - Project every sticker the pose shows (faces turned ≥ ~9° towards the camera) and sample its
     colour.
   - Keep the stickers whose colour is the known one, and measure each one's centroid in the image.
   - Refit the pose by Levenberg–Marquardt; three rounds.
   - Fails if under 8 stickers confirm, or if more than 25 % contradict.
   - This works through tilts where no face is square-on, and costs a few ms.
2. **Detection** (`estimatePose`), when not following, and on every 6th frame as a check.
   - Upstream's `FaceFollower` finds one face, in a separate instance from the scanner.
   - **Geometry** (`refine.ts`): sticker centroids replace the detector's square fit, and a
     homography follows the perspective. A one-colour stickerless face uses its outline.
   - **Identity:** the centre colour names the face. Matching the other 8 against the known state
     picks the rotation k; ties are kept (a solved side ties all 4).
   - **Candidates:** for each identity, the face homography gives two poses, the true one and its
     planar flip. Each is refined on the 9 correspondences.
   - **Evidence:** each candidate predicts where the other faces' stickers appear. Sampling those
     points and comparing them with the known colours separates the right candidate from flips
     and wrong rotations. Confirmed stickers are measured and fitted jointly (several faces).
   - **Quality:**
     - *constrained*: one orientation wins with independent evidence (several faces, neighbouring
       colours, or a clearly worse flip), the reprojection error is small, and nothing
       contradicts it;
     - *estimated*: chosen only by continuity with the previous pose;
     - *ambiguous*: not decided.

   A pose whose colours win but whose geometry fits far worse than a rival's is never constrained.
3. **Filter** (`PoseFilter`):
   - **Start:** needs two agreeing constrained measurements.
   - **Smoothing:** time-aware slerp, 45 ms for constrained measurements and 90 ms for estimated
     ones.
   - **Jumps:** a jump larger than 35° + 0.6°/ms is held back until three frames confirm it.
   - **Loss:** 400 ms without a reliable pose marks it **stale**; the last pose is kept and labelled.
   - **Recovery:** the cube is reacquired on the next reliable measurement.
   - **Events:** acquired, lost, reacquired, ambiguous, jump-rejected / accepted, corrected,
     state-mismatch, state-loaded, reset.
4. **State consistency:** a face whose centre names it but whose pattern fits none of its rotations
   for 5 detections raises **state-mismatch**: "a layer was probably turned; scan again or correct
   the cube". The logical state is never changed by tracking.

**Intrinsics** are approximate: a pinhole camera with an adjustable horizontal field of view
(default 60°, stored per camera), principal point at the centre, and no lens distortion. There is
no calibration pattern workflow yet; a wrong FOV biases the tilt more than the turn.

## Measurements

Synthetic results use independently rendered images with exact ground truth (`testing/synth.ts`:
per-pixel inverse projection, 2 × 2 supersampling, shading, noise) at 480 × 360 with a known 60°
FOV. They are **not** real-camera accuracy.

| Test | Result |
| --- | --- |
| Single frame, 60 views (yaw ±30°, pitch ±25°, roll −20/15°, stickered and stickerless, scrambled) | detected 48, constrained 48, **wrong 0**, angular error median **0.22°**, p95 0.31°, max 0.87°; detect + estimate median 36 ms (Node) |
| Solved cube (every rotation of a face looks the same), 12 views | constrained ones all < 3°; square-on views reported **ambiguous**, not guessed |
| Sequence: 80 frames, yaw −15° → +72° with pitch and roll, ~0.5 s dropout | 58 of 64 visible frames tracking; error median 1.79°, p95 3.37° (includes smoothing lag); acquired → lost (stale) → reacquired; per frame median 9 ms, p95 40 ms (Node); logical state unchanged |
| Layer turned (R) while tracking | state-mismatch reported |
| Browser, headless Chrome, fake camera with a synthetic clip at 640 × 480 | static pose: displayed orientation **0.06°** from ground truth (3 faces measured). Turning clip: tracking in 40/40 samples, displayed orientation within median 0.75° / max 1.34° of a true one. Worker median 5.4 ms, p95 45 ms; capture → pose median 5.6 ms |

On real footage (upstream's fixtures, hand-held stickerless cube; there is no ground-truth pose, so
**no accuracy in degrees**):

| Input | Result |
| --- | --- |
| 6 phone photos | the identified face is the face shown in 6/6, all constrained; reprojection 0.8–2.9 px (FOV assumed 60°) |
| 5 phone videos (10 fps, 270 × 480, FOV assumed 50°) | pose shown ("tracking") in 92 / 84 / 97 / 88 / 85 % of frames. Upstream's detector, run independently on every frame, agrees with the tracked pose about which face is square-on in 515/530 frames (97 %). No false state-mismatch. Constrained reprojection median 1.7–2.8 px. Per frame median 10–17 ms, p95 52–58 ms (Node) |

**Physical webcam:** not tested by the implementer.

## Limitations

- **Experimental.** Real-camera angular accuracy is unmeasured; only synthetic ground truth exists.
- **Approximate intrinsics** (FOV guess, no distortion model). Wide-angle webcams with strong
  distortion will be less accurate.
- **Acquisition needs upstream's detector to find a face.** That works up to roughly 30–35° of tilt;
  beyond that only following continues. A cube shown edge-on from the start is not acquired.
- **Symmetric patterns.** A solved cube, or any face whose pattern repeats under rotation, is
  ambiguous square-on. It needs a tilt that shows a second face.
- **Obstruction.** Fingers over stickers reduce the evidence. Below 8 confirming stickers, following
  stops and the detector takes over.
- **Mid-turn layers** are not modelled: during a turn, tracking may become ambiguous or be lost.
- **One stream.** The Cube tab scanner and the Live Cube share the camera, one tab at a time.

## Next phase: layer-turn recognition (proposal)

Interfaces are in `src/live/moves.ts`.

1. Build a `CubeObservation` per frame from the stickers the tracker already measures: facelet →
   colour seen, plus hidden facelets.
2. Detect a turning layer: stickers of one layer leave their lattice positions consistently about
   one axis. Report a `PartialLayerTurn`; do not force a state.
3. When it settles, score the legal moves from the current state against the visible facelets
   (hidden ones count neither way). Confirm only with a clear margin over several frames
   (`ConfirmedMove`). Otherwise report an `UnknownMove`, mark the state unsynchronised, and offer a
   rescan or manual correction.
4. Add a turn-recorded fixture set from the user's own cube to measure confirmation and false-move
   rates before any move is applied automatically.

## Testing it with your cube

1. `npm run dev`, open the app, scan your cube on **Cube → Scan** (or paint it in **Edit**) until the
   status shows a valid cube.
2. Press **See it in Live Cube** (or open **Live Cube** and press **Load scanned cube**). The
   digital cube shows your exact stickers.
3. Press **Start camera**. Your 640 × 480 webcam settings are remembered from the scanner. Hold the
   cube so one face looks at the camera, then tilt it until a second face shows: the badge should
   say **Pose: constrained**.
4. Turn the whole cube slowly, then faster. Cover it, or move it out of view: the badge goes
   **stale**; bring it back to reacquire.
5. If the tilt looks exaggerated or too small, set the webcam's field of view under
   **Tracking → Debugging**. Typical values are 55–78°.
6. If something fails, use **Copy tracking report** and **Copy diagnostic report**, and look for
   `[CubeVision …]` console lines.
