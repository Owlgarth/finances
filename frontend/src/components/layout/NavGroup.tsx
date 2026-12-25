import { useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'

const STORAGE_KEY = 'nav_closed_groups'

function readClosed(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

interface NavGroupProps {
  /** Stable id the open state is remembered under. */
  id: string
  /** The group's name, for the fold button's accessible name. */
  name: string
  /** The icon rail: only the row shows, with nothing to fold. */
  collapsed: boolean
  /** The group's own row, a link. */
  row: ReactNode
  /** The rows under it. */
  children: ReactNode
}

/** A sidebar row with rows of its own under it, and a button on the row that
 *  folds them away. The choice is remembered in this browser. */
export default function NavGroup({ id, name, collapsed, row, children }: NavGroupProps) {
  const { t } = useTranslation('nav')
  const [open, setOpen] = useState(() => !readClosed().includes(id))

  const toggle = () => {
    const next = !open
    setOpen(next)
    const others = readClosed().filter((closed) => closed !== id)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next ? others : [...others, id]))
    } catch {
      // Storage can be blocked; the group still folds until the next load.
    }
  }

  if (collapsed) return row

  return (
    <>
      <div className="relative">
        {row}
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-label={t('groupItems', { name })}
          className="absolute inset-y-0 right-1 my-auto flex h-6 w-6 items-center justify-center rounded-sm text-text-muted hover:text-text pointer-coarse:h-11 pointer-coarse:w-11 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus"
        >
          <ChevronDown
            size={14}
            strokeWidth={1.5}
            aria-hidden="true"
            className={`transition-transform ${open ? '' : '-rotate-90'}`}
          />
        </button>
      </div>
      {open && children}
    </>
  )
}
