# Feature parity with rubik_solver (Task 003)

The reference is the original app at commit `74b66ff`, run as a production build, which is what its
live demo serves. Each line says how parity was established. A feature is not marked as matching
because a button exists.

| Mark | Meaning |
| --- | --- |
| **B=** | Browser parity: same input given to CubeVision and the original app in headless Chrome, with identical results (test id in `tests/e2e/app.e2e.ts`) |
| **B** | Checked in the browser in CubeVision; not compared side by side |
| **U** | Covered by upstream's own tests, run unchanged inside CubeVision: 309 unit tests, plus 46 real-photo and real-video tests (`npm run test:upstream-scan`) |
| **C** | Upstream code unchanged and present in the UI, but not individually exercised |
| **Phys** | Needs the product owner's physical webcam and cube; not yet tested |

Inputs used:
- the upstream fixtures, read in place: 6 stickerless photos, 5 hand-held videos played through
  Chrome's fake camera, and the same video recorded to WebM for file import;
- an original synthetic clip, for the camera-lifecycle checks.

## Scanner (Cube tab, Scan)

| Feature | Status | Evidence |
| --- | --- | --- |
| Face detection anywhere in the frame | B=, U | P2 on all 5 videos: same cube as upstream. U: "finds the face at every size, in the right place" |
| Nine sticker colours read automatically | B=, U | P1/P2: every face seen in the photos and videos appears in the reconstructed cube |
| Automatic capture once the reading is steady | B= | P2: six captures from a moving hand-held video, no clicks |
| Free-hand scanning (cube not held still) | B=, U | P2 on all 5 videos; U: free-hand video replays |
| Any face order | B= | Photos and videos show the faces in different orders |
| Any face rotation; orientation reconstruction | B=, U | Review text "Each face's rotation was worked out by trying all 4,096 combinations", identical to upstream |
| Six captured-face slots | B= | P2: 6 filled slots |
| Duplicate faces rejected | B=, U | Video 2 shows the orange face long enough to be read twice and video 5 shows green twice; both give the same valid cube as upstream. U: "a face read twice … counts as a repeat" |
| Solved (one-colour) faces | B=, U | Videos 2, 4 and 5 have a solved white side: same cube as upstream (`WWWWWWWWW…`) |
| Previously scanned faces guide the detector (`setKnown`) | B=, U | Videos 4 and 5 (near-solved) only complete with it (upstream notes). U: "without the scanned faces … the white side is missed". CubeVision resends the known faces after a worker restart |
| White face accepted only in context | U | "a white square is not taken for a face when no cube was seen before it" |
| Centre logos ignored | B=, U | Stickerless photos (embossed logo), video 4 (large logo) |
| Glare and reflections | B=, U (partly) | Video 2 (dim light, reflection in a window): same cube. Not separately measured |
| Neighbour strips | U, C | U: "neighbour strips on every face give one answer with no search". In these browser runs the strips were not used (review text says the rotation search ran) |
| Whole-cube balanced colour reading, exactly 9 of each colour | B=, U | Every run validates (9 per colour, physically possible) |
| Review screen and summary | B= | P1/P2: identical review text |
| "Next possibility" (several readings fit) | C | No fixture produces more than one possibility |
| Manual correction (paint stickers), with validation messages | B= | P5: same error list as upstream |
| Rescan one face (tap a captured face) | B= | P5: 5 faces remain and the review is withdrawn |
| Clear faces (restart scanning) | B= | P5 |
| Complete cube validation | B=, U | P5. U: "impossible cubes are rejected with a clear message" |
| Photo import (several photos) | B= | P1 |
| Video import | B= | P4: a WebM of the hand-held clip gives the same cube as upstream |
| Turn hints (x / y arrows towards a missing face) | U, B | U: turnHint tests. Seen in the status line in CubeVision ("Roll the cube up ↑ (x)") |
| Stop / Restart camera | B | A, D, E |
| Beep and vibration on capture; replay a finished video by tapping | C | Unchanged |
| Hand-off to Edit, then Generate scramble | B= | P1/P2: identical scramble |
| Camera: device choice | **CubeVision addition** | Upstream has none (it asks for the rear camera). E: switching camera restarts cleanly |
| Camera: 640×480 fallback, remembered working settings, compatibility mode, Camera-only mode, Retry, diagnostics | **CubeVision addition**, B | B, C, H, plus unit tests |
| Camera and vision-worker failure isolation | **CubeVision addition**, B | F (worker cannot be created), G (worker crashes) |
| Physical webcam | **Phys** | Not tested by the implementer |

