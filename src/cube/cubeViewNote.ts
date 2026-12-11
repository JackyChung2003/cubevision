/**
 * Keeps the Cube view's cubing.js viewer honest. That viewer can only show a cube by playing its
 * scramble, so until a scramble exists (solver still loading, generation pending) or while the cube
 * is invalid it would show a solved cube that is not the user's. It is dimmed instead, with the
 * reason. A valid cube can be opened at once in Live Cube, whose renderer draws the 54 stickers
 * directly and needs no scramble. A solved cube (standard colour scheme) is the one case where the
 * scramble-less viewer is already right.
 */
import { type CubeState, solvedState, statesEqual } from '../../upstream/rubik_solver/src/core/cube';
import { validate } from '../../upstream/rubik_solver/src/core/validate';

const note = () => document.getElementById('cv-player-note');
const player = () => document.getElementById('player');
const liveLink = () => document.getElementById('cv-btn-live');

/** The viewer's scramble no longer matches `state`: unless the cube is solved, dim it and say why. */
export function markViewerStale(state: CubeState, solverReady: boolean): void {
  if (statesEqual(state, solvedState())) {
    markViewerCurrent();
    return;
  }
  const valid = validate(state).ok;
  const text = !valid
    ? 'This cube is not valid yet, so the 3D view is empty. Fix the stickers listed above.'
    : solverReady
      ? 'The 3D view shows the cube once its scramble is generated. Open it in Live Cube to see this exact cube now.'
      : 'The solver is still loading; the scramble and 3D view follow. Open it in Live Cube to see this exact cube now.';
  const n = note();
  if (n) {
    n.textContent = text;
    n.hidden = false;
  }
  player()?.classList.add('cv-player-stale');
  liveLink()?.classList.toggle('hidden', !valid);
}

/** The viewer now plays the current cube's scramble. */
export function markViewerCurrent(): void {
  const n = note();
  if (n) n.hidden = true;
  player()?.classList.remove('cv-player-stale');
  liveLink()?.classList.remove('hidden');
}
