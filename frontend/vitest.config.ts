import { defineConfig } from 'vitest/config'

// The tests cover pure money and date math (utils/format.ts, utils/budgetPace.ts),
// so they run in the plain Node environment with no DOM: keep jsdom and
// happy-dom out until a component-level test actually needs one.
export default defineConfig({
  test: {
    environment: 'node',
  },
})
