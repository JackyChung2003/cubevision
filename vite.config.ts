/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite'

/**
 * From rubik_solver's vite.config.ts (MIT, see upstream/rubik_solver/LICENSE): cubejs is
 * CoffeeScript output wrapped in `(function(){ ... }).call(this)`. Inside an ES module (the solver
 * Web Worker) top-level `this` is undefined, so point it at globalThis instead.
 */
function cubejsThisFix(): Plugin {
  return {
    name: 'cubejs-this-fix',
    transform(code, id) {
      if (!/node_modules[\\/]cubejs[\\/]lib[\\/]/.test(id)) return
      return { code: code.replace(/\}\)\.call\(this\);?\s*$/, '}).call(globalThis);'), map: null }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  // Relative base, as upstream: the build also works from a sub-path.
  base: './',
  plugins: [cubejsThisFix()],
  optimizeDeps: {
    // CubeVision: apply the same fix when the dev server pre-bundles cubejs. Without it, the solver
    // worker fails in `npm run dev` with Vite versions whose pre-bundler turns `this` into `void 0`
    // (upstream's own dev server on its locked Vite 8.3.8: "Cannot read properties of undefined
    // (reading 'Cube')"). Production builds were never affected.
    rolldownOptions: { plugins: [cubejsThisFix() as never] },
    // The Live Cube's Three.js modules (src/live/three.ts) load lazily with its tab, and cubejs only
    // in a worker; pre-bundle them at start-up, or a fresh dev server reloads the page or answers
    // "504 Outdated Optimize Dep" on first use.
    include: [
      // imported only by the solver worker, which the start-up crawl does not see: without this a
      // fresh dev server reloads the page once, about a second after the first visit
      'cubejs',
      'three/src/renderers/WebGLRenderer.js',
      'three/src/scenes/Scene.js',
      'three/src/cameras/PerspectiveCamera.js',
      'three/src/objects/Group.js',
      'three/src/objects/Mesh.js',
      'three/src/geometries/BoxGeometry.js',
      'three/src/geometries/PlaneGeometry.js',
      'three/src/materials/MeshStandardMaterial.js',
      'three/src/lights/AmbientLight.js',
      'three/src/lights/DirectionalLight.js',
      'three/src/math/Vector3.js',
      'three/src/math/Quaternion.js',
      'three/src/math/Euler.js',
      'three/src/math/Spherical.js',
      'three/src/constants.js',
    ],
  },
  build: {
    // cubing.js (3D viewer) is large; upstream uses the same limit.
    chunkSizeWarningLimit: 1200,
  },
  worker: {
    format: 'es',
    plugins: () => [cubejsThisFix()],
  },
  test: {
    include: ['src/**/*.test.ts', 'upstream/rubik_solver/tests/**/*.test.ts', 'tests/real/**/*.test.ts'],
    // Upstream's real photo / video replay runs only when its fixtures are available (read in place,
    // never copied): RUBIK_SOLVER_FIXTURES=<rubik_solver>/tests/fixtures npm run test:upstream-scan
    exclude: ['**/node_modules/**', ...(process.env.RUBIK_SOLVER_FIXTURES ? [] : ['upstream/rubik_solver/tests/scan-real.test.ts'])],
    environment: 'node',
  },
})
