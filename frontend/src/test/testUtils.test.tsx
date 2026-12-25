// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { Link, useLocation } from 'react-router-dom'

import { useQuery } from '@tanstack/react-query'
import { screen } from '@testing-library/react'
import { useTranslation } from 'react-i18next'

import { renderWithProviders } from './testUtils'

/** Exercises every provider the harness mounts in one tree: `t()` proves the
 *  i18n singleton is initialized, useLocation and Link prove the router
 *  context, and the query proves the QueryClient resolves. Rendered text
 *  comes from catalog keys or data, never literals, matching the UI-text
 *  convention the lint rule enforces on product code. */
function HarnessProbe() {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const { data } = useQuery({ queryKey: ['harness-probe'], queryFn: () => 'probe-value' })
  return (
    <nav>
      <span>{t('undo')}</span>
      <span>{data}</span>
      <span>{pathname}</span>
      <Link to="/budgets">{t('pageHeader.back')}</Link>
    </nav>
  )
}

describe('renderWithProviders', () => {
  it('renders a component with i18n, router and query providers active', async () => {
    renderWithProviders(<HarnessProbe />, { route: '/checked-path' })
    expect(await screen.findByText('Undo')).toBeTruthy()
    expect(await screen.findByText('probe-value')).toBeTruthy()
    expect(screen.getByText('/checked-path')).toBeTruthy()
    const link = screen.getByRole('link')
    expect(link.getAttribute('href')).toBe('/budgets')
    expect(link.textContent).toBe('Back')
  })
})
