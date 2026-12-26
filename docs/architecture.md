# System Architecture

This document describes the high-level architecture, data model, and system components
of Owlgarth Finances after the account-based domain redesign.

## System Overview

Full-stack web application with:
- **Frontend**: React 19 SPA (Vite, TypeScript, TanStack Query)
- **Backend**: Django 6 + Django Ninja REST API
- **Database**: PostgreSQL 17
- **Authentication**: JWT (JSON Web Tokens)
- **Task Queue**: Celery with Redis broker (create-as-done planned-row booking, recurring-rule
  materialization, receipt extraction, receipt reading, reminders) + a beat schedule (nightly recurring
  materialization at 00:05 UTC; the receipt resume job every 15 minutes; the reminder check every
  15 minutes; the daily category-merge-record cleanup at 00:30 UTC)
- **Object storage**: S3-compatible (private media bucket for receipt attachments and
  stored receipts - photos kept before they become transactions)
- **Receipt parser** (optional): an external, pluggable service implementing `docs/parser-contract.md`

```
┌──────────────┐     ┌──────────────────┐     ┌──────────────┐
│   Frontend   │◄───►│      Backend     │◄───►│  PostgreSQL  │
│    (React)   │HTTP │   (Django Ninja) │ SQL │              │
└──────────────┘     └───────┬──────────┘     └──────────────┘
   Port 5173                 │  dispatches            Port 5432
                             ▼
                    ┌──────────────┐   ┌──────────────────────┐
                    │ Celery Worker│──►│ Receipt Parser (opt.)│
                    └──────┬───────┘   │  FastAPI, port 8100  │
                           │           └──────────────────────┘
                           ▼
                    ┌──────────────┐   ┌──────────────┐
                    │    Redis     │   │  S3 storage  │
                    └──────────────┘   └──────────────┘
```

## Data Model

Money-holding **accounts** are the centre of gravity. Budgets *plan* money; accounts
*hold* it. Balances and periods are **computed/derived**, never stored as mutable rows.

```
Workspace (top-level container)
│
├── WorkspaceMember          (user access + role)
├── WorkspaceInvitation      (pending email invitation to join - a transient operational
│                             record, deliberately NOT a WorkspaceScopedModel and absent
│                             from the GDPR export; only the SHA-256 token hash is
│                             stored, deleted with its workspace)
├── WorkspaceCurrency        (which catalog currencies are enabled here; stored
│                             position orders them - first = workspace primary;
│                             an is_hidden row stays out of new-record pickers,
│                             never on the primary)
├── Bookmark                 (personal quick links - one user's saved views: a
│                             budget + currency, an account, or a
│                             transactions/planned/transfers filter set)
├── UserWorkspaceSettings    (personal per-page view settings - versioned JSON blob, one row per user per workspace)
│
├── Tag                      (workspace-shared transaction label, M2M to transactions;
│                             color-grouping that never touches budgets or reports)
├── TransactionFavorite      (one user's saved transaction templates - personal quick
│                             fills on the /new create flow, position-ordered; nullable
│                             account/category references clear when archived)
│
├── Account                  (cash / bank / savings / card / other; holds money in one currency)
│     ├── Transaction        (income / expense / adjustment; optional category; optionally on this
│     │     │                  account - every transaction stores its own currency, so account-less
│     │     │                  rows hang directly off the workspace; a faceted payment may carry a
│     │     │                  linked auto-adjustment via a nullable self-FK)
│     │     ├── TransactionItem        (ordered line items carrying category spending:
│     │     │     │                      a NULL category inherits the transaction's, and
│     │     │     │                      a system-managed remainder row keeps the items
│     │     │     │                      summing to the amount)
│     │     └── TransactionAttachment  (receipt image/PDF in private storage)
│     ├── Transfer           (money moved between two accounts, or between an
│                             account and a person; between two workspaces it is
│                             two linked rows, one per workspace; replaces exchanges)
│     ├── PlannedTransaction (scheduled future transaction, optionally on this
│                               account - stores its own currency, equal to the
│                               account's whenever one is set; income |
│                               expense | transfer type - what execution books
│                               as; a transfer names its destination (another
│                               account of the workspace or a person); rows
│                               materialized by a recurring rule link back to
│                               it via a nullable FK)
│     └── RecurringTransaction (recurrence rule that materializes planned
│                               transactions ahead of their due date; optionally
│                               on this account; can itself be a transfer, and
│                               its type and destination copy onto every row
│                               it materializes)
│
├── ReceiptCapture           (a receipt photo stored and read in the background
│                             before it becomes a transaction; nullable FK to
│                             that transaction)
│
└── Budget                   (a plan with a cadence)
      ├── BudgetCurrency     (the budget's ordered currency set; first = default view)
      ├── Category           (persistent, budget-scoped)
      │     └── CategoryMerge (one merge's transient undo record - kept 24 hours,
      │                       then deleted by a daily beat; cascades away with its
      │                       budget or target category; absent from the GDPR export)
      └── Period             (derived from cadence, or an explicit custom range)
            └── CategoryBudget (planned amount per category, per period)
```

