// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { tagsApi } from '../../api/client'
import { renderWithProviders } from '../../test/testUtils'
import WorkspaceTagsSection from './WorkspaceTagsSection'

let canWrite = true
vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ canWrite }) }))
vi.mock('../../contexts/WorkspaceContext', () => ({ useWorkspace: () => ({ workspace: { id: 1, name: 'Home' } }) }))
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return { ...actual, tagsApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() } }
})

const HOLIDAY = { id: 3, name: 'Holiday', color: 'blue' }

beforeEach(() => {
  vi.resetAllMocks()
  canWrite = true
  vi.mocked(tagsApi.list).mockResolvedValue([HOLIDAY])
})

describe('WorkspaceTagsSection', () => {
  it('renames a tag and keeps its color', async () => {
    vi.mocked(tagsApi.update).mockResolvedValue({ ...HOLIDAY, name: 'Travel' })
    renderWithProviders(<WorkspaceTagsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Rename Holiday' }))
    fireEvent.change(screen.getByLabelText('New name for Holiday'), { target: { value: ' Travel ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(tagsApi.update).toHaveBeenCalledWith(3, { name: 'Travel', color: 'blue' }))
    await waitFor(() => expect(screen.queryByLabelText('New name for Holiday')).toBeNull())
  })

  it('asks before deleting', async () => {
    vi.mocked(tagsApi.delete).mockResolvedValue(undefined)
    renderWithProviders(<WorkspaceTagsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Holiday' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('The transactions stay.')
    expect(tagsApi.delete).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(tagsApi.delete).toHaveBeenCalledWith(3))
  })

  it('shows a viewer the list without the buttons', async () => {
    canWrite = false
    renderWithProviders(<WorkspaceTagsSection />)
    const link = await screen.findByRole('link', { name: 'Holiday' })
    expect(link.getAttribute('href')).toContain('tag=3')
    expect(screen.queryByRole('button')).toBeNull()
  })
})
