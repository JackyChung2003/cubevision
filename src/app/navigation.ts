import type { IconName } from '../components/Icon';

export type PageId = 'live' | 'analysis' | 'video' | 'library' | 'training' | 'statistics' | 'settings';

export interface NavItem {
  id: PageId;
  label: string;
  icon: IconName;
  available: boolean;
  /** What the page will contain (shown on placeholder pages). */
  description: string;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'live', label: 'Live Timer', icon: 'timer', available: true, description: 'Camera, face scanner diagnostics, timer and session.' },
  { id: 'analysis', label: 'Solve Analysis', icon: 'analysis', available: false, description: 'Per-solve phase splits, move log, algorithm identification and inefficiency detection.' },
  { id: 'video', label: 'Video Analysis', icon: 'video', available: false, description: 'Reconstruct solves from imported speedcubing videos.' },
  { id: 'library', label: 'Algorithm Library', icon: 'library', available: false, description: 'OLL, PLL, ZBLL and F2L algorithm sets with recognition.' },
  { id: 'training', label: 'Training', icon: 'training', available: false, description: 'Case drills and recognition training.' },
  { id: 'statistics', label: 'Statistics', icon: 'stats', available: false, description: 'Averages, trends and phase statistics across sessions.' },
  { id: 'settings', label: 'Settings', icon: 'settings', available: false, description: 'Application preferences. Camera settings live in the Live Timer camera panel.' },
];
