import { PlannedBadge } from '../../components/Badge';
import { Icon } from '../../components/Icon';
import type { NavItem } from '../navigation';

export function PlannedPage({ item, onBack }: { item: NavItem; onBack: () => void }) {
  return (
    <div className="planned-page">
      <div className="planned-card">
        <Icon name={item.icon} size={28} />
        <h1>
          {item.label} <PlannedBadge />
        </h1>
        <p>{item.description}</p>
        <p className="muted">This workspace is not implemented yet.</p>
        <button type="button" className="btn btn-primary" onClick={onBack}>
          Back to Live Timer
        </button>
      </div>
    </div>
  );
}
