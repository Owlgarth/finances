// Pure phrase builders that put a saved bookmark view into words: the
// plain-words summary ("Expense, search: Coffee, from 50.00" - one phrase
// per active filter, in a fixed order, ids resolved to names) and the
// suggested name built from the same words ("Expense: Coffee"). A date
// range the view saved as a `range` preset (dates that move with the
// calendar) reads as "this month" rather than resolved dates. The facet
// knowledge comes from the shared filter registry (utils/listFilters.ts),
// so the summary can never disagree with the pages' chips about which
// params filter a view.
//
// Consumed by the Bookmarks page rows, the save/edit form and the sidebar
// tooltip. Pure module: every translated fragment goes through the
// bookmarks-namespace t() the caller passes in.

import type { TFunction } from 'i18next'
import { formatPeriodRange, formatQuickPickDate } from './format'
import {
  buildPlannedFilters,
  buildTransactionsFilters,
  buildTransfersFilters,
  type FilterDef,
  type FilterDefId,
} from './listFilters'
import { reverseResolveRange } from './pageDefaults'
import { intListParam, intParam } from './params'
import type { Account, Budget, Category, RangePreset, Tag } from '../types'

/** Bookmark-namespace translator shape the callers pass in
 *  (useTranslation('bookmarks')). */
type SummaryT = TFunction<'bookmarks', undefined>

/** Transaction-type values a saved `type` CSV can carry (the pages'
 *  TYPE_OPTIONS value set, mirrored because utils cannot import from a
 *  page module). Synced with TransactionType in types/index.ts. */
export const SUMMARY_TYPE_VALUES = ['income', 'expense', 'adjustment'] as const

/**
 * The workspace facet lists and pre-localized labels the phrase builders
 * read - the same shape the list pages build for the filter registry,
 * plus the described row's own denormalized names (budget/account
 * bookmarks carry their entity's name on the row itself, not in params).
 * `multiCurrency` and `selectedCount` exist for the registry builders'
 * lookups contract; a summary never gates on facet availability (a stale
 * saved filter still describes the view) and names every value instead of
 * counting, so it does not read either.
 */
export interface BookmarkSummaryLookups {
  accounts: Account[]
  budgets: Budget[]
  categories: Category[]
  tags: Tag[]
  multiCurrency: boolean
  selectedCount: (count: number) => string
  /** Resolved type labels ("Income", "Expense", ...), keyed by value. */
  typeLabels: Record<string, string>
  /** Pre-localized "None" fragment of the URL-only uncategorized facet. */
  uncategorizedLabel: string
  /** The described row's own names, set by the caller per row. */
  budgetName?: string | null
  accountName?: string | null
  currencyCode?: string | null
}

/** Summary phrase order: the named facets first, then the rest. */
const PHRASE_ORDER: Record<FilterDefId, number> = {
  type: 0,
  date: 1,
  account: 2,
  category: 3,
  search: 4,
  amount: 5,
  currency: 6,
  budget: 7,
  tag: 8,
  uncategorized: 9,
  person: 10,
}

/** Preset -> the phrase key that says it in words ("this month"). */
const RANGE_PHRASE_KEYS = {
  week: 'rangeWeek',
  month: 'rangeMonth',
  year: 'rangeYear',
} as const

export type SavedRangePreset = Exclude<RangePreset, 'all'>

/**
 * The preset a params dict's dates exactly equal (week/month/year), or
 * null: both bounds present AND an exact string match against the CURRENT
 * week/month/year (reverseResolveRange - the date-preset chip rule) gives
 * that preset; empty, single-bound, custom or stale bounds give null (the
 * dates are saved as dates). This is the save-side half of "dates that
 * move": the form stores the preset instead of the dates and says so.
 */
export function savedRangePreset(params: Record<string, string>, calendarStartDay: number): SavedRangePreset | null {
  const sp = new URLSearchParams(params)
  const from = sp.get('from') ?? ''
  const to = sp.get('to') ?? ''
  if (from === '' || to === '') return null
  const preset = reverseResolveRange(from, to, calendarStartDay)
  return preset === 'all' ? null : preset
}

/** "this week" / "this month" / "this year" - the preset phrase the
 *  summary and the form's dates line share. */
export function rangePresetPhrase(preset: SavedRangePreset, t: SummaryT): string {
  return t(RANGE_PHRASE_KEYS[preset])
}

/**
 * A concrete date range in words (the "1-30 Nov 2026" form): both bounds
 * as the localized period range, a single partial bound alone, empty or
 * absent bounds -> null (there is no date fact to say).
 */
export function formatSavedDates(from: string, to: string): string | null {
  if (from && to) return formatPeriodRange(from, to)
  if (from) return formatQuickPickDate(from, 'date')
  if (to) return formatQuickPickDate(to, 'date')
  return null
}

