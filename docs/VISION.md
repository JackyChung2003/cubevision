# Computer vision

## 1. Reference evaluation (rubik_solver, MIT, read-only)

Files inspected: `src/vision/{grid,faceSearch,detect,follow,color,duplicate,tracker,homography,hungarian}.ts`,
`src/scan/readCube.ts`, `src/core/{orient,validate}.ts`, `demo/scan.ts`, `demo/vision.worker.ts`,
`tests/scan-real.test.ts`, `tests/fixtures/README.md` and fixture metadata, `README.md`, `LICENSE`.
(`src/vision/grid.ts` etc. exist; there is no separate stickerless module — stickerless support is
intrinsic to its search.)

**How it works**
- *Face search*: the frame is shrunk to ~160 px; integral images of r, g, b, r²+g²+b² and of an edge
  mask make the mean/variance of any window O(1). Every position × size (×1.12 steps) × rotation
  (−45°..45° in 9° steps) of a **square** 3×3 placement is scored: flat cells (low colour spread) and
  an "outline" (colour step just outside each of 12 outer cell edges). Best few are hill-climbed on
  the small then the full frame.
- *Model*: a similarity transform (centre, pitch, rotation). The homography is built from the square's
  corners, so it is effectively affine — no perspective.
- *Stickerless*: no gaps are required, only flat cells + outline. *Single sticker vs face*: a one-colour
  placement additionally needs "seams" (profile deviation across internal borders vs across cell
  middles). *Non-cube rejection*: ≥2 colours, outline on all 4 sides, ≤2 dark cells, size priors.
- *Colour*: sRGB→Lab (D65). Live preview uses HSV hue/saturation sectors with a red/orange boundary
  fitted to the largest hue gap among reddish stickers in view; pale reds read as overexposed orange.
  Whole-cube reading assigns centres one-to-one (Hungarian) and balances exactly 9 per colour.
  Robust sticker colour = densest Lab cluster ("most neighbours within ΔE 12"); centre read on a ring.
- *Temporal*: `FaceFollower` refines the previous placement (≈4 ms vs ≈25 ms full search) and re-searches
  every third frame or on colour change; `CaptureTracker` captures when raw Lab readings stay within
  ΔE 12 for 350 ms. Duplicates: same stickers in any rotation with small ΔE, centres named together.
- *Orientation/validation*: rotation search over 4⁶ face rotations, optionally pinned by neighbour
  strips; validity via colour counts, piece existence, twist, flip and permutation parity.
- *Testing*: real photos/videos (stickerless cube, overexposed stickered cube, negatives), replayed
  frame by frame; speed assertion < 150 ms/frame.

**Strengths**: no gap assumption (works stickerless); fast integral-image search; careful real-data tuning;
whole-cube balancing fixes ambiguous colours; strong real-footage test culture.
**Weaknesses**: square model — no perspective, tilted faces fit worse; exhaustive search cost grows with
resolution; heavy reliance on hand-tuned constants; ambiguous views between two faces can be captured;
nothing models partial visibility/occlusion beyond "one spoiled cell"; designed for *static capture*,
not continuous turn tracking (no per-layer motion model, no pose).

## 2. CubeVision detector (independent implementation)

Pipeline (`src/lib/vision`):

1. **Downscale** (box filter) to ≤ 320 px longest side (`image.ts`).
2. **Segment** (`segment.ts`): per-pixel Lab; a pixel is an *edge* if the ΔE step to any 4-neighbour
   exceeds 7; non-edge pixels are region-grown while within ΔE 13 of the region's running mean.
   Each region keeps area, centroid, second moments, bounding box and mean Lab.
3. **Sticker candidates** (`lattice.ts`): non-dark (L* ≥ 20), sticker-sized, not touching the frame,
   compact (moment-based ellipse fill ≥ 0.72, box fill ≥ 0.42, elongation ≤ 2.1).
4. **Lattice hypotheses**: every pair of nearby similar-sized candidates proposes a step `u` (with `v` = u
   rotated 90°) and six placements of the pair in the 3×3 grid. Each of the 9 predicted centres is
   *strong* (candidate centroid within 0.3 steps), *weak* (flat sticker-coloured region no larger than a
   face — merged same-colour stickerless cells) or *miss*. ≤ 1 miss allowed (logo, finger, glare).
5. **Tiling rejection**: same-size square candidates at the 12 positions just outside the grid on two
   opposite sides (or ≥ 5 overall) mean a regular pattern (keyboard, tiles), not a cube face.
   Foreshortened neighbouring cube faces do not count (they are elongated/smaller).
6. **Refinement**: least-squares **homography** from ≥ 6 matched centroids (perspective), otherwise an
   affine fit; iterated with re-matching. ≥ 4 separately matched stickers required. Shape plausibility:
   convex, corner angles 40°–140°, opposite sides within ×2.
7. **Verification on the full-resolution frame** (`measure.ts`): 7×7 sample lattice per cell (centre cell
   on a ring to skip logos), clipped-glare removal, Lab median + inliers (ΔE ≤ 14) → raw colour,
   spread (median ΔE), purity, glare share. Boundary: largest ΔE outward from each of the 12 outer cell
   edges. Structure: per internal border, colour contrast or a groove/gap deviation.
   Gates: ≥ 7/9 flat cells, < 2 dark cells, boundary on every side and ≥ 7/12 edges, single-colour
   faces only with internal structure.
