// ============= Domain (account-based model) =============

export type AccountType = 'cash' | 'bank' | 'savings' | 'card' | 'other';

export interface Account {
  id: number;
  workspace_id: number;
  name: string;
  type: AccountType;
  currency_code: string;
  opening_balance: string;
  is_archived: boolean;
  is_default_for_currency: boolean;
  display_order: number;
  /** Appearance registry key (backend/common/appearance.json) or null. */
  color: string | null;
  icon: string | null;
  /** Free-form note, capped at 2000 chars by the backend. */
  note: string | null;
  /** True when the account's balance stays out of the workspace totals. */
  exclude_from_totals: boolean;
  created_at: string;
}

export interface AccountBalance {
  account_id: number;
  currency_code: string;
  balance: string;
}

/** What removing an account would touch (GET /accounts/{id}/usage): one
    count per record family, the computed balance, and can_delete - true
    iff every count is zero. The balance is not part of can_delete: an
    account holding money is archived, not undeletable. */
export interface AccountUsage {
  account_id: number;
  transaction_count: number;
  transfer_in_count: number;
  transfer_out_count: number;
  planned_count: number;
  recurring_count: number;
  currency_code: string;
  balance: string;
  can_delete: boolean;
}

/** Archive/unarchive response: the account plus the default-handover
    result - the account that received the currency's default flag as a
    consequence of this operation, null when nothing was handed over. */
export interface AccountArchiveResponse extends Account {
  new_default_account_id: number | null;
}

export interface CatalogCurrency {
  id: number;
  code: string;
  name: string;
  symbol: string;
  decimals: number;
  is_custom: boolean;
  /** Present only on workspace-enabled rows that carry the flag (the
      enabled list and the hide response). Catalog-wide rows (GET /currencies)
      and the enable/reorder responses omit it - absence reads as visible. */
  is_hidden?: boolean;
}

/** A public-catalog row (GET /currencies/public-catalog): the plain ISO 4217
    fields without id or custom flag - signed-out surfaces (the register
    form) get the unauthenticated list. Satisfies CurrencyRef structurally. */
export interface PublicCurrency {
  code: string;
  name: string;
  symbol: string;
  decimals: number;
}

/** A budget whose currency set holds a code (the remove sheet names them). */
export interface CurrencyUsageBudget {
  id: number;
  name: string;
}

/** What references an enabled currency: one count per referencing family
    plus every budget whose currency set holds the code. Feeds the enabled
    rows' usage lines and the remove sheet's three-case routing. */
export interface CurrencyUsage {
  accounts: number;
  category_budgets: number;
  budget_currencies: number;
  planned_transactions: number;
  transactions: number;
  recurring_rules: number;
  budgets: CurrencyUsageBudget[];
}

/** One workspace-enabled currency row as the enabled-list GET and the
    hide PATCH return it: the catalog fields plus the usage summary and
    the hidden flag. The enable/custom (POST) and reorder (PUT) responses
    keep the plain catalog shape - only these two endpoints enrich. */
export interface EnabledCurrencyRow extends CatalogCurrency {
  usage: CurrencyUsage;
  is_hidden: boolean;
}

export type Cadence = 'monthly' | 'weeks' | 'custom';

export interface Budget {
  id: number;
  workspace_id: number;
  name: string;
  description: string | null;
  color: string | null;
  icon: string | null;
  is_active: boolean;
  display_order: number;
  currency_codes: string[];
  cadence: Cadence;
  cadence_weeks: number | null;
  cadence_anchor: string | null;
  /** The day of the month a MONTHLY period runs from, 1 to 28. */
  month_start_day: number;
  created_at: string;
}

export interface Period {
  id: number;
  budget_id: number;
  name: string;
  start_date: string;
  end_date: string;
  is_custom: boolean;
  /** Plan provenance, optional on the wire (an older backend omits the
      keys entirely; reads treat absent and null alike via `!= null`).
      A non-null copy link means "copied forward, never edited" - any
      plan edit clears the link and stamps plan_edited_at. */
  plan_copied_from_id?: number | null;
  plan_copied_from_name?: string | null;
  plan_edited_at?: string | null;
}

/** A derived period range preview (GET /budgets/{id}/periods/next): the
    range and name materializing would create - nothing is persisted. */
export interface PeriodRange {
  name: string;
  start_date: string;
  end_date: string;
}

/** What deleting a budget would change, one count per real effect
    (GET /budgets/{id}/usage): the budget's own categories, periods and
    planned amounts are removed; transactions, items, planned transactions
    and recurring rules pointing at its categories are kept but lose the
    category; bookmarks opening the budget are removed. */
export interface BudgetUsage {
  categories: number;
  periods: number;
  planned_amounts: number;
  transactions: number;
  items: number;
  planned_items: number;
  recurring_rules: number;
  bookmarks: number;
}

export interface Category {
  id: number;
  budget_id: number;
  name: string;
  /** Appearance registry key (backend/common/appearance.json) or null. */
  color: string | null;
  icon: string | null;
  /** Manual sort position; lists order by (display_order, name). */
  display_order: number;
  is_archived: boolean;
  created_at: string;
}

