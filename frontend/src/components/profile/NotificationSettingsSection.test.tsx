// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import NotificationSettingsSection from './NotificationSettingsSection'
import { renderWithProviders } from '../../test/testUtils'
import type { NotificationSettings } from '../../types'

const api = vi.hoisted(() => ({ getSettings: vi.fn(), updateSettings: vi.fn() }))
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return { ...actual, notificationsApi: api }
})
vi.mock('../../contexts/WorkspaceContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../contexts/WorkspaceContext')>()
  return {
    ...actual,
    useWorkspace: () => ({ workspaces: [{ id: 1, name: 'Home' }, { id: 2, name: 'Work' }] }),
  }
})

const time = { minimum: 0, maximum: 1440, max_steps: 5 }
let stored: NotificationSettings

beforeEach(() => {
  stored = {
    timezone: 'Europe/Warsaw',
    remind_at: '09:00:00',
    can_email: true,
    muted_workspace_ids: [2],
    rules: {
      payment_due: { in_app: true, email: false, steps: [72, 24, 0] },
      income_due: { in_app: false, email: false, steps: [0] },
      overdue: { in_app: true, email: false, steps: [24] },
      budget_limit: { in_app: true, email: false, steps: [80, 100] },
      low_balance: { in_app: true, email: false, steps: [7] },
    },
    limits: {
      payment_due: { unit: 'hours_before', ...time },
      income_due: { unit: 'hours_before', ...time },
      overdue: { unit: 'hours_after', ...time, minimum: 1 },
      budget_limit: { unit: 'percent', minimum: 1, maximum: 200, max_steps: 5 },
      low_balance: { unit: 'days_ahead', minimum: 1, maximum: 60, max_steps: 1 },
    },
  }
  api.getSettings.mockImplementation(async () => stored)
  api.updateSettings.mockReset().mockImplementation(async (patch) => {
    stored = { ...stored, ...patch, rules: { ...stored.rules, ...patch.rules } }
    return stored
  })
})

const card = async (name: string) => within(await screen.findByRole('region', { name }))

describe('NotificationSettingsSection', () => {
  it('adds a moment in days and stores it in hours', async () => {
    renderWithProviders(<NotificationSettingsSection />)
    const payments = await card('Upcoming payments')

    fireEvent.change(payments.getByLabelText('How many'), { target: { value: '7' } })
    fireEvent.click(payments.getByRole('button', { name: 'Add' }))

    expect(await payments.findByText('7 days before')).toBeTruthy()
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({
      rules: { payment_due: { in_app: true, email: false, steps: [0, 24, 72, 168] } },
    }))
  })

  it('refuses a number outside the limits without saving', async () => {
    renderWithProviders(<NotificationSettingsSection />)
    const payments = await card('Upcoming payments')

    fireEvent.change(payments.getByLabelText('How many'), { target: { value: '61' } })
    fireEvent.click(payments.getByRole('button', { name: 'Add' }))

    expect(payments.getByRole('alert').textContent).toBe('Enter a whole number from 0 to 60')
    expect(api.updateSettings).not.toHaveBeenCalled()
  })

  it('removes a moment but never the last one', async () => {
    renderWithProviders(<NotificationSettingsSection />)
    const payments = await card('Upcoming payments')
    const late = await card('Late payments')

    fireEvent.click(payments.getByRole('button', { name: 'Remove: 1 day before' }))

    await waitFor(() => expect(payments.queryByText('1 day before')).toBeNull())
    expect(late.getByRole<HTMLButtonElement>('button', { name: 'Remove: 1 day after' }).disabled).toBe(true)
  })

  it('hides the moments of a kind that is off and brings a muted workspace back', async () => {
    renderWithProviders(<NotificationSettingsSection />)
    const income = await card('Expected income')
    expect(income.queryByText('Tell me')).toBeNull()

    fireEvent.click(screen.getByRole('switch', { name: 'Notifications from Work' }))

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ muted_workspace_ids: [] }))
  })

  it('puts the stored value back when a save is refused', async () => {
    api.updateSettings.mockRejectedValueOnce(new Error('offline'))
    renderWithProviders(<NotificationSettingsSection />)
    const late = await card('Late payments')
    const email = late.getByRole('switch', { name: 'Late payments: by email' })

    fireEvent.click(email)

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled())
    await waitFor(() => expect(email.getAttribute('aria-checked')).toBe('false'))
  })
})