/**
 * The plain-words summary of what a bookmark opens. Budget bookmarks read
 * "{budget}, {currency}"; account bookmarks read the account's name; list
 * bookmarks read one phrase per active filter, in the fixed order, joined
 * with ", " - falling back to the page name when nothing filters the view
 * (a plain page link opens exactly that page). Ids resolve to names;
 * unknown ids read as deleted ("a deleted category") because a bookmark
 * outlives the rows it filters by.
 */
export function describeView(
  kind: 'budget' | 'transactions' | 'planned' | 'transfers' | 'account',
  params: Record<string, string>,
  lookups: BookmarkSummaryLookups,
  t: SummaryT,
): string {
  if (kind === 'budget') {
    return [lookups.budgetName ?? '', lookups.currencyCode ?? ''].filter((part) => part !== '').join(', ')
  }
  if (kind === 'account') {
    return lookups.accountName ?? t('pageName.account')
  }

  const sp = new URLSearchParams(params)
  const presetPhrase = presetParamsPhrase(params, t)

  if (kind === 'transfers') {
    // Account is a single id on this page (the registry's v1 wire shape).
    const values = {
      account: intParam(sp, 'account'),
      person: sp.get('person') ?? '',
      dateFrom: sp.get('from') ?? '',
      dateTo: sp.get('to') ?? '',
    }
    const phrases = collectPhrases(
      buildTransfersFilters({ accounts: lookups.accounts, people: [] }),
      values,
      { accounts: lookups.accounts, people: [] },
      (id) => transferPhrase(id, values, lookups, t, presetPhrase),
    )
    return joinPhrases(phrases, t, kind)
  }

  const values = {
    search: sp.get('search') ?? '',
    account: intListParam(sp, 'account'),
    type: (sp.get('type') ?? '')
      .split(',')
      .filter((v) => (SUMMARY_TYPE_VALUES as readonly string[]).includes(v)),
    currency: (sp.get('currency') ?? '')
      .split(',')
      .filter((code) => code !== ''),
    budget: intListParam(sp, 'budget'),
    category: intListParam(sp, 'category'),
    uncategorized: sp.get('uncategorized') === '1' || sp.get('uncategorized') === 'true',
    tag: intListParam(sp, 'tag'),
    amountMin: sp.get('amount_min') ?? '',
    amountMax: sp.get('amount_max') ?? '',
    dateFrom: sp.get('from') ?? '',
    dateTo: sp.get('to') ?? '',
  }
  const phrases =
    kind === 'transactions'
      ? collectPhrases(
          buildTransactionsFilters(lookups),
          values,
          lookups,
          (id) => listPhrase(id, values, lookups, t, presetPhrase),
        )
      : collectPhrases(
          buildPlannedFilters(lookups),
          values,
          lookups,
          (id) => listPhrase(id, values, lookups, t, presetPhrase),
        )
  return joinPhrases(phrases, t, kind)
}

/**
 * The suggested bookmark name, from the same words as the summary
 * ("Expense: Coffee"): the type label when the type filter is active,
 * else the page name, then the most identifying single value - the search
 * term, else one account name, else one category name. Budget and account
 * bookmarks suggest the entity's own name from the lookups. Kept under
 * the backend's 100-character name cap.
 */
export function suggestName(
  kind: 'budget' | 'transactions' | 'planned' | 'transfers' | 'account',
  params: Record<string, string>,
  lookups: BookmarkSummaryLookups,
  t: SummaryT,
): string {
  if (kind === 'budget') return lookups.budgetName ?? ''
  if (kind === 'account') return lookups.accountName ?? t('pageName.account')

  const sp = new URLSearchParams(params)
  const typeLabels = (sp.get('type') ?? '')
    .split(',')
    .filter((v) => v in lookups.typeLabels)
    .map((v) => lookups.typeLabels[v])
  const prefix = typeLabels.length > 0 ? typeLabels.join(', ') : t(`pageName.${kind}`)
  const accounts = intListParam(sp, 'account')
  const categories = intListParam(sp, 'category')
  const suffix =
    sp.get('search') ??
    (accounts.length === 1
      ? (lookups.accounts.find((a) => a.id === accounts[0])?.name ?? null)
      : categories.length === 1
        ? (lookups.categories.find((c) => c.id === categories[0])?.name ?? null)
        : null)
  const name = suffix !== null && suffix !== '' && suffix !== prefix ? `${prefix}: ${suffix}` : prefix
  return name.slice(0, 100)
}

/** One preset phrase for a params dict's `range` key, or null when the
 *  dict carries concrete dates (or no dates) instead. */
function presetParamsPhrase(params: Record<string, string>, t: SummaryT): string | null {
  const range = params['range']
  if (range === 'week' || range === 'month' || range === 'year') return rangePresetPhrase(range, t)
  return null
}

