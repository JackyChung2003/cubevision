import { Badge } from '../../components/Badge';
import { Panel } from '../../components/Panel';
import type { FaceObservation } from '../../lib/vision/types';
import { FacePreview } from './FacePreview';
import { formatFps, formatMs, formatShare, scannerStatusLabel, scannerStatusTone } from './status';
import type { ScannerStatus } from './useFaceScanner';

interface DiagnosticsPanelProps {
  observation: FaceObservation | null;
  processedFps: number | null;
  latencyMs: number | null;
  mirrored: boolean;
  scannerStatus: ScannerStatus;
}

const SIDES = ['Top', 'Right', 'Bottom', 'Left'];

function Metric({ label, value, tone }: { label: string; value: string; tone?: 'warning' | 'success' }) {
  return (
    <div className="metric">
      <span className="metric-label">{label}</span>
      <span className={`metric-value${tone ? ` text-${tone}` : ''}`}>{value}</span>
    </div>
  );
}

function QualityBar({ label, value, hint }: { label: string; value: number | null; hint: string }) {
  return (
    <div className="quality-row" title={hint}>
      <span className="quality-label">{label}</span>
      <span className="quality-track">{value !== null && <span className={`quality-fill${value < 0.6 ? ' quality-low' : ''}`} style={{ width: `${Math.round(value * 100)}%` }} />}</span>
      <span className="quality-value">{formatShare(value)}</span>
    </div>
  );
}

export function DiagnosticsPanel({ observation: o, processedFps, latencyMs, mirrored, scannerStatus }: DiagnosticsPanelProps) {
  const face = o?.face ?? null;
  return (
    <Panel
      title="Detection Diagnostics"
      className="diagnostics-panel"
      meta={
        <Badge tone={scannerStatusTone(scannerStatus)} dot>
          {scannerStatusLabel(scannerStatus)}
        </Badge>
      }
    >
      <div className="diag-top">
        <FacePreview face={face} mirrored={mirrored} />
        <div className="diag-summary">
          <Metric label="Mode" value={o ? (o.mode === 'guided' ? 'Manual guide' : 'Automatic') : '—'} />
          <Metric label="Quality" value={face ? face.quality.overall.toFixed(2) : '—'} tone={face ? (face.quality.overall >= 0.7 ? 'success' : 'warning') : undefined} />
          <Metric label="Stability" value={o ? `${o.stability.frames} fr · ${(o.stability.durationMs / 1000).toFixed(1)} s` : '—'} tone={o?.stability.stable ? 'success' : undefined} />
          <Metric label="Detect time" value={formatMs(o?.stats?.timings.totalMs ?? o?.processingMs)} />
          <Metric label="Processed" value={formatFps(processedFps)} />
          <Metric label="Latency" value={formatMs(latencyMs)} />
        </div>
      </div>
      {face && mirrored && <p className="hint">Preview mirrored to match the camera view; data is stored in camera orientation.</p>}

      {o && o.reasons.length > 0 && (
        <ul className={`reason-list reason-${o.status === 'none' || o.status === 'invalid-input' ? 'neutral' : 'warning'}`}>
          {o.reasons.slice(0, 6).map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}

      {face && (
        <div className="diag-section">
          <h3>Quality components</h3>
          <QualityBar label="Boundary" value={face.quality.boundary} hint="Outer cell edges with a colour step just outside the face (of 12)" />
          <QualityBar label="Uniformity" value={face.quality.uniformity} hint="Cells whose colour spread is within the flat limit (of 9)" />
          <QualityBar label="Structure" value={face.quality.structure} hint="Internal borders showing a colour change or seam (of 12)" />
          <QualityBar label="Colour certainty" value={face.quality.colorCertainty} hint="Mean distance of labels from decision boundaries" />
          <QualityBar label="Grid fit" value={face.quality.geometryFit} hint="Fit residual of matched sticker centres (n/a for the manual guide)" />
        </div>
      )}

      {face && (
        <div className="diag-section diag-grid">
          <Metric label="Boundary by side" value={face.outline.bySide.map((n, i) => `${SIDES[i][0]}${n}`).join(' ')} />
          <Metric label="Separated stickers" value={face.source === 'guided' ? 'n/a' : `${face.geometry.separatedStickers}/9`} />
          <Metric label="Grid model" value={face.source === 'guided' ? 'Guide' : face.geometry.perspective ? 'Perspective' : 'Affine'} />
          <Metric label="Fit residual" value={face.source === 'guided' ? 'n/a' : `${face.geometry.residual.toFixed(3)} steps`} />
          <Metric label="Sticker pitch" value={`${face.geometry.pitch.toFixed(1)} px`} />
          <Metric label="Red/orange split" value={`${face.redOrange.value.toFixed(1)}${face.redOrange.adaptive ? ' (adapted)' : ''}`} />
        </div>
      )}

      {o?.stats && (
        <div className="diag-section diag-grid">
          <Metric label="Frame" value={`${o.width}×${o.height}`} />
          <Metric label="Analysis" value={`${o.stats.analysisWidth}×${o.stats.analysisHeight}`} />
          <Metric label="Regions" value={String(o.stats.regions)} />
          <Metric label="Sticker candidates" value={String(o.stats.candidates)} />
          <Metric label="Grid hypotheses" value={String(o.stats.hypotheses)} />
          <Metric label="Grids verified" value={String(o.stats.verified)} />
          <Metric label="Segment / grid / verify" value={`${o.stats.timings.segmentMs.toFixed(1)} / ${o.stats.timings.latticeMs.toFixed(1)} / ${o.stats.timings.verifyMs.toFixed(1)} ms`} />
        </div>
      )}
      {!o && (
        <p className="empty-note">
          {scannerStatus === 'waiting-camera'
            ? 'Start the camera to see live detection measurements.'
            : scannerStatus === 'disabled'
              ? 'Camera-only mode: computer vision processing is off.'
              : scannerStatus === 'error'
                ? 'The scanner stopped; see the camera panel and use Retry scanner.'
                : 'Waiting for the first analysed frame…'}
        </p>
      )}
    </Panel>
  );
}
