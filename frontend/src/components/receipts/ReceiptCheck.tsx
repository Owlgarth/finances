import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, ChevronRight, Loader2, Trash2 } from 'lucide-react'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useReceiptDeferredDelete } from '../../hooks/useDeferredDelete'
import { clearCheckedRowCount, setCheckedRowCount } from '../../hooks/useReceiptCheckedRows'
import { hasActiveOverlay } from '../../hooks/useOverlay'
import { usePermissions } from '../../hooks/usePermissions'
import { useReceiptsList } from '../../hooks/useReceipts'
import { useEnabledCurrencies, useWorkspaceCategories } from '../../hooks/useDomain'
import { useTransactionForm, type UseTransactionFormReturn } from '../../hooks/useTransactionForm'
import FormPage from '../layout/FormPage'
import TransactionFormFields, { type TransactionFormKey } from '../transactions/TransactionFormFields'
import { destructiveButtonClass, primaryButtonClass, secondaryButtonClass } from '../common/formStyles'
import { formatAmount, formatFullDate } from '../../utils/format'
import CheckField from './CheckField'
import ReceiptImage from './ReceiptImage'
import ReceiptItems, { ItemsCategoryButton } from './ReceiptItems'
import { useReceiptPaneGuard, leaveThroughPaneGuard } from './ReceiptPaneGuardContext'
import {
  RECEIPT_LOW_CONFIDENCE,
  dropInvalidRowCategories,
  isLowRead,
  liveSummary,
  mapReceiptToSeed,
  reconcileItems,
  type FieldSource,
  type ReadField,
  type SeedCategory,
  type SeedField,
} from '../../utils/receiptMapping'
import type { Row } from '../transactions/TransactionItemsList'
import type { ParsedReceipt, ParsedReceiptItem, ReceiptDetail } from '../../types'

const EMPTY_ITEMS: ParsedReceiptItem[] = []
const NO_ROW_FLAGS: ReadonlySet<string> = new Set()
// Input types whose Enter means "commit the form". A textarea makes a new line,
// and a non-input target (a button, the document) keeps its own behaviour.
const ENTER_SAVES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number'])

interface Props {
  receipt: ReceiptDetail
  /** Called once a save went through, before the footer navigates away. The
   *  host owns the landing; the body only reports. */
  onSaved?: () => void
}

interface BodyProps {
  receipt: ReceiptDetail
  result: ParsedReceipt
  enabledCurrencyCodes: string[]
  categories: readonly SeedCategory[]
  onSaved?: () => void
  /** The node the shell's footer slot holds for this form. The footer is
   *  rendered into it; it is null on the first pass, before the slot is in
   *  the document. */
  footerHost: HTMLElement | null
}

/** Which seed fields one wrapper of the fields component carries. The amount
 *  row renders as one unit with its currency button, so both flags sit on it. */
const WRAPPER_FIELDS = {
  amount: ['amount', 'currencyCode'],
  date: ['date'],
  description: ['description'],
  items: ['items'],
  account: [],
  category: [],
} satisfies Record<TransactionFormKey, readonly ReadField[]>

/** Leaving a receipt goes to the list. Beside the queue, where a receipt is always open,
 *  the entry is replaced, so Back returns to the list and never walks the receipts. */
function useLeaveReceipt() {
  const navigate = useNavigate()
  const { isDesktop } = useBreakpoint()
  return () => navigate('/receipts', { replace: isDesktop })
}

/** The check screen's close action. In the three-pane host the form's unsaved edits are
 *  known to the host's guard, so the leave asks first; on the full page there is no guard
 *  and it goes straight to the list. One definition serves the shell's back action and
 *  the form's Escape. */
function useGuardedClose() {
  const leave = useLeaveReceipt()
  const paneGuard = useReceiptPaneGuard()
  return () => leaveThroughPaneGuard(paneGuard, leave)
}

/** The check screen's shell: the title row, the back action and the footer slot. */
function ReceiptCheckShell({
  onClose,
  footer,
  children,
}: {
  onClose: () => void
  footer?: ReactNode
  children: ReactNode
}) {
  const { t } = useTranslation('transactions')
  return (
    <FormPage title={t('receipts.stepReady')} onClose={onClose} footer={footer}>
      {children}
    </FormPage>
  )
}