## Solve tab

| Feature | Status | Evidence |
| --- | --- | --- |
| Scan a physical cube, then "How to solve it" | B= | P1/P2: same plan as upstream; every step applied in turn solves the scanned cube |
| Enter colours manually (Edit cube) | B= | P6: an impossible cube is explained (same messages) and not solved |
| Enter a scramble (Apply) | B= | P6: same plan as the link with that scramble |
| Random cube | B | P6: 20-move scramble, plan solves it |
| Cube passed in the link (`#solve&cube=` / `&scramble=`) | B= | P1/P2 hand-off, test I |
| Cross, optimal cross | B=, U | P6 default; U: cfop tests (150 random cubes) |
| Cross colour selection (one or several) | B=, U | P6 "crossColors=all"; U: "more cross colours never make the solve worse" |
| Advanced cross (XCross) | B=, U | P6 "cross=advanced" |
| Standard F2L: four pairs, front-right / front-left algorithms, SpeedCubeDB case numbers and descriptions | B=, U | P6 step cards: case, hint and tips identical to upstream |
| Advanced F2L: best pair order, any slot, pseudo-slotting, wide / slice moves, move-cost model | B=, U | P6 "f2l=advanced"; U: advanced F2L and move-cost tests |
| Full OLL / 2-look OLL; full PLL / 2-look PLL; AUF | B=, U | P6 "oll=full", "pll=full", default 2-look |
| Step 0: inspection orientation, bottom and front colours, starting grip | B=, U | P6 step cards; U: "step 0 holds the cube so that the cross and the XCross need few regrips and B turns" |
| Regrip instructions in the cross | B=, U | P6 step cards |
| OLL / PLL recognition, two-side PLL read, headlights and bars | B=, U | P6 step cards (tips); U: pllRecog tests |
| Algorithm notation, per-step moves, move counts | B= | P6 plans and move chips |
| Solver settings and their persistence (`learn.settings.v1`) | B= | P3: same methods, settings, options and defaults as upstream; a change survives a reload |
| Setting chips with quick-change pop-ups | C | Present; not individually exercised |
| Beginner method (cross colour; Standard / Faster for each step) | B=, U | P6 "method=beginner" and "beginner, cross Y, all faster"; U: beginner tests |
| 3D viewer (cubing.js) and playback: Play / Pause, whole solve, step by step, next step | B= | P2: playback advances, step mode, next step |
| Previous / next move, previous step, "Repeat this step", "Highlight this step's pieces", tap a move to jump, copy solution | C | Unchanged |

## Rest of the original app

The Learn, Algorithms and Timer tabs, the language picker (9 languages) and the guided tour come
with the upstream shell **unchanged**. They were not in Task 003's scope: they are not
parity-verified and have no CubeVision changes. Their upstream unit tests (learn, algs, timer)
pass.

## Known differences from the original app

- **Cube tab hand-off (Task 004):**
  - If six faces are read before the solver worker is ready, CubeVision still generates the
    scramble once it is. Upstream leaves it empty, with a solved cube in its viewer.
  - While the scramble viewer does not show the current cube (no scramble yet, or an invalid cube),
    it is dimmed and says why.
  - "See it in Live Cube" shows a valid cube immediately.
- **Live Cube tab (Task 004):** a CubeVision addition between Solve and Learn
  (docs/LIVE_TRACKING.md). It does not change upstream's views.
- **Camera start:** upstream makes one `getUserMedia` request (rear camera, 1280×720 ideal).
  CubeVision tries the remembered working configuration first, then 1280×720 @ 30 fps, then
  640×480, then no constraints. It counts the camera as started only after a video frame, and it
  adds a camera picker, resolution and frame rate, compatibility mode, Camera-only mode, Retry and
  diagnostics.
- **Vision worker:** upstream waits forever for a worker that stopped answering. CubeVision replaces
  a crashed or hung worker (up to 3 times a minute), then reports the failure and offers "Retry
  detection". The camera keeps running.
- **Dev mode:** upstream's dev server (on its locked Vite 8.3.8) fails to load the solver. CubeVision
  also fixes the pre-bundled cubejs, so `npm run dev` works.
- **Branding:** CubeVision name, favicon and title suffix, footer links to CubeVision, attribution and
  licences.
- **Text:** the CubeVision camera controls are in English only; everything from upstream keeps its 9
  translations.
