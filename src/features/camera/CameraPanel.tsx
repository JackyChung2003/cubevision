import { type RefObject, useState } from 'react';
import { Badge, PlannedBadge, type Tone } from '../../components/Badge';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { Icon } from '../../components/Icon';
import { Panel } from '../../components/Panel';
import type { FaceObservation, ScanMode } from '../../lib/vision/types';
import { ScanOverlay } from '../scanner/ScanOverlay';
import type { ScannerFailure } from '../scanner/scannerClient';
import { formatFps, formatMs, observationLabel, observationTone, scannerStatusLabel, scannerStatusTone } from '../scanner/status';
import type { ScannerStatus } from '../scanner/useFaceScanner';
import type { CameraPhase } from './cameraSession';
import { FRAME_RATE_PRESETS, RESOLUTION_PRESETS } from './cameraSettings';
import type { CameraController } from './useCamera';

const ANALYSIS_SIZES = [360, 480, 640];

const CAMERA_PHASE_LABEL: Record<CameraPhase, string> = {
  off: 'Camera off',
  requesting: 'Requesting camera…',
  connecting: 'Connecting…',
  'waiting-frames': 'Waiting for video frames…',
  live: 'Camera live',
  failed: 'Camera failed',
};

const CAMERA_PHASE_TONE: Record<CameraPhase, Tone> = { off: 'neutral', requesting: 'warning', connecting: 'warning', 'waiting-frames': 'warning', live: 'success', failed: 'error' };

interface CameraPanelProps {
  camera: CameraController;
  videoRef: RefObject<HTMLVideoElement | null>;
  observation: FaceObservation | null;
  processedFps: number | null;
  scannerStatus: ScannerStatus;
  scannerFailure: ScannerFailure | null;
  overlays: boolean;
  paused: boolean;
  mode: ScanMode;
  frameMaxSide: number;
  guideShare: number;
  canCapture: boolean;
  /** Camera-only diagnostic mode: preview without any computer vision processing. */
  cameraOnly: boolean;
  onToggleCameraOnly: () => void;
  onToggleOverlays: () => void;
  onTogglePaused: () => void;
  onModeChange: (mode: ScanMode) => void;
  onFrameMaxSideChange: (size: number) => void;
  onCapture: () => void;
  onRetryScanner: () => void;
  onCopyReport: () => void;
  reportStatus: string | null;
}

