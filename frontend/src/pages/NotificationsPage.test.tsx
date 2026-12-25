// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLocation } from 'react-router-dom'
import NotificationsPage from './NotificationsPage'
import { renderWithProviders } from '../test/testUtils'
import type { AppNotification } from '../types'

const api = vi.hoisted(() => ({ list: vi.fn(), markRead: vi.fn(), unreadCount: vi.fn() }))
const switchTo = vi.hoisted(() => vi.fn())
vi.mock('../api/client', () => ({ notificationsApi: api }))
vi.mock('../hooks/useWorkspaceSwitch', () => ({ useWorkspaceSwitch: () => ({ switchTo }) }))
vi.mock('../components/layout/PageHeader', () => ({
  default: ({ title, actions }: { title: string; actions: React.ReactNode }) => <header><h1>{title}</h1>{actions}</header>,
}))
const workspaces = [{ id: 1, name: 'Home' }, { id: 2, name: 'Work' }]
vi.mock('../contexts/WorkspaceContext', () => ({ useWorkspace: () => ({ workspace: workspaces[0], workspaces }) }))

const rent: AppNotification = {
  id: 1, kind: 'payment_due', workspace_id: 1, workspace_name: 'Home', event_date: '2020-01-01', is_read: false,
  created_at: '2020-01-01T09:00:00Z', name: 'Rent', amount: '2500.00', currency_code: 'PLN', planned_type: 'expense',
  planned_id: 7, account_id: null, budget_id: null, percent: null, planned_amount: null,
}

function Where() {
  return <output>{useLocation().pathname}</output>
}
const renderPage = () => renderWithProviders(<><NotificationsPage /><Where /></>, { route: '/notifications' })

beforeEach(() => {
  vi.clearAllMocks()
  api.markRead.mockResolvedValue(undefined)
})

describe('NotificationsPage', () => {
  it('opens the payment and marks the row as read', async () => {
    api.list.mockResolvedValue({ items: [rent], unread_count: 1 })
    renderPage()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /Rent/ }))

    expect(screen.getByRole('status').textContent).toBe('/planned/7')
    await waitFor(() => expect(api.markRead).toHaveBeenCalledWith([1]))
  })

  it('switches the workspace first when the payment is in another one', async () => {
    api.list.mockResolvedValue({ items: [{ ...rent, workspace_id: 2, workspace_name: 'Work' }], unread_count: 1 })
    renderPage()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /Rent/ }))

    expect(switchTo).toHaveBeenCalledWith(workspaces[1], undefined, '/planned/7')
  })

  it('marks everything as read, and offers that only when something is new', async () => {
    api.list.mockResolvedValueOnce({ items: [rent], unread_count: 1 })
    api.list.mockResolvedValue({ items: [{ ...rent, is_read: true }], unread_count: 0 })
    renderPage()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Mark all as read' }))

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Mark all as read' })).toBeNull())
    expect(api.markRead).toHaveBeenCalledWith(undefined)
  })

  it('explains an empty list', async () => {
    api.list.mockResolvedValue({ items: [], unread_count: 0 })
    renderPage()

    expect(await screen.findByText('Nothing to look at')).toBeTruthy()
  })
})