export default function ReceiptCheck({ receipt, onSaved }: Props) {
  const currencies = useEnabledCurrencies()
  const categories = useWorkspaceCategories()
  const currencyList = currencies.data
  const categoryList = categories.data
  const result = receipt.result
  const enabledCurrencyCodes = useMemo(() => currencyList?.map((c) => c.code) ?? [], [currencyList])
  const { isDesktop } = useBreakpoint()
  const handleClose = useGuardedClose()
  // The enabled currencies decide which read currency the form can book, and the
  // categories where a suggested category lands. The form hook reads its seed on
  // the seeding pass only, so the form mounts once, with the final seed in hand.
  // Until then only the photo shows. The frame around both phases is one
  // mounted component on purpose: a change of view moves focus to this heading,
  // and the heading the page focused must still be the document's heading once
  // the form arrives. A second frame mounted in its place would take the focus
  // with it.
  const formReady = currencyList !== undefined && categoryList !== undefined && result !== null
  // The footer's buttons save through the form, so the footer is the form's own
  // and is rendered by it, into the node below. The node is read once it is in
  // the document (the callback ref hands it to state), never in the render that
  // creates it.
  const [footerHost, setFooterHost] = useState<HTMLDivElement | null>(null)
  return (
    <ReceiptCheckShell onClose={handleClose} footer={formReady ? <div ref={setFooterHost} /> : undefined}>
      {/* The photo is the photo pane's at 1024 and up: a strip below it, its own pane there. */}
      {!isDesktop && <ReceiptImage receiptId={receipt.id} mode="strip" />}
      {formReady && (
        <ReceiptCheckBody
          key={receipt.id}
          receipt={receipt}
          result={result}
          enabledCurrencyCodes={enabledCurrencyCodes}
          categories={categoryList}
          onSaved={onSaved}
          footerHost={footerHost}
        />
      )}
    </ReceiptCheckShell>
  )
}