export function CameraPanel(props: CameraPanelProps) {
  const { camera, videoRef, observation: rawObservation, processedFps, overlays, paused, mode, cameraOnly, scannerStatus, scannerFailure } = props;
  const { status, settings, negotiated, devices, error, stream, phase, remembered } = camera;
  const [videoSize, setVideoSize] = useState<{ w: number; h: number } | null>(null);
  const active = status === 'active' && stream !== null;
  const o = cameraOnly ? null : rawObservation;

  const shownSize = stream ? videoSize : null;
  const aspect = shownSize ? `${shownSize.w} / ${shownSize.h}` : '16 / 9';
  const requested = RESOLUTION_PRESETS.find((p) => p.id === settings.resolution);
  const scannerBroken = scannerStatus === 'error';

  return (
    <Panel
      title="Live Camera"
      className="camera-panel"
      meta={
        <>
          <Badge tone={CAMERA_PHASE_TONE[phase]} dot>
            {CAMERA_PHASE_LABEL[phase]}
          </Badge>
          <Badge tone={scannerStatusTone(scannerStatus)} dot title="Scanner status (independent of the camera)">
            {scannerStatusLabel(scannerStatus)}
          </Badge>
        </>
      }
    >
      <div className="video-stage" style={{ aspectRatio: aspect }}>
        {/* Always mounted; visible as soon as a stream is attached so the browser presents frames. */}
        <video
          ref={videoRef}
          className={`video${settings.mirrored ? ' mirrored' : ''}${stream ? '' : ' hidden'}`}
          muted
          playsInline
          autoPlay
          onLoadedMetadata={(e) => setVideoSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })}
          onResize={(e) => setVideoSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })}
        />
        {active && overlays && (
          <ErrorBoundary name="Scanner overlay" inline>
            <ScanOverlay observation={o} mirrored={settings.mirrored} guideShare={props.guideShare} />
            {o && (
              <div className="hud">
                <div className="hud-row">
                  <span className={`hud-chip hud-${observationTone(o)}`}>{observationLabel(o)}</span>
                  {o.face && <span className="hud-chip">Q {o.face.quality.overall.toFixed(2)}</span>}
                </div>
                <div className="hud-row hud-bottom">
                  <span className="hud-chip mono">{formatMs(o.stats?.timings.totalMs ?? o.processingMs)}</span>
                  <span className="hud-chip mono">{formatFps(processedFps)}</span>
                  {o.stability.stable && <span className="hud-chip hud-success">stable {o.stability.frames} fr</span>}
                </div>
              </div>
            )}
          </ErrorBoundary>
        )}
        {!active && (
          <div className={`video-placeholder${stream ? ' over-video' : ''}`}>
            <Icon name="camera" size={28} />
            {status === 'error' && error ? (
              <>
                <p className="text-error">{error.message}</p>
                {error.detail && (
                  <p className="mono small muted">
                    {error.detail.name}: {error.detail.message}
                    {error.detail.constraint ? ` (constraint: ${error.detail.constraint})` : ''} · stage {error.detail.stage}
                  </p>
                )}
                {error.code !== 'denied' && error.code !== 'insecure' && <p className="small muted">Close other apps or tabs using the camera, try Compatibility mode or another camera, then retry.</p>}
              </>
            ) : status === 'starting' ? (
              <p>
                {CAMERA_PHASE_LABEL[phase]} <span className="mono">({camera.stage})</span>
                {camera.attempts.length > 0 && <> · {camera.attempts.length} attempt(s) failed, trying fallback</>}
              </p>
            ) : (
              <p>Camera is off. Footage is processed locally and never uploaded.</p>
            )}
            <button type="button" className="btn btn-primary" onClick={camera.start} disabled={status === 'starting'}>
              <Icon name={status === 'error' ? 'refresh' : 'play'} /> {status === 'error' ? 'Retry camera' : 'Start camera'}
            </button>
          </div>
        )}
      </div>

      {camera.notice && <p className="text-warning small">{camera.notice}</p>}
      {scannerBroken && scannerFailure && !cameraOnly && (
        <div className="scanner-error" role="alert">
          <span>
            <strong>Scanner error</strong> ({scannerFailure.stage}): {scannerFailure.name}: {scannerFailure.message}. The camera is unaffected.
          </span>
          <button type="button" className="btn btn-small" onClick={props.onRetryScanner}>
            <Icon name="refresh" /> Retry scanner
          </button>
        </div>
      )}

      <div className="chip-grid">
        <span className={`state-chip${active ? ' on' : phase === 'failed' ? ' err' : status === 'starting' ? ' warn' : ''}`}>{CAMERA_PHASE_LABEL[phase]}</span>
        <span className={`state-chip${scannerStatusTone(scannerStatus) === 'success' ? ' on' : scannerStatusTone(scannerStatus) === 'warning' ? ' warn' : scannerStatusTone(scannerStatus) === 'error' ? ' err' : ''}`}>Scanner: {scannerStatusLabel(scannerStatus)}</span>
        <span className={`state-chip${o?.stability.stable ? ' on' : ''}`}>Reading {o?.stability.stable ? 'stable' : 'not stable'}</span>
        <span className="state-chip planned">
          Pose & move tracking <PlannedBadge />
        </span>
      </div>

      <div className="control-row">
        {active || status === 'starting' ? (
          <button type="button" className="btn" onClick={camera.stop}>
            <Icon name="stop" /> Stop
          </button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={camera.start}>
            <Icon name="play" /> Start
          </button>
        )}
        <button type="button" className="btn btn-primary" onClick={props.onCapture} disabled={!props.canCapture} title="Freeze the current analysed frame (C)">
          <Icon name="capture" /> Capture
        </button>
        <button type="button" className={`btn${paused ? ' btn-active' : ''}`} onClick={props.onTogglePaused} disabled={!active || cameraOnly} title="Pause scanner processing (P)">
          <Icon name={paused ? 'play' : 'pause'} /> {paused ? 'Resume' : 'Pause'}
        </button>
        <button type="button" className={`btn${overlays ? ' btn-active' : ''}`} onClick={props.onToggleOverlays} title="Toggle overlays (O)">
          <Icon name="layers" /> Overlays
        </button>
        <button type="button" className={`btn${settings.mirrored ? ' btn-active' : ''}`} onClick={() => camera.updateSettings({ mirrored: !settings.mirrored })} title="Mirror the preview">
          <Icon name="mirror" /> Mirror
        </button>
        <button type="button" className={`btn${cameraOnly ? ' btn-active' : ''}`} onClick={props.onToggleCameraOnly} aria-pressed={cameraOnly} title="Show the raw camera preview without any computer vision processing">
          <Icon name="camera" /> Camera only
        </button>
        {(active || status === 'error') && (
          <button type="button" className="btn" onClick={camera.start} title="Restart the camera">
            <Icon name="refresh" /> Retry camera
          </button>
        )}
        <button type="button" className="btn" onClick={props.onRetryScanner} disabled={!active || cameraOnly} title="Restart only the scanner worker; the camera keeps running">
          <Icon name="refresh" /> Retry scanner
        </button>
      </div>

      <div className="settings-grid">
        <label>
          <span>Camera</span>
          <select value={settings.deviceId ?? ''} onChange={(e) => camera.updateSettings({ deviceId: e.target.value || null })}>
            <option value="">Default camera</option>
            {devices.map((d) => (
              <option key={d.deviceId || d.label} value={d.deviceId}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Resolution</span>
          <select value={settings.resolution} onChange={(e) => camera.updateSettings({ resolution: e.target.value as typeof settings.resolution })}>
            {RESOLUTION_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Frame rate</span>
          <select value={settings.frameRate} onChange={(e) => camera.updateSettings({ frameRate: Number(e.target.value) })}>
            {FRAME_RATE_PRESETS.map((f) => (
              <option key={f} value={f}>
                {f} fps
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Analysis size</span>
          <select value={props.frameMaxSide} onChange={(e) => props.onFrameMaxSideChange(Number(e.target.value))}>
            {ANALYSIS_SIZES.map((s) => (
              <option key={s} value={s}>
                {s} px
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Scan mode</span>
          <select value={mode} onChange={(e) => props.onModeChange(e.target.value as ScanMode)}>
            <option value="automatic">Automatic detection</option>
            <option value="guided">Manual guide (fallback)</option>
          </select>
        </label>
        <label className="checkbox-label" title="Request only { video: true }: no device, resolution or frame-rate constraints">
          <span>Compatibility mode</span>
          <input type="checkbox" checked={settings.compatibility} onChange={(e) => camera.updateSettings({ compatibility: e.target.checked })} />
        </label>
        <button type="button" className="btn btn-ghost btn-small" onClick={camera.refreshDevices} title="Refresh camera list">
          <Icon name="refresh" /> Devices
        </button>
      </div>

      {remembered && !settings.compatibility && (
        <div className="remembered-row">
          <span className="small muted">
            Remembered for this camera: {remembered.width}×{remembered.height}
            {remembered.frameRate ? ` @ ${Math.round(remembered.frameRate)} fps` : ''} (tried first)
          </span>
          <button type="button" className="btn btn-small" onClick={camera.startPreferred} title="Start once with the preferred resolution and frame rate">
            Try preferred settings
          </button>
          <button type="button" className="btn btn-ghost btn-small" onClick={camera.forgetRemembered}>
            Reset remembered
          </button>
        </div>
      )}

      <dl className="camera-facts">
        <div>
          <dt>Requested (preferred)</dt>
          <dd>
            {settings.compatibility ? 'any (compatibility)' : `${requested?.width}×${requested?.height} @ ${settings.frameRate} fps`}
          </dd>
        </div>
        <div>
          <dt>Actual (negotiated)</dt>
          <dd>{negotiated ? `${negotiated.width ?? '?'}×${negotiated.height ?? '?'} @ ${negotiated.frameRate ? negotiated.frameRate.toFixed(0) : '?'} fps` : '—'}</dd>
        </div>
        <div>
          <dt>Video element</dt>
          <dd>{shownSize ? `${shownSize.w}×${shownSize.h}` : '—'}</dd>
        </div>
        <div>
          <dt>Analysed frame</dt>
          <dd>{active && o ? `${o.width}×${o.height}` : '—'}</dd>
        </div>
        <div className="wide">
          <dt>Device · settings used</dt>
          <dd title={negotiated?.label}>
            {negotiated?.label ?? '—'}
            {camera.usedAttempt ? ` · ${camera.usedAttempt.label}` : ''}
          </dd>
        </div>
      </dl>

      <details className="camera-diagnostics" open={status === 'error' || cameraOnly || scannerBroken}>
        <summary>Camera &amp; scanner diagnostics</summary>
        <dl className="camera-facts">
          <div>
            <dt>Camera status / stage</dt>
            <dd>
              {status} / {camera.stage}
            </dd>
          </div>
          <div>
            <dt>Track state</dt>
            <dd>{camera.trackState ?? '—'}</dd>
          </div>
          <div>
            <dt>Video readyState</dt>
            <dd>{camera.video ? `${camera.video.readyState} (${camera.video.width}×${camera.video.height})` : '—'}</dd>
          </div>
          <div>
            <dt>Scanner</dt>
            <dd>{scannerStatus}</dd>
          </div>
          <div className="wide">
            <dt>Last camera error</dt>
            <dd title={error?.detail?.message}>{error?.detail ? `${error.detail.stage}: ${error.detail.name}: ${error.detail.message}${error.detail.constraint ? ` (${error.detail.constraint})` : ''}` : '—'}</dd>
          </div>
          <div className="wide">
            <dt>Last scanner error</dt>
            <dd title={scannerFailure?.message}>{scannerFailure ? `${scannerFailure.stage}: ${scannerFailure.name}: ${scannerFailure.message}` : '—'}</dd>
          </div>
          {camera.devicesError && (
            <div className="wide">
              <dt>Device list error</dt>
              <dd>{`${camera.devicesError.name}: ${camera.devicesError.message}`}</dd>
            </div>
          )}
        </dl>
        {camera.attempts.length > 0 && (
          <ol className="attempt-list">
            {camera.attempts.map((a, i) => (
              <li key={i} className={a.outcome === 'ok' ? 'text-success' : a.outcome === 'failed' ? 'text-warning' : 'muted'}>
                <span>
                  {a.label} — {a.outcome} ({Math.round(a.durationMs)} ms)
                  {a.detail ? `: ${a.detail.stage} ${a.detail.name}: ${a.detail.message}` : ''}
                </span>
                <code>{a.constraints}</code>
              </li>
            ))}
          </ol>
        )}
        <div className="report-row">
          <button type="button" className="btn btn-small" onClick={props.onCopyReport}>
            Copy diagnostic report
          </button>
          {props.reportStatus && <span className="small muted">{props.reportStatus}</span>}
        </div>
        <p className="hint">Console messages are prefixed with [CubeVision Camera], [CubeVision Scanner] and [CubeVision Worker].</p>
      </details>
    </Panel>
  );
}
