/**
 * The cube state currently set up in the app, for consumers outside the upstream views (a future
 * CubeVision 3D renderer, diagnostics, tests).
 *
 * Published by the adapted upstream Cube view (demo/main.ts: scanned, painted or random cube) and
 * Solve view (demo/solve.ts: typed scramble or painted cube). Every snapshot is a complete 54-sticker
 * state with its validation result; nothing here infers unseen stickers, and it is not a live
 * physical pose — it changes only when the user sets up a cube.
 */
import type { CubeState } from '../../upstream/rubik_solver/src/core/cube';
import { validate } from '../../upstream/rubik_solver/src/core/validate';

export type CubeView = 'cube' | 'solve';

export interface CubeSnapshot {
  /** 54 colour letters (W Y G B R O) in URFDLB face order, each face row by row — upstream's encoding. */
  facelets: string;
  /** Upstream's structured state (per face, 9 stickers). A copy: mutating it changes nothing. */
  state: CubeState;
  /** Physically valid (counts, pieces, twist, flip, parity): upstream `validate`. */
  valid: boolean;
  errors: string[];
  /** Which view published it. */
  view: CubeView;
  /** How the cube was set up, as the view knows it. */
  origin: 'scan' | 'manual' | 'scramble';
  /** The scramble that produces it, when it was typed or generated in the Solve view. */
  scramble: string | null;
  /** Date.now() at publication. */
  at: number;
}

const FACES = ['U', 'R', 'F', 'D', 'L', 'B'] as const;

let latest: CubeSnapshot | null = null;
let latestValid: CubeSnapshot | null = null;
const listeners = new Set<(s: CubeSnapshot) => void>();

export function publishCube(view: CubeView, state: CubeState, origin: CubeSnapshot['origin'], scramble: string | null = null): void {
  const copy = Object.fromEntries(FACES.map((f) => [f, [...state[f]]])) as CubeState;
  const facelets = FACES.map((f) => copy[f].join('')).join('');
  if (latest && latest.facelets === facelets && latest.view === view && latest.origin === origin && latest.scramble === scramble) return;
  const v = validate(copy);
  const snap: CubeSnapshot = { facelets, state: copy, valid: v.ok, errors: v.ok ? [] : [...v.errors], view, origin, scramble, at: Date.now() };
  latest = snap;
  if (snap.valid) latestValid = snap;
  listeners.forEach((l) => l(snap));
}

/** The last cube set up in either view (valid or not). */
export function currentCube(): CubeSnapshot | null {
  return latest;
}

/** The last physically valid cube. */
export function currentValidCube(): CubeSnapshot | null {
  return latestValid;
}

export function subscribeCube(listener: (s: CubeSnapshot) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