### Key principles

| Concept | Rule |
|---------|------|
| **Account balance** | Computed, never stored: opening balance plus transactions and transfers **dated up to today**. A record dated after today is money already set aside, not spent: it stays out of the balance as "reserved" (money out) or "expected" (money in), visible under the balance and badge-marked in the lists. The rule lives in `AccountService.figures`. |
| **Account left out of totals** | An account flagged `exclude_from_totals` ("Leave out of totals" on the account form) keeps its records in every list and calendar, but they are in no sum over several accounts (balances, budgets, spending, income, calendar figures; list totals carry a `left_out` count of the rows they skipped) - a request that names the account counts them. |
| **Currency** | A global ISO 4217 catalog; each workspace enables a subset, ordered by a user-reorderable position (first = primary). A transaction stores its own currency - it equals the account's currency whenever an account is set, and account-less rows carry their own (cash exchanged while traveling; a closed account's history). A budget picks an ordered currency set from the enabled subset (`BudgetCurrency`, first = default view) that is never empty: create resolves an omitted/empty payload to the main currency, update rejects an empty list, and a disable that removes a set's last member refills it. Enabled rows carry an `is_hidden` flag - hidden currencies stay out of the pickers that offer currencies for new records while existing records keep using them; the primary row can never be hidden, and promoting a hidden row to primary clears the flag. |
| **Default account** | An account may be flagged the default for its currency - at most one per `(workspace, currency)`, enforced by a partial-unique constraint (`one_default_account_per_currency`). It drives the account a ready receipt suggests for its parsed currency: the flagged active account, else the workspace's only active one; with several accounts and no flag, no suggestion (`ReceiptService._suggest_account`). |
| **Periods** | Derived from a budget's cadence (monthly / every-N-weeks) and materialized on demand - not a table of pre-created rows. Monthly windows run from the budget's month start day (1-28, default 1; weeks/custom budgets ignore the field). Custom-cadence budgets skip derivation: their periods are explicit, non-overlapping, user-defined ranges (admin-managed). |
| **Transfers** | Replace the old currency-exchange records. Money moved between two accounts, or between an account and a person - `counterparty` names the person on the side without an account, and the database refuses a row with neither. Cross-currency transfers carry both amounts + an implied rate; with one account, both amounts are in its currency. A transfer between two of a user's workspaces is two linked rows, one per workspace, each with only its own account and amount, joined by `linked_transfer` (OneToOne, `SET_NULL`); `is_cross_workspace` stays true when the other half is deleted, so the surviving row keeps reading "Another workspace". Not one shared row: a shared row would straddle the membership boundary - workspace-scoped queries would hand the other side's names and amounts to members who must not see them, and deleting one workspace would rewrite balances and history in the other. The other half's names, currency and amount leave the server only through `TransferService.for_viewer`, which checks membership in the linked row's workspace. |
| **Category attribution** | Items carry category spending: each `TransactionItem` may carry a category, and a NULL item category inherits the transaction's (the effective category, resolved at read time), so category aggregates read items, not the transaction row. Explicit item categories must belong to the transaction category's budget. A system-managed `is_remainder` row absorbs `amount` minus the sum of user items, so every non-adjustment transaction's items sum to its amount (the coverage invariant); adjustments never carry coverage (no remainder row). The transaction's `amount` stays the stored truth for balances, which never read items; budget actuals and totals-by-category aggregate items by effective category, and the transaction list's category/budget filters match the transaction's own category or any item's explicit category. |
| **Category merges & undo** | A merge re-points the source category's transactions, items, planned transactions, recurring rules and favorites to the target, sums planned amounts per (period, currency), and rewrites the `category` id CSV in every member's transactions/planned bookmarks (bookmark params hold no FK). Everything the merge changed is snapshotted in a `CategoryMerge` record, so `undo` recreates the source (new id, old name and archived flag; a name taken since refuses the whole undo), moves the recorded rows back, restores the bookmark rewrites and splits the summed plans - within a 24-hour window (`MERGE_UNDO_WINDOW`), past which a daily beat deletes the records. A delete instead removes the id from bookmark CSVs (an emptied key drops entirely) and lets the SET_NULL FKs uncategorize rows. The merge and delete previews report exactly the rows either operation then changes. |
| **Original-amount facet** | A transaction may record what was actually paid in another currency (converted card payments); it must differ from the transaction's own currency, and the facet amount itself is informational and excluded from aggregates. When an original-currency account is selected, an auto-created linked adjustment records the movement on that account; the managed adjustment row is editable only via its source transaction. |
| **Adjustments** | A transaction type that reconciles a balance to a target ("Set balance"); excluded from income/expense totals. A faceted payment auto-creates one (nullable `source_transaction` self-FK on Transaction); these rows are managed by their source and cannot be edited or deleted directly. |
| **Attachments** | Receipt bytes live in a private S3 bucket; rows hold metadata; downloads stream through the authenticated API (short-lived signed URLs remain for the Django admin only). |
| **Stored receipts** | A receipt photo is stored first, as a `ReceiptCapture` row, and read in the background: `queued` (a read is due), `reading`, `ready` (the parse result is present), `waiting` (the parser is unconfigured or unreachable - never `failed` for that), `failed` (the parser rejected the file, or the stored bytes are gone) and `saved` (it became a transaction; the file is that transaction's attachment and the receipt no longer owns a key). Files are never removed automatically. |

**Bookmarks** are personal, per-workspace quick links: each row belongs to one
user (members see only their own; any role can create them). Five kinds: a
budget bookmark opens that budget with a chosen currency preselected (no period
is captured - it opens on the current period); an account bookmark opens that
account's page; transactions, planned and transfers bookmarks store the page's
URL filter params verbatim, and empty params is a plain page link. Pinned is
the one visibility setting: pinned bookmarks render in the desktop sidebar
and the mobile account menu sheet; the others stay on the manage page at
`/bookmarks`, which reorders them (a full-list order request), pins or unpins,
edits in place (name, icon and color, plus within-kind facets - params for the
list kinds, the currency for budget bookmarks; kind and target entity stay
fixed), and deletes with an Undo notice instead of an irreversibility warning
(deleting a budget deletes its bookmarks). The
budget page's header bookmark button offers create for the viewed currency, or
edits the matching row when one already exists. They
ride the GDPR export/import with filter params translated between IDs and
names (accounts and budgets by name, categories as `budgetName::categoryName`
qualified pairs).

### Multi-Workspace Support

- **Creation**: `POST /api/workspaces` creates a workspace, enables the
  currency set (the chosen currency silently plus EUR/USD by default, or
  exactly an explicit `currency_codes` list, first = primary), and seeds a
  "Main" account (flagged as the default for its currency) + a "General"
  budget (currency set = the primary). Registration can optionally add
  sample data. `switch_to=false` in the payload creates the workspace
  WITHOUT making it the user's current one (default `true` keeps the
  historical auto-switch); the app's create form sends `false` and offers
  the switch from the created notice instead. `copy_from_workspace_id`
  seeds the new workspace from another workspace's structure instead of
  the starter fixtures (its currencies in order, active accounts at zero
  balance, budgets with categories and current-period plans); the caller
  must be a member of the source workspace, and no money records or
  members are copied.
