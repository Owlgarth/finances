import { defineConfig } from 'vitest/config'

// The default is the plain Node environment, so the money/date suites
// (utils/format.ts, utils/budgetPace.ts) stay fast. DOM component tests opt
// in per file by putting `// @vitest-environment happy-dom` on the first
// line and rendering through the shared harness in src/test/testUtils.tsx.
// The setup file registers Testing Library cleanup for every test file; in
// Node files nothing ever mounts, so it is a no-op there.
export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: './src/test/setup.ts',
  },
})
