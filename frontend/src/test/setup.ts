import { afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'

// Vitest globals are off, so Testing Library's own auto-cleanup never
// registers: without this hook, a second render in one file keeps the first
// tree mounted and its text leaks into later getBy* queries. cleanup() only
// unmounts what the current file rendered, so Node files (which never
// render) pay nothing for running it.
afterEach(() => {
  cleanup()
})
