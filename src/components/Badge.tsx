import type { ReactNode } from 'react';

export type Tone = 'success' | 'warning' | 'error' | 'neutral' | 'planned';

export function Badge({ tone, children, dot = false, title }: { tone: Tone; children: ReactNode; dot?: boolean; title?: string }) {
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {dot && <span className="badge-dot" aria-hidden="true" />}
      {children}
    </span>
  );
}

/** Marks a feature that is not implemented yet. */
export function PlannedBadge({ label = 'Planned' }: { label?: string }) {
  return <Badge tone="planned">{label}</Badge>;
}
