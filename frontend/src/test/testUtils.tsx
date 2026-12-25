import type { ReactElement, ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, type RenderOptions, type RenderResult } from '@testing-library/react'

import '../i18n'

/**
 * A fresh QueryClient tuned for tests: network retries are off so a failing
 * query settles immediately instead of retrying past the assertion, and the
 * app's 5-minute staleTime is not inherited (a fresh client uses defaults),
 * so queries refetch on remount exactly as a cold page would.
 */
export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
}

interface TestRenderOptions extends RenderOptions {
  /** Initial history entry for the MemoryRouter (default "/"). */
  route?: string
  /** Replaces the auto-created client, e.g. to seed cache entries before render. */
  queryClient?: QueryClient
}

/**
 * Render harness for DOM component tests. Test files opt into the DOM
 * environment by putting `// @vitest-environment happy-dom` on the first
 * line, then render through this helper instead of Testing Library's bare
 * `render`: the tree is wrapped in a QueryClientProvider (retry-off client,
 * returned for cache seeding and assertions) and a MemoryRouter seeded from
 * `route`, and this module imports '../i18n' so the app's real i18next
 * singleton is initialized and `t()` resolves the shipped catalogs.
 *
 * A component needing providers this harness does not mount (auth,
 * workspace, theme) wraps its own subtree in them before calling. RTL's
 * `wrapper` render option also passes through and replaces the default
 * wrapper wholesale.
 */
export function renderWithProviders(
  ui: ReactElement,
  options: TestRenderOptions = {},
): RenderResult & { queryClient: QueryClient } {
  const { route = '/', queryClient = createTestQueryClient(), ...renderOptions } = options
  function HarnessWrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
      </QueryClientProvider>
    )
  }
  return { queryClient, ...render(ui, { wrapper: HarnessWrapper, ...renderOptions }) }
}