- **Switching**: `POST /api/workspaces/{id}/switch` changes the active workspace.
- **Overview**: `GET /api/workspaces/current/summary` returns the current
  workspace's member/account/budget counts for the workspace overview
  (any member; accounts count non-archived rows, budgets active ones).
- **Deletion**: `DELETE /api/workspaces/{id}` removes a workspace and all its data
  (owner only), in PROTECT-safe dependency order.

All workspace-scoped endpoints use `WorkspaceJWTAuth`, which validates the user has an
active workspace.

## Backend Architecture

### Directory Structure

```
backend/
├── config/                 # Django project config (settings, urls, celery)
├── core/                   # Auth API + AuthService (register, login, verify-2fa,
│                           #   refresh, email verification, password reset),
│                           #   legal docs (LegalDocument + /terms /privacy +
│                           #   seeded templates), shared API schemas,
│                           #   init_storage_buckets + seed_legal_documents commands
├── common/                 # Shared: JWT auth, permissions, storage, test mixins
│   ├── services/base.py    # delete_workspace_financial_records (dependency-ordered)
│   ├── idempotency.py      # Idempotency-Key create dedup (transactions + planned)
│   ├── languages.py +      # language/number-format registry (single source of truth,
│   │   languages.json      #   read by backend validation and imported by the frontend)
│   ├── appearance.py +     # icon/color registry (single source of truth shared with
│   │   appearance.json     #   the frontend; schema validators read these constants)
│   └── fonts.py +          # font registry (same pattern: single source of truth
│       fonts.json          #   shared with the frontend)
├── users/                  # Custom user model (email auth), GDPR export/import
├── workspaces/             # Multi-tenant workspaces, members, enabled currencies
├── currencies/             # Global ISO 4217 catalog + per-workspace enablement
├── accounts/               # Money-holding accounts + computed balances
├── budgeting/              # Budget, BudgetCurrency, Period, CategoryBudget (+ services)
├── categories/             # Budget-scoped categories
│   └── tasks.py            # Celery task: cleanup_category_merges (daily beat)
├── transactions/           # Transactions, items, attachments, extraction, receipts
│   ├── tasks.py            # Celery tasks: extract_attachment, read_receipt,
│                           #   resume_waiting_receipts (15-minute beat)
│   ├── attachments.py      # AttachmentService (storage + extraction state)
│   ├── receipts.py         # ReceiptService (stored receipts: states, storage)
│   ├── receipts_api.py     # /api/receipts router
│   └── parser_client.py    # HTTP client for the optional receipt parser
├── transfers/              # Transfers between accounts, workspaces, or with a person
├── planned_transactions/   # Scheduled + recurring transactions
│   └── tasks.py            # Celery tasks: generate_recurring_transactions (daily beat)
├── bookmarks/              # Personal per-workspace bookmarks (budget +
│                           #   currency, account, or saved list-filter params)
├── favorites/              # Personal transaction favorites (per-user quick
│                           #   fills for the /new create flow, position-ordered)
├── reports/                # budget-summary, budget-history (planned vs actual),
│                           #   current-balances, balance-history, cash-flow,
│                           #   period-pace, home-attention, calendar
├── notifications/          # Reminder rules and per-user settings, Notification rows
│   └── tasks.py            # Celery tasks: send_notifications (15-minute beat),
│                           #   check_user_notifications (one user's check)
└── locale/                 # gettext catalogs (uk/pl) for translated API error messages
```

