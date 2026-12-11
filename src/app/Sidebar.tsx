import { Icon } from '../components/Icon';
import { NAV_ITEMS, type PageId } from './navigation';

export interface SystemStatus {
  camera: 'off' | 'starting' | 'active' | 'error';
  cameraLabel: string | null;
  processedFps: number | null;
  detectMs: number | null;
}

interface SidebarProps {
  page: PageId;
  onNavigate: (page: PageId) => void;
  status: SystemStatus;
}

export function Sidebar({ page, onNavigate, status }: SidebarProps) {
  const cameraOn = status.camera === 'active';
  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-mark">
          <Icon name="cube" size={18} />
        </span>
        <span className="brand-name">CubeVision</span>
      </div>
      <nav className="nav" aria-label="Workspaces">
        {NAV_ITEMS.map((item) => (
          <button key={item.id} type="button" className={`nav-item${page === item.id ? ' active' : ''}`} onClick={() => onNavigate(item.id)} aria-current={page === item.id ? 'page' : undefined}>
            <Icon name={item.icon} />
            <span>{item.label}</span>
            {!item.available && <span className="nav-planned">planned</span>}
          </button>
        ))}
      </nav>
      <div className="sidebar-status">
        <div className="status-line">
          <span className={`status-dot ${cameraOn ? 'dot-success' : status.camera === 'error' ? 'dot-error' : 'dot-neutral'}`} />
          <span className="status-text" title={status.cameraLabel ?? undefined}>
            {cameraOn ? status.cameraLabel ?? 'Camera' : status.camera === 'error' ? 'Camera error' : 'Camera off'}
          </span>
          <span className="status-value">{cameraOn && status.processedFps !== null ? `${status.processedFps.toFixed(0)} fps` : ''}</span>
        </div>
        <div className="status-line">
          <span className={`status-dot ${cameraOn ? 'dot-success' : 'dot-neutral'}`} />
          <span className="status-text">Local CV engine</span>
          <span className="status-value">{cameraOn && status.detectMs !== null ? `${status.detectMs.toFixed(1)} ms` : ''}</span>
        </div>
        <p className="privacy-note">All processing runs in this browser. No footage is uploaded.</p>
      </div>
    </aside>
  );
}
