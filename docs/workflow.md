# Application Workflow

The main user flows in Owlgarth Finances' account-based model. For the data model and
permissions see [architecture.md](architecture.md) and [permissions.md](permissions.md).

## Guided tour

A first-time visitor gets a short guided tour: it opens by itself on Home and walks
through the real pages, highlighting one element at a time with a short explanation
card. It stops offering itself once the visitor finishes or skips it - the answer is
saved with the account (`tutorial_seen`). "Show the tour" in the desktop user menu,
the phone account menu or the command palette opens it again at any time, as does
any link to `/?tour=1`.

## Registration & Authentication

**Registration** (`POST /api/auth/register`): the user provides email, password,
workspace name, a **currency set** (ordered multi-select; the first becomes the
workspace primary), and consents to the current Terms/Privacy versions.
An optional "Start with sample data" checkbox seeds demo records. The system creates
the user, a workspace (the chosen set enabled verbatim, first = primary and the
Main account's currency), a default **Main** account, a **General** budget with starter
categories and the current period, and the owner membership - then returns access + refresh JWTs.
The create is synchronous and takes a few seconds; while it runs, the Register form is
replaced by a client-timed "Setting up your workspace" checklist panel (stages identical
on every path, including errors, so their count and timing never leak backend state).
An already-registered email fails with a generic error that never reveals the
account's existence; the existing address owner gets an email notice instead
(anti-enumeration).

**Login** (`POST /api/auth/login`): validates credentials; if 2FA is enabled, returns
a temporary token that must be exchanged via `POST /api/auth/verify-2fa`. Access
tokens are short-lived and refreshed through `POST /api/auth/refresh`; refresh tokens
issued before the user's last password change are rejected. Login and 2FA
verification are rate-limited per IP and per account/user (`429` when exceeded), and
each TOTP code is single-use. Every workspace-scoped request carries
`Authorization: Bearer <token>` and is validated by `WorkspaceJWTAuth`
(identity → membership → role → workspace-scoped query). Opening a protected route
while signed out redirects to `/login` with the intended destination carried in
router state (never a URL param, so it cannot be bookmarked or shared); a successful
sign-in returns the user there - search string included - while direct `/login`
visits land on the stored start page (the dashboard unless the preference names
Activity or Budgets; sign-out drops the return target, so signing back in lands
there too).

## Accounts & Balances

- **Dashboard** (Home) renders a first-run **Setup checklist** card for writers (an
  account, a budget and a transaction to tick off; hidden once all three are done or
  dismissed, per workspace) above an **attention strip** - one line of counts, each
  part linking to the list that fixes it: uncategorized expenses of the current month,
  overdue planned items, receipts ready to check (writers, parser entry rules), and a
  "no entries" nudge after two weeks of silence; it vanishes once every count is zero -
  and the Home widgets: Accounts (each account's **computed** balance - opening balance
  + transactions ± transfers up to today - with rows linking to the account page and
  exact per-currency totals beneath), Budget (the default budget's current period,
  spent-of-planned per currency, a pace chart of cumulative spending against an
  even-pace line - optionally the same day of the previous period, chosen in the
  chart's settings - plus attention rows - over or >=75% of planned - linking into
  filtered Activity), Upcoming (pending planned items due within 14 days, overdue
  included), Recent activity (the last six transactions with a date/category line),
  Cash flow (monthly income/spending columns with a dashed net line), and three
  catalog widgets that ship off and are switched on from the customize sheet: Balance
  trend (month-end balances per account as lines), Spending by category (the budget's
  current period as bars, with metric/sort/top-N settings and a drill-down into the
  period's transactions) and Pinned categories (up to four followed categories with
  their pace and days left). Nothing is stored - balances are always derived.
- Balances are figures **as of today**: opening balance + transactions ± transfers
  dated up to today. A record dated after today is money already set aside, not spent:
  the transaction and transfer lists badge it "Reserved" or "Expected"; under the
  balance a muted line shows what later-dated records claim and what is left ("4.20
  reserved · 995.80 available"), on the account page also what they bring ("500.00
  expected"); a date field holding a future date says the balance changes on that
  day. The rule lives in `AccountService.figures`; budgets are untouched -
  actuals still count a record on its own date, future-dated or not.
- **Accounts page** (admin+ to mutate): create, reorder (a header Reorder mode that
  rewrites the active cards' order), each card opens the **account page**
  (balance, in/out this month, upcoming planned and recent transactions and transfers),
  which owns edit and Remove (overflow menu) beside
  **"Set balance…"** - it records
  an *adjustment* transaction for the delta between the current and target balance -
  the app never overwrites a balance directly. Remove opens a sheet that shows what
  the account holds (per-type record counts plus balance) before offering anything: a
  record-free account can be deleted outright (behind a short confirm); one with
  records lists the counts and offers Archive instead (archiving keeps the history
  while taking the account out of the totals), and the server refuses to delete any
  account holding transactions, transfers, planned items or recurring rules.
- The account form's **"Leave out of totals"** switch takes an account out of every sum over several accounts - balances, budgets, spending, income, calendar figures - while its records stay in every list and on its own page; a request that names the account counts them.
- Each currency may have one **default account**: the first account created in a
  currency becomes it automatically (the form says so instead of offering a switch);
  otherwise the account form's "Set as default for {currency}" switch takes the flag
  over. The default can only be moved, not switched off: flagging a new default
  clears the previous one, and switching the flag off hands it to the first other
  active account in that currency (display order, then name; with none, the flag
  stays). Archiving a current default hands it to the first active account left.
  An unarchived account becomes the default when its currency has none - the first
  active account by the same order. Account names ignore case: a name that differs
  from an existing one only in case counts as taken.
- Single-account, single-currency workspaces hide the account/currency chrome.

## Transfers

A transfer records money that moved without being earned or spent (member+):

| What happened | Record it as | Counts as spending or income |
|---|---|---|
| Money moved between two of my accounts | Transfer > Between my accounts | no |
| Money moved to an account in another workspace of mine | Transfer > To another workspace | no |
| I gave or lent money to my parents | Transfer > To someone else | no |
| Someone gave me money or paid me back | Transfer > From someone else | no |
| I paid for something, or want it in my budget | Expense with a category | yes |
| Salary or other earnings | Income | yes |

A transaction without a category is not the answer for the third and fourth row:
it still counts as spending or income in every report. The form asks "Where does
the money go?"; a transfer with a person keeps one account side and the person's
name (`counterparty`), and both amounts are in that account's currency. The
last-used account pair is remembered; with exactly two accounts they auto-fill.
**Cross-currency** transfers take both the sent and received amounts and display
the implied rate. Each transfer has a record (editing is one field at a time);
"Repeat" prefills a past transfer. The list filters by account (either side),
date range and **person** - a picked person shows the all-time sent and received
totals with them, per currency, above the list. Transfers replace the old
currency-exchange records.

A transfer **to another workspace** of yours lands in both: each workspace
keeps its own row, and editing or deleting one edits or deletes both. Creating
it needs write access in both workspaces, and the picker names the accounts
"Workspace: Account". Members of the receiving workspace see the amount, date
and description, but never a name of the sending workspace or its account -
their side reads "Another workspace" (a member with only read access sees the
real name), and they can delete their own half only. With a single workspace
the option is not offered at all.

A transfer can also be planned ahead or repeat on a schedule (Planned
transactions): the plan carries the same From/To sides, and marking it paid
books a real transfer here - a monthly move to savings or to a person plans
itself once, and each due occurrence waits as a pending planned item until it
is paid.

## Budgets & Planning

- A **Budget** has a cadence (monthly / every-N-weeks / custom). **Periods** are
  derived from the cadence and materialized on demand - the current period is created
  the first time it's needed. Monthly periods run from the budget's **month start
  day** (1-28, default 1), so a budget anchored on the 25th gets e.g. a
  July 25 - August 24 window; every-N-weeks and custom budgets ignore the field.
  **Custom** budgets opt out of derivation: their periods
  are explicit, non-overlapping date ranges the user creates and manages.
- Budgets are created on the **/budgets/new** page (admin+): name, cadence,
  icon and color, a starting point (empty, or copying an active source
  budget's planned amounts onto the first period) and an **ordered currency
  set** (max 10, from the workspace's enabled currencies; first = default
  view). An untouched empty selection submits the workspace's primary;
  currencies the budget's data carries but the set omits stay visible after
  the configured ones.
- Creating a custom-cadence budget asks for the first period's start/end dates
  (defaulting to today through today + 29 days) and prefills a period name from
  the range ("04 Sep - 03 Oct 2026") that keeps re-deriving until edited; saving
  chains the budget create with the first period create. Editing a budget
  happens on its settings page (`/budgets/:id/settings`, admin+): per-section
  saves for name/description/icon/color and the currency set, the cadence
  fields, the main-budget handoff, and delete - a confirm listing what the
  delete removes (categories and periods deleted, transactions and items
  losing their category) that requires typing the budget's name when the
  delete would strip categories off transactions or items.
- The **Budget detail** page shows a category table of **planned vs actual vs
  remaining vs scheduled** for the selected period, with a period switcher capped at seven rows
  centered on the viewed period plus a "View all periods" row that opens the
  periods page (the selection is carried in the `?period=` URL param, so reloads
  and shared links land on the chosen period; an invalid id falls back to the
  default pick). Opening a budget without the param lands on the current period -
  or, when none can be derived (custom cadence, a failed fetch), the period
  nearest today. Categories are created inline; planned amounts are edited through
  the page-wide **Edit plan** mode (member+): every planned figure
  of the viewed currency becomes a draft input - a row whose draft differs from its
  scheduled total offers a **Use {amount}** button that fills the draft with that
  total (nothing saves until Save plan) - and a sticky footer offers
  Fill empty plans from scheduled (every empty plan of the viewed currency adopts
  its scheduled total as a draft; a toast reports the count) beside Save plan /
  Cancel with a changed-row count, Save sequentially PUTs only the changed rows
  (failed rows keep their drafts and show their server error inline), and
  discarding dirty drafts - via Cancel, Escape in a dirty draft or a
  period/currency switch - asks to
  confirm. Past periods render as read-only snapshots. The table
  totals its four money columns exactly (a footer row on desktop, a
  swatch-labeled summary card on mobile), summing the rows it renders -
  every active category plus any archived one still holding money in the
  viewed period - so the totals equal the API's summary totals
  for the viewed currency by construction. The desktop ledger leads with what needs attention (over rows,
  then near-limit, percent descending; a row-order select keeps the natural
  category order one click away and remembers the choice per budget) and carries
  status chips beside each category name, the name linking into Activity filtered
  to that category and the viewed period; its Scheduled column links into the
  planned list filtered the same way, showing a pending "{amount} to pay" line
  under the total and an "Over by" chip when the pending scheduled money exceeds
  the remaining plan (nothing scheduled renders plain 0.00); phones render grouped
  cards ("Needs attention" first, then "On track") with spend bars, a scheduled
  line under each bar (the over-by warning box, the pending money with its next
  item, or the paid total - linking into the planned list the same way) and the
  same Activity links. Custom-cadence
  budgets get add/edit/delete period controls beside the switcher (admin+;
  deleting a period removes its planned amounts but never transactions), and a
  custom budget with no periods yet shows an "Add period" empty state instead of
  the table.
- Multi-currency budgets show one currency at a time, selected through a
  **per-currency totals strip** above the table (a chip per currency showing that
  currency's own planned total and a spend meter - amounts are never summed
  across currencies). The last-viewed currency is remembered per budget, and
  arrow keys cycle the strip; single-currency budgets show a plain code chip.
- The **budget periods page** (`/budgets/:id/periods`) lists every period of a
  budget as year-sectioned cards, newest first - a CURRENT chip on the active
  period, past periods muted. A card opens the budget detail page on that period
  via the same `?period=` param. It is reachable from the switcher's "View all
  periods" row and from the budget card's action menu (all roles); add-period
  (the budget card's menu and the page button) is custom-cadence and admin-only,
  and the card edit/delete icons appear only on custom periods
  (admin). Below the card grid, the budget's history data view renders the
  planned-versus-spent charts (scoped to this budget - the view Home used to
  carry, re-homed here).
- Categories and planned amounts are member+; creating budgets/periods is admin+.

## Transactions

- Create/edit (member+): type (income/expense/adjustment), amount, date,
  description, an optional account ("No account" records money without one - cash
  exchanged while traveling, a closed account's history; adjustments still require
  an account), a currency that locks to the account's when one is set and is freely
  chosen from the enabled set when not, optional budget→category, and an
  optional "paid in another currency" facet (which must differ from the own currency).
- The description combobox suggests the workspace's frequent descriptions; picking
  one prefills the category/budget and account fields the user has not touched this
  session with the suggestion's last-used values, and shows the group's last amount
  as a "Last: X" hint under the amount field - filled only on tap, never
  automatically. (The frequent-descriptions endpoint returns those last-used ids per
  group from its most recent transaction; an archived category nulls its category
  and budget ids, an archived account nulls its id, so stale picks never surface.)
- **/new drafts**: unsaved scalar values on the create page persist per user and
  workspace (localStorage, 24-hour expiry) and restore on the next visit with a
  notice and a Discard action; a save, a discard, a logout or a workspace switch
  clears them. Copy/repeat links bypass drafts entirely, and line items are
  never drafted.
- The list supports account/type filters and pagination (plus a currency filter
  matching each transaction's stored own currency, hidden in single-currency
  workspaces). The remembered search is
  a filter like any other: an active term shows as a removable **Search** chip
  and counts toward the Filters badge, and Clear all (or the chip's X) drops
  the URL param, the stored value and the restored hint together.
- The totals strip under the filters sums the listed transactions by type, per
  currency, and carries `left_out` - how many matching transactions are in no
  total because their account is left out of totals; a non-zero count adds the
  "Not counted: N from accounts left out of totals" note to the strip.
- **Deleting a transaction or transfer** replaces the confirm dialog with a
  5-second **Undo** window: the row (or record) disappears at once and a toast
  offers Undo while the DELETE request is held back client-side - it is sent
  when the window expires, when a second delete supersedes it, or on tab
  close/app switch as a best-effort keepalive flush. Undo restores the row with
  nothing sent; a rejected delete (an auto-managed adjustment, for example)
  brings it back with the server's message. While a delete is pending the
  transactions totals strip pulses as "updating". Every other delete (accounts,
  budgets, categories, periods, rules, members, planned items) still asks to
  confirm.
- Fresh visits open on the member's saved view defaults for the page (personal,
  per workspace; explicit URL params always win): **Save as default**, beside
  the bookmark action in the list controls, captures the current view, and the
  Settings page's **Lists** section edits every facet. The
  Planned and Transfers pages work the same way. With none saved, the date range
  opens on the current calendar month on all three lists (the range rule is
  described under Planned Transactions).
- **Line items** and **receipt attachments** are managed on the transaction:
  a transaction is split by category under its Category field or in the
  record's "Split by category" section; changes in the record save by
  themselves; what no part covers is the "Everything else" line. Parts carry
  per-item categories (an unset part inherits the transaction's), and the
  system-managed "Everything else" line keeps the parts summing to the
  transaction amount, which stays the stored truth for balances. Parts
  summing to more than the amount warn while editing, and saving an over-sum
  item list is rejected.
- Attached receipts are served through the authenticated API, never direct storage
  links: image receipts open in a lightbox with a download button; PDFs and HEICs
  download on click.

## Receipts & Extraction (optional)

When a parser is configured (`PARSER_URL`):
- **Extract items** on an attachment queues a background job; the UI polls, then shows
  the result inside the record's Receipt section: each read value beside the
  transaction's current one with **Use**, and the line items with **Replace items** or
  **Append to items**. Low-confidence values and parser warnings read as sentences under
  **Check this**, and a typed description is never overwritten by the merchant.
- **Scan a receipt**: the photo is stored first (`POST /api/receipts`) and read by
  a background job. A `ready` receipt is checked on the **check screen**, which
  pre-fills a new transaction (merchant, date, total, items) from what was read,
  flags low-confidence values with **Check this**; **Save** creates the transaction,
  attachment + items (`POST /api/receipts/{id}/confirm`) and moves the photo to
  the transaction's attachments. An unsaved receipt stays in Receipts.
- **Suggestions**: the detail of a `ready` receipt carries `suggestions` - a
  description and category from the latest save with the same merchant, the
  account for the parsed `currency` (the flagged active **default account**, else
  the workspace's only active one; with several accounts and no flag, none) and a
  category per line item. The check screen marks a suggested category or account
  as a suggestion.

With no parser configured, attachment extraction is hidden and a scanned receipt
is stored as `waiting`; it can be filled in and saved by hand.

## Planned Transactions

Create scheduled transactions - expenses, income and transfers (member+) -
optionally on an account (a transfer must have one: it is the side the money
leaves) and always in their own
currency (locked to the account's whenever one is set). A planned transfer asks
where the money goes: another of the workspace's accounts or a person, the same
sides a transfer has, and it carries no category - a monthly move to savings or
to a person is planned once, and the recurring rule keeps the next occurrences
queued. Rows open the
item's record (`/planned/:id`, a full page below 1024px, the list's side panel at
1024px+), where the fields edit in place through one-field saves and the actions
live. **Mark as paid** (the execute action; on a transfer the button reads
**Mark as transferred**) books the real record in-request - the booked record
(a transaction, or a transfer paid to the plan's stored destination) and the
done status land in one request - carrying the plan's
account and currency unless the pay overrides re-target them, on the plan's
own `planned_date` (server-side default: the planned date, or today when that
is still ahead - paying early records today) at the
planned amount, and marks the planned item done; a notice pops with the ways
onward: Undo (which unpays for real - the booked record is deleted and the
item returns to To pay) and an Open transaction link (an Open transfer on a
transfer). **Paid differently** runs
the same execute with a date + amount + account + category form prefilled from
the plan (`/planned/:id/pay`, the same tier split): a supplied amount is stored
on the plan's `payment_amount` (NULL = as planned) and booked instead of the
planned one - an account in another currency needs the amount in that currency -
the plan's own values never rewritten. On a transfer the form drops the
category and, when the destination account holds another currency, asks for the
amount received in that currency - the rate is known only on the day, so the
figure is entered on the day itself. Deleting a booked transfer on the
transfers page puts its planned item back to To pay. A pending item can also be
skipped (restorable from the record). The list
shares the Transactions search/filters pattern, including the own-currency filter
(URL-synced).

Planned transfers leave the budget figures alone: a transfer has no category, so
budgets, the "Left to spend" tile and the "Next bill" tile keep counting
expenses and income only - money that only moves is neither spent nor earned.

Entering the planned view opens on the member's saved view defaults (personal,
per workspace - set from the page's **Save as default** button or the Settings
page's **Lists** section); with none saved, the date range
defaults to the current calendar month: the default is materialized into the
URL as `from`/`to` (replace, no history entry) so the focused view is
shareable, and a month stepper above the status control hops to adjacent
months. Explicit or deep-linked date params
always win (partial ranges pass through untouched), and clearing both params
(the **All time** preset chip) is an explicit all-time view that never
re-defaults within the session. An empty focused month with no other filters
shows a month-aware empty state whose **Show all dates** action clears the
range.

The Transactions and Transfers lists take the same range default: the saved
range, or with none saved the current calendar month.

The **Recurring** button in the page header (URL-synced via `?view=`) toggles
between the scheduled list and the workspace's recurring rules, which materialize
pending planned transactions ahead of their due date (a nightly task; creating or
editing a rule immediately generates its planned transactions up to the rule's
upfront window, or through its `end_date` when `materialize_all` is set). A rule
can be a transfer too: every occurrence it materializes carries the rule's
destination. A rule
on an archived account waits: nothing materializes while the account is archived
(the row shows an Account archived chip). Resuming a paused rule - or the account
coming back - continues from today: the occurrences that fell in between are
skipped, not caught up. A pending planned row can be made recurring:
**Make recurring** adopts the existing row as the rule's first occurrence instead
of duplicating it.

## Currencies

- **Enablement**: each workspace enables a subset of the global ISO 4217 catalog.
  Registration, account reset, and the in-app create-workspace modal all send an
  explicit `currency_codes` list (max 20, first = primary and Main-account
  currency) that is used verbatim; a service-level create without a list falls
  back to the primary currency plus silent EUR/USD extras.
- **Enabled-list order**: the backend returns enabled currencies in the
  workspace's stored order (`WorkspaceCurrency.position`, the primary first);
  new enablements append at the end, and account grids and other totals
  surfaces order by it.
- **Management** (admin+, Workspace Settings → Currencies): one row per enabled
  currency - code, local name, symbol, state chips (Main / Hidden / Custom) and a
  usage line - with one menu per row: make main, move up/down, hide or show, and
  remove. The add-currencies sheet (over the catalog rows not enabled yet, with a
  custom-currency form link at the bottom - custom ones are always 2 decimals,
  storage and display are 2dp everywhere) accumulates a multi pick behind a
  confirm button. Hide/show only changes what the pickers offer for NEW records:
  existing records keep using the currency, the main currency cannot be hidden
  (400 `main_currency_hidden`), and making a hidden currency main clears the flag.
  Remove routes on the usage summary fetched on open: a record-free currency
  removes with an Undo notice (re-enable + restore the position); one referenced
  only by budget currency sets removes and clears those sets, naming the budgets
  first (each emptied set refills with the post-removal main currency; no Undo);
  one referenced by records offers Hide from new entries instead of Remove. A
  disable that still hits a guarded reference fails with "Currency X is used by
  ..." naming the counts; the original-amount facet never blocks (a custom row it
  references stays in the catalog, re-enablable). The transaction, account and
  budget forms embed the currency picker with an add-in-place action (admins):
  a pick enables the currency and the form selects it.
- **Budget currency sets**: budgets carry an ordered set (max 10) from the
  enabled subset, and the set is never empty: create resolves an omitted or
  empty payload to the workspace's main currency, update rejects an explicitly
  empty list (422), and a remove that empties a set refills it with the main
  currency. The first entry is the default view in the budget table and the
  periods page's history charts, which share one derivation. Create and budget
  settings edit the set through a checklist of the workspace's currencies:
  checked rows lead in stored order (the checklist order is the budget page's
  currency order), every other checked row offers "Make first", unchecking the
  last remaining checkbox is refused, and a currency the budget already plans
  in stays listed even after it is hidden; admins get an add-currencies
  affordance under the list.

## Workspaces & Members

Create/switch workspaces; the owner can rename or delete a workspace (deletion removes
all financial records in PROTECT-safe order, including stored receipt files and the
photos of unsaved receipts).
Owners/admins invite members by email and manage lower-role members' roles and
passwords (a reset sends the member a single-use link; the admin never sets a password).
A registered address joins the workspace at once; an unknown address receives an
invitation email whose link the invitee accepts with their own password, consenting to
the current Terms/Privacy versions (a pending invitation can be resent - the old link
stops working - or revoked). The response is the same whether the address already had an
account (anti-enumeration).
The owner can transfer ownership to another member; the former owner becomes an admin,
unlocking leave and account deletion.

## Reports

- **Budget summary** (`/reports/budget-summary?budget_id&period_id`): planned vs
  actual vs remaining per category.
- **Budget history** (`/reports/budget-history?budget_id&limit`): planned vs actual
  totals per currency for the budget's most recent periods, oldest first.
- **Current balances** (`/reports/current-balances`): per-account balances plus
  per-currency totals; each account row also carries `reserved` and `incoming` - what
  records dated after today will take or bring - and `available` (balance minus
  reserved), while `reserved_totals` sums per currency what those records claim from
  the accounts counted in `totals`, netting out same-currency transfers between
  counted accounts (money moving only between your own accounts is not reserved).
- **Balance history** (`/reports/balance-history?months`): month-end balance per
  account plus per-currency totals, oldest first, ending with the current month -
  counted up to today, so records dated after today stay out of every month,
  the current one included.
- **Cash flow** (`/reports/cash-flow?months`): monthly income/spending/net per
  currency, oldest first; the current month's row carries `days_counted`.
- **Period pace** (`/reports/period-pace?budget_id&period_id&compare`): cumulative
  actuals per day per currency, with the comparison period's series when one exists.
- **Home attention** (`/reports/home-attention`): the Home strip's counts only -
  uncategorized expenses, overdue plans, last transaction date, receipts to check.
- **Calendar** (`/reports/calendar?start_date&end_date`): the `/calendar` page's grid
  entries per day - transactions, transfers, pending planned items and the recurring
  rules' forecast occurrences (the `layers` param selects which; default all but
  transfers) - with per-currency day totals. The range spans at most 42 days (a longer
  one answers 400), and `account_id`/`category_id`/`currency_code` mirror the list
  endpoints' filters, so a day's figures match the lists for the same filters.

## Notifications

The app reminds the user about payments, budgets and balances; the user decides what,
when and where - in the app, by email, or both. Settings live in Settings >
Notifications (`NotificationSettingsSection` on the profile page): per-kind switches
for in-app and email, the moments each kind fires at, the remind-at time every
hour-based reminder counts from, a timezone (filled from the browser, read as UTC
until then), and muted workspaces, which raise no reminders. Email requires a
verified address. Reminders surface as the bell counts and the `/notifications` list
(`NotificationsPage`); opening one marks it read and jumps to the record it is about,
switching workspaces first when needed.

| Reminder | Fires |
|---|---|
| Payment due | A pending expense or planned transfer is `hours_before` hours from its date (default 72, 24, and 0 - the day itself) |
| Income expected | A pending income is `hours_before` hours from its date (default: the day itself; the kind starts switched off - the user opts in) |
| Overdue | A pending item's date passed `hours_after` hours ago (default 24 and 168 - a day and a week) |
| Budget limit | A running period's category spending reaches `percent` of its plan (default 80 and 100) |
| Low balance | An account's pending payments and reserved money (records dated after today) would overdraw it within `days_ahead` days (default 7, one step; accounts already below zero are left alone) |

Only the nearest passed moment of a payment reminds: a payment added a day ahead gets
the one-day reminder, not the three-day one as well. Each reminder fires once - its
key (kind, the thing, the step) makes a repeat check create nothing. Reminders need
the `worker` and `beat` services; `./dev.sh manage check_notifications` runs one check
at once, in this process, for every user. Old reminders are swept after 90 days, and
one about a payment that is paid, skipped or moved to another date leaves the list on
its own.

## Data Export / Import

- **Export** (`GET /users/me/export`): a JSON of all workspaces, including line
  items, base64 receipt attachments and unsaved receipts with their photos, plus
  the reminder settings (the reminders themselves are not exported - the app
  makes them again while their condition still holds). The file is stamped
  `"export_version": 8` - the one format this build writes.
- **Import** (`POST /users/me/import`): restores a file of the current export
  format (8; older files are refused - make a fresh export after updating),
  unsaved receipts included; `rename`/`skip` conflict strategies.

## Development

The dev stack is driven by `./dev.sh` (run it bare for the command list;
conventions in `.agents/skills/docker-infra/SKILL.md`). `./dev.sh backend`
starts the API server and the Celery worker; on the host (`DEV_TARGET=host`) it
also starts **beat**, the periodic-task scheduler, mirroring the compose `beat`
service - `--schedule=/tmp/celerybeat-schedule` keeps beat's state file out of
the source tree. `CELERY_TASK_ALWAYS_EAGER=true` still skips it alongside the
worker; in Docker mode beat is a compose service started by
`./dev.sh up --full` (or `./dev.sh up beat`).

`./dev.sh sync` reconciles a long-lived stack with a moved checkout (a rebase
or a branch switch): it applies migrations, rebuilds and recreates `api` and
`worker` (and a running `beat`), and clears the Vite transform cache
(`frontend/node_modules/.vite`) that a long-lived dev server can keep serving.
In Docker mode the migrations and seeds re-run through the recreated api's
image entrypoint; on the host the migrations run directly - restart
`./dev.sh backend` afterwards so the worker and beat load the new code.

## Releasing

Releases are cut from `main` with `./dev.sh release 0.1.0` (a bare version - the
script adds the `v` prefix). Pre-flight checks fail closed before anything is
written: the version must be strict `X.Y.Z` (digits only, no pre-release
suffix), the current branch must be `main`, the working tree clean, and the tag
must not exist yet. `--dry-run` prints every step without executing anything.
The command then:

- **Local gate** - runs `./dev.sh lint` and `./dev.sh test`. The gate is on by
  default; `--skip-tests` opts out - CI re-runs the tests as the authoritative
  gate.
- **Version files** - writes the version into `VERSION`, syncs it into
  `backend/pyproject.toml` and `frontend/package.json`, and refreshes
  `backend/uv.lock` - the lock pins the project's own version, so without the
  refresh `uv sync --locked` in the backend image build fails on the tag.
- **Changelog** - prepends a section to `CHANGELOG.md` (the file is created by
  the first release): git-cliff groups conventional commits under Features /
  Bug Fixes / Documentation / Miscellaneous headings per `cliff.toml`; without
  git-cliff installed, a plain `git log` section is written instead.
- **Tag and push** - commits `chore(release): vX.Y.Z` (explicit file list
  only), creates the annotated tag, and pushes `main` and the tag. The local
  command stops there: the GitHub Release is created by CI, from the tag push.

**CI.** Pull requests and pushes to `main` run `ci.yml`, which calls the
reusable `ci-test.yml` workflow: backend `ruff check`, `ruff format --check`,
and `pytest` against a Postgres 17 service; frontend `npm ci`, a production
`npm audit --omit=dev --audit-level=high` gate, `i18n:check`, `lint`, `test`,
`build`. Pushing a `v*` tag (or dispatching `release.yml` manually)
re-runs the same `ci-test.yml` as a gate, then builds
`ghcr.io/owlgarth/finances-backend` and `ghcr.io/owlgarth/finances-ui`
natively for amd64 and arm64 (one native runner per arch, no QEMU emulation)
and merges the per-arch manifests into the `vX.Y.Z` tag. On a tag push the
GitHub Release is then created with git-cliff-generated notes (idempotently:
a re-run edits an existing Release in place), and only after it succeeds a
final job moves the floating `latest` tag, so a failed Release leaves
`latest` untouched. A dispatch rebuild of an existing tag rebuilds the
images and manifests and moves `latest`, but skips the Release.

**git-cliff.** CI self-installs the pinned v2.13.1 binary on the runner to
render the Release notes. Local runs need nothing: without git-cliff
installed, the changelog falls back to a plain `git log` section. Install
git-cliff v2.13.1 to `~/.local/bin` only if you want the grouped
`CHANGELOG.md` sections from local runs.

**One-time GitHub setup.** After the first successful release, flip both
GHCR packages (`finances-backend`, `finances-ui`) to public - packages
pushed by a workflow default to private. Dependency updates need no app
install: Dependabot is first-party and activates on push of
`.github/dependabot.yml`. It opens weekly PRs (Mondays 05:00
Europe/Warsaw) for npm (frontend), uv (backend), GitHub Actions, and the
Dockerfiles; the compose image digests are maintained by hand via the
Compose-Digest Refresh Procedure (.agents/skills/docker-infra/SKILL.md;
Dependabot does not manage compose files).