Each app with business logic has a `services.py`; `api.py` files are thin request
parsers that delegate to services. Apps with async work have a `tasks.py`.

### Async Task Flows

**Planned transaction execution** - paying books in-request: the execute endpoint,
a pending PUT to `status: 'done'`, and a create with `status: 'done'` (idempotency-key
path included) create the payment record - the `Transaction`, or the `Transfer` for a
transfer plan, booked through `TransferService.create` to the plan's stored destination
(`to_account`/`counterparty`) - and set `status='done'` + `payment_date` in one
database transaction, and the response itself carries `transaction_id` (`transfer_id`
on a transfer plan) - the booking is part of the request's transaction and works with
the Celery worker stopped.
An omitted request date books on the plan's own `planned_date` (or today when that is
still ahead; today is the user's calendar day - each request activates the user's
timezone); a supplied amount is stored on `payment_amount` - NULL means as planned
on an account in the plan's own currency, an override account in another currency
requires an explicit amount - and the plan's own `amount` is never rewritten;
a transfer whose destination account holds another currency requires `to_amount`,
the amount received - the rate is known only on the day; optional
`account_id`/`category_id`
overrides re-target where the payment books (validated like a transaction create; a
transfer takes the account override only).
The booking builds on `TransactionService.create`, so the transaction carries the picked
account's derived currency (the plan's own stored currency when account-less) and the
plan's own `type` (an income plan books income); a transfer plan books an ordinary
transfer instead - never a transaction - so the row carries both sides like any other.
Undoing a payment (`POST .../unpay`)
deletes the linked transaction - attachment storage swept with it - or the linked
transfer, and returns the item to pending with `payment_date`/`payment_amount` cleared
(the nullable `transfer` FK is `SET_NULL`, so deleting the booked transfer on the
transfers side re-opens the item the same way); a done item is
read-only over PUT (`planned_paid_read_only`) and reverting its status raises, so
unpay is the way back. `POST .../restore` returns a cancelled item to pending.

