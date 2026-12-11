/**
 * CubeVision entry. The application views (Cube with scanner, Solve, Learn, Algorithms, Timer) are
 * rubik_solver's, vendored under upstream/rubik_solver (MIT, see docs/UPSTREAM.md); CubeVision adds
 * its camera layer, diagnostics and the cube-state interface (src/).
 */
import '../upstream/rubik_solver/demo/style.css';
import './styles/cubevision.css';
import { currentCube, currentValidCube, subscribeCube } from './cube/cubeStateStore';
import { diagnosticEntries } from './diagnostics/diagnosticLog';
import { visionHealth } from './scanner/visionHealth';
import '../upstream/rubik_solver/demo/app';

// For future renderers, automated tests and debugging in the console.
Object.assign(window, {
  cubevision: { cube: { current: currentCube, currentValid: currentValidCube, subscribe: subscribeCube }, vision: visionHealth.get, diagnostics: diagnosticEntries },
});
