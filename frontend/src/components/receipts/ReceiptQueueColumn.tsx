import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'
import type { Receipt } from '../../types'
import ReceiptRow from './ReceiptRow'
import { secondaryButtonClass } from '../common/formStyles'

/** One group of open receipts, in the order the API returns them. */
export interface ReceiptGroup {
  labelKey: 'receipts.list.groupReady' | 'receipts.list.groupProgress' | 'receipts.list.groupHelp'
  items: Receipt[]
}

interface QueueProps {
  /** The groups that have at least one receipt. */
  groups: ReceiptGroup[]
  /** Shown in place of the rows while there is no group: loading, empty or failed. */
  placeholder: ReactNode
  /** The open receipt's id (the route's :id). */
  selectedId: number | null
}

interface ColumnProps extends QueueProps {
  /** Opens a receipt through the host: the entry is replaced, and the host asks before it
   *  leaves a form with unsaved edits. */
  onOpen: (receipt: Receipt) => void
}

interface RowsProps {
  groups: ReceiptGroup[]
  selectedId: number | null
  onOpen: (receipt: Receipt) => void
}

const GROUP_LABEL_CLASS = 'font-mono text-[10px] font-medium uppercase tracking-wider text-text-muted'

const MENU_PANEL_CLASS =
  'absolute left-0 top-full mt-1 w-72 max-w-[calc(100vw-3rem)] py-1 bg-surface border border-border rounded-sm max-h-[280px] overflow-y-auto z-popover'

// Focuses the first or the last item of a menu panel that is already on screen.
function focusMenuEnd(panel: HTMLDivElement | null, end: 'first' | 'last') {
  const items = panel?.querySelectorAll<HTMLElement>('a[role="menuitem"]')
  if (items === undefined || items.length === 0) return
  const target = end === 'first' ? items[0] : items[items.length - 1]
  target.focus()
}

export default function ReceiptQueueColumn({ groups, placeholder, selectedId, onOpen }: ColumnProps) {
  const { t } = useTranslation('transactions')
  return (
    // Beside the form, which is the tall pane: sticky keeps the queue in view while the
    // form scrolls, and the height bound keeps its bottom inside the scrollport once it
    // sticks. Opaque, with no z utility: nothing scrolls under it. Below 1280 it is
    // display:none by CSS and never unmounted, so a resize across that line remounts
    // neither the photo nor the form.
    <aside
      aria-label={t('receipts.queue.label')}
      className="sticky top-6 self-start hidden xl:block w-60 shrink-0 max-h-[calc(100vh-3rem)] overflow-y-auto bg-surface border border-border rounded-sm"
    >
      {groups.length === 0 ? placeholder : <QueueRows groups={groups} selectedId={selectedId} onOpen={onOpen} />}
    </aside>
  )
}

