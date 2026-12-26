// @vitest-environment happy-dom
import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '../../test/testUtils'
import type { FilterDef } from '../../utils/listFilters'
import FilterChipsBar from './FilterChipsBar'

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return { ...actual, authApi: { ...actual.authApi, getPreferences: () => new Promise<never>(() => {}) } }
})

const def = (id: string, active: boolean) =>
  ({ id, labelKey: id, editor: 'multi', available: true, isActive: () => active }) as unknown as FilterDef<object, object>

function renderBar(onSort = vi.fn(), onSaveDefault = vi.fn()) {
  renderWithProviders(
    <FilterChipsBar
      filters={[def('Account', false), def('Category', true)]}
      values={{}}
      lookups={{}}
      filterLabel={(key) => key}
      chips={[{ id: 'Category', label: 'Category', summary: 'Food', onRemove: () => {} }]}
      onClearAll={() => {}}
      renderEditor={(d) => <p>{`Editor for ${d.id}`}</p>}
      sort={{ value: 'a', options: [{ value: 'a', label: 'Newest' }, { value: 'b', label: 'Oldest' }], onChange: onSort }}
      saveView={{
        defaults: { label: 'Save as default', hint: '', onSelect: onSaveDefault },
        matched: null, openedFrom: null, actions: { onCreate: () => {}, onEdit: () => {}, onUpdate: () => {} },
      }}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: /^Filters/ }))
}

describe('FilterChipsBar', () => {
  it('offers the filters not applied yet and opens the editor of the picked one', () => {
    renderBar()
    expect(screen.queryByRole('menuitem', { name: 'Category' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Account' }))
    expect(screen.getByText('Editor for Account')).toBeTruthy()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('marks the current order and changes it', () => {
    const onSort = vi.fn()
    renderBar(onSort)
    expect(screen.getByRole('menuitemradio', { name: 'Newest' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Oldest' }))
    expect(onSort).toHaveBeenCalledWith('b')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('saves the view from the same menu', () => {
    const onSaveDefault = vi.fn()
    renderBar(undefined, onSaveDefault)
    fireEvent.click(screen.getByRole('menuitem', { name: /Save as default/ }))
    expect(onSaveDefault).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
