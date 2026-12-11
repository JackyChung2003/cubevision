/**
 * Lifecycle diagnostics shared by the camera and scanner: every entry goes to the console with a
 * subsystem prefix and into a small in-memory ring buffer, from which a plain-text report can be
 * copied. Only lifecycle events are recorded — never pixels, frames or per-frame chatter.
 */
export type DiagnosticScope = 'Camera' | 'Scanner' | 'Worker';

export interface DiagnosticEntry {
  time: string;
  scope: DiagnosticScope;
  level: 'info' | 'warn' | 'error';
  message: string;
  data?: string;
}

const MAX_ENTRIES = 200;
const entries: DiagnosticEntry[] = [];

function serialise(data: unknown): string | undefined {
  if (data === undefined) return undefined;
  if (data instanceof Error) return `${data.name}: ${data.message}${data.stack ? `\n${data.stack}` : ''}`;
  try {
    return JSON.stringify(data);
  } catch {
    return String(data);
  }
}

export function diagLog(scope: DiagnosticScope, message: string, data?: unknown, level: DiagnosticEntry['level'] = 'info'): void {
  const prefix = `[CubeVision ${scope}]`;
  const out = level === 'error' ? console.error : level === 'warn' ? console.warn : console.info;
  if (data === undefined) out(prefix, message);
  else out(prefix, message, data);
  entries.push({ time: new Date().toISOString(), scope, level, message, data: serialise(data) });
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
}

export function diagnosticEntries(): readonly DiagnosticEntry[] {
  return entries;
}

export function clearDiagnostics(): void {
  entries.length = 0;
}

/** A plain-text report: environment, current state sections, then the recent lifecycle log. */
export function buildDiagnosticReport(sections: Record<string, unknown>, env: { userAgent?: string; url?: string } = {}): string {
  const lines = ['CubeVision diagnostic report', `generated: ${new Date().toISOString()}`];
  if (env.userAgent) lines.push(`user agent: ${env.userAgent}`);
  if (env.url) lines.push(`url: ${env.url}`);
  for (const [name, value] of Object.entries(sections)) {
    lines.push('', `## ${name}`, typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? 'undefined'));
  }
  lines.push('', '## Recent lifecycle log');
  for (const e of entries) lines.push(`${e.time} [${e.scope}] ${e.level.toUpperCase()} ${e.message}${e.data ? ` ${e.data}` : ''}`);
  return lines.join('\n');
}