**Recurring-rule materialization** - the daily beat entry `generate-recurring-transactions`
(crontab `minute=5, hour=0` UTC - the codebase's first periodic task) runs
`generate_recurring_transactions`, which delegates to
`RecurringTransactionService.generate_due` (the run's `today` is the UTC day: a
Celery worker has no request, so no user timezone is activated): every active
rule in every workspace materializes its due occurrences as pending
`PlannedTransaction` rows via `PlannedTransactionService.create_from_recurring`.
A rule whose account is archived waits: the generator skips it until the
account comes back.
Each rule keeps an upfront window
of `upfront_count` (1-24, default 1) pending rows with `planned_date > today`
materialized: the nightly run tops the window back up whenever rows leave it -
an occurrence coming due, paid early, or cancelled - while occurrences already
due (`planned_date <= today`) still generate, so missed days are recovered. A
rule flagged `materialize_all` (which requires `end_date`) instead generates
every occurrence up to its `end_date` at once (capped at 500 occurrences). The
per-rule `last_generated_date` pointer plus a partial unique constraint on
`(recurring, planned_date)` keep an occurrence from generating twice. Creating,
updating, or adopting a planned row into a rule also generates inline, so the
window fills without waiting for the nightly run.

**Receipt extraction** - `POST .../attachments/{id}/extract` marks the attachment
`pending` and dispatches `extract_attachment.delay(id)`. The worker reads the stored
file, calls the parser's `/parse`, and records `done` + the contract result or a
retryable `failed` + error. The task re-raises only to drive its own retry
backoff, so manual work is never blocked. The UI
polls `GET .../extraction`.

**Receipt reading** - `POST /api/receipts` stores the photo first (a
`ReceiptCapture` row, `queued` when the parser is configured and `waiting`
when it is not - an upload never fails because the parser is off) and
registers `read_receipt.delay(id)` on commit. The worker marks the row
`reading`, calls the parser's `/parse` and stores the contract result
(`ready`); an unconfigured or unreachable parser leaves the receipt
`waiting` (never `failed`), a rejected file or missing bytes mark it
`failed`, and the task re-raises only to drive its own retry backoff. The beat entry
`resume-waiting-receipts` (crontab `minute='*/15'`) runs
`resume_waiting_receipts` every 15 minutes: when the parser is reachable,
it re-queues `waiting` receipts that nothing has updated inside the last
beat interval (a fresher `waiting` row may still have a retry chain running)
- and in-flight rows (`queued`, `reading`) stuck longer than batch size
times the parse timeout plus one beat interval - oldest first, at most
`RECEIPT_RESUME_BATCH_SIZE` per run, and deletes nothing. `POST /api/receipts/{id}/confirm` then creates the transaction and
hands the stored object over: the transaction's new attachment takes the
receipt's `file_key`, the receipt's own key is blanked and its state becomes
`saved`.

**Reminders** - the beat entry `send-notifications` (crontab `minute='*/15'`) runs
`send_notifications` every 15 minutes: it sweeps reminders older than 90 days, then
queues one `check_user_notifications` per active user with workspaces, so a failure
for one user never holds up the others. Each check walks the user's rules across their
non-muted workspaces - payments due and overdue (hours relative to the payment's date
at the settings' remind-at time), budget limits (a running period's category spending
reaching a share of its plan) and low balances (an account whose pending payments
and later-dated records would overdraw it within N days; accounts already below
zero are left alone). Each
reminder becomes a `Notification` row guarded by a per-user dedup key (kind, the
thing, the step), so a repeat run creates nothing and a run that was missed is caught
up by the next one; the kinds with email enabled go out as one email per run to a
verified address.

### Authentication Layers

1. **JWT token** validates user identity.
2. **Workspace membership** verifies access to the active workspace.
3. **Role permission** - `ADMIN_ROLES` (owner/admin) gate accounts, budgets, and
   currencies; `WRITE_ROLES` (owner/admin/member) gate day-to-day records.
4. **Resource ownership** - every query is workspace-scoped.

On top of these layers, the public auth endpoints (register, login, verify-2fa) are
rate-limited and return `429` when exceeded - per IP **and** per account (login email,
registration email, 2FA user), so rotating source IPs cannot reset the counters. Every
authenticated write (POST/PUT/PATCH/DELETE) additionally shares one per-user backstop
bucket across all API routers (`RATE_LIMIT_AUTH_WRITE(_PERIOD)`; 0 disables) - ninja
runs it after authentication and before body validation, so it keys on the authenticated
user alone, and reads and unauthenticated requests pass through to their own per-endpoint
limits. The client IP is taken from `X-Forwarded-For` only when `TRUSTED_PROXY_COUNT`
names the exact number of trusted proxies in front of the API (default `0` → `REMOTE_ADDR`,
which clients cannot spoof). Changing a password stamps `password_changed_at` and
invalidates every refresh token issued before the change. 2FA secrets are
Fernet-encrypted with a dedicated `TWO_FACTOR_ENCRYPTION_KEY` (empty → legacy
`SECRET_KEY`-derived key), and TOTP codes are single-use (timestep replay guard).

One read runs entirely outside these layers: the public currency catalog
(`GET /api/currencies/public-catalog`) serves the global ISO 4217 rows without
authentication - code, name, symbol and decimals only, never custom currencies -
so the signed-out registration picker has its options. It is rate-limited per IP
(`RATE_LIMIT_PUBLIC_CATALOG(_PERIOD)`) and served with
`Cache-Control: public, max-age=86400`.

## Frontend Architecture

### Directory Structure

```
frontend/src/
├── api/client.ts           # Axios instance + typed API modules
├── components/
│   ├── layout/             # MainLayout, Sidebar (Home/Activity/Calendar/Accounts/Budgets + Workspace/Settings footer), BottomNav + AccountMenuSheet (mobile), UserMenu, LanguageModal
│   ├── common/             # Modal, Select, ConfirmDialog, formStyles, Pagination…
│   ├── auth/               # AuthLayout (the public auth pages' shell + signed-out
│   │                       #   language picker), FormError (inline form-level error
│   │                       #   block), PasswordField (Show/Hide reveal input)
│   ├── accounts/           # Account form (fields + panel host), SetBalanceModal
│   ├── bookmarks/          # bookmarkMeta (bookmark icon + color registry),
│   │                       #   SaveViewMenu (the save/update-view menu rows),
│   │                       #   SavedViewChips (the phone saved-view chip row)
│   ├── currencies/         # CurrencyPicker (local-name currency listbox), MainCurrencyField
│   │                       #   (the main-currency radio+chips field over the public
│   │                       #   or global catalog), CurrenciesSettingsSection
│   ├── budgets/            # PeriodPicker (period listbox), PeriodCard (periods page),
│   │                       #   BudgetCard (list-page card) + BudgetOutsideLines (the
│   │                       #   under-ledger uncategorized/income lines),
│   │                       #   BudgetSummaryCard + BudgetCategoryList (phone budget detail)
│   ├── categories/         # CategoryPicker (category select grouped by budget),
│   │                       #   CategoryMergeSheet + CategoryDeleteSheet (the budget
│   │                       #   page's merge and delete flows)
│   ├── charts/             # The shared chart kit: ChartCard (card chrome, legend,
│   │                       #   chart/table toggle, settings menu host) +
│   │                       #   ChartSettingsMenu, ChartDetails (hover details),
│   │                       #   Bars, Columns, Lines, ticks (axis helpers),
│   │                       #   useAxisLabels (axis label stride)
│   ├── dashboard/          # Home widgets (Accounts, Budget, Upcoming, RecentActivity,
│   │                       #   CashFlow, BalanceTrend, Category, PinnedCategories),
│   │                       #   MasonryGrid (the Home masonry column grid),
│   │                       #   CustomizeHomeSheet (reorder + show/hide + width the
│   │                       #   Home sections), SetupChecklist (first-run checklist
│   │                       #   card), AttentionStrip (the Home attention-count row),
│   │                       #   BudgetInsights (planned-vs-spent charts on the periods page)
│   ├── planned/            # PaidFold (the To-pay month view's one-line paid
│   │                       #   fold: "{{count}} paid" + per-currency paid
│   │                       #   totals; tapping it opens the Paid tab on the
│   │                       #   same range) + PlannedRow (the planned list's
│   │                       #   row: status chip, booked values on paid rows,
│   │                       #   pay button + More menu on fine pointers,
│   │                       #   check button + swipe tray on touch)
│   ├── transactions/       # Form fields (TransactionFormFields, TransferFormFields,
│   │                       #   PlannedFormFields, RecurringFormFields, PayPlannedForm,
│   │                       #   AmountField), record content (TransactionRecord,
│   │                       #   TransferRecord, PlannedRecord, PlannedStatusChip,
│   │                       #   recordParts: FieldEditorShell + Section),
│   │                       #   split editor (SplitRow, TransactionItemsList),
│   │                       #   FavoriteChips + FavoriteFormModal (personal quick
│   │                       #   fills on the create flow),
│   │                       #   attachments + the inline receipt read result,
│   │                       #   the 1024px+ panels (PlannedCreatePanel, RecurringFormPanel)
│   ├── receipts/           # The receipt-to-transaction flow: ReceiptRow +
│   │                       #   ReceiptQueueColumn (the queue list and its
│   │                       #   1024-1279 menu), ReceiptReading (queued/reading
│   │                       #   view), the check screen (ReceiptCheck,
│   │                       #   CheckField, ReceiptItems), ReceiptManual (hand
│   │                       #   entry), ReceiptFormHost, ReceiptImage +
│   │                       #   ReceiptImageViewer, AttachmentReadResult,
│   │                       #   DropUploadZone, ScanReceiptButton,
│   │                       #   ReceiptReadyNotice, ReceiptPaneGuardContext
│   ├── tour/               # GuidedTour (the first-visit guided tour over the
│   │                       #   real pages; steps + card placement in
│   │                       #   utils/tour.ts, targets carry data-tour marks)
│   ├── modals/budgets/     # PeriodFormModal (custom-period add/edit)
│   └── modals/bookmarks/   # BookmarkFormModal (create/edit bookmarks)
├── contexts/
│   ├── AuthContext.tsx         # Auth state + consent status
│   ├── WorkspaceContext.tsx    # Current workspace + role
│   ├── UserPreferencesContext.tsx
│   └── ThemeContext.tsx        # Theme mode (system/light/dark)
├── hooks/
│   ├── useDomain.ts            # useAccounts, useBudgets, useEnabledCurrencies,
│   │                          #   useMultiCurrency, useExtractionConfig,
│   │                          #   useTransaction, useRecurringTransaction,
│   │                          #   usePlannedTransaction (detail queries)
│   ├── usePermissions.ts       # canManageAccounts, canWrite, …
│   └── (other hooks)           # useAttachments, useBookmarks, useWorkspaceSettings,
│                              #   useActivityScope (tab title + scope
│                              #   breadcrumb for the three list routes),
│                              #   useTransactionForm / useTransferForm /
│                              #   usePlannedForm / useRecurringForm (the
│                              #   form state machines, driven by /new,
│                              #   /planned/new, /planned/rules/* and the
│                              #   list create panels), the field-save hooks
│                              #   (useTransactionFieldSave, useTransferFieldSave,
│                              #   usePlannedFieldSave) and usePlannedPayment,
│                              #   useRecurringRuleDelete, useButtonBlurGuard,
│                              #   useListboxPanel, useWorkspaceSwitch,
│                              #   useMediaQuery, useBreakpoint, useDebouncedField,
│                              #   useOverlay, useKeyboardInset, useExtractionPolling,
│                              #   useReceipts (the receipts data layer:
│                              #   list/detail/file queries, upload, retry,
│                              #   entry-point counts), useFavorites / useTags
│                              #   (the favorites and tags data layers),
│                              #   useBookmarkSummaries (the plain view
│                              #   summaries' lookup data) and
│                              #   useOpenedFromBookmark (the opened-from latch)
├── i18n/                   # i18next bootstrap (synchronous, before first render),
│                           #   LanguageContext + useLanguage, date-fns locales,
│                           #   and the per-language catalogs in locales/<lang>/
├── pages/                  # Dashboard, Accounts, AccountPage (one account at
│                           #   /accounts/:id), Budgets, BudgetDetail,
│                           #   BudgetPeriods, Transactions, Planned,
│                           #   Transfers (part of the Activity scope - reached
│                           #   from the Activity tab, Accounts, and the
│                           #   command palette), Calendar (/calendar - the
│                           #   month/week/day view over booked and planned
│                           #   money), Receipts (/receipts list and
│                           #   /receipts/:id - a full page below 1024px,
│                           #   the three-pane check host at 1024px+), the
│                           #   Transaction/Transfer
│                           #   record pages and the Planned record, pay,
│                           #   create and recurring-rule pages (each a full
│                           #   page below 1024px, a side panel beside the
│                           #   list at 1024px+; PlannedRecordPage,
│                           #   PayPlannedPage, NewPlannedPage,
│                           #   RecurringRulePage),
│                           #   NewTransaction (the /new
│                           #   create page for transactions and transfers),
│                           #   Bookmarks,
│                           #   Members, Settings, plus auth/legal pages (Login, Register,
│                           #   ForgotPassword, ResetPassword, VerifyEmail,
│                           #   ConfirmEmailChange, ReConsent,
│                           #   PrivacyPolicy, Terms, NotFound)
├── utils/                  # format, errors, pageSize, params, transactionItems,
│                           #   attachments, imageResize (photo downscale before
│                           #   upload), receiptMapping (a read result mapped to
│                           #   check-screen seeds and warning sentences),
│                           #   currencies, recurrenceSummary (the
│                           #   rule schedule sentence), tappable, zoomLock,
│                           #   amountInput (both decimal separators, normalized
│                           #   per the active number style at submit),
│                           #   amountStyle (signed-amount colors and sign
│                           #   prefixes per type), dates (local-date period
│                           #   math), pageDefaults
│                           #   (member-settings blob to fresh-visit URL params),
│                           #   formDraft (/new draft persistence: localStorage
│                           #   per user + workspace, 24h expiry, debounced
│                           #   writes, generation-guarded clears), tour (the
│                           #   guided tour's steps and card placement)
└── types/index.ts          # TypeScript interfaces
```

Periods are per-budget now, so there is no global "selected account" or "selected
period" context - the old `BudgetAccountContext` / `BudgetPeriodContext` were removed.
Period selection lives inside the Budget detail page.

### Data Fetching

TanStack Query manages server state; mutations invalidate the affected queries
(no optimistic writes, so computed balances stay honest). Workspace-scoped
cache keys carry the workspace id first (`wsKey(workspaceId, family)` in
`frontend/src/api/queryKeys.ts`), so a workspace switch can never serve the
previous workspace's cached rows; `wsPlaceholder(workspaceId)` gates
previous-data queries by the same id.

```typescript
const { data } = useQuery({
  queryKey: wsKey(workspaceId, ['transactions', page, filters]),
  queryFn: () => transactionsApi.getAll(params),
})
```

## Database Architecture

### Core Tables

| Table | Purpose |
|-------|---------|
| `users_user` | User accounts |
| `workspaces_workspace` / `_workspacemember` | Workspaces + membership/roles |
| `workspace_invitations` | Pending email invitations to join a workspace (transient: deleted with its workspace, absent from the GDPR export; stores only the token hash) |
| `currencies_currency` / `workspaces_workspacecurrency` | Global catalog + per-workspace enablement |
| `accounts_account` | Money-holding accounts |
| `budgeting_budget` / `_period` / `_categorybudget` / `budget_currencies` | Budgets, periods (cadence-derived or custom), planned amounts, per-budget currency sets |
| `categories_category` | Budget-scoped categories |
| `category_merges` | Category-merge undo records (transient: one row per merge, deleted past the 24-hour undo window by a daily beat; absent from the GDPR export) |
| `transactions_transaction` | Income / expense / adjustment records |
| `transaction_items` | Line items: per-item category attribution (nullable category + system-managed remainder rows) |
| `transaction_attachments` | Receipt file metadata + extraction state |
| `receipt_captures` | Stored receipts: a receipt photo read in the background before it becomes a transaction (state, parse result, nullable link to that transaction) |
| `transfers_transfer` | Money moved between accounts, or between an account and a person (`counterparty`) |
| `planned_transactions` | Scheduled transactions - income, expense or transfer; a transfer row names its destination (`to_account` / `counterparty`, held to it by the `planned_transfer_sides` check: one destination, no category, never onto the account it leaves) and carries the `SET_NULL` link to the `Transfer` that paid it |
| `recurring_transactions` | Recurrence rules that materialize planned transactions - transfers included: type and destination copy onto every row (the `recurring_transfer_sides` check) |
| `bookmarks` | Personal quick-access bookmarks (budget + currency view, an account, or a saved filter set), one row per user per workspace |
| `tags` | Workspace-shared transaction labels (M2M to transactions; case-insensitive unique name per workspace) |
| `transaction_favorites` | Personal saved transaction templates - one user's quick fills for the create flow, position-ordered |
| `user_workspace_settings` | Personal per-page view settings - a versioned JSON blob (Planned/Transactions/Transfers defaults + Home layout), one row per user per workspace |
| `notification_settings` | One user's reminder settings for all their workspaces: per-kind rules (in-app, email, moments), the remind-at time and timezone, muted workspaces |
| `notifications` | One reminder sent to one user (derived, deduplicated per user by key, swept after 90 days; absent from the GDPR export) |

### Workspace-Scoped Queries

All workspace-scoped models expose `for_workspace()`:

```python
Transaction.objects.for_workspace(workspace_id).filter(type='expense')
```

Each model declares a `WORKSPACE_FILTER` giving the ORM path to the workspace.

#### List Endpoints Security Behavior

List endpoints return empty arrays rather than 404 when a filter references a resource
in another workspace, so IDs in other workspaces are not leaked. This is intentional -
do not change to 404.

## Environment Configuration

### Backend

| Variable | Purpose |
|----------|---------|
| `POSTGRES_*` | Database connection |
| `REDIS_URL`, `CELERY_*` | Celery broker/result backend |
| `SECRET_KEY`, `JWT_SECRET_KEY` | Django + token signing |
| `TWO_FACTOR_ENCRYPTION_KEY` | 2FA secret encryption (Fernet; empty = derive from `SECRET_KEY`) |
| `TRUSTED_PROXY_COUNT` | Trusted reverse proxies for client-IP parsing (0 = ignore `X-Forwarded-For`) |
| `RATE_LIMIT_*` | Rate-limit thresholds/windows (per-IP and per-account) |
| `USE_S3_STORAGE`, `S3_*` | Object storage for attachments, stored receipts and static files; browser-facing URLs follow `S3_EXTERNAL_URL` |
| `PARSER_URL`, `PARSER_API_TOKEN` | Receipt parser (empty `PARSER_URL` disables extraction everywhere) |
| `RECEIPT_RESUME_BATCH_SIZE` | Receipts re-queued per run of the `resume-waiting-receipts` beat job (default 50) |
| `DATA_IMPORT_MAX_MB` | Max data-import upload size in MB (the export file; default 200) |
| `APP_VERSION` | Released version this build came from (set by the image build; exported as `app_version` and reported in the import's version-mismatch error) |
| `EMAIL_MODE`, `EMAIL_FILE_PATH` | Email backend: `console`, `file`, or `smtp` - empty = legacy auto (`EMAIL_HOST` set -> smtp, else console); `file` writes one .log file per email under `EMAIL_FILE_PATH` (default `backend/sent-emails/`, gitignored) |
| `DEMO_MODE` | Disable registration when true |
| `DEFAULT_LANGUAGE`, `DEFAULT_NUMBER_FORMAT` | Default UI language / number-format style for new users (registry-validated; see [i18n.md](i18n.md)) |

### Frontend

| Variable | Purpose |
|----------|---------|
| `API_URL` | Backend API base URL (runtime: the `ui` container writes it into `/config.js` at startup) |
| `DEMO_MODE` | Hide the registration link when true (runtime, like `API_URL`; in `prod/` the same variable the backend reads) |
| `VITE_API_URL` | Backend API base URL for the Vite dev server (root `.env`); the dev compose also maps it into the `ui` container's `API_URL` |
| `VITE_DEMO_MODE` | Hide the registration link on the Vite dev server (root `.env`); the dev compose also maps it into the `ui` container's `DEMO_MODE` |
| `VITE_APP_VERSION` | App version shown in Settings (baked at image build time) |

## Deployment

`docker-compose.yml` runs: `db` (Postgres), `redis`, `storage` (S3-compatible),
`api`, `ui`, `worker`, `beat`, plus `node` (dev toolchain, `--profile tools`).
Every value - credentials, service hostnames, published ports - comes from
`.env` (see `example.env`).

For local development `./dev.sh up` runs only the backing services and
`./dev.sh backend` / `./dev.sh frontend` run the app - in their containers by
default, or on the host with `DEV_TARGET=host`. `./dev.sh up --full` runs the
whole stack in Docker, which is also how it deploys.

With `USE_S3_STORAGE` enabled, the `api` entrypoint collects backend static
files (the Django admin among them) into the static bucket, and browsers fetch
them from storage rather than the API. Static URLs are generated at render
time from `S3_EXTERNAL_URL` - host and scheme both (a scheme-less value falls
back to `https`), so an `http://` external URL yields plain-http asset URLs
that browsers block as mixed content on HTTPS pages. Changing `S3_EXTERNAL_URL`
only needs a backend restart - `api`, `worker`, and `beat` share one image and
read settings at startup - and no re-collectstatic: the stored objects are
unchanged, only the rendered URLs differ.

The receipt parser is external and fully optional: any service implementing
`docs/parser-contract.md` can serve it. With `PARSER_URL` unset, the backend
reports extraction as disabled and the UI hides every extraction affordance.