export interface CategoryBudget {
  id: number;
  period_id: number;
  category_id: number;
  currency_code: string;
  amount: string;
}

/** One (period, currency) plan row a category merge would sum or move.
 *  Amounts are wire money strings, like every amount the budgeting API
 *  sends. */
export interface MergePreviewPlanLine {
  period_name: string;
  currency_code: string;
  source_amount: string;
  target_amount: string;
  total_amount: string;
}

/** What merging one category into another would change (the merge sheet's
 *  preview): the counts are exactly the rows the merge re-points. */
export interface MergePreview {
  transactions_count: number;
  items_count: number;
  pending_planned_count: number;
  done_planned_count: number;
  recurring_count: number;
  plan_lines: MergePreviewPlanLine[];
}

/** The merge response: the surviving target's fields plus the undo
 *  record's id - undoable for 24 hours after the merge. */
export interface CategoryMergeResult extends Category {
  merge_id: number;
}

/** One undoable merge into a category (the kept category's undo menu
 *  entry); newest first from the listing endpoint. */
export interface CategoryMergeRecord {
  id: number;
  source_name: string;
  merged_at: string;
  undoable_until: string;
}

/** One (period, currency) planned amount of the category (delete sheet).
 *  Amounts are wire money strings, like every amount the budgeting API
 *  sends. */
export interface CategoryUsagePlan {
  period_name: string;
  currency_code: string;
  amount: string;
}

/** What a category is used by (the delete sheet): the merge preview's
 *  same five counts (a delete uncategorizes exactly those rows) plus the
 *  planned amounts the delete cascades away. */
export interface CategoryUsage {
  transactions_count: number;
  items_count: number;
  pending_planned_count: number;
  done_planned_count: number;
  recurring_count: number;
  plans: CategoryUsagePlan[];
}

export type TransactionType = 'income' | 'expense' | 'adjustment';

/** A workspace-shared transaction tag. color holds a palette KEY from the
 *  shared appearance registry (backend/common/appearance.json) or null. */
export interface Tag {
  id: number;
  name: string;
  color: string | null;
}

