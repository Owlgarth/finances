// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../../test/testUtils'
import type { Category, CategoryMergeResult, MergePreview } from '../../types'
import CategoryMergeSheet from './CategoryMergeSheet'

const { workspaceStub, previewMock, mergeMock } = vi.hoisted(() => ({
  workspaceStub: { id: 1, name: 'Test workspace', icon: null, color: null, created_at: '2026-01-01T00:00:00Z' },
  previewMock: vi.fn(),
  mergeMock: vi.fn(),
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
    budgetsApi: {
      ...actual.budgetsApi,
      categoryMergePreview: previewMock,
      mergeCategory: mergeMock,
    },
  }
})

const BUDGET_ID = 5

function makeCategory(overrides: Partial<Category> = {}): Category {
  return {
    id: 1,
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

const SOURCE = makeCategory()
const TARGET = makeCategory({ id: 2, name: 'Savings' })
const TARGETS = [TARGET, makeCategory({ id: 3, name: 'Fun' })]

const PREVIEW: MergePreview = {
  transactions_count: 2,
  items_count: 1,
  pending_planned_count: 1,
  done_planned_count: 2,
  recurring_count: 1,
  plan_lines: [{ period_name: 'P1', currency_code: 'USD', source_amount: '10.00', target_amount: '5.00', total_amount: '15.00' }],
}

const MERGE_RESULT: CategoryMergeResult = { ...TARGET, merge_id: 77 }

const TARGET_ARIA = 'Merge into category'

async function pickTarget(name: string) {
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: TARGET_ARIA }))
  await user.click(await screen.findByRole('option', { name }))
}

function renderSheet() {
  const onMerged = vi.fn()
  const onClose = vi.fn()
  renderWithProviders(
    <CategoryMergeSheet budgetId={BUDGET_ID} source={SOURCE} targets={TARGETS} onMerged={onMerged} onClose={onClose} />,
  )
  return { onMerged, onClose }
}

describe('CategoryMergeSheet', () => {
  it('holds the confirm until a target is picked and its preview is in', async () => {
    previewMock.mockResolvedValue(PREVIEW)
    renderSheet()
    const confirm = () => screen.getByRole('button', { name: 'Merge' })
    // No target: nothing to confirm.
    expect((confirm() as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByText(/will move to/)).toBeNull()
    await pickTarget('Savings')
    // Confirm names the direction (target keeps, source goes away) once
    // the preview for the picked target has landed.
    const confirmButton = await screen.findByRole('button', { name: 'Merge into “Savings”' })
    expect((confirmButton as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByText(/2 transactions, 1 item, 3 planned items and 1 recurring rule will move to “Savings”/)).toBeTruthy()
    expect(previewMock).toHaveBeenCalledWith(BUDGET_ID, SOURCE.id, TARGET.id)
  })

  it('merges with the target keeping the history and hands the result off synchronously', async () => {
    previewMock.mockResolvedValue(PREVIEW)
    mergeMock.mockResolvedValue(MERGE_RESULT)
    const { onMerged } = renderSheet()
    await pickTarget('Savings')
    await screen.findByRole('button', { name: 'Merge into “Savings”' })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Merge into “Savings”' }))
    // First id is the target that keeps everything, the body id is the
    // source going away.
    expect(mergeMock).toHaveBeenCalledWith(BUDGET_ID, TARGET.id, SOURCE.id)
    // The hand-off runs while the sheet is still mounted (the caller owns
    // the close), carrying the undo record and the source.
    expect(onMerged).toHaveBeenCalledWith(MERGE_RESULT, SOURCE)
    expect(screen.getByRole('dialog')).toBeTruthy()
    // The settled sheet is inert: the merged flag keeps the confirm
    // disabled, so no second merge and no refetch of the just-deleted
    // source can fire from this component.
    expect((screen.getByRole('button', { name: 'Merge into “Savings”' }) as HTMLButtonElement).disabled).toBe(true)
    expect(mergeMock).toHaveBeenCalledTimes(1)
    expect(previewMock).toHaveBeenCalledTimes(1)
  })

  it('closes without merging on cancel', async () => {
    previewMock.mockResolvedValue(PREVIEW)
    const { onClose } = renderSheet()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(mergeMock).not.toHaveBeenCalled()
  })
})