function ReceiptCheckBody({ receipt, result, enabledCurrencyCodes, categories, onSaved, footerHost }: BodyProps) {
  const { t } = useTranslation('transactions')
  const seed = useMemo(
    () => mapReceiptToSeed(result, receipt.suggestions, enabledCurrencyCodes, categories),
    [result, receipt.suggestions, enabledCurrencyCodes, categories],
  )
  // Per-field sources live here, beside the form: the form hook takes plain
  // values and knows nothing about where they came from.
  const [sources, setSources] = useState(seed.sources)
  const [receiptChecked, setReceiptChecked] = useState(false)
  // Row ids that still carry the low-confidence flag. The ids belong to the
  // rows the form holds, and those arrive on the hook's seeding pass, so the
  // set is taken once, from the form's rows, on the first pass where they are
  // this receipt's own items. (The body is keyed by receipt id, so the latch
  // never outlives one receipt; the id travels along anyway, so a stale set
  // can never name another receipt's rows.)
  const [rowFlags, setRowFlags] = useState<{
    receiptId: number
    ids: ReadonlySet<string>
    /** How many rows carried the flag as seeded: the count the retirement
     *  below is measured against. */
    seededCount: number
  } | null>(null)
  // The category for the server's remainder row, and the rows put aside by
  // "Save the total only": the form's rows are emptied so the confirm sends
  // none, and these come back on "Include the items".
  const [remainderCategoryId, setRemainderCategoryId] = useState<number | null>(null)
  const [asideRows, setAsideRows] = useState<Row[] | null>(null)
  const itemsRef = useRef<HTMLDivElement | null>(null)
  const form = useTransactionForm({
    open: true,
    initialValues: seed.values,
    // Read again when submit() runs, so the confirm carries the remainder
    // category as of that moment.
    saveAsReceipt: { receiptId: receipt.id, remainderCategoryId },
  })
  const hintBase = useId()
  const navigate = useNavigate()
  const { canWrite } = usePermissions()
  // Shares the list cache with the receipts page, so it adds no request; a
  // viewer gets none either (the query is gated on the write right).
  const list = useReceiptsList(canWrite)
  // Delete arms the module-scope Undo window and leaves for the list at once;
  // the window and its toast outlive this page.
  const { request: requestDelete, pendingId: pendingDeleteId } = useReceiptDeferredDelete()
  // "Save and check next" targets the first ready receipt after this one in
  // the list's newest-first order; it never wraps to an older position. A
  // receipt whose delete is armed is hidden from the page's list, so the next
  // pick reads that same visible list - an armed delete can never be opened
  // as the next receipt.
  const items = list.data?.items ?? []
  const visibleItems = pendingDeleteId === null ? items : items.filter((r) => r.id !== pendingDeleteId)
  const currentIndex = visibleItems.findIndex((r) => r.id === receipt.id)
  const anotherIsReady = visibleItems.some((r) => r.state === 'ready' && r.id !== receipt.id)
  const nextReadyId =
    currentIndex === -1 ? null : (visibleItems.slice(currentIndex + 1).find((r) => r.state === 'ready')?.id ?? null)
  // The duplicate banner stays dismissed for this page visit; the keyed body
  // gives every receipt its own visit.
  const [duplicatesDismissed, setDuplicatesDismissed] = useState(false)
  const [savingAction, setSavingAction] = useState<'save' | 'next' | null>(null)

  const readItems = receipt.result?.items ?? EMPTY_ITEMS

  const formHoldsReadItems =
    form.pendingRows.length === readItems.length &&
    form.pendingRows.every((row, index) => row.name === readItems[index].name)
  if ((rowFlags === null || rowFlags.receiptId !== receipt.id) && formHoldsReadItems) {
    const ids = new Set(
      form.pendingRows
        .filter((_, index) => readItems[index].confidence < RECEIPT_LOW_CONFIDENCE)
        .map((row) => row.id),
    )
    setRowFlags({ receiptId: receipt.id, ids, seededCount: ids.size })
  }
  const flaggedRowIds = rowFlags !== null && rowFlags.receiptId === receipt.id ? rowFlags.ids : NO_ROW_FLAGS
  // How many flagged rows are retired: every edit or "it is correct" takes one
  // line off the to-check count, this screen's and the list row's alike.
  const checkedRowCount =
    rowFlags !== null && rowFlags.receiptId === receipt.id ? rowFlags.seededCount - flaggedRowIds.size : 0

  // A row may carry only a category of the transaction category's budget, and
  // only while the transaction has one; the remainder's category likewise. A
  // seeded suggestion or a changed transaction category can break that and the
  // server would refuse the whole save, so whatever cannot be carried is
  // dropped as soon as it can be judged. Value-compare adjusts, like the
  // hook's own category guard: each write lands on values that pass.
  const carriableRows = dropInvalidRowCategories(form.pendingRows, form.categoryId, form.categoryOptions)
  if (carriableRows !== form.pendingRows) form.setPendingRows(carriableRows)
  const remainderCategoryIds = new Set(form.categoryOptions.map((option) => option.value))
  if (
    remainderCategoryId !== null &&
    (form.categoryId === null || (form.categoryOptions.length > 0 && !remainderCategoryIds.has(remainderCategoryId)))
  ) {
    setRemainderCategoryId(null)
  }
  const reconciliation = reconcileItems(form.pendingRows, form.amount, form.categoryId)
  const showItems = readItems.length > 0 || form.pendingRows.length > 0 || asideRows !== null

  const current: Record<Exclude<SeedField, 'items'>, string | number | null> = {
    description: form.description,
    date: form.date,
    currencyCode: form.currencyCode,
    amount: form.amount,
    categoryId: form.categoryId,
    accountId: form.accountId,
  }
  // A source shows only while its field still holds the seeded value. The wrapped
  // setters below retire it on every user edit, but the form also writes some fields
  // behind them (a frequent-description pick fills the category and the account), and
  // a replaced value is the user's, not the receipt's.
  const sourceOf = (field: SeedField): FieldSource | undefined => {
    const source = sources[field]
    if (source === undefined || field === 'items') return source
    const seededValue = seed.values[field]
    return seededValue !== undefined && current[field] !== seededValue ? undefined : source
  }
  // The to-check number is the list's count minus what was cleared, so the two agree.
  const counts = liveSummary(result, sourceOf)
  // A retired row takes its line off the count. The floor keeps a retired
  // items field (whose retirement already covers every row) from pushing the
  // number below zero.
  const toCheck = Math.max(0, counts.toCheck - checkedRowCount)

  // An edit makes the value the user's: its source goes with it.
  const retire = (...fields: SeedField[]) =>
    setSources((prev) => {
      if (fields.every((field) => prev[field] === undefined)) return prev
      const next = { ...prev }
      for (const field of fields) delete next[field]
      return next
    })
  // "It is correct" keeps the value and accepts it as read.
  const accept = (...fields: SeedField[]) =>
    setSources((prev) => {
      const next = { ...prev }
      for (const field of fields) next[field] = 'read'
      return next
    })
  // The action needs a value it can call correct.
  const invalid = (field: SeedField): boolean =>
    field === 'description'
      ? Boolean(form.errors.description)
      : field === 'amount'
        ? Boolean(form.errors.amount)
        : field === 'currencyCode'
          ? Boolean(form.errors.currencyCode)
          : false

  // The mapping turns each warning code into a catalog key. The defaultValue
  // overload is the one form in which a computed key compiles.
  const warnLabel = (key: string) => t(key, { defaultValue: key })
  // Why a field is flagged: the sentence for an unsure read, then the sentence of
  // every warning about the field. Whole sentences joined by one space: each stays
  // one translation.
  const messagesFor = (field: ReadField): string[] => [
    ...(isLowRead(result, field) ? [t('receipts.check.lowConfidence')] : []),
    ...seed.warnings.filter((w) => w.field === field).map((w) => warnLabel(w.key)),
  ]

  const noItems = (seed.values.rows?.length ?? 0) === 0
  const wrapField = (key: TransactionFormKey, content: ReactNode): ReactNode => {
    // With no items read there is no items field to check: its warnings are shown
    // with the ones about the whole receipt.
    if (key === 'items' && noItems) return content
    const flagged = WRAPPER_FIELDS[key].filter((field) => sourceOf(field) === 'check')
    const note =
      key === 'description'
        ? receiptNameRow
        : key === 'account'
          ? suggestionNote('accountId')
          : key === 'category'
            ? suggestionNote('categoryId')
            : null
    // One constant shape around the field: a note arriving or leaving swaps
    // its slot only, so the field never remounts under the user's focus.
    return (
      <>
        <CheckField
          flag={flagged.length > 0}
          message={flagged.flatMap(messagesFor).join(' ')}
          hintId={`${hintBase}-${key}`}
          correctDisabled={flagged.some(invalid)}
          onCorrect={() => accept(...flagged)}
        >
          {content}
        </CheckField>
        {note}
      </>
    )
  }
  const describedBy = (key: TransactionFormKey): string | undefined =>
    WRAPPER_FIELDS[key].some((field) => sourceOf(field) === 'check') ? `${hintBase}-${key}` : undefined

  const receiptName = seed.receiptDescription
  // The receipt's own merchant name, offered while the field holds something
  // else: a name that came from history or one the user typed both count. The
  // button goes through the wrapped setter, so the edit retires the field's
  // source like any other.
  const receiptNameRow =
    receiptName !== null && form.description.trim() !== receiptName.trim() ? (
      <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-text-muted">
        <span className="min-w-0 break-words">{t('receipts.check.receiptSays', { name: receiptName })}</span>
        <button
          type="button"
          onClick={() => {
            form.setDescription(receiptName)
            retire('description')
          }}
          className="text-[11px] text-text-muted hover:text-text transition-colors touch-hit rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
        >
          {t('receipts.check.useReceiptName')}
        </button>
      </div>
    ) : null
  // A pick taken from the workspace's history says so until the user replaces it.
  const suggestionNote = (field: 'categoryId' | 'accountId'): ReactNode =>
    sourceOf(field) === 'suggested' ? (
      <p className="text-[11px] text-text-muted">{t('receipts.check.suggestedFromHistory')}</p>
    ) : null

  const receiptWarnings = seed.warnings.filter(
    (w) => w.field === 'receipt' || (w.field === 'items' && noItems),
  )
  const receiptMessage = receiptWarnings.map((w) => warnLabel(w.key)).join(' ')
  const receiptFlagged = receiptWarnings.length > 0 && !receiptChecked
  const acceptReceipt = () => {
    setReceiptChecked(true)
    if (noItems) retire('items')
  }
  // The whole-receipt note has no field to keep on the page: once accepted it
  // leaves, instead of leaving an empty box in the column.
  const receiptBlock = receiptFlagged && (
    <CheckField flag={receiptFlagged} message={receiptMessage} onCorrect={acceptReceipt}>
      <span className="sr-only">{t('receipts.check.wholeReceipt')}</span>
    </CheckField>
  )

  // The form's user seams, wrapped: each edit retires that field's source.
  const fieldsForm: UseTransactionFormReturn = {
    ...form,
    setDate: (v) => {
      form.setDate(v)
      retire('date')
    },
    setDescription: (v) => {
      form.setDescription(v)
      retire('description')
    },
    setAmount: (v) => {
      form.setAmount(v)
      retire('amount')
    },
    setCurrencyCode: (v) => {
      form.setCurrencyCode(v)
      retire('currencyCode')
    },
    setCategoryId: (v) => {
      form.setCategoryId(v)
      retire('categoryId')
    },
    setPendingRows: (v) => {
      form.setPendingRows(v)
      retire('items')
    },
    handleAccountChange: (v) => {
      form.handleAccountChange(v)
      retire('accountId')
    },
    applySuggestion: (s) => {
      form.applySuggestion(s)
      retire('description')
    },
  }

  // A refused or failed submit resolves ok: false and leaves the route alone;
  // its toast is the hook's, so the handlers here add none. A save that went
  // through is reported first: the refetch it triggers turns this receipt
  // saved while the page is still mounted, and the host must know before the
  // navigation starts.
  const handleSave = async () => {
    setSavingAction('save')
    const { ok } = await form.submit()
    setSavingAction(null)
    if (!ok) return
    onSaved?.()
    navigate('/receipts', { replace: true })
  }

  const handleSaveAndNext = async () => {
    // Read before the save: this receipt must not become its own successor,
    // and the refetch the save triggers must not decide where the user lands.
    const target = nextReadyId
    setSavingAction('next')
    const { ok } = await form.submit()
    setSavingAction(null)
    if (!ok) return
    onSaved?.()
    navigate(target === null ? '/receipts' : `/receipts/${target}`, { replace: true })
  }

  // Arm the window and leave at once. Delete is the decision: no confirm
  // dialog and no unsaved-changes guard.
  const handleDelete = () => {
    requestDelete(receipt)
    navigate('/receipts', { replace: true })
  }

  // The rows leave the form in the same event as the choice, so the hook's
  // own submit() sends no items; "Include the items" puts them back. A flag
  // the hook never sees would change nothing on the wire.
  const handleSaveWithoutItems = (withoutItems: boolean) => {
    if (withoutItems) {
      setAsideRows(form.pendingRows)
      form.setPendingRows([])
    } else {
      form.setPendingRows(asideRows ?? [])
      setAsideRows(null)
    }
  }

  const scrollToItems = () => {
    const card = itemsRef.current
    if (card === null) return
    card.scrollIntoView({ block: 'start' })
    card.focus({ preventScroll: true })
  }

  // One row's flag goes when it was edited or the user said it is correct.
  const checkRow = (rowId: string) =>
    setRowFlags((current) =>
      current === null || !current.ids.has(rowId)
        ? current
        : { ...current, ids: new Set([...current.ids].filter((id) => id !== rowId)) },
    )

  const { isDesktop } = useBreakpoint()
  const paneGuard = useReceiptPaneGuard()
  const rootRef = useRef<HTMLDivElement>(null)
  const handleClose = useGuardedClose()

  // Opening a duplicate leaves this receipt for the transaction: a plain click goes
  // through the pane guard like every other way out, and asks while the form holds
  // unsaved edits. A click with a modifier key is the browser's own (a new tab, a new
  // window), stays on this page and is left alone.
  const openDuplicate = (duplicateId: number) => (e: ReactMouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
    e.preventDefault()
    leaveThroughPaneGuard(paneGuard, () => navigate(`/transactions/${duplicateId}`))
  }

  // In the three-pane host the form reports its unsaved edits, so that every way out of the
  // pane can ask first. The report clears with the form. On the full page there is no guard.
  useEffect(() => {
    paneGuard?.setDirty(form.isDirty)
    return () => paneGuard?.setDirty(false)
  }, [paneGuard, form.isDirty])

  // The retirement is published so the list row's count follows: the queue and
  // this screen read the same store, so the two numbers cannot drift apart
  // while a refetch replaces either side's data. The entry lives exactly as
  // long as this screen does - leaving without saving restores the receipt's
  // own count.
  useEffect(() => {
    setCheckedRowCount(receipt.id, checkedRowCount)
    return () => clearCheckedRowCount(receipt.id)
  }, [receipt.id, checkedRowCount])

  // Latest-value ref (DetailPanel's pattern): the listener registers once and always
  // calls the current handlers and reads the current pending state. No deps array on
  // purpose: the mirror is refreshed after every render.
  const paneKeysRef = useRef({
    saveAndNext: handleSaveAndNext,
    leave: handleClose,
    pending: savingAction !== null || form.isSaving,
  })
  useEffect(() => {
    paneKeysRef.current = {
      saveAndNext: handleSaveAndNext,
      leave: handleClose,
      pending: savingAction !== null || form.isSaving,
    }
  })

  useEffect(() => {
    if (!isDesktop) return
    const handleKeydown = (e: KeyboardEvent) => {
      // An open overlay owns the key, and a control that consumed it keeps it: the date
      // picker, an open item row, a menu.
      if (e.defaultPrevented || hasActiveOverlay()) return
      if (e.key === 'Escape') {
        paneKeysRef.current.leave()
        return
      }
      if (e.key !== 'Enter' || e.isComposing || e.repeat) return
      const target = e.target
      if (!(target instanceof HTMLInputElement) || !rootRef.current?.contains(target)) return
      // A textarea makes a new line, the description picks a suggestion, a button is
      // pressed, and an input inside an open sub-form (an item row, More details) keeps
      // its Enter: none of them saves.
      if (
        !ENTER_SAVES.has(target.type) ||
        target.readOnly ||
        target.getAttribute('role') === 'combobox' ||
        target.closest('[role="region"]') !== null
      ) {
        return
      }
      e.preventDefault()
      if (!paneKeysRef.current.pending) void paneKeysRef.current.saveAndNext()
    }
    document.addEventListener('keydown', handleKeydown)
    return () => document.removeEventListener('keydown', handleKeydown)
  }, [isDesktop])

  // Phone (<sm): stacked full-width buttons - two side-by-side labels overflow
  // at 375px in the longer locales, primary last, nearest the thumb. From sm a
  // narrow pane at 1024 and up wraps the row instead of clipping it.
  const footer = (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
      {anotherIsReady && (
        <button
          type="button"
          onClick={handleSaveAndNext}
          disabled={savingAction !== null}
          className={`${secondaryButtonClass} max-sm:w-full inline-flex items-center justify-center gap-1.5`}
        >
          {savingAction === 'next' ? (
            <>
              <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              {t('form.saving')}
            </>
          ) : (
            t('receipts.check.saveAndCheckNext')
          )}
        </button>
      )}
      <button
        type="button"
        onClick={handleSave}
        disabled={savingAction !== null}
        className={`${primaryButtonClass} max-sm:w-full inline-flex items-center justify-center gap-1.5`}
      >
        {savingAction === 'save' ? (
          <>
            <Loader2 size={13} className="animate-spin" aria-hidden="true" />
            {t('form.saving')}
          </>
        ) : (
          t('receipts.check.save')
        )}
      </button>
    </div>
  )

  return (
    <div ref={rootRef}>
      {footerHost !== null && createPortal(footer, footerHost)}
      <div className="flex flex-col gap-4 pt-4 max-sm:px-4 max-sm:pb-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-muted">
          <span>
            {t('receipts.check.summaryRead')} <span className="font-mono text-text">{counts.read}</span>
          </span>
          <span>
            {t('receipts.check.summaryToCheck')}{' '}
            <span className={`font-mono ${toCheck > 0 ? 'text-warning-text' : 'text-text'}`}>{toCheck}</span>
          </span>
        </div>
        {!duplicatesDismissed && receipt.duplicates.length > 0 && (
          <div className="bg-warning-bg border border-warning/40 rounded-sm p-3 text-xs text-warning-text">
            <p className="font-medium inline-flex items-center gap-1">
              <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" />
              {t('receipts.check.duplicateTitle', { count: receipt.duplicates.length })}
            </p>
            <ul className="mt-1 space-y-1">
              {receipt.duplicates.map((duplicate) => (
                <li key={duplicate.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-mono whitespace-nowrap">{formatFullDate(duplicate.date)}</span>
                  <span className="min-w-0 flex-1 break-words">{duplicate.description}</span>
                  <span className="font-mono whitespace-nowrap">
                    {formatAmount(duplicate.amount, receipt.result?.currency ?? undefined)}
                  </span>
                  <Link
                    to={`/transactions/${duplicate.id}`}
                    onClick={openDuplicate(duplicate.id)}
                    className="inline-flex items-center gap-1 font-medium text-warning-text hover:text-text transition-colors touch-hit rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                  >
                    {t('receipts.check.openDuplicate')}
                    <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => setDuplicatesDismissed(true)}
              className="mt-2 text-xs text-warning-text hover:text-text transition-colors touch-hit rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
            >
              {t('receipts.check.notDuplicate')}
            </button>
          </div>
        )}
        {receiptBlock}
        <div className="space-y-4">
          <TransactionFormFields
            key={form.sessionKey}
            form={fieldsForm}
            wrapField={wrapField}
            fieldDescribedBy={{
              amount: describedBy('amount'),
              date: describedBy('date'),
              description: describedBy('description'),
            }}
            hideAdjustment
            hideItems
            focusAmountOnMount={!isDesktop}
            categoryControl={
              reconciliation.categoryCount > 1 ? (
                <ItemsCategoryButton count={reconciliation.categoryCount} onClick={scrollToItems} />
              ) : undefined
            }
          />
        </div>
        {/* The items card is this screen's only items editor: the fields
            component's own editor stays hidden (hideItems), so one rows state
            never drives two editors. Its check box carries the items-field
            warnings; the per-row chips inside are the low-confidence reads,
            and clearing one never clears the other. */}
        {showItems && (
          <CheckField
            flag={sourceOf('items') === 'check'}
            message={messagesFor('items').join(' ')}
            onCorrect={() => retire('items')}
          >
            <ReceiptItems
              rows={form.pendingRows}
              onChange={form.setPendingRows}
              flaggedRowIds={flaggedRowIds}
              onRowChecked={checkRow}
              total={form.amount}
              currencyCode={form.currencyCode}
              categoryOptions={form.categoryOptions}
              transactionCategoryId={form.categoryId}
              cardRef={itemsRef}
              saveControls={{
                remainderCategoryId,
                onRemainderCategoryIdChange: setRemainderCategoryId,
                saveWithoutItems: asideRows !== null,
                onSaveWithoutItemsChange: handleSaveWithoutItems,
              }}
            />
          </CheckField>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button type="button" onClick={handleDelete} disabled={form.isSaving} className={destructiveButtonClass}>
            <Trash2 size={14} strokeWidth={1.5} className="mr-1 inline" aria-hidden="true" /> {t('receipts.check.delete')}
          </button>
        </div>
      </div>
    </div>
  )
}
