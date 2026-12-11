export type IconName = 'timer' | 'analysis' | 'video' | 'library' | 'training' | 'stats' | 'settings' | 'camera' | 'cube' | 'pause' | 'play' | 'capture' | 'layers' | 'mirror' | 'refresh' | 'stop';

const PATHS: Record<IconName, string> = {
  timer: 'M12 8v4l2.5 2.5M9 2h6M12 22a8 8 0 1 0 0-16 8 8 0 0 0 0 16z',
  analysis: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  video: 'M3 6h12v12H3zM15 10l6-3v10l-6-3',
  library: 'M4 4h6v16H4zM10 4h4v16h-4zM15 5l4-1 3 15-4 1z',
  training: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  stats: 'M4 20h16M7 16v-4M12 16V8M17 16v-7',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12h3M2 12h3M12 2v3M12 19v3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  cube: 'M12 2l9 5v10l-9 5-9-5V7zM12 12l9-5M12 12v10M12 12L3 7',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 4l13 8-13 8z',
  capture: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M9 9h6v6H9z',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  mirror: 'M12 3v18M8 7l-5 5 5 5zM16 7l5 5-5 5z',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  stop: 'M6 6h12v12H6z',
};

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
