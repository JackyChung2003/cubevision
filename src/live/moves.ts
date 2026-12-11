/**
 * Interfaces for the next phase: recognising individual layer turns (R, U, F, …) and keeping the
 * logical cube state synchronised with the physical cube. Types only, plus documentation of the
 * intended algorithm. Nothing here is implemented yet, and the Live Cube does not claim to track
 * moves. Today it only detects that the cube no longer matches the loaded state
 * (`state-mismatch` event) and asks for a new scan.
 *
 * Planned pipeline (see docs/LIVE_TRACKING.md, "Next phase"):
 *   1. Each frame yields a CubeObservation: which facelets were seen with which colour, under
 *      which whole-cube pose (the current tracker already measures this for every visible sticker).
 *   2. While a layer is turning, its stickers leave their lattice positions: a PartialLayerTurn
 *      is reported (axis, layer, angle so far) instead of forcing the cube into a wrong state.
 *   3. When the stickers settle, every legal move from the current state (18 face turns, plus
 *      slices and wide turns if enabled) is scored against the observed facelets: LayerTurnCandidate.
 *      Only facelets actually visible count; hidden ones neither confirm nor refute (cf. RubikPI's
 *      approach, studied, not copied: GPL).
 *   4. A candidate becomes a ConfirmedMove only with enough visible evidence, a clear margin over
 *      the next candidate, and agreement over several frames. Otherwise the turn stays an
 *      UnknownMove, and the state is marked unsynchronised until a consistency check or rescan
 *      settles it (ConsistencyCheck / Resynchronisation).
 */
import type { Color, CubeState, FaceName } from '../../upstream/rubik_solver/src/core/cube';
import type { Quat } from './math';
import type { PoseQuality } from './estimate';

/** One frame's evidence about the physical cube. */
export interface CubeObservation {
  /** Capture time, ms (page clock). */
  t: number;
  /** Whole-cube orientation (display frame) and how sure it is. */
  orientation: Quat | null;
  quality: PoseQuality | null;
  /** Facelet index (0..53, upstream URFDLB order) → colour seen there; only visible, readable stickers. */
  seen: Map<number, Color>;
  /** Facelets predicted visible but unreadable (fingers, glare): neither evidence for nor against. */
  hidden: number[];
}

export type LayerAxis = 'x' | 'y' | 'z';

/** A layer caught mid-turn. */
export interface PartialLayerTurn {
  t: number;
  axis: LayerAxis;
  /** -1, 0 or 1 along the axis (0 = middle slice). */
  layer: -1 | 0 | 1;
  /** Signed angle turned so far, degrees. */
  angleDeg: number;
}

/** A legal move scored against observations. */
export interface LayerTurnCandidate {
  /** Move in upstream notation, e.g. "R", "U'", "F2". */
  move: string;
  /** Visible facelets that match / contradict the state after this move. */
  agree: number;
  disagree: number;
  /** Lead over the best other candidate. */
  margin: number;
}

export interface ConfirmedMove {
  kind: 'confirmed';
  move: string;
  /** When the turn started and settled. */
  start: number;
  end: number;
  /** Frames that supported it. */
  frames: number;
}

/** A turn happened (stickers moved) but which one is not known. */
export interface UnknownMove {
  kind: 'unknown';
  start: number;
  end: number;
  /** Faces involved if known (e.g. it happened on the face pointing away). */
  hiddenFace: FaceName | null;
  reason: string;
}

export type MoveEvent = ConfirmedMove | UnknownMove;

/** Does the logical state still explain what the camera sees? */
export interface ConsistencyCheck {
  t: number;
  /** Visible facelets compared, and how many disagree. */
  compared: number;
  disagree: number;
  synchronised: boolean;
}

/** How the state is brought back in line after an unknown move or a mismatch. */
export type Resynchronisation =
  | { kind: 'rescan' }
  | { kind: 'manual-correction'; state: CubeState }
  | { kind: 'search'; candidates: string[] };
