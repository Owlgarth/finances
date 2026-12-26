# Frontend Testing Patterns

Writing Vitest tests for frontend code: the DOM test harness, mocking, and the
checks that keep component tests honest. The core contract (which environment a
file runs in, the harness import, the worked-examples pin, clock pinning) lives
in the SKILL.md Verification section - read that first. Exemplars:
`src/test/testUtils.tsx`, `src/test/testUtils.test.tsx`,
`src/pages/Login.test.tsx`, `src/pages/Transactions.test.tsx`,
`src/pages/BudgetDetailPage.test.tsx`.

## The render harness (`src/test/testUtils.tsx`)

- Render through `renderWithProviders`, never Testing Library's bare `render`: a
  component touching `useQuery` throws outside a QueryClientProvider and a
  `Link`/`useNavigate` throws outside a Router, so a bare render fails on the
  first hook it meets.
- The harness wraps the tree in a QueryClientProvider (fresh client with retries
  off, so a failing query settles immediately instead of retrying past the
  assertion) and a MemoryRouter seeded from the `route` option (default `/`),
  and imports `../i18n` so the app's real i18next singleton resolves `t()` from
  the shipped catalogs. It returns the client for cache seeding and assertions.
- Providers the harness does not mount (auth, workspace, user preferences,
  language) are either wrapped around the subtree by the test or hook-mocked.
  Do the provider discovery before the first assertion: read the component's
  imports and satisfy what it consumes (exemplar: the Login page needs its
  auth, user-preferences and language contexts mocked).
- A module-private component cannot be rendered directly - mount the real page
  that hosts it instead (exemplar: `src/pages/Transactions.test.tsx` drives the
  create-transaction panel end to end through `/transactions?new=transaction`).
- A page test mounts under a real `Route` (`useParams` reads nothing from a
  bare MemoryRouter location): render `<Route path="/budgets/:id">` around the
  page when it reads params.
- `src/test/setup.ts` registers Testing Library `cleanup()` in an `afterEach`
  because Vitest globals are off and RTL's auto-cleanup never registers;
  without it a second render in one file keeps the first tree mounted and its
  text leaks into later `getBy*` queries. Node-environment files never mount
  anything, so it is a no-op there.

## Mocking modules and providers

- Every binding a `vi.mock` factory references must come from `vi.hoisted` -
  Vitest hoists `vi.mock` calls above module-scope `const` declarations, so a
  plain module-scope stub hits its TDZ at factory time ("Cannot access ...
  before initialization"). Declare the stubs first:
  `const { loginMock } = vi.hoisted(() => ({ loginMock: vi.fn() }))`.
- Keep the rest of the module real: mock with `importOriginal`, spread the
  actual exports, and override only what must not run. Stub api objects with
  never-settling promises (`() => new Promise<never>(() => {})`) so queries
  stay pending instead of firing real XHRs - the test pins the loading state
  regardless of connection-refused timing, and every other export keeps its
  real binding for the module graph.
- A query whose rows gate the rendered output (a list page's desktop SplitView
  mounts its panel slot only once the list query has a page of rows) resolves
  with a fixture; keep everything else never-settling so unrelated queries stay
  pending while the test interacts.
- happy-dom cannot emulate a viewport tier or media query per test: mock the
  breakpoint hook instead of `matchMedia` - a hoisted mutable set that tests
  mutate before render is the only controllable seam. `ResizeObserver` exists
  in happy-dom but never delivers observations: stub it with manual delivery
  (exemplar: `src/components/charts/Columns.test.tsx`).
- **Census the typed response fixtures before widening a shared response shape.** A
  required field added to a schema or interface breaks tsc in every test file holding
  a literal of the old shape (`satisfies XResponse` fixtures, typed mock objects), so
  grep the shape's name across the suite and pre-scope those files into the widening
  task (or land the fixture updates first) - the fix landing out of scope under gate
  pressure is how a later fixture-only task turns entirely dead.

## Querying labeled inputs

- Resolve a label-bound control's label with
  ``document.querySelector(`label[for="${input.id}"]`)``, never
  `input.closest('label')`: this codebase associates labels to inputs via the
  `for` attribute on a sibling label, so `closest` returns null and every
  required-marker or label-text assertion silently queries nothing. Exemplar
  helper: `src/pages/Register.test.tsx`.

## Prove interaction tests are sensitive

- A test that pins a listener-driven flag (a keydown clears a value, focus
  parks a button, Escape closes an overlay) targets the element that actually
  sets the flag, and is proven by a revert run: temporarily delete the
  behavior, watch the test fail, restore it. Events delivered to the wrong
  element pass vacuously - one revert spot-check per flag claim beats shipping
  a test that survives its own bug.
- Prefer user-event over `fireEvent` (it works in happy-dom here, including
  form submission and Escape at the focused overlay panel); the exception is a
  click whose own focus move erases the tested precondition. Pages re-render
  while their queries settle, so re-query after waiting for a state before
  clicking - an early-found trigger can be a detached node by click time
  (exemplar: the row-menu retry in `BudgetDetailPage.test.tsx`).
