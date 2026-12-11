import { PlannedBadge } from '../../components/Badge';
import { Panel } from '../../components/Panel';

const COLUMNS = ['#', 'Time', 'Moves', 'TPS', 'Cross', 'F2L', 'OLL', 'PLL', 'Penalty'];

/** Session history. Empty until the timer exists: no solves are invented. */
export function SessionHistory() {
  return (
    <Panel title="Session History" className="history-panel" meta={<PlannedBadge />}>
      <table className="data-table history-table">
        <thead>
          <tr>
            {COLUMNS.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td colSpan={COLUMNS.length} className="empty-row">
              No solves recorded. Solves will appear here once the timer is implemented.
            </td>
          </tr>
        </tbody>
      </table>
    </Panel>
  );
}
