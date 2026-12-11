import { Badge } from '../../components/Badge';
import { Panel } from '../../components/Panel';
import type { ObservedFrame } from './useFaceScanner';
import { FacePreview } from './FacePreview';
import { FrameCanvas } from './FrameCanvas';
import { ScanOverlay } from './ScanOverlay';
import { StickerTable } from './StickerTable';
import { observationLabel, observationTone } from './status';

export interface Capture extends ObservedFrame {
  id: number;
  capturedAt: Date;
}

interface CapturePanelProps {
  captures: Capture[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  onClear: () => void;
  mirrored: boolean;
  guideShare: number;
}

/** Frozen frames for inspection. Captures stay in memory only and are lost on reload. */
export function CapturePanel({ captures, selectedId, onSelect, onClear, mirrored, guideShare }: CapturePanelProps) {
  const selected = captures.find((c) => c.id === selectedId) ?? captures[captures.length - 1] ?? null;
  return (
    <Panel
      title="Captured Faces"
      className="capture-panel"
      meta={
        <>
          <span className="muted">{captures.length} in memory · six-face assembly planned</span>
          {captures.length > 0 && (
            <button type="button" className="btn btn-ghost btn-small" onClick={onClear}>
              Clear
            </button>
          )}
        </>
      }
    >
      {captures.length === 0 ? (
        <p className="empty-note">No captures yet. When a face is detected, press Capture (or C) to freeze it for inspection.</p>
      ) : (
        <div className="capture-layout">
          <div className="capture-list">
            {captures.map((c) => (
              <button key={c.id} type="button" className={`capture-item${selected?.id === c.id ? ' active' : ''}`} onClick={() => onSelect(c.id)}>
                <FacePreview face={c.observation.face} mirrored={mirrored} size="small" />
                <span className="capture-meta">
                  <span>#{c.id}</span>
                  <Badge tone={observationTone(c.observation)}>{c.observation.status}</Badge>
                </span>
              </button>
            ))}
          </div>
          {selected && (
            <div className="capture-inspector">
              <div className="capture-frame" style={{ aspectRatio: `${selected.pixels.width} / ${selected.pixels.height}` }}>
                <FrameCanvas pixels={selected.pixels} mirrored={mirrored} />
                <ScanOverlay observation={selected.observation} mirrored={mirrored} guideShare={guideShare} />
              </div>
              <div className="capture-details">
                <div className="capture-heading">
                  <Badge tone={observationTone(selected.observation)} dot>
                    {observationLabel(selected.observation)}
                  </Badge>
                  <span className="muted">
                    {selected.capturedAt.toLocaleTimeString()} · frame {selected.observation.width}×{selected.observation.height} · quality {selected.observation.face?.quality.overall.toFixed(2) ?? '—'}
                  </span>
                </div>
                {selected.observation.reasons.length > 0 && (
                  <ul className="reason-list reason-warning">
                    {selected.observation.reasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                )}
                {selected.observation.face && <StickerTable face={selected.observation.face} />}
              </div>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
