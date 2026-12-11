import type { ReactNode } from 'react';

interface PanelProps {
  title: ReactNode;
  /** Right side of the header (badges, small stats). */
  meta?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Panel({ title, meta, className, children }: PanelProps) {
  return (
    <section className={`panel${className ? ` ${className}` : ''}`}>
      <header className="panel-header">
        <h2 className="panel-title">{title}</h2>
        {meta !== undefined && <div className="panel-meta">{meta}</div>}
      </header>
      <div className="panel-body">{children}</div>
    </section>
  );
}