8. **Classification** (`color.ts`), per face: white by relative chroma C/(L+10) < 0.20; hue sectors in
   Lab for Y/G/B; red vs orange on an axis `h + 0.35·(L − 55)` (orange is lighter than red under the
   same light) with the split moved into the largest gap between reddish stickers seen together.
   Every label carries its alternative and a margin; margins < 4.5° (hue) / 4 (chroma) are ambiguous.
9. **Status**: `detected` only if no doubt remains; otherwise `uncertain` with reasons (ambiguous
   colours, non-uniform cell, weak boundary, high residual, single colour, < 5 separated stickers,
   glare, mixed colours). `none` with the rejection reasons. `invalid-input` for bad buffers.
10. **Temporal stability** (`stability.ts`): same nine labels at about the same place for ≥ 4 frames
    and ≥ 250 ms → `stable`.

**Quality** (`QualityBreakdown`): boundary (edges/12), uniformity (flat cells/9), structure
(borders/12), colour certainty (mean min(1, margin / 9)), grid fit (1 − residual/0.25); overall =
geometric mean. All derived from measurements; nothing is a guessed percentage.

**Guided fallback** (`guided.ts`): samples the nine cells of a fixed centred guide. Always reported as
`guided`, drawn dashed and labelled "MANUAL GUIDE · not automatic detection".

### Differences from the reference
| | Reference | CubeVision |
| --- | --- | --- |
| Search | exhaustive square placements over position/size/rotation | segmentation → sticker regions → pairwise lattice voting |
| Geometry | similarity (square) | homography from matched centroids (perspective), affine fallback |
| Non-cube rejection | outline + colour count + seams | outline, flatness, region shape, **tiling continuation**, plausibility |
| Colour space for labels | HSV hue/saturation | CIE Lab hue/relative chroma + lightness-weighted red/orange axis |
| Robust colour | densest-cluster vote | median + inlier mean, explicit glare share |
| Confidence | margins | margins + documented 5-component quality score + explicit `uncertain` status |
| Temporal | follower + capture tracker | stateless detector + separate stabilizer (no tracking yet) |

## 3. Results

### Synthetic (unit tests, `npm test`)
Procedurally rendered faces: frontal, rotated ±25–40°, keystone perspective, stickerless, 60 px faces,
centre logo, glare, single colour; negatives: uniform, noise, gradient, tiling, checkerboard, single
square, colour bars, face cut by the frame edge. All pass. Synthetic success says nothing about real
cameras.

### Real images (`npm run test:real`, measured 2026-12-11 on the reference repo's fixtures, read in place)
`CUBEVISION_REAL_FIXTURES=<dir> npm run test:real`. Node 24 on the development laptop.

Photos, each shrunk so the face is 60/90/140/200 px wide (24 views per set):
- Stickerless cube (6 photos): **24/24 detected, 24/24 exact colours**, worst corner error 3.1 % of face width.
- Overexposed stickered cube (6 photos): 20 detected + 4 uncertain, corner error ≤ 2 %, but **0/24 exact
  colours** (38/54 stickers right): yellow is recorded as RGB ≈ (247, 251, 250), i.e. white. Not
  solvable per face; needs exposure control or whole-cube balancing.
- Negatives (10 views × 3 sizes): **0 false detections, 0 false uncertain**.

Five hand-held phone videos (stickerless cube turned continuously, 270×480, 10 fps, 702 frames):

| video | frames | detected | of which correct | uncertain | stable & correct | stable & wrong |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 139 | 77 | 74 | 30 | 45 | 0 |
| 2 (dim warm light) | 147 | 70 | 68 | 46 | 38 | 0 |
| 3 (low light) | 127 | 95 | 94 | 9 | 69 | 0 |
| 4 (nearly solved) | 139 | 55 | 55 | 19 | 42 | 0 |
| 5 (nearly solved) | 150 | 33 | 32 | 21 | 14 | 0 |

330 single-frame detections, 323 correct (97.9 %). The 7 wrong ones are transient views during cube
rotation where the grid straddles two faces; none of them survives the stability gate (208 stable
readings, 0 wrong). Detection time ≈ 7 ms/frame average, ≤ 21 ms worst (Node).

Browser check (headless Chrome, fake camera fed with 16 of those video frames at 270×480 / 10 fps):
the full camera → worker → overlay path ran at the feed's 10 fps with ≈ 10 ms detect time and ≈ 10 ms
grab-to-result latency. **No physical webcam has been tested yet.**

Tuning note: classifier boundaries were tuned on the same real data they are evaluated on (no
held-out set), so these numbers are optimistic for other cubes and lighting.

## 4. Known limitations
- Single cube, all frames from one stickerless cube model; stickered cubes only tested on one badly
  overexposed set. Real webcam behaviour is unverified.
- Strong white-balance shifts make orange/yellow and red/orange ambiguous; the detector then reports
  `uncertain` rather than guessing — but a face showing only red (no orange) in warm light can be
  mislabelled orange. No illuminant correction yet.
- Overexposure that clips yellow to white cannot be fixed per face.
- Solved (single-colour) stickerless faces form one region and are not detected; stickered ones are
  reported `uncertain`.
- During rotations, grids straddling two faces can appear for single frames (wrong colours, usually
  `uncertain`); only the stability flag filters them.
- Faces must be fully inside the frame; strong tilt (> ~45°) or heavy motion blur fails the region stage.
- Hands covering more than one sticker cause rejection.
- No tracking between frames: each frame is a full search (cheap at ≤ 320 px).
