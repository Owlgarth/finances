// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../../test/testUtils'
import type { Category, CategoryUsage } from '../../types'
import CategoryDeleteSheet from './CategoryDeleteSheet'

const { workspaceStub, usageMock } = vi.hoisted(() => ({
  workspaceStub: { id: 1, name: 'Test workspace', icon: null, color: null, created_at: '2026-01-01T00:00:00Z' },
  usageMock: vi.fn(),
}))

vi.mock('../../contexts/WorkspaceContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../contexts/WorkspaceContext')>()
  return {
    ...actual,
    useWorkspace: () => ({
      workspace: workspaceStub,
      workspaces: [workspaceStub],
      userRole: 'owner',
      currentMembership: null,
      isLoading: false,
      error: null,
    }),
  }
})

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return {
    ...actual,
    budgetsApi: { ...actual.budgetsApi, categoryUsage: usageMock },
  }
})

const BUDGET_ID = 5

function makeCategory(overrides: Partial<Category> = {}): Category {
  return {
    id: 3,
    budget_id: BUDGET_ID,
    name: 'Groceries',
    color: null,
    icon: null,
    display_order: 0,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

const USED_USAGE: CategoryUsage = {
  transactions_count: 2,
  items_count: 1,
  pending_planned_count: 1,
  done_planned_count: 2,
  recurring_count: 1,
  plans: [{ period_name: 'P1', currency_code: 'USD', amount: '10.00' }],
}

const UNUSED_USAGE: CategoryUsage = {
  transactions_count: 0,
  items_count: 0,
  pending_planned_count: 0,
  done_planned_count: 0,
  recurring_count: 0,
  plans: [],
}

function renderSheet(overrides: { hasMoveTargets?: boolean } = {}) {
  return renderWithProviders(
    <CategoryDeleteSheet
      budgetId={BUDGET_ID}
      category={makeCategory()}
      hasMoveTargets={overrides.hasMoveTargets ?? false}
      onMoveThemTo={() => {}}
      onDeleted={() => {}}
      onClose={() => {}}
    />,
  )
}

describe('CategoryDeleteSheet', () => {
  it('holds the destructive button until the usage it promises to show has landed', async () => {
    usageMock.mockResolvedValue(USED_USAGE)
    const { container } = renderSheet()
    const confirm = screen.getByRole('button', { name: 'Delete' })
    expect((confirm as HTMLButtonElement).disabled).toBe(true)
    // The skeleton placeholder stands in until the counts arrive.
    expect(container.querySelector('.animate-pulse')).not.toBeNull()
    await screen.findByText(/will become uncategorized/)
    expect((confirm as HTMLButtonElement).disabled).toBe(false)
  })

  it('hides the merge hand-off when no other active category can take the rows', async () => {
    usageMock.mockResolvedValue(USED_USAGE)
    renderSheet({ hasMoveTargets: false })
    await screen.findByText(/will become uncategorized/)
    expect(screen.queryByRole('button', { name: 'Move them to…' })).toBeNull()
    // The usage sentence counts every moved family, and the cascade list
    // names each planned amount that goes away with the category.
    expect(screen.getByText('P1: 10.00 USD')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Delete and leave 2 transactions uncategorized' })).toBeTruthy()
  })

  it('offers the merge hand-off only when a move target exists, and the caller owns the switch', async () => {
    usageMock.mockResolvedValue(USED_USAGE)
    const onMoveThemTo = vi.fn()
    renderWithProviders(
      <CategoryDeleteSheet
        budgetId={BUDGET_ID}
        category={makeCategory()}
        hasMoveTargets
        onMoveThemTo={onMoveThemTo}
        onDeleted={() => {}}
        onClose={() => {}}
      />,
    )
    const moveButton = await screen.findByRole('button', { name: 'Move them to…' })
    await userEvent.setup().click(moveButton)
    expect(onMoveThemTo).toHaveBeenCalledTimes(1)
    // The sheet stays open: closing it and opening the merge sheet is the
    // caller's move.
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('treats an unused category as a plain confirm with no hand-off', async () => {
    usageMock.mockResolvedValue(UNUSED_USAGE)
    renderSheet({ hasMoveTargets: true })
    await screen.findByText('This cannot be undone.')
    // No rows anywhere means the move choice would open the merge sheet
    // with an empty pick list - it stays hidden even when targets exist.
    expect(screen.queryByRole('button', { name: 'Move them to…' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy()
    expect(screen.queryByText(/will become uncategorized/)).toBeNull()
  })

  it('names the category in the dialog title', async () => {
    usageMock.mockResolvedValue(UNUSED_USAGE)
    renderSheet()
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Delete “Groceries”' })).toBeTruthy())
    expect(usageMock).toHaveBeenCalledWith(BUDGET_ID, 3)
  })
})
