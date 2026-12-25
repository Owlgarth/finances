import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { AlertTriangle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { budgetsApi, transactionsApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import type { ParsedReceipt, Transaction, TransactionItemInput } from '../../types'
import { useEnabledCurrencies } from '../../hooks/useDomain'
import type { TransactionFieldPatch } from '../../hooks/useTransactionFieldSave'
import { getApiErrorMessage } from '../../utils/errors'
import { normalizeAmountInput } from '../../utils/amountInput'
import { formatAmount } from '../../utils/format'
import { itemsToRows, RECEIPT_LOW_CONFIDENCE, warningsFor } from '../../utils/receiptMapping'
import { itemFallbackName, rowsToItems } from '../../utils/transactionItems'
import { primaryButtonClass, secondaryButtonClass } from '../common/formStyles'
import CheckField from './CheckField'
import ReceiptItems from './ReceiptItems'
import type { Row } from '../transactions/TransactionItemsList'

export interface AttachmentReadResultProps {
  /** The saved transaction as the record host loaded it. */
  transaction: Transaction
  /** The stored parser result: `review.parsed` from hooks/useExtractionPolling. */
  parsed: ParsedReceipt
  /** The record's one-field save (hooks/useTransactionFieldSave). Each "Use"
   *  and the description fill after an items save go through it: every one is
   *  a full-replace PUT built from the loaded row, so they share its state. */
  save: (patch: TransactionFieldPatch) => Promise<Transaction>
  /** The record's pending-save gate: nothing here saves while it is true. */
  isSaving: boolean
  /** Clears the caller's `review`; the conditional render unmounts this component. */
  onClose: () => void
}

/** One read value the block offers onto the transaction. */
type ReadField = 'description' | 'date' | 'amount' | 'currencyCode'

/** One row of the block: the read value, the stored one, and the patch "Use" sends. */
interface ReadRow {
  field: ReadField
  label: string
  read: string
  current: string
  patch: TransactionFieldPatch | null
  same: boolean
  confidence: number
  present: boolean
  mono: boolean
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
// The parser's total is already a wire decimal string, so it is validated and
// sent as is, never run through the style-aware input normalizer (that one
// exists for typed drafts: under the EU number style it strips a dot followed
// by three digits as a thousands separator). Zero is left out because the
// server rejects it for every transaction type.
const WIRE_TOTAL = /^\d{1,17}(\.\d{1,2})?$/

// Text action beside a read value: the small register stays, and touch-hit
// carries the tap area to the 44px coarse floor. The row is short, so the
// full shared control height would stretch the label line.
const useActionClass =
  'shrink-0 text-xs font-medium text-primary hover:underline touch-hit ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
  'disabled:cursor-not-allowed disabled:opacity-50'

/** A stored receipt read shown inline in the record's Receipt section: each
 *  read value beside the transaction's current one with "Use", flagged values
 *  in the check treatment, the read items in the shared row editor, and the
 *  Replace / Append saves. Mount-per-use: rows seed from `parsed` in the
 *  useState initializer, so the caller keys this component per result and
 *  unmounts it on close - that remount is what re-seeds rows for the next
 *  read. */
export default function AttachmentReadResult({
  transaction,
  parsed,
  save,
  isSaving,
  onClose,
}: AttachmentReadResultProps) {
  const { t } = useTranslation('transactions')
  const { workspace } = useWorkspace()
  const { t: tCommon } = useTranslation('common')
  const queryClient = useQueryClient()
  const { data: enabledCurrencies } = useEnabledCurrencies()
  const currencies = enabledCurrencies ?? []

  // Categories of the transaction category's budget - the same cache family
  // as the transaction form's and the items editor's category queries, so
  // warm entries are shared. A null budget id (uncategorized transaction)
  // leaves the list empty, which disables the per-item selects.
  const { data: budgetCategories = [] } = useQuery({
    queryKey: wsKey(workspace?.id, ['categories', transaction.category_budget_id]),
    queryFn: () => budgetsApi.listCategories(transaction.category_budget_id!),
    enabled: transaction.category_budget_id != null,
  })
  const categoryOptions = budgetCategories.map((c) => ({ value: c.id, label: c.name }))

  const merchant = parsed.merchant?.trim() ?? ''
  const date = parsed.date !== null && ISO_DATE.test(parsed.date) ? parsed.date : null
  const total =
    parsed.total !== null && WIRE_TOTAL.test(parsed.total) && /[1-9]/.test(parsed.total) ? parsed.total : null
  // With an account the server takes the currency from it and rejects any other
  // code; an account-less row takes an enabled code, in the enabled list's casing.
  const currency =
    transaction.account_id == null
      ? (currencies.find((c) => c.code.toUpperCase() === parsed.currency?.toUpperCase())?.code ?? null)
      : null

  const warnings = warningsFor(parsed)
  const [dismissed, setDismissed] = useState<Partial<Record<ReadField, boolean>>>({})
  // A read value is flagged by a warning that names its field, or by a confidence
  // under the review line. An unread value (confidence 0.0 by the parser
  // contract) is not flagged for confidence: absent is not uncertain.
  const isFlagged = (field: ReadField, confidence: number, present: boolean): boolean =>
    !dismissed[field] &&
    (warnings.some((w) => w.field === field) || (present && confidence < RECEIPT_LOW_CONFIDENCE))
  const messageFor = (field: ReadField): string => {
    const own = warnings.find((w) => w.field === field)
    return own ? t(own.key, { defaultValue: own.key }) : t('receipts.attachmentRead.lowConfidence')
  }

  // Mount-per-use: rows seed from `parsed` in the initializer, so the caller
  // keys this component per result and unmounts it on close.
  const [rows, setRows] = useState<Row[]>(() => itemsToRows(parsed.items))
  // Row ids that still carry the low-confidence flag, seeded once beside the
  // rows: a seeded row is flagged when its item was read under the review
  // line. Tracked by id, so added and removed rows never move a flag.
  const [flaggedRowIds, setFlaggedRowIds] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        rows
          .filter((_, index) => parsed.items[index].confidence < RECEIPT_LOW_CONFIDENCE)
          .map((row) => row.id),
      ),
  )
  // The row was edited, or the user said it is correct: its flag goes.
  const checkRow = (rowId: string) =>
    setFlaggedRowIds((prev) => {
      if (!prev.has(rowId)) return prev
      const next = new Set(prev)
      next.delete(rowId)
      return next
    })

  const notRead = t('receipts.attachmentRead.notRead')
  const readRows: ReadRow[] = [
    {
      field: 'description',
      label: t('receipts.attachmentRead.merchant'),
      read: merchant !== '' ? merchant : notRead,
      current: transaction.description,
      patch: merchant !== '' ? { description: merchant } : null,
      same: merchant === transaction.description.trim(),
      confidence: parsed.confidence.merchant,
      present: merchant !== '',
      mono: false,
    },
    {
      field: 'date',
      label: t('receipts.attachmentRead.date'),
      read: date ?? notRead,
      current: transaction.date,
      patch: date !== null ? { date } : null,
      same: date === transaction.date,
      confidence: parsed.confidence.date,
      present: date !== null,
      mono: true,
    },
    {
      field: 'amount',
      label: t('receipts.attachmentRead.total'),
      read: parsed.total !== null ? `${parsed.total} ${parsed.currency ?? ''}`.trim() : notRead,
      current: formatAmount(transaction.amount, transaction.currency_code),
      patch: total !== null ? { amount: total } : null,
      same: total !== null && total === transaction.amount,
      confidence: parsed.confidence.total,
      present: parsed.total !== null,
      mono: true,
    },
    {
      field: 'currencyCode',
      label: t('receipts.attachmentRead.currency'),
      read: parsed.currency ?? notRead,
      current: transaction.currency_code,
      patch: currency !== null ? { currency_code: currency } : null,
      same: currency !== null && currency === transaction.currency_code,
      confidence: parsed.confidence.currency,
      present: parsed.currency !== null,
      mono: true,
    },
  ]

  const handleUse = async (patch: TransactionFieldPatch) => {
    try {
      await save(patch)
    } catch (err) {
      toast.error(getApiErrorMessage(err, t('form.saveFailed')))
    }
  }

  // The parsed merchant becomes the transaction description only when the user
  // never gave one: blank, or the old receipt-first flow's 'Receipt' placeholder.
  // An intentional description is never overwritten.
  const merchantFillsDescription = (): boolean => {
    const current = transaction.description.trim()
    return merchant !== '' && (current === '' || current === 'Receipt')
  }

  const saveItems = useMutation({
    mutationFn: async ({ mode, rows: normalizedRows }: { mode: 'replace' | 'append'; rows: Row[] }) => {
      let items = rowsToItems(
        normalizedRows,
        itemFallbackName(categoryOptions, transaction.category_id, t('items.part')),
      )
      let restCategoryId: number | null = null
      if (mode === 'append') {
        const existing = await transactionsApi.listItems(transaction.id)
        // Filter out the system remainder row the items response carries: the
        // replace endpoint re-creates it via coverage normalization, so
        // re-sending it as a user row would double-count the uncovered amount.
        const current: TransactionItemInput[] = existing.items.filter((i) => !i.is_remainder).map((i) => ({
          name: i.name,
          quantity: i.quantity,
          unit_price: i.unit_price,
          line_total: i.line_total,
          category_id: i.category_id,
        }))
        items = [...current, ...items]
        // Every write recreates the remainder row, so its category is sent again.
        restCategoryId = existing.items.find((i) => i.is_remainder)?.category_id ?? null
      }
      const saved = await transactionsApi.replaceItems(transaction.id, items, restCategoryId)
      if (merchantFillsDescription()) {
        // Best-effort, strictly AFTER the durable items save: if this update
        // failed the whole mutation, a retry would re-run the append branch and
        // duplicate the rows just saved. The description just stays unset.
        try {
          await save({ description: merchant })
        } catch {
          // Swallowed deliberately - see comment above.
        }
      }
      return saved
    },
    onSuccess: () => {
      // Reset, not invalidate: the split editor keeps its own rows and only a
      // fresh mount shows the new ones.
      queryClient.resetQueries({ queryKey: wsKey(workspace?.id, ['transaction-items', transaction.id]) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['transactions']) })
      toast.success(t('receipts.attachmentRead.saved'))
      onClose()
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('receipts.attachmentRead.saveFailed'))),
  })

  /** Amount columns go to the wire in its dot-decimal shape: normalize every
   *  non-empty field at the save seam (the inputs keep the raw draft), empty
   *  fields pass through unchanged - rowsToItems owns their defaults. Any
   *  typed-but-unparseable value aborts the save: a comma-decimal quantity
   *  must never silently lose its fraction to truncation. */
  const normalizeRows = (): Row[] | null => {
    const next: Row[] = []
    for (const r of rows) {
      const quantity = r.quantity === '' ? '' : normalizeAmountInput(r.quantity)
      const unit_price = r.unit_price === '' ? '' : normalizeAmountInput(r.unit_price)
      const line_total = r.line_total === '' ? '' : normalizeAmountInput(r.line_total)
      if (quantity === null || unit_price === null || line_total === null) return null
      next.push({ ...r, quantity, unit_price, line_total })
    }
    return next
  }

  const handleSaveItems = (mode: 'replace' | 'append') => {
    const normalized = normalizeRows()
    if (normalized === null) return toast.error(tCommon('validation.amountInvalid'))
    saveItems.mutate({ mode, rows: normalized })
  }

  // The tile's action unmounts with the click that queued the read, so focus
  // sits on the body while the user waits. Hand it to the block, but never
  // take it from an editor the user opened meanwhile (a blur there commits a
  // half-typed draft).
  const blockRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (document.activeElement === document.body) blockRef.current?.focus()
  }, [])

  return (
    <section
      ref={blockRef}
      aria-label={t('receipts.attachmentRead.title')}
      tabIndex={-1}
      className="space-y-3 rounded-sm border border-border p-3 outline-hidden"
    >
      <p className="text-xs font-medium text-text">{t('receipts.attachmentRead.title')}</p>
      {/* Rendered once, when the block appears: the changing content below stays out of any live region. */}
      <span className="sr-only" role="status">{t('receipts.attachmentRead.statusAnnouncement')}</span>

      {warnings.length > 0 && (
        <div className="p-3 bg-warning-bg border border-warning/40 rounded-sm text-xs text-warning-text">
          <p className="mb-1 inline-flex items-center gap-1 font-medium">
            <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" /> {t('receipts.attachmentRead.parserFlagged')}
          </p>
          <ul className="list-disc pl-4">
            {warnings.map((w) => <li key={w.code}>{t(w.key, { defaultValue: w.key })}</li>)}
          </ul>
        </div>
      )}

      <div className="divide-y divide-border">
        {readRows.map((row) => (
          <CheckField
            key={row.field}
            flag={isFlagged(row.field, row.confidence, row.present)}
            message={messageFor(row.field)}
            onCorrect={() => setDismissed((prev) => ({ ...prev, [row.field]: true }))}
          >
            <div className="py-1.5">
              <div className="flex min-w-0 items-center justify-between gap-2">
                <span className="shrink-0 text-[11px] font-medium uppercase tracking-wider text-text-muted">{row.label}</span>
                {row.patch && (
                  <button
                    type="button"
                    onClick={() => row.patch && void handleUse(row.patch)}
                    disabled={isSaving || saveItems.isPending || row.same}
                    aria-label={t('receipts.attachmentRead.useAria', { field: row.label })}
                    className={useActionClass}
                  >
                    {t('receipts.attachmentRead.use')}
                  </button>
                )}
              </div>
              <p className={`flex min-w-0 items-baseline gap-1.5 text-sm text-text${row.mono ? ' font-mono text-xs' : ''}`}>
                <span className={row.present ? 'min-w-0 truncate' : 'min-w-0 truncate text-text-muted'}>{row.read}</span>
                <span className="min-w-0 truncate text-xs text-text-muted">
                  {t('receipts.attachmentRead.current', { value: row.current })}
                </span>
              </p>
            </div>
          </CheckField>
        ))}
      </div>

      {rows.length > 0 ? (
        <ReceiptItems
          rows={rows}
          onChange={setRows}
          flaggedRowIds={flaggedRowIds}
          onRowChecked={checkRow}
          total={transaction.amount}
          currencyCode={transaction.currency_code}
          categoryOptions={categoryOptions}
          transactionCategoryId={transaction.category_id}
        />
      ) : (
        <p className="text-xs text-text-muted">{t('receipts.attachmentRead.noItems')}</p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onClose} className={secondaryButtonClass}>
          {t('receipts.attachmentRead.cancel')}
        </button>
        <button
          type="button"
          onClick={() => handleSaveItems('append')}
          disabled={saveItems.isPending || isSaving || rows.length === 0}
          className={secondaryButtonClass}
        >
          {t('receipts.attachmentRead.append')}
        </button>
        <button
          type="button"
          onClick={() => handleSaveItems('replace')}
          disabled={saveItems.isPending || isSaving || rows.length === 0}
          className={primaryButtonClass}
        >
          {saveItems.isPending ? t('receipts.attachmentRead.saving') : t('receipts.attachmentRead.replace')}
        </button>
      </div>
    </section>
  )
}
