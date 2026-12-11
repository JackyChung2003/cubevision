import { STICKER_DISPLAY_HEX } from '../../lib/cube/colors';
import type { FaceDetection } from '../../lib/vision/types';

/** Per-sticker raw measurements next to the assigned labels. */
export function StickerTable({ face }: { face: FaceDetection }) {
  return (
    <table className="data-table sticker-table">
      <thead>
        <tr>
          <th>#</th>
          <th>Raw RGB</th>
          <th>L* a* b*</th>
          <th>Spread</th>
          <th>Purity</th>
          <th>Glare</th>
          <th>Label</th>
          <th>Margin</th>
        </tr>
      </thead>
      <tbody>
        {face.cells.map((c) => {
          const l = face.labels[c.index];
          return (
            <tr key={c.index}>
              <td>{c.index + 1}</td>
              <td>
                <span className="swatch" style={{ background: `rgb(${c.rgb.join(',')})` }} />
                {c.rgb.join(', ')}
              </td>
              <td>{c.lab.map((v) => v.toFixed(0)).join(' ')}</td>
              <td className={Number.isFinite(c.spread) && c.spread > 8 ? 'text-warning' : undefined}>{Number.isFinite(c.spread) ? c.spread.toFixed(1) : '—'}</td>
              <td className={c.purity < 0.6 ? 'text-warning' : undefined}>{c.purity.toFixed(2)}</td>
              <td className={c.glare > 0.3 ? 'text-warning' : undefined}>{c.glare.toFixed(2)}</td>
              <td>
                <span className="swatch" style={{ background: STICKER_DISPLAY_HEX[l.color] }} />
                {l.color}
                <span className="muted"> / {l.alternative}</span>
              </td>
              <td className={l.ambiguous ? 'text-warning' : undefined}>{l.margin.toFixed(1)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
