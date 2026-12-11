import { describe, expect, it } from 'vitest';
import { applyMoves, solvedState } from '../../upstream/rubik_solver/src/core/cube';
import { currentCube, currentValidCube, publishCube, subscribeCube } from './cubeStateStore';

describe('cube state store', () => {
  it('publishes complete, validated copies and keeps the last valid cube', () => {
    const seen: string[] = [];
    const off = subscribeCube((s) => seen.push(`${s.view}:${s.valid}`));
    const scrambled = applyMoves(solvedState(), "R U R' F2 D");
    publishCube('solve', scrambled, 'scramble', "R U R' F2 D");
    const valid = currentValidCube()!;
    expect(valid.facelets).toHaveLength(54);
    expect(valid.valid).toBe(true);
    expect(valid.scramble).toBe("R U R' F2 D");

    // A copy: later changes to the caller's state do not leak in.
    scrambled.U[0] = 'Y';
    expect(currentValidCube()!.state.U[0]).not.toBe('Y');

    const broken = solvedState();
    broken.U[0] = 'Y';
    publishCube('cube', broken, 'manual');
    expect(currentCube()!.valid).toBe(false);
    expect(currentCube()!.errors.length).toBeGreaterThan(0);
    expect(currentValidCube()!.view).toBe('solve');

    // The same cube again from the same view is not re-announced.
    publishCube('cube', broken, 'manual');
    expect(seen).toEqual(['solve:true', 'cube:false']);
    off();
  });
});