export interface Transaction {
  id: number;
  workspace_id: number;
  /** Null on account-less rows (own currency is the stored truth). */
  account_id: number | null;
  account_name: string | null;
  currency_code: string;
  date: string;
  description: string;
  /** Free-form informational note, never read by aggregates (like description). */
  note: string | null;
  /** Workspace-shared tags, name-ordered by the backend regardless of the
   *  order the ids were sent in. */
  tags: Tag[];
  category_id: number | null;
  category_name: string | null;
  category_budget_id: number | null;
  /** Names of all categories the money is split over; empty when it is one.
   *  Optional so an older backend's absent field stays representable. */
  split_category_names?: string[];
  amount: string;
  type: TransactionType;
  original_amount: string | null;
  original_currency_code: string | null;
  /** Non-null on auto-created facet adjustments: the row is managed by its
   *  source transaction and rejects direct edits (affordances hidden in the UI). */
  source_transaction_id: number | null;
  /** Account of this facet's linked auto-adjustment (null = informational-only). */
  original_account_id: number | null;
  /** The planned item this transaction was booked from - the record links
   *  back to it. Optional so an older backend's absent field stays
   *  representable; read with `!= null`. */
  planned_id?: number | null;
  planned_name?: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface TransactionItem {
  id: number;
  position: number;
  name: string;
  quantity: string;
  unit_price: string | null;
  line_total: string | null;
  /** Explicit category; null = inherit the transaction's category. */
  category_id: number | null;
  category_name: string | null;
  /** True on the system-managed coverage row that absorbs the transaction
   *  amount minus the user rows. The UI never creates, deletes, or resizes
   *  it - only its category and name are user-editable. */
  is_remainder: boolean;
}

export interface TransactionItemInput {
  name: string;
  quantity?: string;
  unit_price?: string | null;
  line_total?: string | null;
  /** Explicit category (must share the transaction category's budget);
   *  null or omitted = inherit the transaction's category. */
  category_id?: number | null;
}

/**
 * Item list plus the sum the UI compares against the transaction amount.
 * Managed (non-adjustment) transactions include one system-managed remainder
 * row (`is_remainder: true`) that completes the coverage sum; consumers that
 * render editable user rows filter it out, and `items_total` covers every
 * row including it.
 */
export interface TransactionItemsResponse {
  items: TransactionItem[];
  items_total: string;
}

export type ExtractionStatus = 'none' | 'pending' | 'done' | 'failed';

export interface TransactionAttachment {
  id: number;
  filename: string;
  content_type: string;
  size: number;
  created_at: string;
  extraction_status: ExtractionStatus;
  extraction_error: string;
}

export interface ParsedReceiptItem {
  name: string;
  quantity: string;
  unit_price: string | null;
  line_total: string | null;
  confidence: number;
}

export interface ParsedReceipt {
  schema_version: string;
  merchant: string | null;
  date: string | null;
  currency: string | null;
  total: string | null;
  items: ParsedReceiptItem[];
  confidence: {
    merchant: number;
    date: number;
    currency: number;
    total: number;
    items: number;
  };
  warnings: string[];
}

export interface ExtractionResult {
  status: ExtractionStatus;
  error: string;
  result: ParsedReceipt | null;
}

/**
 * `enabled` - a parser is configured at all; when false the extraction
 * affordances are hidden, except the receipts entry points while receipts are
 * already stored: those stay until someone saves or deletes them.
 * `reachable` - it is answering right now; the parser is self-hosted on a
 * machine that is not always powered on, so configured but offline is a
 * normal state where affordances are shown disabled, not hidden.
 */
export interface ExtractionConfig {
  enabled: boolean;
  reachable: boolean;
}

// ============= Receipts Types =============

/** Synced with backend transactions/models.py ReceiptCapture.STATE_CHOICES. */
export type ReceiptState = 'queued' | 'reading' | 'ready' | 'waiting' | 'failed' | 'saved';

/** One stored receipt, open or saved. Mirrors backend transactions/schemas.py ReceiptOut. */
export interface Receipt {
  id: number;
  state: ReceiptState;
  /** Empty when none; for a failed receipt, the parser's raw message. */
  error: string;
  filename: string;
  content_type: string;
  size: number;
  /** Full name or email of the uploader; null when that user is gone. */
  uploader_name: string | null;
  /** Set once the receipt became a transaction. */
  transaction_id: number | null;
  /** True when a transaction matching this receipt may already exist. */
  possible_duplicate: boolean;
  created_at: string;
  updated_at: string | null;
  /** The parser contract document; only a ready receipt carries it. */
  result: ParsedReceipt | null;
}

/** Counts of the open receipts per state; saved ones are not counted. Mirrors ReceiptCountsOut. */
export interface ReceiptCounts {
  queued: number;
  reading: number;
  ready: number;
  waiting: number;
  failed: number;
}

/** Mirrors ReceiptListOut. */
export interface ReceiptListResponse {
  items: Receipt[];
  counts: ReceiptCounts;
}

/** What the workspace's history suggests for a read receipt. Mirrors ReceiptSuggestionsOut. */
export interface ReceiptSuggestions {
  description: string | null;
  category_id: number | null;
  account_id: number | null;
  /** Lines up with result.items by position; an entry is null when nothing is suggested. */
  item_category_ids: Array<number | null>;
}

/** An existing transaction that may already be this purchase. Mirrors ReceiptDuplicateOut. */
export interface ReceiptDuplicate {
  id: number;
  date: string;
  description: string;
  /** Backend Decimals cross the wire as strings. */
  amount: string;
}

/** GET /receipts/{id}: the receipt plus what its result suggests and may duplicate. */
export interface ReceiptDetail extends Receipt {
  /** Null unless the receipt is ready and holds a result. */
  suggestions: ReceiptSuggestions | null;
  duplicates: ReceiptDuplicate[];
}

export interface Transfer {
  id: number;
  workspace_id: number;
  /** Null when the money came from a person; `from_account_name` is then their name. */
  from_account_id: number | null;
  from_account_name: string;
  from_currency_code: string;
  from_amount: string;
  /** Null when the money went to a person; `to_account_name` is then their name. */
  to_account_id: number | null;
  to_account_name: string;
  to_currency_code: string;
  to_amount: string;
  /** The person on the side without an account; empty between two accounts. */
  counterparty: string;
  /** One half of a move between two workspaces. The other side then has no
   *  account id here, and its name is real only for a member there. */
  is_cross_workspace: boolean;
  other_account_id: number | null;
  /** Changing it needs access to the other workspace that the user lacks. */
  locked: boolean;
  date: string;
  description: string;
  rate: string | null;
  /** The planned transfer this one paid. */
  planned_id: number | null;
  planned_name: string | null;
  created_at: string;
}

/** An account in another workspace of the user that money can be moved to. */
export interface TransferDestination {
  account_id: number;
  account_name: string;
  currency_code: string;
  workspace_id: number;
  workspace_name: string;
}

/** What went to and came from one person, one row per currency. */
export interface TransferPerson {
  name: string;
  currency_code: string;
  sent: string;
  received: string;
  last_date: string;
}

/** What a planned item or a recurring rule moves. */
export type PlannedType = 'income' | 'expense' | 'transfer';

/** Where a planned or recurring transfer goes: an account of the workspace,
 *  or a person. Every field is empty for income and expenses. */
export interface PlannedDestination {
  to_account_id: number | null;
  /** The account's or the person's name. */
  to_account_name: string | null;
  /** Set when the money goes to an account. */
  to_currency_code: string | null;
  counterparty: string;
}

export interface PlannedTransaction extends PlannedDestination {
  id: number;
  workspace_id: number;
  account_id: number | null;
  account_name: string | null;
  currency_code: string;
  name: string;
  amount: string;
  type: PlannedType;
  category_id: number | null;
  /** The stored category when it is outside the active list (archived, or
      another budget's). The endpoint that nests it sends a slim row with
      only id, budget_id and name, so icon and color may be absent on the
      wire; read them with `?? null`. */
  category: { id: number; budget_id: number; name: string; icon?: string | null; color?: string | null } | null;
  planned_date: string;
  payment_date: string | null;
  payment_amount: string | null;
  /** What actually booked, read from the linked transaction: null while
      unpaid or once that transaction is gone. Optional so an older
      backend's absent field stays representable; read with `!= null`. */
  paid_amount?: string | null;
  paid_currency_code?: string | null;
  paid_date?: string | null;
  paid_account_name?: string | null;
  paid_category?: { id: number; budget_id: number; name: string } | null;
  /** Server-derived: a pending item dated before today. Optional like the
      other enrichment fields above. */
  is_overdue?: boolean;
  status: 'pending' | 'done' | 'cancelled';
  transaction_id: number | null;
  /** The transfer that paid an item of type transfer. */
  transfer_id: number | null;
  recurring_id: number | null;
  created_at: string;
  updated_at: string | null;
}

export interface RecurringTransaction extends PlannedDestination {
  id: number;
  workspace_id: number;
  account_id: number | null;
  account_name: string | null;
  /** The rule waits: nothing is created while its account is archived. */
  account_is_archived: boolean;
  currency_code: string;
  name: string;
  amount: string;
  type: PlannedType;
  category_id: number | null;
  /** The stored category when it is outside the active list (archived, or
      another budget's). The endpoint that nests it sends a slim row with
      only id, budget_id and name, so icon and color may be absent on the
      wire; read them with `?? null`. */
  category: { id: number; budget_id: number; name: string; icon?: string | null; color?: string | null } | null;
  interval_kind: 'daily' | 'weekly' | 'monthly';
  interval_count: number;
  start_date: string;
  upfront_count: number;
  materialize_all: boolean;
  end_date: string | null;
  is_active: boolean;
  last_generated_date: string | null;
  next_occurrence_date: string | null;
  pending_planned_count: number;
  created_at: string;
  updated_at: string | null;
}

/**
 * Personal quick-access bookmark (one user's rows per workspace). Budget
 * bookmarks capture a budget + currency view (no period - periods rot);
 * account bookmarks capture an account page (no params); filter bookmarks
 * capture the page's URL query params verbatim as a dict of single strings
 * (CSV lists inside one value, as the pages write them). A date range that
 * exactly matches the current week/month/year is saved as a `range` preset
 * (week/month/year) instead of concrete from/to dates, so the bookmark
 * moves with the calendar; utils/bookmarks.ts resolves it to dates at
 * read time. Field set mirrors the backend's BookmarkOut.
 */
export interface Bookmark {
  id: number;
  kind: 'budget' | 'transactions' | 'planned' | 'transfers' | 'account';
  name: string;
  /** Registry key from components/bookmarks/bookmarkMeta.tsx; null = fallback glyph. */
  icon: string | null;
  /** Swatch KEY from BOOKMARK_COLOR_KEYS (never a hex value); null = muted fallback. */
  color: string | null;
  /** Sparse ordering - the manage page's up/down order, never renumbered. */
  position: number;
  /** The one visibility setting: pinned rows show in the sidebar and the
   *  phone surfaces, in this order; the rest stay on the Bookmarks page. */
  is_pinned: boolean;
  /** budget_id + currency_code are set iff kind = 'budget'. */
  budget_id: number | null;
  budget_name: string | null;
  /** account_id + account_name are set iff kind = 'account'. */
  account_id: number | null;
  account_name: string | null;
  currency_code: string | null;
  /** Saved filter params, used iff kind is a list kind ({} = plain page link). */
  params: Record<string, string>;
}

/**
 * Personal quick-fill favorite (one user's rows per workspace): a named
 * snapshot of a record's fields that the new-record form fills in one tap.
 * amount is a backend Decimal as a string; null = the favorite fills no
 * amount. budget_id is derived server-side from the category.
 */
export interface Favorite {
  id: number;
  name: string;
  type: 'income' | 'expense';
  description: string;
  amount: string | null;
  account_id: number | null;
  account_name: string | null;
  category_id: number | null;
  category_name: string | null;
  budget_id: number | null;
  note: string | null;
  position: number;
}

// ============= Reports =============

export interface BudgetSummaryItem {
  category_id: number;
  category_name: string;
  currency_code: string;
  planned: string;
  actual: string;
  remaining: string;
  /** Scheduled money from planned expense items dated in the period: done items at what was paid. */
  scheduled: string;
  /** The still-unpaid part of scheduled. */
  scheduled_pending: string;
  /** How many planned expense items make up the scheduled figure. */
  scheduled_count: number;
  /** How many of them are still unpaid - the basis the phone card's "N items" plural counts. */
  scheduled_pending_count: number;
  /** Name and date of the earliest pending planned item, null when none is pending. */
  next_scheduled: { name: string; planned_date: string } | null;
  /** Latest date a scheduled item of this category was paid, null when never. */
  last_paid_date: string | null;
}

export interface BudgetSummaryResponse {
  budget: { id: number; name: string };
  period: { id: number; name: string; start_date: string; end_date: string };
  items: BudgetSummaryItem[];
  totals: Record<string, {
    planned: string;
    actual: string;
    remaining: string;
    scheduled: string;
    scheduled_pending: string;
    /** What stays after the still-unpaid scheduled money goes out. */
    free_after_scheduled: string;
  }>;
  /** Per-currency total of planned income items dated in the period. */
  expected_income: Record<string, string>;
  /** Workspace-wide figures outside the budget, per currency, bounded by
   *  the period's date range: uncategorized_spending aggregates expense
   *  ITEM rows whose effective category is NULL (a mixed transaction
   *  counts only its uncategorized part; uncategorized_count is distinct
   *  transactions), income sums income transactions. A currency with
   *  neither figure is absent from the record. */
  outside_budget: Record<string, {
    uncategorized_spending: string;
    uncategorized_count: number;
    income: string;
  }>;
}

export interface BudgetHistoryPeriod {
  id: number;
  name: string;
  start_date: string;
  end_date: string;
  totals: Record<string, { planned: string; actual: string }>;
}

export interface BudgetHistoryResponse {
  budget: { id: number; name: string };
  periods: BudgetHistoryPeriod[];
}

/** The pace report's period (or comparison period) descriptor. */
export interface PeriodPacePeriod {
  id: number;
  name: string;
  start_date: string;
  end_date: string;
}

/** Which comparison period the report looked up. */
export type PeriodPaceCompare = 'previous' | 'last_year' | 'none';

/** Pace figures for one currency of the period. Values are never
 *  converted across currencies: one chart shows one currency's own
 *  figures.
 *
 *  `cumulative` holds one running-actual value per day from the period
 *  start through today or the period end, whichever is earlier (a
 *  future period yields an empty list). `compare_cumulative` mirrors the
 *  comparison period by day index - entry i is that period's own running
 *  total through its i-th day, truncated at today - and is null when
 *  there is no comparison period; it can be shorter than `cumulative`
 *  when the comparison period ended before today's day index. */
export interface PeriodPaceCurrency {
  planned: string;
  /** The period's full length in days. */
  days: number;
  cumulative: string[];
  compare_cumulative: string[] | null;
}

export interface PeriodPaceResponse {
  budget: { id: number; name: string };
  period: PeriodPacePeriod;
  compare: PeriodPaceCompare;
  comparison_period: PeriodPacePeriod | null;
  currencies: Record<string, PeriodPaceCurrency>;
}

export interface AccountBalanceRow {
  account_id: number;
  account_name: string;
  currency_code: string;
  is_archived: boolean;
  /** True when the balance stays out of the `totals` sums (it is reported
   *  under `excluded_totals` instead). */
  exclude_from_totals: boolean;
  /** What the account holds today; records dated later are not in it. */
  balance: string;
  /** What records dated after today will take from the account. */
  reserved: string;
  /** What records dated after today will bring to it. */
  incoming: string;
  /** Balance minus reserved. */
  available: string;
}

export interface CurrentBalancesResponse {
  accounts: AccountBalanceRow[];
  totals: Record<string, string>;
  /** Per-currency sums over accounts flagged exclude_from_totals. */
  excluded_totals: Record<string, string>;
  /** The share of `totals` that later-dated records already claim, only for
   *  currencies that have any. */
  reserved_totals: Record<string, string>;
}

/** One month's income/spending/net in one currency. Values stay in each
 *  transaction's own currency - never converted across currencies. */
export interface CashFlowMonthTotals {
  income: string;
  spending: string;
  net: string;
}

export interface CashFlowMonth {
  /** The month's first day as an ISO date. */
  month: string;
  currencies: Record<string, CashFlowMonthTotals>;
  /** Days counted so far, set on the current month's row only, so a
   *  partial month is distinguishable from a complete one. Optional and
   *  nullable: an older backend omits it entirely. */
  days_counted?: number | null;
}

export interface CashFlowResponse {
  /** Calendar months oldest first, always ending with the current one. */
  months: CashFlowMonth[];
}

/** One account's month-end balance series: `balances` aligns index by
 *  index with the response's `months` and stays in the account's own
 *  currency, never converted. */
export interface BalanceHistoryAccount {
  id: number;
  name: string;
  currency_code: string;
  balances: string[];
}

export interface BalanceHistoryResponse {
  /** Month-end dates oldest first, ending with the current month (its
   *  figure is today's balance - it already folds the month's records
   *  in). */
  months: string[];
  /** Archived accounts and accounts flagged out of the totals are
   *  omitted entirely, mirroring the balances report's totals side. */
  accounts: BalanceHistoryAccount[];
  /** Per-currency month-end totals, each list aligned index by index
   *  with `months`; sums over the included accounts, never converted
   *  across currencies. */
  totals: Record<string, string[]>;
}

/** One calendar entry's category: id and name plus the appearance keys
 *  (Lucide icon key and palette swatch key from the shared registry). */
export interface CalendarCategory {
  id: number;
  name: string;
  color: string | null;
  icon: string | null;
}

/** One calendar day entry. `start_date`/`end_date` are equal for every
 *  kind today (multi-day records may span later). `status` is a
 *  planned-only field; `planned_id` rides transactions booked from a
 *  plan; on forecasts `id` is the recurring rule's id (a projected
 *  occurrence has no row of its own, so `rule_id` carries the same
 *  value and is the record the entry opens). Amounts are positive
 *  magnitudes - direction rides `type` (transfers show the from-side
 *  outflow). */
export interface CalendarEntry {
  kind: 'transaction' | 'transfer' | 'planned' | 'forecast';
  id: number;
  name: string;
  amount: string;
  currency_code: string;
  start_date: string;
  end_date: string;
  status: 'upcoming' | 'overdue' | null;
  /** A planned or forecast transfer says so here; a booked one has no
   *  type, its `kind` is already 'transfer'. */
  type: TransactionType | 'transfer' | null;
  category: CalendarCategory | null;
  /** "Main → Savings" for a planned or forecast transfer. */
  account_name: string | null;
  planned_id: number | null;
  rule_id: number | null;
}

/** Per-day figures in one currency: actuals (spent/received), pending
 *  plans (to_pay/to_receive) and the forecast layer's net expected
 *  movement. Values stay in their own currency - never converted. */
export interface CalendarDayTotals {
  spent: string;
  received: string;
  to_pay: string;
  to_receive: string;
  forecast: string;
}

export interface CalendarDay {
  /** One day of the requested range - every date has a row here (empty
   *  ones included), so the grid renders without client-side date math. */
  date: string;
  entries: CalendarEntry[];
  /** How many entries the per-day cap left out. */
  more: number;
  totals: Record<string, CalendarDayTotals>;
}

/** Pending planned items dated before the requested range, listed when
 *  the range contains today: the exact count and the first ten entries. */
export interface CalendarOverdue {
  count: number;
  items: CalendarEntry[];
}

export interface CalendarResponse {
  start_date: string;
  end_date: string;
  days: CalendarDay[];
  /** The whole range's per-currency totals, same figures as a day's. */
  summary: Record<string, CalendarDayTotals>;
  overdue: CalendarOverdue | null;
}

/** The Home screen's attention counts: counts only, no rows. */
export interface HomeAttentionResponse {
  /** Expense transactions of the current calendar month with no category
   *  on themselves or on any item. */
  uncategorized_count: number;
  /** Pending planned items dated before today - today itself is not
   *  overdue. */
  overdue_planned_count: number;
  /** The newest transaction's date (any type), null when the workspace
   *  has none. */
  last_transaction_date: string | null;
  /** Open receipts in the ready state. The receipts part of Home's strip
   *  reads the count through useReceiptEntryPoints instead - its
   *  visibility rules (a viewer, no parser configured) are not in this
   *  number. */
  receipts_to_check: number;
}

// ============= Auth Types =============
export interface User {
  id: number;
  email: string;
  full_name?: string;
  current_workspace_id?: number;
  is_active: boolean;
  email_verified: boolean;
  created_at: string;
}

export interface UserPreferences {
  calendar_start_day: number;
  font_family: string;
  language: string;
  number_format: string;
  bookmark_visible_limit: number;
  theme: 'system' | 'light' | 'dark';
  start_page: 'home' | 'activity' | 'budget';
  density: 'comfortable' | 'compact';
  /** False until the guided tour was finished or skipped once. */
  tutorial_seen: boolean;
}

export type Role = 'owner' | 'admin' | 'member' | 'viewer';

export interface Workspace {
  id: number;
  name: string;
  /** Appearance registry key (backend/common/appearance.json) or null.
   *  The update wire clears on an explicit null; an omitted key keeps the
   *  stored value. */
  icon: string | null;
  color: string | null;
  owner_id?: number;
  default_budget_id?: number | null;
  created_at: string;
  user_role?: Role;
  /** Stamped by the backend on the list and current endpoints; null (absent)
   *  where the calling path does not count members (create, update). */
  member_count?: number | null;
}

/** Member/account/budget counts for the current workspace (the overview). */
export interface WorkspaceSummary {
  member_count: number;
  account_count: number;
  budget_count: number;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
  full_name?: string;
  workspace_name: string;
  currency_codes: string[];
  start_with_sample_data?: boolean;
  accepted_terms_version: string;
  accepted_privacy_version: string;
}

export interface LegalDoc {
  version: string;
  effective_date: string;
  content: string;
}

export interface ConsentStatus {
  terms_current: boolean;
  privacy_current: boolean;
  terms_version_required: string;
  privacy_version_required: string;
  needs_reconsent: boolean;
}

export interface AccountDeleteCheck {
  can_delete: boolean;
  blocking_workspaces: Array<{ id: number; name: string; member_count: number }> | null;
  solo_workspaces: string[];
  shared_workspace_memberships: number;
  total_transactions: number;
  total_planned_transactions: number;
}

export interface Token {
  access_token?: string;
  refresh_token?: string;
  token_type: string;
  requires_2fa?: boolean;
  temp_token?: string;
}

export interface TwoFAStatus {
  enabled: boolean;
  remaining_recovery_codes: number;
  last_used_at: string | null;
}

export interface TwoFASetupResponse {
  qr_code_svg: string;
  secret_key: string;
}

export interface TwoFAVerifySetupResponse {
  recovery_codes: string[];
}

export interface TwoFARegenerateResponse {
  recovery_codes: string[];
}

// ============= Workspace Member Types =============
export interface WorkspaceMember {
  id: number;
  workspace_id: number;
  user_id: number;
  email: string;
  full_name?: string;
  role: Role;
  is_active: boolean;
  created_at: string;
}

export interface AddMemberRequest {
  email: string;
  role: 'admin' | 'member' | 'viewer';
}

/** Message-only response for both branches (known account or invitation):
 *  the backend answers identically either way, so no member keys exist. */
export interface AddMemberResponse {
  message: string;
}

/** A pending email invitation (unknown address, not yet accepted). The
 *  list endpoint serves pending rows only: unaccepted, unrevoked, unexpired. */
export interface WorkspaceInvitation {
  id: number;
  workspace_id: number;
  email: string;
  role: Role;
  invited_by_id: number | null;
  created_at: string;
  expires_at: string;
}

/** Public accept payload. password + full_name ride only on the anonymous
 *  acceptance of an address that has no account yet (the invitee's OWN
 *  password); a signed-in caller sends the token alone and the backend
 *  attaches the signed-in account when the email matches. The consent
 *  versions ride the same split: a new account records the TOS/privacy
 *  acceptance register records, signed-in accepts omit them. */
export interface AcceptInvitationInput {
  token: string;
  password?: string;
  full_name?: string;
  accepted_terms_version?: string;
  accepted_privacy_version?: string;
}

// ============= Workspace Member Settings Types =============
// Per-user, per-workspace page defaults (the member-settings blob). Every
// facet is nullable: null = unset, and the page resolves it to its built-in
// default (utils/pageDefaults.ts PAGE_BUILTIN_DEFAULTS). The literal unions
// mirror the backend write-schema enums exactly.
// Synced with backend workspaces/schemas.py member-settings Literals.

/** planned.status wire enum (Planned's STATUS_OPTIONS values). */
export type PlannedStatusValue = 'all' | 'pending' | 'done' | 'cancelled';

/** planned.view wire enum (Planned's view tabs). */
export type PlannedViewValue = 'planned' | 'recurring';

/** Range preset shared by every page's range facet. */
export type RangePreset = 'month' | 'week' | 'year' | 'all';

/** planned.ordering wire enum - Planned's curated SORT_OPTIONS subset of
    PlannedTransactionOrdering (api/client.ts), not the full backend pattern. */
export type PlannedOrderingValue = 'planned_date' | '-planned_date' | '-amount' | 'amount' | 'name';

/** transactions.ordering wire enum - Transactions' curated SORT_OPTIONS
    subset of TransactionOrdering (api/client.ts). */
export type TransactionsOrderingValue = '-date' | 'date' | '-amount' | 'amount' | 'description';

/** Page keys of the member-settings blob (the PATCH discriminators). */
export type PageKey = 'planned' | 'transactions' | 'transfers' | 'calendar';

export interface PlannedPageSettings {
  status: PlannedStatusValue | null;
  range: RangePreset | null;
  view: PlannedViewValue | null;
  ordering: PlannedOrderingValue | null;
}

export interface TransactionsPageSettings {
  range: RangePreset | null;
  /** Reuses TransactionType - the same income/expense/adjustment set; a
      second union for the same three values could drift apart. */
  type: TransactionType[] | null;
  ordering: TransactionsOrderingValue | null;
}

export interface TransfersPageSettings {
  range: RangePreset | null;
}

/** calendar.view wire enum (the calendar's view switch). */
export type CalendarViewValue = 'month' | 'week' | 'day';

/** calendar.layers wire enum - one calendar entry layer per value.
    Synced with the reports calendar endpoint's layer vocabulary
    (backend reports/schemas.py). */
export type CalendarLayerValue = 'transactions' | 'transfers' | 'planned' | 'forecast';

export interface CalendarPageSettings {
  view: CalendarViewValue | null;
  /** null = unset (the endpoint's default layers apply). */
  layers: CalendarLayerValue[] | null;
}

/** Home layout section keys - the Dashboard widgets. Backend
    workspaces/schemas.py HomeSectionKey is the wire source of truth;
    utils/pageDefaults.ts HOME_SECTIONS mirrors it with the default order. */
export type HomeSectionKey = 'accounts' | 'budget' | 'upcoming' | 'recent' | 'cashflow' | 'balance-trend' | 'category' | 'pinned';

export interface HomeSection {
  key: HomeSectionKey;
  visible: boolean;
}

/** One widget's stored chart settings on the home facet's charts map.
    Backend workspaces/schemas.py WidgetChartSettingsOut is the wire
    source of truth - every field is always present, null = keep the
    widget's built-in default (the backend's read side also degrades an
    invalid stored value to null). Vocabularies mirror the schema's
    Chart* Literals; a partial entry never crosses the wire (the Out
    schema's full-shape, never-partial rule). */
export interface WidgetChartSettings {
  range: 3 | 6 | 12 | null;
  currency: string | null;
  view: 'chart' | 'table' | null;
  sort: 'attention' | 'largest' | 'name' | null;
  metric: 'spent' | 'share' | 'left' | null;
  top_n: 5 | 8 | 'all' | null;
  compare: 'previous' | 'last_year' | 'none' | null;
  scope: 'total' | 'accounts' | null;
  hidden_series: string[] | null;
  width: 'half' | 'full' | null;
}

/** The chart-settings fields the settings surfaces write: the chart
    menu's choice groups, the chart-or-table toggle, and the catalog's
    half/full width choice. hidden_series stays out - the card legend
    owns it and nothing persists it yet. */
export type ChartSettingsChange = Partial<
  Pick<WidgetChartSettings, 'range' | 'currency' | 'view' | 'sort' | 'metric' | 'top_n' | 'compare' | 'scope' | 'width'>
>;

/** The home facet of the member-settings blob: the saved section order,
    the per-widget chart settings, and the pinned category ids - null =
    no preference on every sub-facet. Mirrors backend workspaces/
    schemas.py HomeSettingsOut. The backend replaces the home page WHOLE
    on every PATCH (page-level replace), so a patch that sends `home`
    must carry all three sub-facets - an omitted one resets to null and
    silently wipes it (hooks/useWorkspaceSettings.ts homePatchWithPins
    composes the complete body for pin writes). */
export interface HomeLayoutSettings {
  sections: HomeSection[] | null;
  charts: Partial<Record<HomeSectionKey, WidgetChartSettings>> | null;
  pinned_category_ids: number[] | null;
}

/** The member-settings blob: GET response, PATCH response. The axios
    generic asserts this shape without validating it - utils/pageDefaults.ts
    re-checks every facet against its enum before use. */
export interface UserWorkspaceSettings {
  version: number;
  planned: PlannedPageSettings;
  transactions: TransactionsPageSettings;
  transfers: TransfersPageSettings;
  calendar: CalendarPageSettings;
  home: HomeLayoutSettings;
}

// ============= Pagination Types =============
export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

// ============= Totals Types =============
export interface TransactionTotalItem {
  group: string; // "income"/"expense" or category name
  currency: string;
  total: string;
}

export interface TransactionTotalsResponse {
  totals?: TransactionTotalItem[];
  by_type?: TransactionTotalItem[];
  by_category?: TransactionTotalItem[];
  /** Matching transactions that no total counts: their account is left out of totals. */
  left_out: number;
}

// Field-identical to TransactionTotalItem - planned-transaction totals return the
// same shape; aliased so the two names cannot drift apart.
export type PlannedTransactionTotalItem = TransactionTotalItem;

export interface PlannedTransactionTotalsResponse {
  totals: PlannedTransactionTotalItem[];
  /** Matching items that no total counts: their account is left out of totals. */
  left_out: number;
}

// ============= Frequent Descriptions Types =============
export interface FrequentDescriptionItem {
  description: string;
  count: number;
  total: string;
  currency: string;
  /** Last-used values from the group's most recent transaction. Optional
   *  and nullable: an older backend omits them entirely, and the newest row
   *  may lack a category or an account (the backend also nulls an archived
   *  category's ids and an archived account id). Absence means no prefill. */
  last_category_id?: number | null;
  last_budget_id?: number | null;
  last_account_id?: number | null;
  /** 2-decimal string on the wire, same convention as `total`. */
  last_amount?: string | null;
}

export interface FrequentDescriptionsResponse {
  items: FrequentDescriptionItem[];
}

// ============= Import Types =============
/** What an import brought in. The `imported_*` keys carry one count per kind of record. */
export interface ImportResult {
  imported_workspaces: number;
  imported_accounts: number;
  imported_budgets: number;
  imported_categories: number;
  imported_tags: number;
  imported_transactions: number;
  imported_transfers: number;
  imported_planned_transactions: number;
  imported_recurring_transactions: number;
  imported_receipts: number;
  imported_bookmarks: number;
  imported_favorites: number;
  /** Photos and PDFs the file named but could not bring back. */
  files_not_restored: number;
  skipped: { workspaces: string[]; errors: string[] };
  renamed: Record<string, string>;
}

export type NotificationKind = 'payment_due' | 'income_due' | 'overdue' | 'budget_limit' | 'low_balance';

/** One notification. Planned kinds carry the payment as it is now. */
export interface AppNotification {
  id: number;
  kind: NotificationKind;
  workspace_id: number;
  workspace_name: string;
  event_date: string;
  is_read: boolean;
  created_at: string;
  /** The planned payment's name, the category's or the account's. */
  name: string;
  amount: string;
  currency_code: string;
  planned_type: PlannedType | null;
  planned_id: number | null;
  account_id: number | null;
  budget_id: number | null;
  percent: number | null;
  planned_amount: string | null;
}

export interface NotificationRule {
  in_app: boolean;
  email: boolean;
  /** Hours, percents or days: the kind's `unit` decides. */
  steps: number[];
}

export interface NotificationLimits {
  unit: 'hours_before' | 'hours_after' | 'percent' | 'days_ahead';
  minimum: number;
  maximum: number;
  max_steps: number;
}

export interface NotificationSettings {
  /** IANA name; empty until the app reports the browser's zone. */
  timezone: string;
  /** HH:MM:SS - the moment of a payment's date that hours are counted from. */
  remind_at: string;
  rules: Record<NotificationKind, NotificationRule>;
  limits: Record<NotificationKind, NotificationLimits>;
  muted_workspace_ids: number[];
  can_email: boolean;
}

