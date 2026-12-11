import { PlannedBadge } from '../../components/Badge';
import { Panel } from '../../components/Panel';

const PHASES = ['Cross', 'F2L 1', 'F2L 2', 'F2L 3', 'F2L 4', 'OLL', 'PLL'];

/** Timer display. Timing, inspection and hand-zone arming are planned; the display stays at zero. */
export function TimerPanel() {
  return (
    <Panel title="Timer" className="timer-panel" meta={<PlannedBadge />}>
      <div className="timer-display" aria-label="Timer not running">
        0.000<span className="timer-unit">s</span>
      </div>
      <p className="timer-note">Timer, inspection and hand-controlled start are not implemented yet.</p>
      <div className="phase-strip" aria-label="Solve phases (planned)">
        {PHASES.map((p, i) => (
          <span key={p} className="phase-step">
            {p}
            {i < PHASES.length - 1 && <span className="phase-arrow">→</span>}
          </span>
        ))}
      </div>
    </Panel>
  );
}