function QueueRows({ groups, selectedId, onOpen }: RowsProps) {
  const { t } = useTranslation('transactions')
  const listRef = useRef<HTMLDivElement>(null)

  // A row tap on the bare list swaps the route element, which remounts this queue and
  // drops focus to <body>: keyboard users would have to Tab back in before the arrows
  // work. Focus the selected row once per mount. Below 1280 the column is display:none
  // and the call does nothing.
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('a[aria-current="true"]')?.focus()
  }, [])

  // Up and Down move focus to the neighbouring row and, because a receipt is open
  // wherever this column shows, the selection with it. The handler sits on the list, so
  // keys pressed in the form or the photo never reach it. The selection goes through the
  // host, like a tap, so it asks before it leaves a form with unsaved edits. Focus moves
  // first: a leave the confirm allows then lands with focus on the row it selected.
  function handleKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const link = e.target instanceof HTMLElement ? e.target.closest<HTMLAnchorElement>('li > a') : null
    const links = Array.from(listRef.current?.querySelectorAll<HTMLAnchorElement>('li > a') ?? [])
    const index = link ? links.indexOf(link) : -1
    const next = e.key === 'ArrowDown' ? links[index + 1] : links[index - 1]
    if (index === -1 || next === undefined) return
    e.preventDefault()
    next.focus()
    const receipt = groups
      .flatMap((group) => group.items)
      .find((item) => `/receipts/${item.id}` === next.getAttribute('href'))
    if (receipt) onOpen(receipt)
  }

  return (
    <div ref={listRef} onKeyDown={handleKeyDown}>
      {groups.map((group) => (
        <section key={group.labelKey} className="pb-2">
          <h2 className={`${GROUP_LABEL_CLASS} px-3 pt-3 pb-1`}>{t(group.labelKey, { count: group.items.length })}</h2>
          <ul className="divide-y divide-border">
            {group.items.map((receipt) => (
              <ReceiptRow key={receipt.id} receipt={receipt} selected={receipt.id === selectedId} onOpen={onOpen} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

/** The queue between 1024 and 1279: its count on a trigger, its rows in a menu. Hidden
 *  at 1280 and up by CSS, never unmounted. */
export function ReceiptQueueMenu({ groups, placeholder, selectedId, onOpen }: ColumnProps) {
  const { t } = useTranslation('transactions')
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  // Set by the trigger's own arrow keys: that end of the list takes focus once the panel
  // is up. Written in the trigger's handler and in the effect below only.
  const pendingFocusRef = useRef<'first' | 'last' | null>(null)
  const count = groups.reduce((total, group) => total + group.items.length, 0)

  // A row tap on the bare list swaps the route element and drops focus to <body>. At this
  // tier the column that would take it back is display:none, so the trigger takes it once
  // per mount. At 1280 and up the trigger is the hidden one and the call does nothing.
  useEffect(() => {
    triggerRef.current?.focus()
  }, [])

  useLayoutEffect(() => {
    const wanted = pendingFocusRef.current
    if (!open || wanted === null) return
    pendingFocusRef.current = null
    focusMenuEnd(panelRef.current, wanted)
  }, [open])

  useEffect(() => {
    if (!open) return
    const handleMouseDown = (e: MouseEvent) => {
      if (wrapRef.current?.contains(e.target as Node)) return
      // A click landing on a focusable element moves focus there through the browser's
      // own default action - never steal it. Anything else hands focus back to the
      // trigger one task later: the browser's focus move would override a focus call
      // made inside this listener.
      const target = e.target as HTMLElement | null
      const focusable = target?.closest('button, a, input, select, textarea, [tabindex]:not([tabindex="-1"])')
      setOpen(false)
      if (!focusable) setTimeout(() => triggerRef.current?.focus(), 0)
    }
    document.addEventListener('mousedown', handleMouseDown)
    return () => document.removeEventListener('mousedown', handleMouseDown)
  }, [open])

  function handleMenuKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLElement>('a[role="menuitem"]') ?? [])
    if (items.length === 0) return
    const index = items.indexOf(document.activeElement as HTMLElement)
    // The arrows wrap; Home and End jump to the ends.
    const next =
      e.key === 'Home'
        ? items[0]
        : e.key === 'End'
          ? items[items.length - 1]
          : items[(index + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]
    e.preventDefault()
    next.focus()
  }

  return (
    <div
      ref={wrapRef}
      className="relative mb-4 xl:hidden"
      onBlur={(e) => {
        // Focus leaving the trigger and the panel together closes the menu.
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return
        // Consumed while the menu is open, before the event reaches the document: the
        // check form's own Escape (its leave for the list) listens on the document and
        // yields only to prevented keys and open modals, so an open menu must take the
        // key here. Focus returns at once - a key press has no browser default to race.
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          const end = e.key === 'ArrowDown' ? 'first' : 'last'
          // A menu that is already open (focus came back to its trigger) has its items on
          // screen: focus moves now. A closed one gets them in the effect after the render.
          if (open) {
            focusMenuEnd(panelRef.current, end)
            return
          }
          pendingFocusRef.current = end
          setOpen(true)
        }}
        className={`${secondaryButtonClass} shrink-0`}
      >
        {count > 0 ? t('receipts.queue.trigger', { count }) : t('receipts.queue.label')}{' '}
        <ChevronDown
          size={14}
          strokeWidth={1.5}
          className={`inline ml-1 transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div
          ref={panelRef}
          role="menu"
          aria-label={t('receipts.queue.label')}
          onKeyDown={handleMenuKeyDown}
          onClick={() => setOpen(false)}
          className={MENU_PANEL_CLASS}
        >
          {groups.length === 0
            ? placeholder
            : groups.map((group) => (
                <Fragment key={group.labelKey}>
                  <div role="presentation" className={`${GROUP_LABEL_CLASS} px-3 pt-2 pb-1`}>
                    {t(group.labelKey, { count: group.items.length })}
                  </div>
                  {group.items.map((receipt) => (
                    <ReceiptRow key={receipt.id} receipt={receipt} selected={receipt.id === selectedId} onOpen={onOpen} menuitem />
                  ))}
                </Fragment>
              ))}
        </div>
      )}
    </div>
  )
}
