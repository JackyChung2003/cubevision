import { useEffect, useState } from 'react';
import { NAV_ITEMS, type PageId } from './navigation';
import { LiveTimerPage } from './pages/LiveTimerPage';
import { PlannedPage } from './pages/PlannedPage';
import { Sidebar, type SystemStatus } from './Sidebar';

const INITIAL_STATUS: SystemStatus = { camera: 'off', cameraLabel: null, processedFps: null, detectMs: null };

export function App() {
  const [page, setPage] = useState<PageId>('live');
  const [status, setStatus] = useState<SystemStatus>(INITIAL_STATUS);
  const item = NAV_ITEMS.find((n) => n.id === page) ?? NAV_ITEMS[0];
  // Leaving the Live Timer unmounts it, which stops the camera.
  const shownStatus = page === 'live' ? status : INITIAL_STATUS;
  useEffect(() => {
    document.title = `${item.label} — CubeVision`;
  }, [item.label]);
  return (
    <div className="app-shell">
      <Sidebar page={page} onNavigate={setPage} status={shownStatus} />
      <main className="workspace">
        {page === 'live' ? <LiveTimerPage onStatus={setStatus} /> : <PlannedPage item={item} onBack={() => setPage('live')} />}
      </main>
    </div>
  );
}
