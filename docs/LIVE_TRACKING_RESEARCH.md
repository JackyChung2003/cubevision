# Live tracking: reference research (Task 004)

All six reference repositories were read locally and left unmodified. Licences were checked in
the files themselves. **No code was copied from any of them for Task 004.** CubeVision's Live Cube
code is original; the vendored rubik_solver modules it calls are listed in UPSTREAM.md. Ideas
taken from GPL/AGPL projects are general techniques, reimplemented independently.

| Repository | Licence (verified in) | Code reuse allowed in CubeVision (MIT) |
| --- | --- | --- |
| rubik_solver | MIT, `LICENSE` | yes, with attribution: already vendored |
| RubikPI | GPL-3.0-or-later: `pyproject.toml` (`license = { text = "GPL-3.0-or-later" }`), header of `rubikpi/tracker.py`; no LICENSE file | **no**: ideas only |
| cubed-core | AGPL-3.0-only: `LICENSE`, `pyproject.toml`, `docs/LICENSING.md`; models and datasets separately licensed | **no**: ideas only; no data or models used |
| rubiks_cube_3dcv | **none stated**: no LICENSE file, nothing in `README.md` or source headers | **no**: all rights reserved by default |
| Rubik-cube-3d | MIT, `LICENSE` ("Copyright (c) 2026 shiara arauzo") | yes, with attribution: nothing was needed |
| Rubik-Cube-Wizard | GPL-3.0: `Rubik Solver/License.txt`, source headers "or any later version" | **no**: ideas only |

## rubik_solver (vendored upstream)

