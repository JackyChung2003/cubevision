# Computer vision

Since Task 003, the scanner is rubik_solver's, used unchanged. It lives in
`upstream/rubik_solver/src/vision` and `src/scan`, and the page side is
`upstream/rubik_solver/demo/scan.ts`. Its design, measurements and limits are described by its
author in [upstream/rubik_solver/README.md](../upstream/rubik_solver/README.md) ("Notes"). In
short:

- **Detection:** a 3 × 3 placement whose cells are each one flat colour, with something else just
  outside all four sides. The search runs on a frame shrunk to 160 px, and a found face is then
  followed (`FaceFollower`).
- **Solved sides:** found by their outline and the seams between pieces. A white side is accepted
  only where a cube was seen in the last 4 s, or once it is the side still to come.
- **Capture:** happens when the reading holds steady, not the cube (`CaptureTracker`). Repeats are
  rejected (`findDuplicate`). Captured faces are passed back to the detector (`setKnown`).
- **Colours:** each cell's largest group of similar pixels, so logos and glare are ignored. The
  centre cell is read on a ring.
- **Whole-cube reading:** centres are matched one-to-one to colours, and references are refined
  from all 9 stickers of each colour. Faces are oriented by neighbour strips, or by searching all
  4,096 rotations (`readCube`).

## Measured on the upstream fixtures (inside CubeVision)

These are regression results on the fixtures upstream was tuned on, not independent accuracy.

- `npm run test:upstream-scan`: 46/46 pass in CubeVision, the same as in the original project.
  Inputs:
  - 2 photo sets at 7 sizes (stickerless and overexposed stickered);
  - cube-free views;
  - five hand-held videos replayed frame by frame.
- **Browser, through the real camera path** (Chrome fake camera, 270 × 480 at 10 fps):
  - CubeVision captured all six faces of each of the five videos.
  - It reconstructed the same valid cube as the original app on every video. Three videos have a
    solved white side, one has a large centre logo, and two are nearly solved.
  - It also matched on photo import and on video-file import (tests P1, P2, P4).

## Physical webcam

Not yet tested by the implementer. The previous physical tests (Tasks 001.1/001.2) showed the
product owner's webcam needs the 640×480 fallback, which CubeVision's camera layer provides
(docs/ARCHITECTURE.md).

## Retired CubeVision detector

Tasks 001 and 002 built an independent detector (segmentation, lattice and homography, Lab
classification, later plain-face seams and colour calibration). It was retired from the app in
Task 003 in favour of upstream's scanner, which already does free-hand six-face scanning. Its code
and results remain in Git history: Task 001 is on `main` / `feature/vision-foundation`; Task 002
is in `stash@{0}` on `feature/scanner-robustness`. Ideas from it, such as colour calibration and
measured feedback, may come back later as adapters around upstream's scanner.