/** The date phrase of a view: a saved preset says it moves ("this
 *  month"); concrete dates read as the localized range. */
function datePhrase(from: string, to: string, presetPhrase: string | null): string | null {
  return presetPhrase ?? formatSavedDates(from, to)
}

/** Id-list phrase: each id to its name, unknown ids to the deleted
 *  phrase - the summary stays honest when a row no longer resolves. */
function namesPhrase(
  ids: number[],
  nameFor: (id: number) => string | undefined,
  deletedKey: 'summaryDeletedAccount' | 'summaryDeletedCategory' | 'summaryDeletedBudget' | 'summaryDeletedTag',
  t: SummaryT,
): string {
  return ids.map((id) => nameFor(id) ?? t(deletedKey)).join(', ')
}

/** Amount-bounds phrase, in the raw param strings (a hand-edited garbage
 *  bound must not go near an amount formatter - the registry's rule). */
function amountPhrase(min: string, max: string, t: SummaryT): string {
  if (min && max) return t('summaryAmountRange', { min, max })
  if (min) return t('summaryAmountFrom', { value: min })
  return t('summaryAmountTo', { value: max })
}

/** Phrase per transactions/planned facet id (the plain-words wording around the
 *  registry's isActive semantics). */
function listPhrase(
  id: FilterDefId,
  values: {
    search: string
    account: number[]
    type: string[]
    currency: string[]
    budget: number[]
    category: number[]
    uncategorized: boolean
    tag: number[]
    amountMin: string
    amountMax: string
    dateFrom: string
    dateTo: string
  },
  lookups: BookmarkSummaryLookups,
  t: SummaryT,
  presetPhrase: string | null,
): string | null {
  switch (id) {
    case 'type':
      return values.type
        .filter((v) => v in lookups.typeLabels)
        .map((v) => lookups.typeLabels[v])
        .join(', ')
    case 'date':
      return datePhrase(values.dateFrom, values.dateTo, presetPhrase)
    case 'account':
      return namesPhrase(values.account, (value) => lookups.accounts.find((a) => a.id === value)?.name, 'summaryDeletedAccount', t)
    case 'category':
      return namesPhrase(values.category, (value) => lookups.categories.find((c) => c.id === value)?.name, 'summaryDeletedCategory', t)
    case 'search':
      return t('summarySearch', { value: values.search })
    case 'amount':
      return amountPhrase(values.amountMin, values.amountMax, t)
    case 'currency':
      // Codes are registry data - they render verbatim, never translated.
      return values.currency.join(', ')
    case 'budget':
      return namesPhrase(values.budget, (value) => lookups.budgets.find((b) => b.id === value)?.name, 'summaryDeletedBudget', t)
    case 'tag':
      return namesPhrase(values.tag, (value) => lookups.tags.find((tag) => tag.id === value)?.name, 'summaryDeletedTag', t)
    case 'uncategorized':
      return lookups.uncategorizedLabel
  }
  return null
}

/** Phrase per transfers facet id (this page carries only dates, one
 *  account and one person). */
function transferPhrase(
  id: FilterDefId,
  values: { account: number | null; person: string; dateFrom: string; dateTo: string },
  lookups: BookmarkSummaryLookups,
  t: SummaryT,
  presetPhrase: string | null,
): string | null {
  switch (id) {
    case 'date':
      return datePhrase(values.dateFrom, values.dateTo, presetPhrase)
    case 'account':
      return values.account !== null
        ? (lookups.accounts.find((a) => a.id === values.account)?.name ?? t('summaryDeletedAccount'))
        : null
    case 'person':
      return values.person
  }
  return null
}

/** Active defs (the registry's isActive semantics) -> ordered phrases.
 *  An empty or null phrase contributes nothing (a facet can be active
 *  while its fragment is unnameable, e.g. an unknown transfers account). */
function collectPhrases<V, L>(
  defs: FilterDef<V, L>[],
  values: V,
  lookups: L,
  phraseFor: (id: FilterDefId) => string | null,
): { order: number; text: string }[] {
  const phrases: { order: number; text: string }[] = []
  for (const def of defs) {
    if (!def.isActive(values, lookups)) continue
    const text = phraseFor(def.id)
    if (text !== null && text !== '') phrases.push({ order: PHRASE_ORDER[def.id], text })
  }
  return phrases
}

/** Fixed order, comma-joined; a view with no active filter reads as the
 *  page it opens. */
function joinPhrases(
  phrases: { order: number; text: string }[],
  t: SummaryT,
  kind: 'transactions' | 'planned' | 'transfers',
): string {
  if (phrases.length === 0) return t(`pageName.${kind}`)
  return [...phrases]
    .sort((a, b) => a.order - b.order)
    .map((phrase) => phrase.text)
    .join(', ')
}
