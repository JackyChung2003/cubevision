import { PlannedBadge } from '../../components/Badge';
import { Icon } from '../../components/Icon';

/** Scramble area. Scramble generation is not implemented yet; nothing here is fabricated. */
export function ScrambleBar() {
  return (
    <div className="scramble-bar">
      <span className="scramble-kind">3×3 random-state</span>
      <span className="scramble-empty">No scramble — scramble generation is not implemented yet</span>
      <PlannedBadge />
      <div className="scramble-actions">
        <button type="button" className="btn btn-icon" disabled title="Previous scramble (planned)">
          ‹
        </button>
        <button type="button" className="btn btn-icon" disabled title="Next scramble (planned)">
          ›
        </button>
        <button type="button" className="btn btn-icon" disabled title="New scramble (planned)">
          <Icon name="refresh" />
        </button>
      </div>
    </div>
  );
}
