/**
 * The one place that constructs the analysis worker. Vite recognises the literal
 * `new Worker(new URL('./scanner.worker.ts', import.meta.url), { type: 'module' })` pattern and
 * bundles the worker for both dev and production; keep it in this exact form.
 */
export function createScannerWorker(): Worker {
  return new Worker(new URL('./scanner.worker.ts', import.meta.url), { type: 'module', name: 'cubevision-scanner' });
}
