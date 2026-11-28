import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { Receipt } from '../../types'
import ReceiptRow from './ReceiptRow'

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
      className="sticky top-6 self-start hidden xl:block w-56 shrink-0 max-h-[calc(100vh-3rem)] overflow-y-auto bg-surface border border-border rounded-sm"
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
  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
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
