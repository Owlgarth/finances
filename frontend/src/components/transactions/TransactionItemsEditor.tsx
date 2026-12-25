import { useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Split } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { budgetsApi, transactionsApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import type { Transaction, TransactionItem, TransactionItemInput } from '../../types'
import { getApiErrorMessage } from '../../utils/errors'
import {
  emptyRow,
  hasInvalidNumber,
  itemFallbackName,
  quantityToInput,
  rowsToItems,
  splitBalance,
} from '../../utils/transactionItems'
import { recordGlyph } from '../common/IconColorPicker'
import { secondaryButtonClass } from '../common/formStyles'
import TransactionItemsList from './TransactionItemsList'
import type { Row } from './TransactionItemsList'

/** The stored parts as editing rows. The server's own remainder row is never
 *  one of them: re-sending it would double-count it. */
const toRows = (items: TransactionItem[]): Row[] =>
  items
    .filter((i) => !i.is_remainder)
    .map((i) => ({
      id: crypto.randomUUID(),
      name: i.name,
      quantity: quantityToInput(i.quantity),
      unit_price: i.unit_price ?? '',
      line_total: i.line_total ?? '',
      categoryId: i.category_id ?? null,
    }))

interface SplitPayload {
  items: TransactionItemInput[]
  restCategoryId: number | null
  restName: string
}

interface Props {
  transaction: Transaction
}

/** The record's split. It saves as the user edits, like the record's other
 *  fields: when focus leaves a field, and at once for a picked category or a
 *  removed part. */
export default function TransactionItemsEditor({ transaction }: Props) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('transactions')
  const { data } = useQuery({
    queryKey: wsKey(workspace?.id, ['transaction-items', transaction.id]),
    queryFn: () => transactionsApi.listItems(transaction.id),
  })
  if (!data) return <div className="h-8 bg-surface-muted rounded-sm animate-pulse" aria-label={t('items.loading')} />
  // The editor owns the rows from here on. A surface that replaces the items (a
  // read receipt) resets this query, which mounts the editor again.
  return <SplitEditor key={transaction.id} transaction={transaction} initialItems={data.items} />
}

function SplitEditor({ transaction, initialItems }: { transaction: Transaction; initialItems: TransactionItem[] }) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('transactions')
  const queryClient = useQueryClient()

  // Categories of the transaction category's budget; an uncategorized
  // transaction has no such budget, and its parts cannot have a category.
  const { data: categories = [] } = useQuery({
    queryKey: wsKey(workspace?.id, ['categories', transaction.category_budget_id]),
    queryFn: () => budgetsApi.listCategories(transaction.category_budget_id!),
    enabled: transaction.category_budget_id != null,
  })
  const categoryOptions = categories.map((c) => ({ value: c.id, label: c.name, leading: recordGlyph(c) }))

  const stored = initialItems.find((i) => i.is_remainder)
  const restName = stored?.name ?? ''
  const [rows, setRows] = useState<Row[]>(() => toRows(initialItems))
  const [restCategoryId, setRestCategoryId] = useState<number | null>(stored?.category_id ?? null)
  // The newest values, for the save: picking a category moves the focus in the
  // same event, and that blur must not save the rows from before the pick.
  const latest = useRef({ rows, restCategoryId })
  const edit = (nextRows: Row[], nextRest: number | null) => {
    latest.current = { rows: nextRows, restCategoryId: nextRest }
    setRows(nextRows)
    setRestCategoryId(nextRest)
  }

  const payloadOf = (nextRows: Row[], nextRest: number | null): SplitPayload => ({
    items: rowsToItems(nextRows, itemFallbackName(categoryOptions, transaction.category_id, t('items.part'))),
    restCategoryId: nextRest,
    restName,
  })
  // What the server has or is about to have, so an unchanged blur saves nothing.
  const [initialKey] = useState(() => JSON.stringify(payloadOf(rows, restCategoryId)))
  const sent = useRef(initialKey)

  const save = useMutation({
    // One at a time, in order: every save sends the whole list, so the last
    // one always wins.
    scope: { id: `transaction-items-${transaction.id}` },
    mutationFn: (payload: SplitPayload) =>
      transactionsApi.replaceItems(transaction.id, payload.items, payload.restCategoryId, payload.restName),
    onSuccess: (response) => {
      // The rows on screen stay: replacing them would move the focus and
      // rewrite an amount that is being typed. The cache serves the next open.
      queryClient.setQueryData(wsKey(workspace?.id, ['transaction-items', transaction.id]), response)
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['transactions']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-summary']) })
    },
    // Forget the payload, so that the next blur or "Try again" sends it again.
    onError: () => {
      sent.current = ''
    },
  })

  const isBlocked = (nextRows: Row[]): boolean =>
    nextRows.some(hasInvalidNumber) || (splitBalance(nextRows, transaction.amount)?.over ?? 0) > 0
  const blocked = isBlocked(rows)

  const commit = () => {
    const { rows: nextRows, restCategoryId: nextRest } = latest.current
    if (isBlocked(nextRows)) return
    const payload = payloadOf(nextRows, nextRest)
    const key = JSON.stringify(payload)
    if (key === sent.current) return
    sent.current = key
    save.mutate(payload)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Enter and Escape leave the field, which saves it. Escape must not reach
    // the panel around the record: it would close it with the text unsaved.
    if (!(event.target instanceof HTMLInputElement) || (event.key !== 'Enter' && event.key !== 'Escape')) return
    event.preventDefault()
    event.stopPropagation()
    event.target.blur()
  }

  if (rows.length === 0) {
    return (
      <div className="space-y-2 pt-1">
        <p className="text-xs text-text-muted">{t('items.intro')}</p>
        <button
          type="button"
          onClick={() => edit([emptyRow()], restCategoryId)}
          className={`${secondaryButtonClass} inline-flex items-center gap-1.5`}
        >
          <Split size={14} strokeWidth={1.5} aria-hidden="true" /> {t('items.start')}
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-2 pt-1" onBlur={commit} onKeyDown={handleKeyDown}>
      <TransactionItemsList
        rows={rows}
        onChange={(next) => edit(next, restCategoryId)}
        onCommit={commit}
        amount={transaction.amount}
        currencyCode={transaction.currency_code}
        categoryOptions={categoryOptions}
        transactionCategoryId={transaction.category_id}
        restCategoryId={restCategoryId}
        onRestCategoryIdChange={(next) => edit(rows, next)}
        restName={restName}
      />
      <div role="status" className="text-xs text-text-muted">
        {blocked
          ? t('items.notSaved')
          : save.isPending
            ? t('editor.saving')
            : save.isSuccess && t('editor.saved')}
      </div>
      {save.isError && !blocked && (
        <p role="alert" className="flex flex-wrap items-center gap-x-2 text-xs text-negative-text">
          {getApiErrorMessage(save.error, t('editor.saveFailed'))}
          <button
            type="button"
            onClick={commit}
            className="font-medium underline touch-hit rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
          >
            {t('editor.retry')}
          </button>
        </p>
      )}
    </div>
  )
}
