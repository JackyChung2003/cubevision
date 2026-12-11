import { STICKER_COLOR_NAMES, STICKER_DISPLAY_HEX } from '../../lib/cube/colors';
import type { FaceDetection } from '../../lib/vision/types';
import { displayCellIndex } from './overlayGeometry';

interface FacePreviewProps {
  face: FaceDetection | null;
  /** Show the face as the (mirrored) preview shows it. */
  mirrored: boolean;
  size?: 'normal' | 'small';
}

/**
 * The nine stickers as a 3×3 grid: the large swatch is the raw measured colour, the chip is the
 * classified label. Ambiguous labels are outlined in amber.
 */
export function FacePreview({ face, mirrored, size = 'normal' }: FacePreviewProps) {
  const order = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => displayCellIndex(i, mirrored));
  return (
    <div className={`face-preview face-preview-${size}${face ? '' : ' face-preview-empty'}`} role="img" aria-label={face ? `Face colours: ${face.colors.join(' ')}` : 'No face'}>
      {order.map((k, slot) => {
        if (!face) return <div key={slot} className="face-cell face-cell-empty" />;
        const cell = face.cells[k];
        const label = face.labels[k];
        return (
          <div
            key={slot}
            className={`face-cell${label.ambiguous ? ' face-cell-ambiguous' : ''}`}
            style={{ background: `rgb(${cell.rgb.join(',')})` }}
            title={`Sticker ${k + 1}: ${STICKER_COLOR_NAMES[label.color]} (alt. ${STICKER_COLOR_NAMES[label.alternative]}, margin ${label.margin.toFixed(1)}) · raw RGB ${cell.rgb.join(', ')}`}
          >
            {size === 'normal' && (
              <span className="face-chip" style={{ background: STICKER_DISPLAY_HEX[label.color], color: label.color === 'W' || label.color === 'Y' ? '#111' : '#fff' }}>
                {label.color}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
