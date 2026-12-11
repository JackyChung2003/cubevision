import { STICKER_DISPLAY_HEX } from '../../lib/cube/colors';
import { centredGuide } from '../../lib/vision/guide';
import type { FaceObservation } from '../../lib/vision/types';
import { displayPoint, polygonPoints } from './overlayGeometry';

interface ScanOverlayProps {
  observation: FaceObservation | null;
  mirrored: boolean;
  guideShare: number;
}

/**
 * Face boundary, sampling regions and labels drawn in frame coordinates. The SVG uses the same
 * aspect handling as the video (object-fit: contain ↔ xMidYMid meet), so it stays aligned when the
 * panel is resized.
 */
export function ScanOverlay({ observation, mirrored, guideShare }: ScanOverlayProps) {
  if (!observation) return null;
  const { width: w, height: h, face, mode } = observation;
  const stroke = observation.status === 'detected' ? 'var(--green)' : 'var(--amber)';
  const pitch = face?.geometry.pitch ?? Math.min(w, h) / 10;
  const fontSize = Math.max(8, Math.min(18, pitch * 0.32));
  return (
    <svg className="scan-overlay" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      {mode === 'guided' && (
        <g>
          <polygon points={polygonPoints(centredGuide(w, h, guideShare), w, mirrored)} fill="none" stroke="var(--amber)" strokeWidth={Math.max(1.5, w / 320)} strokeDasharray="6 4" />
          {(() => {
            const [x, y] = displayPoint(centredGuide(w, h, guideShare)[0], w, mirrored);
            return (
              <text x={mirrored ? x - 4 : x + 4} y={y - 6} textAnchor={mirrored ? 'end' : 'start'} className="overlay-text" fontSize={Math.max(9, w / 40)} fill="var(--amber)">
                MANUAL GUIDE · not automatic detection
              </text>
            );
          })()}
        </g>
      )}
      {face && (
        <g>
          {face.source === 'automatic' && <polygon points={polygonPoints(face.geometry.corners, w, mirrored)} fill="none" stroke={stroke} strokeWidth={Math.max(1.5, w / 300)} strokeLinejoin="round" />}
          {face.cells.map((cell) => (
            <polygon key={`q${cell.index}`} points={polygonPoints(cell.sampleQuad, w, mirrored)} fill="none" stroke="rgba(255,255,255,0.75)" strokeWidth={Math.max(0.75, w / 640)} />
          ))}
          {face.cells.map((cell) => {
            const [x, y] = displayPoint(cell.center, w, mirrored);
            const label = face.labels[cell.index];
            return (
              <g key={`l${cell.index}`}>
                <circle cx={x} cy={y} r={fontSize * 0.75} fill={STICKER_DISPLAY_HEX[label.color]} stroke={label.ambiguous ? 'var(--amber)' : 'rgba(0,0,0,0.6)'} strokeWidth={label.ambiguous ? 2 : 1} />
                <text x={x} y={y} textAnchor="middle" dominantBaseline="central" className="overlay-label" fontSize={fontSize} fill={label.color === 'W' || label.color === 'Y' ? '#111' : '#fff'}>
                  {label.color}
                </text>
              </g>
            );
          })}
        </g>
      )}
    </svg>
  );
}
