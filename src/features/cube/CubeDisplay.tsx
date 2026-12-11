import { PlannedBadge } from '../../components/Badge';
import { Panel } from '../../components/Panel';

type Pt = [number, number];

/** Isometric projection of a cube face cell: face basis vectors `a`, `b` from `origin`. */
function cell(origin: Pt, a: Pt, b: Pt, i: number, j: number, inset = 0.06): string {
  const corners: [number, number][] = [
    [i + inset, j + inset],
    [i + 1 - inset, j + inset],
    [i + 1 - inset, j + 1 - inset],
    [i + inset, j + 1 - inset],
  ];
  return corners.map(([u, v]) => `${(origin[0] + u * a[0] + v * b[0]).toFixed(1)},${(origin[1] + u * a[1] + v * b[1]).toFixed(1)}`).join(' ');
}

const S = 34;
const COS = Math.cos(Math.PI / 6) * S;
const SIN = Math.sin(Math.PI / 6) * S;
const FACES: { origin: Pt; a: Pt; b: Pt; shade: string }[] = [
  { origin: [120, 20], a: [COS, SIN], b: [-COS, SIN], shade: '#3f3f46' },
  { origin: [120 - 3 * COS, 20 + 3 * SIN], a: [COS, SIN], b: [0, S], shade: '#2f2f35' },
  { origin: [120, 20 + 6 * SIN], a: [COS, -SIN], b: [0, S], shade: '#27272a' },
];

/**
 * The digital cube. Its logical state is not tracked yet, so every sticker is shown as unknown
 * (grey) rather than as a pretend-solved cube. The renderer will consume logical cube state, never
 * raw scanner output.
 */
export function CubeDisplay() {
  return (
    <Panel title="Digital Cube" className="cube-panel" meta={<PlannedBadge label="Not synchronised" />}>
      <div className="cube-stage">
        <svg viewBox="0 0 240 260" className="cube-svg" role="img" aria-label="Cube state unknown">
          {FACES.map((f, k) => (
            <g key={k}>
              {[0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => <polygon key={`${i}${j}`} points={cell(f.origin, f.a, f.b, i, j)} fill={f.shade} stroke="#18181b" strokeWidth="1.5" />))}
            </g>
          ))}
          <text x="120" y="250" textAnchor="middle" className="cube-caption">
            state unknown
          </text>
        </svg>
      </div>
      <p className="empty-note">Six-face scanning, virtual cube synchronisation and orientation tracking are planned for later tasks.</p>
    </Panel>
  );
}
