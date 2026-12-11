import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { CameraPanel } from '../../features/camera/CameraPanel';
import { useCamera } from '../../features/camera/useCamera';
import { CubeDisplay } from '../../features/cube/CubeDisplay';
import { buildDiagnosticReport, diagLog } from '../../features/diagnostics/diagnosticLog';
import { type Capture, CapturePanel } from '../../features/scanner/CapturePanel';
import { DiagnosticsPanel } from '../../features/scanner/DiagnosticsPanel';
import { useFaceScanner } from '../../features/scanner/useFaceScanner';
import { ScrambleBar } from '../../features/timer/ScrambleBar';
import { SessionHistory } from '../../features/timer/SessionHistory';
import { TimerPanel } from '../../features/timer/TimerPanel';
import type { ScanMode } from '../../lib/vision/types';
import type { SystemStatus } from '../Sidebar';

const MAX_CAPTURES = 12;
const GUIDE_SHARE = 0.55;

/**
 * Owns the camera (useCamera) and the scanner (useFaceScanner) as independent subsystems. The
 * scanner starts only after the camera reports live frames, and every scanner failure stays inside
 * the scanner: this component — the camera owner — is never unmounted by it.
 */
export function LiveTimerPage({ onStatus }: { onStatus: (s: SystemStatus) => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const camera = useCamera(videoRef);
  const [cameraOnly, setCameraOnly] = useState(false);
  const [overlays, setOverlays] = useState(true);
  const [paused, setPaused] = useState(false);
  const [mode, setMode] = useState<ScanMode>('automatic');
  const [frameMaxSide, setFrameMaxSide] = useState(480);
  const [captures, setCaptures] = useState<Capture[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [reportStatus, setReportStatus] = useState<string | null>(null);
  const nextId = useRef(1);

  const scanner = useFaceScanner(videoRef, {
    enabled: !cameraOnly,
    stream: camera.stream,
    cameraLive: camera.status === 'active',
    paused,
    mode,
    frameMaxSide,
    guideShare: GUIDE_SHARE,
  });
  const { latestFrame, retry: retryScanner } = scanner;
  const observation = scanner.observation;
  const canCapture = !!observation?.face;

  const capture = useCallback(() => {
    const frame = latestFrame();
    if (!frame?.observation.face) return;
    const id = nextId.current++;
    setCaptures((list) => [...list, { ...frame, id, capturedAt: new Date() }].slice(-MAX_CAPTURES));
    setSelectedId(id);
  }, [latestFrame]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || target?.closest('input, select, textarea')) return;
      const key = e.key.toLowerCase();
      if (key === 'c') capture();
      else if (key === 'p') setPaused((p) => !p);
      else if (key === 'o') setOverlays((v) => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [capture]);

  const copyReport = useCallback(() => {
    const report = buildDiagnosticReport(
      {
        Camera: {
          phase: camera.phase,
          status: camera.status,
          stage: camera.stage,
          error: camera.error,
          notice: camera.notice,
          usedAttempt: camera.usedAttempt,
          negotiated: camera.negotiated && { width: camera.negotiated.width, height: camera.negotiated.height, frameRate: camera.negotiated.frameRate },
          trackState: camera.trackState,
          video: camera.video,
          attempts: camera.attempts,
          settings: { ...camera.settings, deviceId: camera.settings.deviceId ? 'selected' : null },
          remembered: camera.remembered && { width: camera.remembered.width, height: camera.remembered.height, frameRate: camera.remembered.frameRate, source: camera.remembered.source },
          cameraCount: camera.devices.length,
          devicesError: camera.devicesError,
        },
        Scanner: {
          status: scanner.status,
          cameraOnly,
          paused,
          mode,
          frameMaxSide,
          failure: scanner.failure,
          frameWarning: scanner.frameWarning,
          processedFps: scanner.processedFps,
          latencyMs: scanner.latencyMs,
          lastObservation: observation && { status: observation.status, width: observation.width, height: observation.height, processingMs: observation.processingMs, reasons: observation.reasons },
        },
      },
      { userAgent: navigator.userAgent, url: location.origin },
    );
    navigator.clipboard
      ?.writeText(report)
      .then(() => setReportStatus(`Copied ${report.length} characters to the clipboard.`))
      .catch(() => {
        // Clipboard can be unavailable (permissions); fall back to a download.
        const url = URL.createObjectURL(new Blob([report], { type: 'text/plain' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = 'cubevision-diagnostics.txt';
        a.click();
        URL.revokeObjectURL(url);
        setReportStatus('Clipboard unavailable; downloaded cubevision-diagnostics.txt instead.');
      });
    diagLog('Camera', 'diagnostic report exported');
  }, [camera, scanner, cameraOnly, paused, mode, frameMaxSide, observation]);

  const cameraState = camera.status === 'idle' ? 'off' : camera.status;
  const label = camera.negotiated?.label ?? null;
  const fps = scanner.processedFps === null ? null : Math.round(scanner.processedFps);
  const detectMs = observation ? Math.round((observation.stats?.timings.totalMs ?? observation.processingMs) * 10) / 10 : null;
  useEffect(() => {
    onStatus({ camera: cameraState, cameraLabel: label, processedFps: fps, detectMs });
  }, [onStatus, cameraState, label, fps, detectMs]);

  return (
    <div className="live-page">
      <ScrambleBar />
      <div className="live-grid">
        <CameraPanel
          camera={camera}
          videoRef={videoRef}
          observation={observation}
          processedFps={scanner.processedFps}
          scannerStatus={scanner.status}
          scannerFailure={scanner.failure}
          overlays={overlays}
          paused={paused}
          mode={mode}
          frameMaxSide={frameMaxSide}
          guideShare={GUIDE_SHARE}
          canCapture={canCapture}
          cameraOnly={cameraOnly}
          onToggleCameraOnly={() => setCameraOnly((v) => !v)}
          onToggleOverlays={() => setOverlays((v) => !v)}
          onTogglePaused={() => setPaused((p) => !p)}
          onModeChange={setMode}
          onFrameMaxSideChange={setFrameMaxSide}
          onCapture={capture}
          onRetryScanner={retryScanner}
          onCopyReport={copyReport}
          reportStatus={reportStatus}
        />
        <div className="center-column">
          <TimerPanel />
          <CubeDisplay />
        </div>
        <ErrorBoundary name="Detection diagnostics">
          <DiagnosticsPanel observation={observation} processedFps={scanner.processedFps} latencyMs={scanner.latencyMs} mirrored={camera.settings.mirrored} scannerStatus={scanner.status} />
        </ErrorBoundary>
      </div>
      <div className="bottom-grid">
        <ErrorBoundary name="Captured faces">
          <CapturePanel
            captures={captures}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onClear={() => {
              setCaptures([]);
              setSelectedId(null);
            }}
            mirrored={camera.settings.mirrored}
            guideShare={GUIDE_SHARE}
          />
        </ErrorBoundary>
        <SessionHistory />
      </div>
    </div>
  );
}
