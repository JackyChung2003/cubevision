import { defineConfig } from 'vitest/config'

// Browser integration tests (real Chrome, fake camera, real worker). Opt-in: `npm run test:e2e`.
export default defineConfig({
  test: {
    include: ['tests/e2e/**/*.e2e.ts'],
    environment: 'node',
    testTimeout: 180_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
})
