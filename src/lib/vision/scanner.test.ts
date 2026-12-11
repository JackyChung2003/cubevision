import { describe, expect, it } from 'vitest';
import { FaceScanner } from './scanner';
import { renderScene } from './testing/synthetic';

describe('FaceScanner (camera-independent session)', () => {
  const frame = renderScene({ width: 320, height: 240, face: { colors: ['G', 'B', 'R', 'W', 'Y', 'W', 'O', 'G', 'B'], center: [160, 120], size: 120 }, noise: 4 });
  const empty = renderScene({ width: 320, height: 240, background: [100, 100, 100], noise: 4 });

  it('produces timestamped observations that become stable over consecutive frames', () => {
    const scanner = new FaceScanner({}, { minFrames: 3, minDurationMs: 60, maxShiftPitches: 0.5 });
    const obs = [0, 40, 80].map((t, i) => scanner.process({ frameId: i + 1, timestampMs: t, image: frame, mode: 'automatic' }));
    expect(obs.map((o) => o.status)).toEqual(['detected', 'detected', 'detected']);
    expect(obs[2].timestampMs).toBe(80);
    expect(obs[2].stats).not.toBeNull();
    expect(obs[1].stability.stable).toBe(false);
    expect(obs[2].stability.stable).toBe(true);
    const lost = scanner.process({ frameId: 4, timestampMs: 120, image: empty, mode: 'automatic' });
    expect(lost.status).toBe('none');
    expect(lost.face).toBeNull();
    expect(lost.stability.frames).toBe(0);
  });

  it('labels guided readings as guided, never as detected', () => {
    const scanner = new FaceScanner();
    const o = scanner.process({ frameId: 1, timestampMs: 0, image: empty, mode: 'guided', guideShare: 0.5 });
    expect(o.status).toBe('guided');
    expect(o.face?.source).toBe('guided');
    expect(o.stats).toBeNull();
  });
});