**Files studied:**
- `src/vision/detect.ts`, `faceSearch.ts`, `grid.ts`, `follow.ts`, `homography.ts`, `color.ts`
- `src/scan/readCube.ts`, `src/core/cube.ts`, `orient.ts`, `validate.ts`
- `demo/scan.ts`, `main.ts`, `solve.ts`, `vision.worker.ts`
- `src/cube/cubeStateStore.ts` (CubeVision's own)

**Findings:**
- **Cube representation.** `CubeState` holds 54 stickers in URFDLB order, row by row, in Kociemba
  conventions.
  - `STICKERS` / `FACE_FRAMES` give every facelet a 3D position and normal: +X → R, +Y → U, +Z → F.
  - `applyMoves` / `applyMovesToArray` is a sticker-permutation move engine built from that
    geometry.
  - The Live Cube uses exactly this; there is no second cube model.
- **Detection.** `detectFace` / `FaceFollower.detect` return one face (`FaceReading`): its four
  corners from a **square** fit (`Placement` = centre, pitch, turn), a grid → image homography
  derived from that square, nine sticker colours (RGB / Lab / named), `found`, `plain`, `strip`.
  - The square fit is deliberate: it is what reads colours reliably.
  - It carries no perspective, i.e. no tilt. Upstream's README notes that a strongly tilted face is
    read less reliably.
  - On synthetic views, 48 of 60 poses with up to 30° yaw / 25° pitch / 20° roll were detected.
- **Following.** `FaceFollower` refines the previous placement (about 4 ms) and does a full search
  every third frame or when colours change (about 25 ms). It also holds the "white face only in
  context" and "known faces" logic.
  - The Live Cube runs its **own** `FaceFollower` in its own worker, so the scanner's state is
    never touched.
- **Neighbour strips** (`sampleStrip`) read three stickers of an adjacent side. The Live Cube
  instead samples every predicted sticker of the adjacent faces from the full pose, which is more
  general.
- **Six-face reconstruction.** `readCube` matches centres, classifies balanced, then
  `assemble()` finds rotations by strips or by searching 4,096 combinations.
- **Viewer.** cubing.js `twisty-player` shows a cube only by playing an algorithm (setup +
  alg). It has no input for a facelet state or a continuous orientation. Hence a dedicated
  renderer.
- **Cube-tab hand-off bug (reported).** `main.ts` generated the scramble after a scan only if the
  solver worker was already ready. When the sixth face arrived first, the scramble stayed "—" and
  the viewer kept showing a solved cube. This was reproduced in the browser. It also happened for an
  invalid reading, where no scramble is possible. Fixed (see PROGRESS.md, Task 004).

## RubikPI (GPL-3.0-or-later: studied, not copied)

**Files studied:** `rubikpi/tracker.py`, plus `pyproject.toml`, `README.md` and `CLAUDE.md` for
the licence.

- **Follow Me / move recognition:** `FollowTracker.observe`, `best_match`, `visible_face`
  (`tracker.py` l. 120–274).
  - The known cube state is the reference. The centre of the face in view tells which side faces
    the camera.
  - The observed face is compared with the state after each candidate face turn, in all four grid
    rotations.
- **Frame changes and confidence:** `FollowTracker.steady` smooths readings. A move is accepted
  after three agreeing readings, or five when the margin is weak. `_unchanged` separates "nothing
  happened" from a move.
- **Obstruction:** `agreement` skips unreadable stickers. `MIN_KNOWN = 6` stickers are needed;
  otherwise the user is asked to clear their fingers. Hidden stickers are never counted as wrong.
- **Hidden moves:** `is_hidden(face, move)`: a turn of the face pointing away is unobservable and
  is not credited. There is no recovery of arbitrary unknown moves.
- **Limitations:** a single face; no 3D pose; Python.
- **Adopted (as ideas):**
  - the known state as the hypothesis;
  - visible-only evidence;
  - margins and multi-frame agreement before confirming;
  - abstaining when evidence is weak.

  These shape `src/live/moves.ts` and the `state-mismatch` check.

## cubed-core (AGPL-3.0-only: studied, not copied; no data or models used)

**Files studied:**
- `detect/trellis_tracker.py` (`_gen_orientations`, `track_2pass`, `run_transition`,
  `reconstruct_with_rotations`, `faithful_reconstruct`)
- `detect/move_detector.py` (`generate_candidates`, `score_face`, `find_best_rotation`)
- `detect/scrub_decode.py`
- `docs/DECODER_INTERNALS.md`, `docs/LICENSING.md`, `docs/TRAIN_TRACKER.md`, `models/README.md`
- `pyproject.toml`, `LICENSE`

**Findings:**
- **Continuous tracking and orientation:** a trellis / beam search over cube states that carries
  all 24 whole-cube orientations explicitly.
- **Legal state search and move decoding:** candidate next states (depth 1–2) are scored against
  observed Lab colours (`move_detector.py`). Rotations are reconstructed after the search.
- **Uncertain observations:** `scrub_decode.py` refines bounded windows, with conservative
  abstention and "rescue".
- **Video reconstruction:** offline, from per-frame reads (`scripts/geo_read.py` bridges video to
  reads).
- **Models:** ONNX pose and alignment models, plus a NumPy read-trust model.
  - Weights are hosted separately under their own terms.
  - The read pipeline requires CUDA / ONNX Runtime CUDA.
  - No browser real-time figures were found.
- **Browser-feasible ideas:**
  - explicit discrete-orientation hypotheses;
  - scoring candidate states against visible colours;
  - beam search with abstention.
- **Not feasible:** the CUDA models, or offline scrub decoding at frame rate.
- **Adopted (as ideas):**
  - candidate scoring against the known state (identity × rotation × planar flip in
    `estimate.ts`);
  - abstaining as "ambiguous" instead of guessing.

## rubiks_cube_3dcv (no licence stated: studied, not copied)

**Files studied:** `cube_callibration.py`, `pose_estimation.py`, `plane_tracker.py`,
`plane_tracker_wkalman.py`, `kalman_filter.py`, `ar_obj_wtrain.py`, `README.md`.

- **Calibration:** `cube_callibration.py` segments HSV colour ranges. It is **not** a camera
  intrinsics calibration: there is no chessboard and no `calibrateCamera` call.
- **PnP:** `estimate_pose` calls `cv2.solvePnP` on the four corners of a planar target.
  - The focal length comes from a UI trackbar (`fx = 0.5 + trackbar/50`).
  - There is no distortion model, and the units are arbitrary.
- **Plane tracking:** ORB features + FLANN + RANSAC homography on a textured target that the user
  selects.
- **Kalman:** `IP_KF` filters each image corner independently, state `[x, vx, y, vy]`,
  `dt = 0.001`. There is no rotation filtering.
- **Conventions and ambiguity:** image-like axes; the planar pose ambiguity is not handled.
- **Limitations:** a planar textured target, not a cube; no markerless cube pose.
- **Adopted:** only the general lesson. A focal length you cannot measure must be exposed as an
  adjustable, clearly approximate value: the Live Cube's FOV setting.

## Rubik-cube-3d (MIT: studied; nothing copied)

**Files studied:**
- `src/cube/CubeView.ts`, `FaceletMap.ts`, `MoveEngine.ts`
- `src/render/OrbitCam.ts`, `Renderer.ts`, `Scene.ts`
- `src/app/App.ts`
- `src/cv/HandTracker.ts`, `gestures/HandRotation.ts`, `TwoHandController.ts`
- `package.json`, `LICENSE`

**Findings:**
- **Rendering:** Three.js ^0.169. 27 cubies built from `RoundedBoxGeometry` (0.96, bevel 0.06),
  with rounded sticker shapes at 0.84, each with its own material.
- **Layer turns:** `MoveEngine` is a FIFO queue. It reparents a layer's cubies under a pivot
  (`attach`), slerps the pivot, then `snapBack` rounds positions.
  - It does not snap orientations.
  - The logical model updates after the animation.
- **Whole-cube rotation:** eased Euler `rotation.x/y` driven by **MediaPipe hand gestures**
  (`HandTracker`, `TwoHandController`). That is gesture control, **not** tracking of a physical
  cube.
- **Camera:** `TrackballControls`.
- **Cleanup gaps:** the RAF loop is not cancelled, controls are not disposed, and some geometries
  and materials are not disposed.
- **Adopted (independently written):**
  - separate cubies, so layers can later turn about a pivot;
  - a logical state that stays the authority;
  - one quaternion on the cube root for pose;
  - orbit controls that move only the view camera;
  - full disposal.

## Rubik-Cube-Wizard (GPL-3.0: studied, not copied)

**Files studied:** `Rubik Solver/src/org/ar/rubik/CubePoseEstimator.java`,
`CameraCalibration.java`, `ImageRecognizer.java`, `Rhombus.java`, `AppStateMachine.java`,
`KalmanFilter.java`, `ColorRecognition.java`, `gl/GLRenderer.java`, plus `License.txt` and
`README.txt`.

- **Geometry detection:** Android, OpenCV and OpenGL ES. Canny → contours → quadrilaterals
  (`Rhombus.qualify`) → a 3 × 3 face of sticker rhombi. A stickered cube is required.
- **Pose:** `CubePoseEstimator.poseEstimation` calls `Calib3d.solvePnP` on observed tile centres
  against 3D tile centres of one face (cube edge = 2 units). More than four tiles are needed.
- **Intrinsics:** `CameraCalibration` derives focal lengths from the Android-reported field of view
  (`f = width / (2·tan(fov/2))`) and puts the principal point at the centre, with no distortion.
  The README lists missing real calibration as an open issue.
- **AR and recovery:** a 12-state Kalman filter (pose and rates). `GLRenderer` overlays the cube
  and arrows. Recovery happens by re-recognising a face; competing PnP solutions are not handled.
- **Adopted (as ideas):**
  - focal length from an approximate field of view;
  - sticker-centre correspondences for PnP;
  - re-acquisition from a fresh detection.

## What CubeVision built from this (original code)

| Concern | CubeVision approach | Where |
| --- | --- | --- |
| Perspective geometry | Sticker-centroid refinement plus a homography, kept separate from the scanner. A plain-face outline handles one-colour stickerless sides | `src/live/refine.ts` |
| Pose | Planar decomposition → both flip candidates → Levenberg–Marquardt on all correspondences, then a joint multi-face fit | `src/live/pose.ts`, `estimate.ts` |
| Identity and ambiguity | Centre colour plus pattern against the known state; every tied rotation and flip scored by sampling the predicted neighbouring stickers; constrained / estimated / ambiguous | `estimate.ts` |
| Continuity | Model-based following from the last pose (no detector), iterated three times. The detector re-checks every 6th frame | `estimate.ts trackPose`, `tracker.ts` |
| Filtering | Time-aware quaternion slerp. Two agreeing measurements to start; jumps confirmed by three frames; stale after 400 ms | `tracker.ts PoseFilter` |
| Rendering | Three.js (shared with cubing.js), 26 cubies, colours from `CubeState`, one quaternion, an orbit control that moves only the view | `src/live/renderer.ts`, `orbit.ts` |
| Moves (future) | Interfaces only, plus the state-mismatch check | `src/live/moves.ts` |
