# Frontend Application

React SPA for budget tracking with multi-workspace collaboration and role-based access control.

## Tech Stack

| Technology | Purpose |
|------------|---------|
| React 19 | UI framework |
| TypeScript | Type safety |
| Vite 8 | Build tool |
| React Router 7 | Client routing |
| TanStack Query 5 | Server state |
| Axios | HTTP client |
| i18next / react-i18next | Internationalization (UI catalogs; en/uk/pl - see [docs/i18n.md](../docs/i18n.md)) |
| Tailwind CSS 4 | Styling (Architectural Ledger design system) |
| Lucide React | Icon library |
| React Hot Toast | Notifications |

## Project Structure

```
frontend/
├── src/
│   ├── api/
│   │   ├── client.ts         # Axios instance + typed API modules
│   │   ├── queryClient.ts    # App-wide QueryClient (own module - no import cycles)
│   │   └── queryKeys.ts      # wsKey/wsPlaceholder - the workspace id leads every workspace-scoped cache key
│   ├── components/
│   │   ├── layout/           # MainLayout, Sidebar, BottomNav (mobile), AccountMenuSheet (mobile account menu) + AccountMenuContext (its open-request channel), ActivityTabs (the Activity tab row), ActivityReceiptsButton (the Receipts button on that row, with the ready count), ActivityCalendarButton (the calendar button after it), NavGroup (the sidebar's foldable group shell - Activity, Accounts and Budgets: the row's fold button hides the sub-rows and remembers the choice per browser; the icon rail shows the row alone), UserMenu, LanguageModal (language picker), WorkspaceSelector, WorkspaceSwitcherSheet (the phone header's switcher sheet), ThemeToggleRow, CreateWorkspaceForm, PageHeader, FormPage, SplitView, DetailPanel, bottomNavClearance (the phone bottom-nav reservation and the sticky-footer band paint as one source: MainLayout's scroll-area padding, FormPage's sticky footer and BudgetDetailPage's edit-plan footer (phone pin + shared band paint) and the toast layer's phone offset read its constants, and FormPage publishes its footer's measured height as the `--form-footer-height` custom property while a footer renders so the toast layer composes it and never covers the footer's primary button)
│   │   ├── common/           # Modal, Select, ConfirmDialog, OverflowMenu (the in-row action menu: anchored panel, opt-in floating body-portal for clipping hosts), Pagination, SwipeRow (left-swipe action reveal for touch rows), IconColorPicker (appearance-registry icon + color picker), TagInput (the tag multi-input with color dots), formStyles, DateQuickPick, FutureBadge (the Reserved/Expected badge on rows dated after today), Disclosure, EditableField, LinkedRow, UndoToast, ToastActions (the shared inline toast action buttons - Undo, Switch back, Check, Open transaction - riding inside the message so the default toast skin stays and the button styling cannot drift between copies; touch-hit keeps the 44px tap floor on coarse pointers), NotFoundState (the shared not-found state for a record the workspace lacks)…
│   │   ├── auth/             # AuthLayout (the public auth pages' shell: wordmark above, the form as a card from 640px and frameless below it - one tree gated by sm: classes, so nothing unmounts at the crossing - and a footer with the signed-out language picker and legal links), FormError (the inline form-level error block: message + optional recovery Link action, rendered above the submit button), PasswordField (password input with the built-in Show/Hide reveal and password-manager autoComplete, on the shared control classes)
│   │   ├── accounts/         # AccountFormFields (the host-agnostic account form's fields: kind option cards with label + hint, the default switch with its first-account-in-currency note) + AccountFormPanel (its in-flow side-panel host in the accounts list at 1024px+), SetBalanceModal, AccountRemoveSheet (the remove sheet: usage census first - delete behind a short confirm when record-free, the counts and Archive with a 5-second Undo toast naming the default handover otherwise), ReservedNote (the muted line under a balance: what future-dated records claim and what is left to use, plus what they bring where it is passed), accountKinds (ACCOUNT_KINDS: the five kinds' icon/label/hint registry), accountOptions (useAccountOptions: the shared account-picker rows - stored glyph or kind icon leading, plain name, balance secondary, the form currency's default account first, opt-in "No account" sentinel last)
│   │   ├── bookmarks/        # bookmarkMeta (bookmark icon + swatch-key registry, BookmarkGlyph), SaveViewMenu (the save/update-view menu rows - toolbar popover, phone sheet section, account header), SavedViewChips (the phone saved-view chip row)
│   │   ├── calendar/         # The /calendar page's parts: CalendarHeader (view switch, prev/next/today, date entry, Show menu at 640px+), MonthGrid (the whole-month grid with lane layout for multi-day spans, drag-to-move planned chips), CompactMonth (phone month grid), WeekColumns (seven day columns) + WeekAgenda (phone week: day strip over an agenda), CalendarDayList + CalendarEntryRow (a day's entries: chips, entry menus - pay, move with Undo, record links), EntryChip, DayCell, RangeSummary (the range's per-currency totals), ShowMenu (the entry-layer checkboxes: transactions, transfers, planned, forecast), CalendarAddMenu (the day's "+" add menu)
│   │   ├── currencies/       # CurrencyPicker (the currency listbox: names in the UI language, group headings, search, an opt-in add-in-place action row), MainCurrencyField (the one main-currency field: up to five radio choices with the likeliest checked, "I also use" chips, an other-currency picker; drops custom rows itself), CurrenciesSettingsSection (usage rows + per-row menus), AddCurrenciesSheet (multi/single add flow + custom-currency form link), CurrencyRemoveSheet (usage-first remove), BudgetCurrencyChecklist (the budget forms' checklist), CustomCurrencyForm
│   │   ├── budgets/          # PeriodPicker (budget period listbox), PeriodCard (periods-page card), BudgetCard (the list-page card: Link body with per-card icons - view periods, add period (custom cadence), settings, make main, archive/unarchive - and per-currency figures with meters), BudgetOutsideLines (the under-ledger uncategorized + income lines), BudgetSummaryCard (phone ledger summary with swatches), BudgetCategoryList (phone grouped category cards), BudgetBar (the shared budget bar: caller's severity fill, elapsed-period tick, joined status/pace row)
│   │   ├── categories/       # CategoryPicker (the transaction forms' category select: every active category grouped under its budget's name - main first, then budget order - Uncategorized row first, search across groups; a useListboxPanel sibling with opt-in floating panel), CategoryMergeSheet (the budget page's merge flow: target pick among the budget's active categories, a preview of the counts and per-period plan lines the merge would change, confirm on success; failures keep it open) and CategoryDeleteSheet (the delete flow: the category's usage counts and plans shown before the destructive button enables, with a "Move them to..." hand-off into the merge sheet)
│   │   ├── charts/           # The shared chart kit: ChartCard (card chrome - title, legend with per-series toggles, chart/table toggle, settings-menu host), ChartSettingsMenu (the gear's option groups: choice applies at once, menu stays open), ChartDetails (hover/tap tooltip + details line), Bars (paired bars), Columns (grouped columns, withMonthGaps), Lines (multi-series lines + dashed neutral reference lines), ticks (axis helpers - compact labels, niceMax, axisTicks, axisScale/scaleY signed axes), useAxisLabels (axis label stride, counted back from the newest)
│   │   ├── dashboard/        # Home widgets (AccountsWidget, BudgetWidget, UpcomingWidget, RecentActivityWidget, CashFlowWidget, BalanceTrendWidget, CategoryWidget, PinnedCategoriesWidget), MasonryGrid (the Home masonry column grid: cards slot under the shortest column so no hole opens, a full-width card spans every column), WidgetErrorBoundary (the per-widget slot boundary: a throwing widget renders a fallback card with a Retry button instead of blanking Home, keyed on the workspace id so a switch re-mounts it), AttentionStrip (the Home attention-count row: uncategorized, overdue plans, no-entries nudge, receipts to check - each part a link, gone when all counts are zero), CustomizeHomeSheet (reorder + show/hide + width the Home sections, restore default), SetupChecklist (first-run checklist card, writers, dismissible per workspace), HomeSummary (the Home summary section above the widget grid: Money now / Left to spend / Next bill tiles, each figure a link to its source and each label carrying an info hint; a tile without a source stays out, the whole section is gone on an empty workspace), BudgetInsights (planned-vs-spent charts, mounted on the periods page)
│   │   ├── filters/          # FiltersTrigger (phone Filters entry), FilterSheet (two-level phone bottom sheet), FilterChipsBar (640+ toolbar), DateRangeEditor, MultiChoiceEditor, AmountRangeEditor, SingleChoiceEditor (container-agnostic editor bodies)
│   │   ├── planned/          # PaidFold (the To-pay month view's one-line paid fold: "{{count}} paid" + per-currency paid totals, a full-row button opening the Paid tab on the same range) + PlannedRow (one planned list row: status chip, formatted dates, paid rows show what the transaction booked - amount, date, account, category - with the planned amount as a muted note when it differed, overdue dates in the warning color; fine pointers get an always-visible Mark as paid button + a More menu, coarse pointers a check button at the row's start and the swipe tray)
│   │   ├── transactions/     # TransactionsTable, TransactionAddRow, TransactionRecord, TransferRecord, TransactionFormFields, TransferFormFields, PlannedFormFields, RecurringFormFields, PayPlannedForm, PlannedRecord, PlannedStatusChip, PlannedCreatePanel, RecurringFormPanel, recordParts (FieldEditorShell + Section shared by the three records), FavoriteChips (quick-fill chips on /new), FavoriteFormModal (favorite create/edit prompt), AmountField, TransactionItemsEditor, TransactionItemsList, SplitRow (the shared part row the split editor and the receipt items render), TransactionAttachments
│   │   ├── receipts/         # ScanReceiptButton (the capture button: a hidden multiple file input behind a real button, no `capture` attribute, per-file progress while uploading), ReceiptReading (the queued/reading view: the photo strip, the three-step list, Done, Scan another, Fill it in by hand now), ReceiptImage (the photo: strip, full view, file tile; one object URL per blob, minted and revoked) + ReceiptImageViewer (the zoom/pan/rotate viewer), ReceiptRow (one list row, a link to the receipt), ReceiptQueueColumn (the three-pane queue column, a count with a menu from 1024 to 1279), DropUploadZone (the page as a drop target for images and PDFs), ReceiptReadyNotice (the first-ready toast, mounted in MainLayout), ReceiptCheck (the check screen), CheckField (the "Check this" wrapper), ReceiptItems (read line items, inline row editor, subtotals and reconciliation), ReceiptManual (hand entry for waiting and failed), AttachmentReadResult (the inline Extract items result on a saved transaction), ReceiptFormHost (the state-to-view switch, shared by the full page and the three-pane form), ReceiptPaneGuardContext (the three-pane leave guard)
│   │   ├── workspace/        # WorkspaceMark (a workspace's identity tile: stored icon or its initial in a palette color - a stored color wins, no color derives from the id), WorkspaceOverview (the workspace page's overview: role/member/account/budget link rows), the workspace page's section components (general, tags, members, invitations, danger) + workspaceSections (the section registry)
│   │   ├── modals/budgets/   # PeriodFormModal (custom-period add/edit)
│   │   ├── modals/bookmarks/ # BookmarkFormModal (create/edit/update-in-place bookmarks)
│   │   ├── notifications/    # NotificationBadge (the bell's unread-count badge: hidden at 0, "99+" past 99; aria-hidden - the control hosting it carries the count in its own name)
│   │   ├── profile/          # Settings/profile sections
│   │   └── settings/         # WorkspaceDefaultsSection (Settings "Lists" section - the per-workspace per-page view defaults), FavoritesSection (Settings "Favorites" section - manage the personal quick fills)
│   ├── contexts/
│   │   ├── AuthContext.tsx          # Authentication + consent state
│   │   ├── WorkspaceContext.tsx     # Current workspace and role
│   │   ├── UserPreferencesContext.tsx
│   │   └── ThemeContext.tsx         # Theme mode (system/light/dark)
│   ├── hooks/
│   │   ├── useDomain.ts             # useAccounts, useBudgets, useEnabledCurrencies, useMultiCurrency, useExtractionConfig, useTransaction (single-transaction detail query on the shared `wsKey(workspaceId, ['transactions','detail',id])` entry), useRecurringTransaction / usePlannedTransaction (the rule and planned-item detail queries on `wsKey(workspaceId, ['recurring','detail',id])` / `wsKey(workspaceId, ['planned','detail',id])`; the planned one polls while a paid item still waits for its transaction link)
│   │   ├── useAttachments.ts        # Attachment list/upload/delete + cached-blob view/download (per transaction)
│   │   ├── useExtractionPolling.ts  # Receipt-extraction polling for one transaction's attachments: pending id, poll query, done/failed side effects, review payload
│   │   ├── useReceipts.ts           # Receipt queries over `receiptsApi` - `useReceiptsList` (polls every 5 s while any receipt is `queued` or `reading` and every 30 s while any is only `waiting`, and refetches when the window regains focus), `useReceipt(id | null)`, `useReceiptFile` (the photo's bytes as a Blob; the object URL belongs to `ReceiptImage`), `useUploadReceipts` (one upload after another, per-file progress), `useRetryReceipt`, `useReceiptEntryPoints` (when the Receipts entry points show) - and the exported keys `receiptsListKey`, `receiptDetailKey`, `receiptFileKey`, plus `invalidateReceipts`
│   │   ├── useBookmarks.ts          # Bookmark list + mutations + useVisibleBookmarks (shared sidebar/account-menu-sheet/chips rows)
│   │   ├── useBookmarkSummaries.ts  # useBookmarkSummaryLookups - the workspace facet lists + denormalized names the plain-view summaries read (utils/bookmarkSummary consumes them)
│   │   ├── useOpenedFromBookmark.ts # The bookmark the current view was opened from, latched at arrival (a REPLACE URL write keeps the latch, a fresh history entry re-reads its state) so the pages' update-in-place offer survives their own URL writes
│   │   ├── useWorkspaceSettings.ts  # Per-workspace page defaults and home-chart settings - useWorkspaceSettings + useUpdateWorkspaceSettings (the member-settings blob query + delta PATCH), useChartSettings (one widget's stored chart settings + its change writer), usePinnedCategoryIds (the stored pins), the home-facet patch composers (homePatchWithCharts / homePatchWithPins echo the sibling facets - the home page PATCHes whole) and their normalizers (normalizeChartEntry, normalizePinnedCategoryIds)
│   │   ├── useWorkspaceInvitations.ts # The workspace's pending email invitations - the list query + resend/revoke mutations with their invalidations and toasts in one module (workspace-scoped `wsKey(workspaceId, ['workspace-invitations'])` key)
│   │   ├── useNotifications.ts        # Personal reminders across every workspace: useUnreadNotifications (the bell count; 5-minute refetch + refetch on focus), useNotificationList, useMarkNotificationsRead, useNotificationSettings + useUpdateNotificationSettings - the keys carry no workspace id, so the family rides WorkspaceContext's keep set
│   │   ├── useMainCurrency.ts       # One main-currency field host's state (register, workspace creation, account reset): `{main, extras}` seeded with the standing PLN default, upgraded to the likeliest region+language suggestion once the source list holds one (a render-adjust, never an effect), frozen by a user-picked guard; hosts serialize `[main, ...extras]` as `currency_codes` (index 0 stays the main)
│   │   ├── usePublicCurrencies.ts   # The public ISO catalog for signed-out surfaces (the register form): a plain query over `currenciesApi.publicCatalog` - nothing mutates it and the server caches the response for a day, so no focus-refetch or keep-set wiring
│   │   ├── usePermissions.ts        # Role-based permission checks
│   │   ├── useAccountForm.ts        # Account form state machine (create/edit): field state, session seeding (source tracked by id, never object identity - a mid-open refetch of the edited row never re-seeds over unsaved edits), currency-resolution derivations, validation, save mutation - host-agnostic (the accounts list's side panel and the below-1024px full page both drive it; the host owns all DOM and closes after submit resolves)
│   │   ├── useTransactionForm.ts    # Transaction form state machine (create/copy/edit): field state, session seeding, derived options, validation, save mutation - host-agnostic (the /new page and the transactions create panel both drive it); a suggestion pick prefills the untouched category/budget/account fields from the suggestion's last-used values and arms a tap-to-fill "Last: X" amount hint; an optional draft controller + restored values thread /new draft persistence through the same seams as the initial seeds (reseedNonce forces a fresh create-mode seed for the draft notice's Discard); two options serve the receipts views - `initialValues` (a create-mode seed applied on a seeding pass: a changed object alone never re-seeds, a `reseedNonce` bump does) and `saveAsReceipt` (a create-mode save through the receipt confirm endpoint: the server attaches the stored photo itself, so the form uploads nothing)
│   │   ├── useTransactionFieldSave.ts # One-field saves on a loaded transaction row: full-replace PUT assembled from the row (`Omit<Partial<TransactionInput>, 'items'>` patch), rejects without toasting (the editor owns error display), invalidates the form's three keys
│   │   ├── useTransferDestinations.ts # Active accounts in the user's other workspaces that money can be moved to (write role there, current workspace excluded) - feeds the transfer form's "To another workspace" kind
│   │   ├── useTransferFieldSave.ts  # One-field saves on a loaded transfer row: full-replace PUT assembled from the row (`Partial<TransferInput>` patch), rejects without toasting (the editor owns error display), invalidates the form's three keys
│   │   ├── useTransferForm.ts       # Transfer form state machine (create/repeat): the kind choice (between accounts / to a person / from a person / to another workspace - the last offered only when the user has destinations) with the person's name, last-used pair, cross-currency implied rate, validation, save - driven by the /new page and the transfers list's create panel; /new draft persistence via the same optional draft controller + reseedNonce seams
│   │   ├── useTransferPeople.ts     # Everyone money was sent to or received from, one row per person and currency - queried inside the ['transfers'] family so every transfer save/delete refreshes it; feeds the form's person datalist and the list's person filter + all-time totals
│   │   ├── usePlannedForm.ts        # Planned form state machine (create/copy): field state, session seeding, field-keyed validation (display-only - submit() is the gate), save; also exports usePlannedFieldOptions - the account/currency/category option lists shared by the create form and the record's editors, each preceded by a stored-but-archived value so an editor never shows an emptied field
│   │   ├── useRecurringForm.ts      # Recurring-rule form state machine (create / edit / from-planned adoption): interval kind + count, start date, plan-ahead, optional end date with the create-all-until-end-date switch, active toggle; the adopted planned row becomes the rule's first occurrence instead of duplicating it; the summary sentence comes from utils/recurrenceSummary
│   │   ├── usePlannedPayment.tsx    # Pay/unpay/skip/restore for one planned item, shared by the list rows, the record and the pay page/panel: execute (plain or with adjusted date/amount/account/category sent as overrides), unpay (deletes the booked transaction and returns the item to To pay), skip (confirm), restore (the dedicated endpoint, no confirm); the cache refresh and the pay notice live here (the payment books in-request, so the response carries the transaction id; the notice offers Undo - a real unpay - beside an Open transaction link, and unpay itself toasts nothing: the row flipping back is the feedback)
│   │   ├── useCalendar.ts           # One query per visible calendar range over reportsApi.calendar - the range is date-keyed (each visible window mints its own cache entry) and the layers and list filters ride the key with the same values the request sends ('none' is the explicit-empty `layers=` key, distinct from the omitted-param default); the family stays separate from the list families it aggregates, and calendar-booked mutations invalidate the `wsKey(workspaceId, ['calendar'])` prefix directly
│   │   ├── useCalendarParams.ts     # The /calendar URL state: view (month/week/day), focused date, visible layers (`show`) - an explicit param wins, else the saved calendar view from member settings, else the built-ins (Month, default layers, today); view/date writes emit both params, the layers toggle writes only `show` (a present-but-empty `show=` is the explicit nothing, an absent param composes from the saved view)
│   │   ├── useCalendarPlannedActions.tsx # The calendar's actions on a pending planned entry: markPaid (as planned, undoable notice) and move to another date (full-replace payload, Undo puts it back), shared by the chip, the day-list row and the grid's drag; every action also invalidates the `wsKey(workspaceId, ['calendar'])` prefix beside the planned family
│   │   ├── useCalendarChipDrag.ts   # Mouse drag moving a pending planned chip to another day cell: one ref-held gesture machine, drop-candidate highlight, slop + trailing-click swallow; desktop band + fine pointers only (a touch pointer never starts one)
│   │   ├── usePlannedFieldSave.ts   # One-field saves on a loaded planned row: full-replace PUT assembled from the row with one field replaced (the status echo is untouched, so an edit can never execute/skip/restore), rejects without toasting (the editor owns error display), no optimistic update; a paid item's transaction-owned fields are locked client-side
│   │   ├── useRecurringRuleDelete.ts # The shared rule delete (optionally with its pending planned rows): request, invalidations and toasts live here; every host (list, rule page, rule panel) passes its own ending - closing the confirm, leaving the deleted rule's route - as mutate's per-call callbacks
│   │   ├── useHomeBudget.ts              # The budget Home speaks about (the workspace's default one, else the first) with its current period and that period's budget summary, on the same family cache keys the detail page and history view use so HomeSummary and BudgetWidget cannot show differing figures; hasPlan (some category plans above zero) gates the free tile
│   │   ├── useActivityScope.ts      # Shared Activity scope chrome for the three list routes - the open tab's name as the title plus the scope breadcrumb (exact-calendar-month label + sole filtered account name, joined " / "), derived from the URL like the pages' export handlers
│   │   ├── useListboxPanel.ts       # Shared Select/MultiSelect/PeriodPicker panel state + keyboard nav, plus the opt-in floating mode (body-portaled fixed-position panel for triggers inside clipping scroll containers)
│   │   ├── useWorkspaceSwitch.tsx   # Shared workspace-switch handler (workspace selector dropdown, account menu sheet, phone header's WorkspaceSwitcherSheet); a successful switch lands the app somewhere that exists (utils/workspaceLanding) and raises a "Now in ..." notice with a Switch back action, and clears the old workspace's /new draft (a failed switch leaves it in place)
│   │   ├── useMediaQuery.ts         # Responsive breakpoint detection
│   │   ├── useBreakpoint.ts         # Device-tier truth (isMobile/isTablet/isDesktop/isWide, Tailwind-snapped; isWide overlaps isDesktop from 1280px - responsive.md's tier table predates it, the hook's comment is the interim contract) + useIsTouch (pointer: coarse)
│   │   ├── useKeyboardInset.ts      # On-screen keyboard overlap via visualViewport (iOS never resizes the layout viewport) - lifts BottomSheet and FormPage's sticky footer
│   │   ├── useDebouncedField.ts     # Draft state for inputs whose committed value lives in URL params (search, amount filters)
│   │   ├── useMainScrollRestoration.ts # `<main>` scrollTop save/restore keyed by pathname for the 640-1023 band (a route swap clamps that scroll container); module-level Map survives page remounts
│   │   ├── useRouteFocus.ts         # Route-change focus (mounted in MainLayout): a route swap remounts the page tree and drops focus to `<body>`, so every pathname change focuses the page's h1 (the PageHeader/FormPage headings, `tabIndex={-1}`) - or `<main>` when the page renders none - so assistive tech announces the arrival; search-only changes (filters, tabs, panel opens) never fire it, and it skips the first load, desktop panel routes at 1024+ (the remounting list restores the selected row's focus) and pages that place focus themselves while mounting; `preventScroll` keeps POP scroll restoration intact
│   │   ├── useDragToDismiss.ts      # Vertical drag-to-dismiss gesture for BottomSheet: pointer events with axis lock, arms only at panel scroll top, releases past 25% of panel height or on a downward flick (80ms dismiss / 120ms settle); reduced motion swaps the handle band for a close button
│   │   ├── useHorizontalStepDrag.ts # Horizontal step-drag: exactly one `onStep(dir)` per gesture past a 48px threshold, axis-locked (vertical scroll always wins), trailing click suppressed; MonthStepper's month label, the budget page's phone content block and the calendar's grids attach it
│   │   ├── useDeferredDelete.tsx    # 5-second client-side Undo window for transaction/transfer/receipt deletes: a module-level pending store per entity family (survives the record page's navigate-back and the panel's route swap), pagehide/visibilitychange keepalive flush, reactive `pendingId` the lists filter rows by; `useTransactionDeferredDelete` / `useTransferDeferredDelete` / `useReceiptDeferredDelete` are the host-facing wrappers
│   │   ├── useButtonBlurGuard.ts    # True when a blur was caused by a button: a press started on one (a document-capture pointerdown flag) or focus moved onto one (the blur's relatedTarget). Blur-validating forms consult it before latching an error - an error row that shifts layout between a press and its release eats the click (the first Add showed one of two errors and moved no focus; Cancel left a pristine form with an error row)
│   │   └── useOverlay.ts            # Blocking-overlay behavior for Modal/BottomSheet: stack-aware Escape, refcounted scroll lock, focus restore
│   ├── i18n/
│   │   ├── index.ts             # Synchronous i18next bootstrap (all catalogs inlined at build time; detection: localStorage then navigator)
│   │   ├── LanguageContext.tsx  # LanguageProvider + useLanguage() - active language/number format, switching, server-preference sync
│   │   ├── dateLocales.ts       # date-fns locale per registry language
│   │   ├── i18n.d.ts            # Key types derived from the en catalogs
│   │   └── locales/<lang>/      # One JSON file per domain namespace (15), per language
│   ├── pages/                # Route page components
│   ├── types/index.ts        # TypeScript interfaces
│   └── utils/                # format, errors (string + 422 detail-array extraction), pageSize, params (list filters), dates (local-date period math for the from/to list-filter params: whole-month, whole-week, and whole-year ranges, calendar-month detection, adjacent-month shift; `todayIsoDate` - the local calendar today for form defaults and period lookups), calendarGrid (the calendar page's date math: week-day lists, month grid and week/range ranges over the user's `calendar_start_day`, focused-date shift per view, and the multi-entry days' lane layout), accountBalance (`balanceSecondary`: an account's balance as a picker option's secondary value), categorySelect (`NO_CATEGORY` / `resolveCategoryId`: the "Uncategorized" sentinel, mirroring accountSelect), budgetPace (budget-period pace math: `elapsedShare` - the period's elapsed share 0-1, null when the period does not contain today - and `isAheadOfPace`, spent more than five percentage points past that share, compared in exact BigInt cents via `exceedsShare` in format), recurrenceSummary (the plain-language sentence restating a rule's schedule - six catalog keys over interval kind/count, start/end dates and plan-ahead; feeds the rule form's live summary), listFilters (the Activity lists' filter registry - one ordered def list per page over the unchanged URL param names; drives badge counts, Clear, chips, the sheet hub and the Filters menu; Transactions and Planned carry a `search` def so the remembered term shows as a removable chip and counts toward the badge - its editor is the page's always-visible search input, so the sheet hub and the Filters menu skip it; the calendar page builds its own def list over the same shapes - account/category/currency, no search), pageDefaults (resolve the member-settings blob into fresh-visit URL params and capture the current URL back into the blob; also the calendar's saved-view normalizer, default layers and `show=` param parsing), transactionItems, attachments (view/download helpers + `RECEIPT_FILE_ACCEPT`, the server's attachment allowlist), notifications (`notificationText` - a reminder's relative sentence counted from today; `notificationPath` - the page holding its subject: `/planned/:id`, `/budgets/:id` or `/accounts/:id`), receiptMapping (a parser result plus the workspace's suggestions turned into seeded form values with a source per field, warning codes into sentences, items into form rows, and the items reconciliation in exact decimals), imageResize (JPEG, PNG and WebP above 2400 px on the long edge are redrawn at 2400 px with EXIF orientation honored and sent as JPEG; every other file, a smaller image and any failure go as they are), bookmarks (bookmark target path, active-state matching, exact-match finding, the router-state link carry + opened-from read, filter-params capture), bookmarkSummary (the plain-language view summary and suggested name built over the shared filter registry - a saved range preset reads as "this month", not resolved dates), currencies (budget-view active-code derivation), currencyNames (`currencyName`: a currency's name in the UI language over the shared per-language `Intl.DisplayNames` cache in utils/currencies, the English catalog name as the fallback; also `matchesCurrency` and `SUGGESTED_BY_LANGUAGE`, the picker's search-and-suggestion rows), regionCurrency (the main-currency suggestions for the register/creation/reset forms: `REGION_CURRENCY` - the region-to-currency lead map - `regionFromLocale` over `navigator.languages`, `suggestedCurrencies` (the region's currency first, then the language defaults, deduplicated, capped) and `likeliestCurrency`, the first suggestion a caller's list actually holds; the map only tunes lead order - search still reaches every code), amountInput (normalizeAmountInput/parseAmountNumber - accepts both decimal separators, disambiguated by the active number style, normalized at submit), transferKind (`transferKind`: a transfer's where-the-money-goes kind - own / sent / received / workspace - read off `is_cross_workspace` first, then which account side is null; the form's kind radio rows and the record's rows read it; `canRepeatTransfer` gates every Repeat affordance - a workspace row repeats only from its own-account side with write access to both workspaces), tappable (button semantics for plain-div rows that open an ActionSheet on touch), zoomLock (the account menu sheet's device-local "disable zoom" preference), formDraft (/new draft persistence: `owlgarth_formdraft_<user>_<workspace>` localStorage keys, 24h expiry, debounced writes flushed on unmount, a generation counter that aborts writes racing a logout/workspace-switch clear), workspaceLanding (`landingPathAfterSwitch`: the address to land on when the current workspace changes - a record page maps to its list, a list page drops the record-naming filters (`budget`, `account`, `category`, `period`), everything else stays put; pure - callers navigate themselves)
├── scripts/                 # i18n tooling: i18n-check (parity gate), lang-add/list/rm, key-find/rm, i18n-lib
├── i18next.config.ts        # i18next-cli config (i18n:extract; locales list)
├── package.json
├── vite.config.ts
└── tsconfig.json
```

## Pages and Routes

Five primary destinations in the sidebar, four in the bottom bar (Home, Activity,
Calendar, Accounts, Budgets - the bottom bar's five slots hold the four plus the [+] FAB;
Activity covers `/transactions`, `/planned` and `/transfers` through one tab and
one tab row and lights on `/receipts` as well, while the calendar owns its own
`/calendar` row; the sidebar adds Workspace and Settings
footer rows), a Transfers page reached
through the Activity tab (and the Accounts "View all transfers" link and the command
palette), a full-page create flow at `/new` (transaction and transfer creation in one
form - the FAB and the transactions and transfers lists' below-1024px create buttons land
there; editing a transaction or
transfer happens on its record through one-field saves, not `/new`; planned items and
recurring rules have their own create and rule pages under `/planned`),
a Bookmarks manage page (reached from
the Manage row of the sidebar's or the account menu sheet's bookmarks section), nested budget
routes, auth/legal routes and a 404 catch-all. Every page opens with the shared
`PageHeader`; the three list routes share the open tab's name as the title, a scope breadcrumb and the
`ActivityTabs` row.

| Path | Component | Description |
|------|-----------|-------------|
| `/login`, `/register` | Login, Register | Auth; registration is two steps (1: email, password, legal consent - a taken-email rejection bounces back here with the server's message and sign-in/reset links; 2: main currency via `MainCurrencyField` over the public catalog + workspace name + optional sample data); landing on Home is the success confirmation; a `/login` visit bounced from a protected route carries the destination in router state (validated to an in-app path, never a URL param) and returns the user there after sign-in - direct visits land on the stored start page (the guard waits for the preferences query first; `/` unless the preference names Activity or Budgets), and signing out drops the return target so signing back in lands there too |
| `/forgot-password` | ForgotPasswordPage | Public; requests a password-reset email and shows the same confirmation for every address (anti-enumeration), with distinct copy only for the 429 |
| `/reset-password` | ResetPasswordPage | Public; sets a new password from the reset email's `?uid=` + `?token=` link; a bad or expired link shows the page's own copy, and success navigates to `/login` with a "Password changed" notice (`replace` - the token is single-use) |
| `/verify-email` | VerifyEmailPage | Public; consumes the email-verification `?token=` link (verifying/success/error states, plus a resend form); refreshes the logged-in user only when a session already exists |
| `/invite` | AcceptInvitationPage | Public; consumes an emailed workspace invitation's `?token=` link: an anonymous invitee creates their account (the invitation's address preset, their own password, optional name, plus required Terms/Privacy consent - the versions load from the legal API and the submit button stays disabled until they arrive and the checkbox is ticked), a signed-in invitee whose address matches joins with one tap, and a signed-in mismatch or a registered-but-signed-out address gets the server's recovery message (sign in and reopen the link - the auth pages carry the invitation continuation in router state and land back here); dead links (unknown, expired, revoked, already accepted) all render the same generic state (anti-enumeration) |
| `/confirm-email-change` | ConfirmEmailChangePage | Consumes the email-change `?token=` link; requires auth - the token is validated against the logged-in user's ID, so a fresh session lands on login and must re-click the link |
| `/reconsent` | ReConsentPage | Requires auth; consent gate shown when terms/privacy were updated - states which document is outdated and requires accepting both before proceeding |
| `/privacy` | PrivacyPolicyPage | Public; Privacy Policy rendered through the shared `LegalDocPage` shell (`legalApi.getPrivacy`) |
| `/terms` | TermsPage | Public; Terms of Service through the same `LegalDocPage` shell (`legalApi.getTerms`) |
| `/` | Dashboard (via StartPageRoute) | Where the app opens follows the start-page preference on the session's initial entry only (`location.key === 'default'`): an 'activity' or 'budget' user is redirected (`replace`) to `/transactions` / `/budgets`, while `/` itself renders this Dashboard for the default 'home' preference and on every later navigation (Home link, Back) - and paints nothing while the preferences query loads, so the wrong landing never flashes. A dismissible first-run **Setup checklist** card for writers (three lines - an account, a budget, a transaction - judged from the same cache entries the widgets read, so it adds no requests; hidden while any query is unsettled, once all three tick, or when dismissed, per workspace), a **Home summary** section (up to three tiles, each label carrying an info hint and each figure linking to its source: Money now - the accounts' combined balance per currency, each amount gaining the muted reserved line while future-dated records claim from it, to Accounts; Left to spend - the default budget period's free-after-scheduled money per currency, to the budget, with a budget · period note; Next bill - the nearest unpaid planned expense within 31 days, to the planned item, with a name · date note and a "Nothing to pay soon" empty line; a tile without a source stays out, the whole section is gone on an empty workspace) and an attention strip (one line of counts, each part linking to the list that fixes it: uncategorized expenses of the current month → Activity on those bounds, overdue planned items → Planned, receipts ready to check → `/receipts`, a "No entries" nudge after two weeks of silence → Activity; gone once every count is zero, never dismissible) sit above the widgets in a masonry column grid (single column on phones, two from 768px, three from 1728px; each card slots under the shortest column so no hole opens, and a stored full-width card spans every column): Accounts (balance rows link to the account page, each gaining a muted reserved line beneath when future-dated records claim money, per-currency exact totals below - one line per currency present, codes as row labels, the same line under a total that has reserved money), Budget (default budget's current period, spent-of-planned per currency, a pace chart of cumulative spending against an even-pace line - optionally the previous period's same day, per its settings menu (compare + currency) with chart/table toggle - up to three attention rows - over or >=75% of planned, each linking to Activity filtered to that category and the period - plus a "Budget history" link to the periods page), Upcoming (pending planned items due within 14 days, overdue included; each row links to `/planned` with a window that always contains its own date, and a footer link opens the calendar on the month holding those plans), Recent activity (last six transactions, description over a date · category line, rows linking to the record page), Cash flow (paired income/spending columns per month with a dashed net line; range + currency settings), and three catalog widgets that ship off: Balance trend (month-end balances per account as lines), Spending by category (period bars with metric/sort/top-N/currency settings, a tap opening the category's drill-down in the card), Pinned categories (up to four followed categories, one meter row each with pace and days left); widgets with lists carry a View all link; a header sliders action opens `CustomizeHomeSheet` - one row per section with up/down reorder, a visibility switch and, from md up, a half/full width choice, plus "Restore default Home" behind a confirm, saved immediately as the member's home layout (the built-in order is the fallback for a member with nothing saved; hidden sections drop out of the page) |
| `/accounts` | AccountsPage | Account cards (stored glyph or kind icon, name with a kind-and-currency line under it, computed balance with a muted reserved line beneath when future-dated records claim money, the currency code as the suffix in multi-currency workspaces, a Default chip on the currency's default account, a left-out-of-totals mark, Archived badge) that link to the account page - active cards carry a more-actions button (admin+) opening the remove sheet; Reorder mode (admin+, more than one active account) swaps the grid for chevron up/down rows and Done rewrites the active accounts' order; per-currency totals above the grid (one line per enabled currency in creation order, each gaining the same reserved line while its currency has reserved money); header Transfer button to `/new?type=transfer` (writers, hidden on phones, where the FAB owns creation), New account (admin+), Reorder, Show-archived toggle, and - when transfers exist - one chevron "View all transfers" link row to `/transfers` |
| `/accounts/:id` | AccountPage | One account's page, a full page at every width: summary card (kind icon, name, balance from the shared `['current-balances']` entry with its muted reserved line beneath - what future-dated records claim, what is left and what they bring - In/Out this month), Add (`/new?account=`) and Transfer (`/new?type=transfer&account=`) actions for writers and Set balance (admin+) on active accounts, and an overflow menu (admin+; ActionSheet on touch, anchored popover on fine pointers) with Edit + Remove on active accounts and Unarchive + Remove on archived ones; Remove opens AccountRemoveSheet, which shows the usage census before offering anything - a record-free account takes Delete behind a short confirm, one with records lists the per-type counts and offers Archive (a 5-second Undo toast follows, and when the account held the currency's default flag it names the account the flag moved to); Upcoming planned, Recent transactions (rows link to `/transactions/:id`) and Recent transfers sections whose header chevrons link to the filtered Activity tab (empty sections hide; transactions keeps an empty state); archived accounts render read-only with the badge (balance and sections still show); foreign/deleted/garbage ids render a not-found state |
| `/accounts/new`, `/accounts/:id/edit` | AccountFormRoute | The account form's routed surfaces - the host follows the tier: at 1024px+ both routes render the accounts list itself, which hosts the form in its in-flow side panel (`AccountFormPanel` over the shared `useAccountForm` hook and `AccountFormFields`; the list reads the form routes itself), below 1024 they are a full page (`AccountFormPage`: title by mode, sticky footer, unsaved-changes confirm on close); admin+ (non-managers get the plain list, and the page redirects to `/accounts`); edit seeds the account's own fields and locks currency and kind in edit; a bad or foreign id renders not-found (page) or bounces to the list (panel) |
| `/budgets` | BudgetsPage | Budget list: a one-line budget definition under the header; cards (Link body, main-budget chip, Archived badge) list their cadence, currency codes, category count and per-currency spent-of-planned figures with meters; per-card icons open a budget's periods, add a custom period (custom cadence), open the settings page, make main, archive/unarchive (admin+); "New budget" header button (admin+) navigates to `/budgets/new`; "Show archived budgets" toggle (shown while the archive holds at least one budget; archived cards stay navigable) |
| `/budgets/:id` | BudgetDetailPage | Category plan-vs-actual with period switcher (`?period=` param deep-links a period; capped 7-row window + "View all periods" row; opens on the current period, nearest-today fallback); multi-currency budgets select the viewed currency through a per-currency totals strip (keyboard-cyclable tablist; last view remembered per budget in localStorage); custom-cadence period management; categories are managed in place (write roles) - each row's overflow menu (ActionSheet on touch) offers rename, move up/down (active rows only, disabled at the boundaries), merge into (a sheet that picks the target keeping the history among the budget's active categories, previews the counts and per-period plan lines the merge would change, and confirms; undo-merge entries for recent merges into this category ride the same menu), archive with undo, and delete (every row, last): the delete sheet shows what the delete uncategorizes (counts plus the planned amounts it drops) before the destructive button enables, with a "Move them to..." hand-off into the merge sheet; a completed merge shows a 10-second Undo notice and the kept category carries the same undo entries until the merge's 24-hour window closes; an archived-categories disclosure lists archived rows with Restore; exact planned/actual/remaining column totals (footer row on desktop, `BudgetSummaryCard` on mobile - ledger-color swatches beside each label) sum the rows the table renders client-side - every active category plus any archived one still holding money in the viewed period - so they equal the API's summary totals for the viewed currency by construction. Desktop renders the ledger table with a row-order control ("Needs attention first" - over rows, then near-limit, percent descending - or natural category order, remembered per budget in localStorage), status chips beside category names (Over / Near limit) and the category name as a link into Activity filtered to that category and the viewed period (trailing chevron). Archived categories still holding money in the viewed period (plan, spending or scheduled) join the ledger rows: muted text with the Archived badge instead of attention chips, no over-by warning, trailing both orders, figures read-only in Edit plan. Phones render the grouped card list (`BudgetCategoryList`): "Needs attention" first, then "On track" - each card carrying a spend bar, status word, amount-left line and a chevron Activity link - then a trailing muted group of the archived-with-money cards (badge and figures with the same Activity chevron; the remaining line stands in for the bar and status word); card/row tap still toggles a visual highlight; on coarse pointers a horizontal swipe on that phone card block steps one period (through the same `goToPeriod` the header chevrons call, so the `?period=` URL contract is untouched - the currency chip strip and any horizontally scrollable region never trigger it, and a step is busy-guarded while the next period is materializing). Planned amounts are edited through the page-wide **Edit plan** mode (member+, past periods read-only): every planned figure of the viewed currency becomes a draft input, a sticky footer offers Save plan / Cancel with a changed-row count, Save sequentially PUTs only changed rows (failed rows keep their drafts with inline server errors), a dirty Cancel, Escape in a dirty draft or a period/currency switch asks to confirm the discard. A period whose plan is a pristine copy of its predecessor (copied forward and not yet edited - an explicit copy-from-another-period stamps it edited at once) carries a provenance line with one admin action (clear the plan) that disappears once the plan is edited or re-copied, while "Copy from another period" lives in the header's period tool row on every cadence (admin+, hidden while plan edits are open, on past periods and while the next-period preview is open), and a successful Save plan asks (admin) whether to apply the saved amounts to the following periods; a foreign, deleted or garbage budget id renders a not-found state (the shared `NotFoundState`) instead of an empty, fully editable page |
| `/budgets/:id/periods` | BudgetPeriodsPage | All periods of a budget as year-sectioned cards (newest first); cards deep-link to the detail page via `?period=`; add/edit/delete for custom periods (admin); below the grid, `BudgetInsights` renders the budget's planned-versus-spent history (charts scoped to this budget's fixed `budgetId` prop - no budget picker); a foreign, deleted or garbage budget id renders a not-found state instead of an empty periods grid |
| `/budgets/new` | NewBudgetPage | Budget create form (admin+): name, cadence choice (monthly with a month start day 1-28, every-N-weeks with an anchor date, custom), ordered currency checklist (checked rows lead in stored order, "Make first" moves a row to the front, unchecking the last is refused; an untouched empty selection submits the workspace's main currency; an add affordance opens the add-currencies sheet in place for admins), icon and color, and a starting point - empty, or copying an active source budget's planned amounts onto the first period; a custom cadence adds the first period's dates (defaulting to today through today + 29 days, name derived from the range until edited) and saving chains the budget create with the first period create |
| `/budgets/:id/settings` | BudgetSettingsPage | Budget settings (admin+), per-section saves against a PATCH-shaped update: General (name, description, icon/color, the same ordered currency checklist), Periods (cadence switch with its per-type fields - month start day for monthly, weeks count + anchor for every-N-weeks), Main budget (whether this budget is the transaction form's default, with a make-main control), and Delete - a confirm listing what this delete removes (non-zero counts: categories and periods deleted, transactions and line items losing their category) that, when transactions or items would lose their categories, requires typing the budget's name |
| `/transactions` | Transactions | Transaction list, filters, create (below 1024px the button navigates to `/new`, carrying the account filter when exactly one is set; 1024px+ sets the `?new=transaction` param, opening the in-flow create panel in SplitView's panel slot - writers only, a viewer's `?new=` is inert and the first row open strips it (copy mode rides `?copy=`); rows open the record (below 1024px the full page, 1024px+ the side panel; the ledger table with container-query column sets - each row's meta line carrying its tags, a row dated after today carrying the Reserved or Expected badge beside its description - and the keyboard-first inline add row renders at 640px+, phones keep the two-line div rows, each swiped left to reveal Duplicate + Delete for writers (auto-managed adjustment rows excluded); totals strip, remembered search (an active term shows as a removable Search chip - its body click focuses the search input - and counts toward the Filters badge; the chip's X and Clear all drop the URL param, the stored value and the restored hint together), "Export view" JSON download; below 640px a saved-view chip row under the Activity tabs (one chip per pinned bookmark of the page in manage-page order, lit while its saved view matches the URL); the filter surface is a two-level phone sheet (Filters trigger with an active-count badge; date presets live in its date editor, sort and the Save view rows in the sheet - Save-as-default plus the bookmark actions: save new, edit the exact-match, update the opened-from) below 640px, and a 640+ toolbar above it (month stepper whose label opens the date editor and drags sideways to step one month, applied chips, one Filters button whose menu holds the not-yet-applied filters, the sort options and the Save view rows - Save-as-default plus the bookmark actions: save new, edit the exact-match, update the opened-from in place, all through the bookmark modal - and search); opens on the user's saved view defaults (personal, per workspace - explicit URL params win) or, with none saved, focused on the current calendar month |
| `/transactions/:id` | TransactionRecordPage / Transactions | A single transaction's record: a full page below 1024px, the side panel beside the list at 1024px+ (one route; the element branches on tier). Summary + one-field edit-in-place rows (sheet presentation on phones), belongs-to LinkedRows, Split by category and Receipts sections for writers, footer Duplicate and Delete - the delete arms the 5-second Undo window (`useDeferredDelete`, no confirm dialog) and returns to the list at once, where the row is hidden until Undo or the window's expiry decides; foreign/deleted/garbage ids render a not-found state, and rows stay disabled for viewers and auto-managed adjustments |
| `/planned` | Planned | Planned transactions whose page header holds a Recurring button toggling the view (`?view=` URL param, default planned) at every size - lit (`aria-pressed`) while the recurring view is open, the label hidden on phones (icon alone), the active-rule count in its accessible name; the recurring view lists active and paused rules (schedule + next-occurrence meta line) whose rows open the rule form (`/planned/rules/:id`, a full page below 1024px, the list's side panel at 1024px+) where the fields, the active toggle and delete live - the delete dialog offers "Also delete its N pending planned transactions"; planned rows (status chip reading Upcoming / Overdue / Paid / Skipped - an income item's paid chip reads Received; overdue is derived, a pending item dated before today, and an overdue row colors its date with the warning token - plus a Recurring badge on rows a rule materialized; a paid row shows what its transaction booked - amount, date, account, category - with the planned amount as a muted note when it differed) open the item's record (`/planned/:id`, the same tier split); fine-pointer rows give writers an always-visible Mark as paid button (Mark as received on income) plus a More menu with the rest (Paid differently, Edit, Copy, Make recurring, Skip, Delete - per eligibility; Mark as paid stays out of the menu, it is the row's visible button), and on touch a pending row carries a check button at its start (one-tap pay), pending rows without a rule offer "Make recurring" (prefills the rule form and adopts the row as its first occurrence - no duplicate row), and on touch, pending planned rows for writers reveal a left-swipe tray with "Paid differently" and Delete - the swipe Delete keeps its confirm dialog, unlike the transactions/transfers undo flow; the planned view opens on the member's saved view defaults (personal, per workspace; explicit or deep-linked date params always win) or, with none saved, focused on the current calendar month - the default is materialized into the URL as `from`/`to` (replace, no history entry, so the focused view is shareable), partial ranges pass through, and clearing both params is an explicit All time that never re-defaults within the session (a fresh mount re-initializes); a month stepper (‹ October 2026 ›; chevrons only while the range is an exact calendar month; the label opens the phone filter sheet below 640 and the date-editor popover at 640+) always present in the planned view - above the status control on phones, leading the 640+ toolbar that also hosts the status control (All / To pay / Paid / Skipped - each status its own empty state), and an empty month with no other filters gets a month-aware empty state with a "Show all dates" action; the To-pay month view folds its paid items into one line ("{{count}} paid" + per-currency paid totals, tapping it opens the Paid tab on the same range) and groups the overdue rows its `include_overdue` pull brings in under an Overdue label at the list's top; list features mirror Transactions (the same phone filter sheet and 640+ filter toolbar, totals strip, remembered search as a removable chip, the Save view rows and "Export view" - planned view only; below 640 the sheet hosts the search row and the export row - the title-row Export button is desktop-only - and the Filters trigger rides the status tabs row's end; the phone saved-view chip row shows on both views, a recurring-tab bookmark's chip lit only while `view=recurring`; the recurring view has no filter UI) |
| `/planned/new` | NewPlannedPage / Planned | The planned-item create form (FormPage shell; a full page below 1024px, and at 1024px+ the planned list's create panel in SplitView's panel slot - the list reads the route itself so one path serves both tiers, the list's filters travel in the URL so it keeps filtering beside the panel, and a click while a panel is open is a selection change (replace)); `?copy=<id>` prefills from that row with today's date (a failed or foreign id degrades to a plain create; a copy or make-recurring seed never carries into a plain create; the form holds fields and footer until the copy seed resolves); fields: name, amount with trailing currency picker, date, optional account ("No account" sentinel last, inside the shared account-option list - own currency locks to the account's when one is set), optional category ("Uncategorized" sentinel first); sticky footer with Cancel + Add, closing with unsaved changes asks to confirm |
| `/planned/:id` | PlannedRecordPage / Planned | A single planned item's record: a full page below 1024px, the planned list's side panel at 1024px+ (one route; the element branches on tier). Status chip shared with the list row; one-field edit-in-place rows (name; amount + currency as one commit; date; account; category) saved through `usePlannedFieldSave` - a full-replace PUT of the loaded row with one field replaced, no optimistic update; a paid item keeps only its name editable (amount, currency, date, account and category are its transaction's now), shows a paid summary sentence read from the linked transaction's values plus the booked transaction as a link once the background link lands (the detail query polls for it), and offers Mark as unpaid (confirm) - unpay deletes the booked transaction and returns the item to To pay; a skipped item is read-only with a one-tap Restore. Writer actions in the body: Mark as paid (plain execute - no form; paying books in-request and pops an undoable notice - Undo unpays for real beside an Open transaction link), Paid differently (to `/planned/:id/pay`), Skip (confirm - restorable), Make recurring, Copy, Delete (confirm); "Open recurring rule" links to the rule form for rows a rule materialized; foreign/deleted/garbage ids render a not-found state |
| `/planned/:id/pay` | PayPlannedPage / Planned | "Paid differently" - the pay form for a pending item (FormPage shell; a full page below 1024px, the planned list's pay panel at 1024px+, where a viewer on the pay path sees the record instead and the URL reconciles to it): what was planned, then the date, amount, account and category the payment books instead, all prefilled from the plan ("No account" is offered only for an account-less plan - for a plan holding an account, omitting it would silently book there - and the currency button is locked to the picked account's currency, falling back to the plan's own); submitting (the Mark as paid button) runs the same execute with those overrides - the supplied amount is stored on the plan's `payment_amount` and booked instead of the planned one, the plan's own values never rewritten; sticky footer with Cancel + Mark as paid - closing asks no unsaved-changes confirm (the execute is the commit) |
| `/planned/rules/new`, `/planned/rules/:id` | RecurringRulePage / Planned | The recurring-rule form (FormPage shell; a full page below 1024px, and at 1024px+ the Planned list's rule panel in SplitView's panel slot - `new` is create, `:id` is edit, and `new?adopt=<plannedItemId>` is make-recurring: the adopted pending row becomes the rule's first occurrence instead of a duplicate row, with a switch to leave adoption off). Fields: name, amount with trailing currency picker, interval (daily / weekly / monthly) + every-N count, start date, plan-ahead count, optional end date with a create-all-until-end-date switch (the switch row renders only while an end date is set and both of the end date's clear paths reset it), active toggle, `InfoHint` hints, and a live plain-language summary sentence of the schedule (`utils/recurrenceSummary`); sticky footer with Cancel + Add (Save in edit mode), closing with unsaved changes asks to confirm; edit mode adds Delete with the "Also delete its N pending planned transactions" confirm |
| `/transfers` | TransfersPage | Transfer history with account (either side, single-select) + date filters in the URL (opens on the saved date-range default, personal per workspace, or with none saved on the current calendar month; rows dated after today carry the Reserved or Expected badge; the "Save view" menu - holding Save-as-default and the same bookmark rows as the other lists - lives in the 640+ toolbar (the page header keeps only New) and in the phone filter sheet's save section, whose hub offers date + account rows only; below 640px a saved-view chip row under the Activity tabs (as Transactions)); rows open the transfer record (full page below 1024px, the list's side panel at 1024px+ - the selected row carries the reserved-border highlight and `aria-current`; touch rows reveal a left-swipe tray with Repeat + Delete for writers via the 5-second undo flow (a between-workspaces row leaves the swipe out - its delete reaches the other workspace too, so it happens on the record, which says what it reaches), and fine-pointer rows keep the same actions in an always-visible OverflowMenu with Repeat offered only when the row can repeat (`canRepeatTransfer`) and the delete item reading "Delete in both workspaces" on a linked half the user may change); creation below 1024px navigates to `/new?type=transfer` (carrying a single account filter), 1024px+ sets `?new=transfer`, opening the in-flow create panel in SplitView's panel slot (writers only, a viewer's `?new=` is inert and the first row open strips it; create wins the panel slot over a selected record); part of the Activity scope - the Activity tab and tab row light on it, and it is also reached via the Accounts "View all transfers" link or the command palette |
| `/transfers/:id` | TransferRecordPage / TransfersPage | A single transfer's record: a full page below 1024px, the side panel beside the list at 1024px+ (one route; the element branches on tier). Summary (description, From → To, amounts - a second line when cross-currency) + a one-line note (the kind note; on a between-workspaces half it says instead what a change reaches: both workspaces, this one only when the user cannot write in the other, or that the other side is gone) + one-field edit-in-place rows (date, description, sent amount, received amount when cross-currency, From/To - an account row (also a LinkedRow to the account page), the person's name editable in place, or on a between-workspaces half the other side's "Workspace: Account" name as a read-only field ("Another workspace" without access there)), footer Repeat (to `/new?type=transfer&copy_transfer=<id>`, offered only when the row can seed the create form: a between-workspaces half needs its own From account and write access to both workspaces) and Delete (on a locked half it removes this side only) - the delete arms the 5-second Undo window (no confirm) and the full-page host returns to the list with replace, the row hidden there until Undo or expiry decides; foreign/deleted/garbage ids render a not-found state, and rows stay disabled for viewers, while a save is in flight, and on a locked between-workspaces half (no write access in the other workspace - everything but Delete reads only) |
| `/calendar` | CalendarPage | The calendar over the workspace's money: month, week and day views live in the URL (`?view=`, the focused `?date=`, visible layers `?show=`) - an explicit param wins, else the saved calendar view from member settings (personal, per workspace; the Save view rows persist view + layers as one full facet replace), else the built-ins (Month, all layers but transfers, today); Month renders the whole-month grid from 640px (a compact grid below that) with the focused day's entries beside it in a side panel at 1024px+ and under the grid on a phone, Week renders seven day columns from 640px and a day strip above the week's agenda below that, and Day is the focused day's list; the entry layers toggle in the header's Show menu (transactions, transfers, planned, forecast - forecast being the active recurring rules' projected occurrences, each chip linking to its rule) and, on phones, lead the filter sheet; a per-currency summary for the whole range sits under the header and every day cell carries its own per-currency totals; chips open the record (a planned chip its item, a booked transaction the transaction), pending planned chips offer pay (undoable notice) and move-to-another-date (Undo puts it back), a fine-pointer mouse drag moves a pending planned chip between day cells, and each day's "+" menu adds a transaction or planned item prefilled with that date (writers; the whole add affordance hides for viewers); list filters mirror the Activity lists - account/category/currency, same URL params, same wire figures (chips + the one Filters button from 640px, the Filters sheet on a phone) - and are never part of the saved view; the month grid is keyboard-navigable (arrows move the roving focus, Enter opens the focused day, PageUp/PageDown change the month); reached from the sidebar's Calendar row, the Activity tab row's calendar button and the Upcoming widget's footer link |
| `/receipts` | ReceiptsPage | Writers only; a viewer is redirected to `/`. The workspace's stored receipts in three groups, Ready to check, In progress and Needs your help, with empty groups left out; a scanner-state chip; the line that receipts stay until they are saved or deleted; "Scan receipt" in the header. Rows open a receipt at `/receipts/:id`. Below 1024px a single list; at 1024px and up, the three-pane host of `/receipts/:id`. The whole page accepts images and PDFs dropped onto it, with per-file progress. Reached from the Receipts button on the Activity tab row, the dot on the add button and the row on Home, which hide when extraction is not configured unless receipts are already stored |
| `/receipts/:id` | ReceiptPage / ReceiptsPage | One receipt by its state: a full page below 1024px and three panes at 1024px and up (queue, photo, form; one route, the element branches on tier, as the transaction record does). `queued` and `reading` show the reading view, `ready` the check screen, `waiting` and `failed` hand entry. An unknown id shows a not-found state; a `saved` receipt redirects to its transaction; a viewer is redirected to `/` |
| `/new` | NewTransactionPage | Full-page create flow for transactions and transfers (FormPage shell; the URL seeds `?type=`, `?account=`, `?copy=` (transaction copy), `?copy_transfer=` (transfer repeat - pair + description prefilled, amounts and date cleared) and `?favorite=` (a favorite id - a BottomNav hold pick - whose values fill the form; dormant under copy/transfer seeds like the draft restore), read once at mount): a favorites chips row above the type control (transaction mode only; a tap applies the favorite - the amount only when the favorite carries one; renders nothing while the list is empty), a three-segment type control (Expense / Income / Transfer) with the amount and date rows shared across types (a future date shows the hint that the balance changes on that day) - switching type keeps both - then description combobox (a suggestion pick prefills the untouched category/budget/account fields from its last-used values and offers the last amount as a tap-to-fill "Last: X" hint), account + category, Budget row (multi-budget workspaces) and one "More details" disclosure (note, tags, a "Save as favorite" action opening the favorite prompt, items, other-currency, balance-adjustment switch) in the G5.1 field order; scan-receipt header action (the shared `ScanReceiptButton`, shown while extraction is configured and never in transfer mode: the photo is stored first and read in the background, and the page moves to the receipt at `/receipts/:id`, or to `/receipts` when several files were picked; the `?scan=1` app-shortcut deep link focuses it once usable, silently degrading when it never becomes usable); unsaved scalar values draft to localStorage per user + workspace (24-hour expiry; the key waits for the workspace so the first seeding pass consumes the restore) and reappear with a notice + Discard - dormant under `?copy=`/`?copy_transfer=`/`?favorite=`, line items never drafted, and logout or a workspace switch clears them; sticky footer with "Save and add another" + "Save transaction" ("Save transfer" in transfer mode); closing with unsaved changes asks to confirm; viewers are redirected to `/` |
| `/workspace` | WorkspacePage | One home for everything shared in a workspace: overview (`WorkspaceOverview` - role/member/account/budget link rows) when no section is selected, then the URL sections General (name, icon/color), Currencies (admin+), Tags (the workspace's tag list - each name links into the transactions carrying it, with inline rename and a confirmed delete behind write roles; new tags are made in a transaction's tag field), Members, Invitations (admin+: `InviteForm` plus `PendingInvitations` with resend - which rotates the link and restarts the 7-day expiry - and revoke) and Danger (delete); `?section=` is read-only (written only by the section links; an unknown or unpermitted key resolves per tier - the section list on phones, the overview on wide screens); the phones' section list mirrors the settings page's shape; the "For everyone in {name}" subtitle says whose settings these are - personal settings stay in Settings; `/members` redirects here with `?section=members` (`replace`, so the old address never survives in history); reached from the sidebar footer's Workspace row, the workspace selector's settings row, the account menu sheet's workspace row and the command palette's Members entry |
| `/bookmarks` | BookmarksPage | Manage personal bookmarks: up/down chevron reorder (the order the sidebar, account menu sheet and phone chips follow), a Pinned marker chip with a Pin/Unpin row-menu action (pinned is the one visibility setting - pinned rows render in the sidebar/account menu sheet and the phone chips, unpinned stay here), Edit (opens the modal; the editable facets - name, icon/color, and within-kind currency/params - edit in place, kind and target entity stay fixed) and Delete (immediate, arming a 5-second Undo toast that recreates the row at its captured position); every row is a link to its saved view showing glyph, name and a plain-language summary of what the view holds; no sidebar slot - entry via the Manage row of the sidebar bookmarks section or the account menu sheet's; creation happens on the source pages (budget detail header, account page Save view menu, Transactions/Planned/Transfers Save view menu - the 640+ toolbar popover or the phone sheet's save section); the budget detail header's button edits the matching bookmark (viewed budget+currency) when one exists, offering create otherwise |
| `/notifications` | NotificationsPage | The user's reminders from every workspace they belong to: rows (kind icon, subject name - unread rows semibold with an sr-only "unread" suffix - a relative sentence ("Due tomorrow", "Overdue 3 days"), overdue and low-balance sentences in the negative color, the planned amount on payment rows, the workspace name from two workspaces up); a row tap marks it read and opens the page holding the subject (`/planned/:id`, `/budgets/:id` or `/accounts/:id`, via utils/notifications `notificationPath`), switching workspaces first through the shared switch handler when the subject lives in another one; the header holds Mark all read while unread exist and a Settings link to `/settings?section=notifications`; skeleton rows, error line and a bell empty state; reminders about a paid, skipped or rescheduled planned payment drop out of the list on their own; reached from the sidebar's Notifications row and the phone header's bell (both carry the unread badge) |
| `/settings` | ProfilePage | The settings hub as eight URL sections (`?section=profile\|security\|preferences\|notifications\|lists\|favorites\|data\|danger`; no param shows Profile on the 640px+ side list and the phone's section list; an unknown key falls back the same way): Profile (name, email), Security (password + 2FA), Preferences (language, theme, number format, first day of week, font, density, start page, plus the browser-local "This device" rows), Notifications (reminders - in-app and email switches per kind, the moments each kind fires at, the remind-at time and timezone, muted workspaces; email needs a verified address), Lists (the per-workspace view defaults), Favorites (the personal quick fills - reorder, edit, delete; created on `/new`), Data (export, import) and Danger zone (reset, delete). Every preference is an autosaving `EditableField` row - no Save button; a choice saves on pick, a "Saved" line confirms under the row once the cache serves the new value. Phones open one section at a time under a back arrow (each list row carries a one-line summary); the muted app-version line sits below the content and is hidden while a phone shows a single section (from `VITE_APP_VERSION`) |
| `*` | NotFoundPage | 404 catch-all for unknown paths |

## Components

**Layout** (`components/layout/`): `MainLayout` (responsive wrapper - renders the
desktop `Sidebar` and the mobile `BottomNav`; both branches sit inside
`AccountMenuProvider`, and the phone branch also mounts `AccountMenuSheet`, so every
page header can open the account menu and the context survives a 640px
viewport crossing; the phone branch also owns POP-only scroll restoration
(Back/Forward return a view to its saved offset once the document is tall
enough to hold it - new navigations start at the top); with no stored sidebar
preference, desktop viewports below the 1280px `isWide` boundary mount the
collapsed icon rail - 1280px+ keeps the expanded default - and while no
preference is stored, crossing that boundary re-applies the tier default; the
first manual toggle writes the preference and permanently disarms the
adjust), `Sidebar` (a Ctrl K / ⌘K search row, then four nav destinations - Home,
Activity (lit on `/transactions`, `/planned`, `/transfers` and `/receipts` by pathname
prefix), Accounts and Budgets, each followed by up to six sub-rows plus a
View-all link (account rows are per-account NavLinks to `/accounts/:id`
showing name + balance, the currency code only in multi-currency workspaces;
balances reuse the `['current-balances']` cache
entry), each group's row carrying a fold button (aria-expanded) that folds
the sub-rows away, the choice remembered per browser, a personal bookmarks
section (the user's pinned
bookmarks, with a Manage link to `/bookmarks`),
and a footer with a Workspace row (the workspace's `WorkspaceMark`; links to
`/workspace`) and the Settings row above the user menu; the workspace
selector's settings row navigates to `/workspace`; in the collapsed rail the
labels and sub-rows hide and the icons carry title tooltips),
`BottomNav` (mobile shell: bottom bar with Home/Activity/Accounts/Budgets tabs
around a
center create FAB - the FAB navigates to `/new` as a plain push (Back returns
to the list); from `/transfers` it carries `type=transfer`, and the account
filter travels as `account` when it holds exactly one id. The FAB hides for
viewers/workspace-less users and on `/new` itself, but the slot stays so tabs
don't shift; the Activity tab lights on `/receipts` too, and while receipts are
ready to check the FAB carries a decorative dot with the same count as the
Receipts button),
`AccountMenuSheet` (the mobile account menu, opened from the page-header
profile button through `AccountMenuContext`'s monotonic open-tick: search
at the top, then the workspace group - the workspace's own row (its
`WorkspaceMark` and name; navigates to `/workspace` - members are a
section of that page, so no separate members row follows), a
collapsed Switch-workspace disclosure (one marked row + `RoleBadge` per
workspace, shown from two workspaces up) and a create-workspace row -, a
bookmarks section (the same pinned entries + Manage link as the
sidebar's, shown only when they have any), then the user group (Settings,
the theme row, language, the zoom toggle, Reload only in the installed
app) with Log out last under its own divider),
`UserMenu`, `WorkspaceSelector`, `ThemeToggleRow` (dark-mode toggle row shared by
the desktop UserMenu dropdown and the mobile account menu sheet), `LanguageModal`
(mount-per-use language picker - one card per registry language with the active
one checked; opened by the "Language" row in the desktop UserMenu dropdown and
the mobile account menu sheet, each closing itself first so the modal is the only
overlay; a tap applies the switch immediately, then a fire-and-forget
preferences PATCH persists it when authenticated), `WorkspaceSwitcherSheet`
(the phone header's switcher sheet, opened from the workspace strip in
`PageHeader`: one row per workspace with its `WorkspaceMark`, name, role and
member count, the current one checked, then rows for the workspace's
`/workspace` page and the create flow; stays mounted so the slide-down exit
animation can play),
and `CreateWorkspaceForm` (mount-per-use create-workspace
modal - name + main-currency choice via `MainCurrencyField` (the shared
field over the global catalog; custom rows ride in unpickable) + the
`IconColorPicker` appearance pair, opening with two explanation
sentences (what a workspace is; when a budget is the right answer instead);
a user who already has a workspace first picks a starting point - empty
books, or a copy of the current one (its currencies, active accounts at
zero balance, budgets with categories and current-period plans; the
copied set wins over the currency picker, which steps aside while
copying), while the first workspace keeps the plain form;
creating never switches workspaces on its own - the created notice offers a
"Switch to it now" action that moves the user through the shared switch
handler -
opened as a modal from all three call sites: the no-workspace message,
the workspace selector dropdown, and the mobile account menu sheet; also exports
`CreateWorkspaceButton`).
`PageHeader` (standard page-top row, used by eighteen pages and the receipts reading view: an optional back
affordance (`backTo`
route, overridable with `onBack` - the record pages pass a `navigate(-1)` POP
when the row tap that opened them can be unwound, deep links keep the PUSH), a
context breadcrumb in the metadata register, the title, and
right-aligned `actions`; `showAccountActions` adds the phone-only search +
profile pair (`sm:hidden`) opening the command palette and the account menu
sheet; below sm the header also carries the workspace strip (the current
workspace's `WorkspaceMark` + name, rendered from two workspaces up, wrapped
under the title row), which opens `WorkspaceSwitcherSheet`; the row's min-height floors serve the 44px
coarse-pointer and 48px phone controls), `FormPage` (full-page form shell: a
title row whose back affordance calls `onClose` - the caller owns any
unsaved-changes confirmation - a scrolling body, and a sticky footer whose
bottom offset composes the phone bottom-nav clearance with the on-screen
keyboard inset via `useKeyboardInset`; an optional `headerAction` renders at the title row's right end, and `hideHeaderActionOnPhone` hides it below 640px so the title gets the whole row - the caller offers the action another way there), `SplitView` (desktop list + side-panel
split: the list wrapper is the `@container` container-query container so
column sets key on the list's own available width, the panel slot carries
the fixed 400px panel width once, and a null panel leaves the bare list
pixel-identical), and `DetailPanel` (the in-flow record panel for
`SplitView`'s slot: a card in the page flow, not an overlay - no scrim, focus
trap or scroll lock - whose Escape closes it only while no blocking overlay
is open). `ActivityTabs` (the Activity tab row on the three list routes -
NavLink segments in the SegmentedControl register carrying `from`/`to` always
and the `account` filter as a comma list between the list pages or a single
id to Transfers when exactly one account is selected, and rendering the
row's two trailing buttons itself: `ActivityReceiptsButton` - the Receipts
entry with its ready count - and `ActivityCalendarButton`, the calendar
entry, after it). FormPage's first
consumer was the `/new` create page (redesign phase 3); `ReceiptCheck` and
`ReceiptManual` each render one (the receipts form views, one shared shell
per receipt), and SplitView and DetailPanel host the record panels beside
the Transactions and Transfers lists at 1024px+ (phases 4 and 6), where the
same slot also holds each list's in-flow create panel (`?new=transaction` /
`?new=transfer`); the receipts three-pane form pane lives on `ReceiptsPage`.

**Common** (`components/common/`): `Modal`, `Select`/`MultiSelect` (custom dropdowns
sharing the `useListboxPanel` hook + `listboxParts.tsx` primitives), `ConfirmDialog`,
`Pagination`, `EmptyState`, `Switch`, `SegmentedControl`, `BottomSheet` (the
universal mobile container - slide-up panel with scrim dismiss, body scroll lock
and safe-area padding; modals, selects, action menus and pickers render inside
it on mobile; its sticky handle band doubles as a drag-to-dismiss surface
(`useDragToDismiss` - arms only while the panel is at scroll top so content
scrolling always wins, and release past 25% of the panel height or a downward
flick closes while shorter releases settle back; under reduced motion the band
renders as a labeled Close button instead)), `ActionSheet` (titled list of
touch-sized tap actions in a bottom sheet (44px rows, 52px under a coarse
pointer) -
the touch replacement for hover-revealed row actions; closes the sheet before
running the action so it can safely open a modal), `SwipeRow` (left-swipe
action reveal for coarse-pointer rows: an inert action tray behind the row
content - out of the tab order and the a11y tree until revealed - with
axis-locked gestures where vertical scroll always wins, one open row app-wide
and no auto-fire on a full swipe; hosts pass `enabled={isTouch && canWrite}`
plus per-row eligibility and the row keeps its own tappable activation;
wired into the transactions, transfers and planned lists), `CommandPalette`
(Ctrl/Cmd+K page search, summoned via the exported `openPageSearch()` from the
sidebar's search row, the page headers' phone-only search button, and the
account menu sheet: static destinations plus server-backed
Budgets/Accounts/Transactions/Planned results once the query reaches 2 chars;
desktop popover, mobile bottom sheet), `MonthStepper` (the Activity lists' month
stepper: chevrons only while the effective range is one exact calendar month -
the page gates them via `onShift` - and the label always a button, the
date-editor trigger, that coarse pointers can also drag sideways to step one
month (one step per gesture through the same `onShift`; the trailing click is
suppressed so the editor does not also open); `inline` drops the standalone
phone row's margin and width
claim for toolbar membership), `AppliedFilters` (removable applied-filter
chips, one per active registry filter except the date range, plus "Clear all";
chips carry an optional `onBodyClick` seam - the search chip routes its body
click to focusing the page's search input instead of an editor popover, with
that chip's `aria-haspopup`/`aria-expanded` suppressed; 640px+ only standalone
via a CSS gate, `inline` inside the toolbar),
`SearchInput` (search box with leading icon, debounced commit and clear
X - the remembered search on the list pages; an optional `inputRef` is what the
search chip's body click focuses), `AmountInput` (debounced numeric
input for the min/max amount filters), `IconColorPicker` (the appearance-registry
picker behind every customizable record - a 6-column icon radiogroup over
`common/appearance.json`'s 30 keys plus a palette-color swatch row, each group
leading with a None cell (the Ban glyph) that clears that half and holds the
group's tab stop whenever no registry cell matches the stored value, previewing
the record's name beside the glyph it will wear; the module also exports
`RecordGlyph`/`recordGlyph`, a record's lucide glyph in its palette color that
renders undefined for icon-less records so each surface keeps its own
fallback), `TagInput` (type-to-find tag picker over the workspace's shared
tags - a pick adds, Enter on an existing name adds it, Enter on new text
creates the tag, writer-only; selected tags render as removable chips and the
input keeps focus through its own interactions, so it is safe in both the
form and the record's blur-commit editor), `Skeleton` (wireframe loading bars -
`Skeleton` single bar + `SkeletonRows` stack), `RoleBadge` (inline workspace-role
chip next to workspace rows in the selector dropdown and the mobile account
menu sheet), `ArchivedBadge` (inline "Archived" chip beside an archived
record's name - accounts on the list cards and the account page, budgets on
the budget cards and the budget detail's category rows; the label translates
itself through the common namespace),
`ListTotalsStrip` (presentational totals
strip for the list pages - the owning page runs the query and passes the
results and a required `groupLabel(group)` resolver that names each group in
the UI language; a group label renders in the interface font, `text-text-muted`,
and only its amount (through `formatAmount`, the currency code after it) stays
`font-mono` with its tone class; a currency-grouped strip drops the label;
Transactions also drives its updating pulse while a deferred delete
is pending),
`InfoHint` (inline "?" hint icon after form labels - the bubble shows on hover on
hover-capable devices and pins on click/tap elsewhere; negative vertical margins
keep it from ever growing its label row), `DateQuickPick` (one-tap date control
composed from `SegmentedControl` + `DatePicker`: Today / Yesterday / the day
before (labeled by its weekday) / Other - "Other" opens the DatePicker and a
custom pick takes over the third slot so the choice stays visible),
`Disclosure` (controlled collapsible form section: a full-width toggle button
carrying `aria-expanded` over a sibling region wired from one `useId()`; the
region stays mounted and hides via the class, never the HTML attribute, so
prefilled content survives toggling), `EditableField` (click-to-edit row field:
the idle row renders `display`, clicking swaps in the caller-rendered editor -
`renderEditor` receives the draft, commit/cancel, and `inputProps` with
Enter=commit / Escape=cancel / blur=commit on single-line inputs; opening an
edit session focuses the editor's first text-like control - an input or
textarea, so editors whose removable controls sit before the input in DOM
order (TagInput's chips) open on the input - falling back to the first
tabbable control when there is none (text inputs get their content selected),
and closing returns focus to the display button unless the user already moved
it (a blur-commit click); `onSave` drives the saving state and a
rejection shows its message under the row - the server's detail for an API
failure, a plain thrown Error's own already-translated text for a local
validation rejection (the records' amount checks); mobile renders the editor
in a one-field `BottomSheet`, and the editing
state lives above the mobile/desktop branches so a mid-edit resize keeps the
draft), `LinkedRow` (`EditableField` plus a trailing chevron `Link` cell - a
real cell with its own 44px coarse-pointer floor, deliberately not the
expanded-hit-area utility), `NotFoundState` (the shared not-found state for a
record this workspace does not have - foreign, deleted or garbage id: a
sentence, the workspace's name from context, and one link back to the record's
list; call sites pass only `linkTo`/`linkLabel` so the wording cannot drift per
surface; used by the account/transaction/transfer/planned records and both
budget pages), and `formStyles.ts` (the input/label/button
class constants - the redesign's form primitives). `DatePicker` (react-day-picker;
an optional controlled-open `open`/`onOpenChange` pair drives the calendar in
place of internal state - `DateQuickPick` is the controlled caller - while
omitting it keeps the uncontrolled trigger behavior) and
`LegalDocPage` (shared shell for the Privacy/Terms pages) live at `components/`,
alongside `ProtectedRoute` (the auth gate: loading splash while auth resolves,
redirect to `/login` when unauthenticated - carrying the return state only when
this mount never served an authenticated render, so a sign-out redirect emits
none and the next sign-in takes the start-page landing; wraps the workspace
provider around all in-app routes, and `/reconsent` and `/confirm-email-change`
individually; `UserPreferencesProvider` sits above the route split in `App.tsx`,
beside the other account-wide providers, where the signed-out sign-in landing
reads the stored start page from it).

**Auth** (`components/auth/`): the public auth pages' shared pieces - `AuthLayout`
(the shell every signed-out auth page mounts: the product wordmark above the form,
the form as a card from 640px and frameless below it - one tree gated by `sm:`
classes, so no state unmounts at the crossing - and a footer with the legal links
and a language picker that switches locally + stores on the device through
`LanguageContext.setLanguage`, deliberately firing no preferences PATCH: these
pages are only reachable signed out, and the stored value rides into the next
sign-in), `FormError` (the form-level inline error block - `role="alert"`,
message plus an optional recovery `Link` action - that replaced the old auth
error toasts: the pages own error display, `AuthContext` rejects with the raw
API error) and `PasswordField` (the password input with the built-in Show/Hide
reveal, on the shared control classes with the 44px coarse-pointer floor; call
sites pass identity and data only - the reveal label translates itself).

**Accounts** (`components/accounts/`): the account form's fields in
`AccountFormFields` (kind option cards with label + hint, the default switch with
its first-account-in-currency note), driven by the `useAccountForm` hook
(`hooks/useAccountForm.ts`) behind two hosts - `AccountFormPanel` (the accounts
list's in-flow side panel at 1024px+; below 1024 the same form routes are a full
page, `pages/AccountFormPage.tsx`), `SetBalanceModal` (records a
balance adjustment).

**Currencies** (`components/currencies/`): `CurrencyPicker` (the currency listbox
over the caller's rows - options name, group and search themselves in the UI
language via `currencyName` (the English catalog name as the fallback), with a
grouped desktop listbox panel and a mobile bottom sheet through the shared
`useListboxPanel` machinery; modal hosts get the anchored in-DOM panel at the
dropdown tier, and an optional `onAdd` renders an add-currencies action row
that opens the host's add sheet and hands the enabled code back through
`onPicked`; used by the transaction/account/budget forms over the shown
(non-hidden) enabled currencies and by the add sheet itself over the rest of
the catalog),
`MainCurrencyField` (the one main-currency field: up to five large radio
choices - code, local name, symbol - with the likeliest checked
(`utils/regionCurrency`: the browser region's currency leads, then the
language defaults), "I also use" toggle chips for the remaining suggestions,
and an "Other currency..." picker over the whole catalog through search; the
host holds the value via `useMainCurrency` and serializes `[main, ...extras]`
as `currency_codes`, and the field drops custom rows itself so no call site
can forget the filter; prop-fed its rows - every host flow runs before an
authenticated enabled-currencies query exists - by the register page (the
public catalog), the create-workspace form and the account-reset section
(the global catalog)),
`CurrenciesSettingsSection` (workspace-settings section, admin-gated: one row
per enabled currency - code, local name, symbol, Main/Hidden/Custom chips and
a usage line - each with one menu (make main, move up/down, hide or show,
remove) plus the add-currencies sheet; the reorder and hide mutations live
here, the add and remove flows in their own sheets),
`AddCurrenciesSheet` (the currency picker over the not-yet-enabled catalog
rows plus a custom-currency form link; multi mode accumulates a selection
behind a confirm button whose label counts it and enables sequentially,
single mode enables on pick and hands the code to the opener),
`CurrencyRemoveSheet` (usage-first remove: a record-free currency removes with
an Undo notice that re-enables and restores the position, a budget-set-only
currency removes and clears those sets after naming the budgets, a referenced
currency offers Hide from new entries instead - on the main currency Hide drops
too, hiding it is rejected server-side, and Cancel is the only action),
`BudgetCurrencyChecklist` (the budget create/settings checklist of the
workspace's currencies - checked rows lead in stored order, "Make first"
moves a row to the front, unchecking the last is refused, a hidden currency
the budget already plans in stays listed, optional add affordance for admins),
and `CustomCurrencyForm` (code/name/symbol, always 2-decimal, opened from the
add sheet's link).

**Budgets** (`components/budgets/` + `components/modals/budgets/`): `PeriodPicker`
(the period listbox on Budget detail - desktop popover grouped by year with a
CURRENT chip and muted past periods, mobile bottom sheet; a sibling consumer of
the `useListboxPanel` machinery, not a Select fork; optional `limit` caps the list
to a window centered on the viewed period, and `onViewAll` appends a
"View all periods" row - sticky popover footer on desktop, last row in the mobile
sheet - that navigates to the periods page instead of selecting), `PeriodCard`
(one period as a card on the periods page; the whole card is a link to
`/budgets/:id?period=<id>`, with a CURRENT chip, muted past periods, and admin
edit/delete icons on custom periods), `PeriodFormModal` (add/edit a custom budget
period; the name is derived from the date range until edited), `BudgetCard`
(the list-page card: the whole card is a Link into the budget page, with a
main-budget chip, Archived badge, per-card icons - view periods, add a custom
period, settings, make main, archive/unarchive - and per-currency
spent-of-planned figures with `BudgetBar` meters; it owns the actions that
complete in place and consumes `usePermissions` itself, while edit/delete/
add-period stay page-owned callbacks), `BudgetOutsideLines` (the two summary
lines under the budget ledger: spending in no category as a link into the
filtered Activity list, and on the main budget income against what is planned;
exact money strings in, a null figure hides its line),
`BudgetSummaryCard` (the phone ledger summary: Planned / Actual / Remaining rows,
each label prefixed by its ledger-color swatch - the value never wears the ledger
color; receives the page's exact string totals), `BudgetCategoryList` (the phone
category cards, grouped "Needs attention" then "On track" with archived-with-money
cards trailing as a muted group; one card per rendered category
with spent-of-planned, a status-colored spend bar, status word on attention rows,
amount-left line and a trailing-chevron Activity link - all state lives in the page,
which also threads the Edit-plan draft inputs through the cards), and
`BudgetBar` (the one bar the four budget-bar sites mount - the budget page's
phone cards, the per-currency chips, the Home widget's attention rows and the
transaction record's category bar: a 4px muted track, a fill as wide as the
spent share in the caller's `fillClass` (each surface keeps its own severity
rule), and while the period contains today a 1px tick at the period's elapsed
share (`utils/budgetPace`), the track then carrying the share of the period
gone as its accessible name; the row under the track adds "Ahead of pace" when
spending sits more than five percentage points past the tick - joined to the
surface's status word where the surface has one, muted alone where it does not).

**Dashboard** (`components/dashboard/`): a first-run `SetupChecklist` card (writers whose
workspace lacks an account, a budget or a transaction; the three lines are judged from the
same cache entries the widgets read - no extra requests - and the card stays out of the tree
while any of them is unsettled; dismissal is a per-workspace localStorage preference, and a
workspace switch remounts it for the next workspace's flag), `AttentionStrip`
(one line naming everything that needs doing: uncategorized expenses of the current month,
overdue planned items, receipts ready to check, and a "no entries" nudge once the newest
transaction is two weeks back - each count a link to the list that fixes it, the receipts
part following the receipts entry points' visibility; judged from one `/reports/home-attention`
report, kept out of the tree while it loads, and gone entirely once every count is zero -
it can never be dismissed), the Home widgets in the user's saved layout -
`AccountsWidget`
(balance rows linking to the account page, each gaining a muted reserved line when future-dated records claim money, with per-currency exact totals beneath),
`BudgetWidget` (default budget's current-period spent-of-planned, under it a pace
section - a `Lines` chart of cumulative spending against a dashed even-pace line,
optionally the same day of the previous period per the stored `compare` setting, with
a chart/table toggle and a settings menu (compare + currency), and a sentence naming
today's delta - plus up to three attention rows - over or >=75% of planned - linking
into filtered Activity; custom cadence shows a note, no budget an empty state with a
create link), `UpcomingWidget`
(pending planned items due within 14 days, overdue included; per-row links open
`/planned` on a window containing the row's own date), `RecentActivityWidget` (last
six transactions, description over a date · category line, linking to the record page),
`CashFlowWidget` (paired income/spending columns per month with a dashed net line;
range (3/6/12) and currency in the settings menu), and three catalog widgets that ship
off: `BalanceTrendWidget` (month-end balances per active account as lines; months +
currency settings), `CategoryWidget` (the default budget's current period as category
bars with metric (spent/share/left), sort, top-N and currency settings; tapping a bar
opens that category's drill-down - its largest expenses of the period - inside the card,
trailing into the filtered Activity list), `PinnedCategoriesWidget` (up to four
followed categories, one meter row each with the pace tick and the period's days left;
pins are personal member settings managed from this card's settings button and from a
category's menu on the budget page) - and `BudgetInsights` (planned-vs-
actual data view now mounted on the budget periods page below the period list,
scoped to a fixed `budgetId` prop: horizontal paired bars per category (top 6 +
Other) or grouped columns per period (a monthly budget shows every month between
its oldest and newest period, an empty slot for a month without a period, at
most the newest eight columns (fewer when the measured plot width cannot fit
that many label words); axis months follow the UI language), a table/chart view
toggle, per-currency Select and hover tooltips - both charts riding the shared
charts kit; chart tokens - series-1 = planned, series-2 = actual, text never wears
series color), plus
`CustomizeHomeSheet` (opened from the Dashboard header's sliders action: one
row per Home section with up/down reorder arrows, a visibility switch and, from md
up, a half/full width choice; a one-line description sits beside each ship-off
widget's row, and "Restore default Home" puts the default set back and clears the
chart settings after a confirm - every change PATCHes the COMPLETE section list
to the member-settings `home` facet (the facet is a full replace: charts and pins
echo verbatim), the success refetch feeding the Dashboard behind the sheet, and a
failed save toasting the server's message while the row falls back to the stored
value).

**Filters** (`components/filters/`): the Activity lists' filter surface, built
over the per-page registries in `utils/listFilters.ts` (one ordered def list
per page over the unchanged URL param names - badge counts, Clear, chips, the
sheet hub and the Filters menu all read the same defs).
`FiltersTrigger` (phone-only trigger with the active-count badge; the
`sm:hidden` gate is baked in), `FilterSheet` (the below-640 two-level bottom
sheet: hub rows with summaries and per-row clears, an editor level behind each
row with a Back header, the sort/save rows and a live "Show N" footer),
`FilterChipsBar` (the 640+ wrapping toolbar: stepper label opening the
date-editor popover, applied chips opening their editors, search, and one
Filters button whose menu holds the inactive defs, the sort options and the
Save view rows - one popover at a time, panels at the `z-popover` tier over
the sticky table THEAD), and
the four container-agnostic editor bodies - `DateRangeEditor` (presets +
localized From/To inputs with blur-revert + the first range-mode calendar),
`MultiChoiceEditor` (search field above 8 options), `AmountRangeEditor`,
`SingleChoiceEditor` (no chrome or Escape handling of their own; the host owns
the panel).

**Transactions** (`components/transactions/`):
`TransactionFormFields` (the presentational transaction form body in the G5.1
order - type segmented control, amount with sign prefix and a trailing
currency picker (rows named in the UI language; one shown currency with no
account reads as plain text; the own-currency picker carries an
add-currency action row for admins), date quick picks, description combobox, account +
category side by side (the split sits under Category: a "Split into categories"
start button that opens the Split by category section the TransactionItemsList
renders), a Budget row in multi-budget workspaces, and one "More
details" disclosure holding the note, the other-currency facet and
the balance-adjustment switch, derived-open while it holds values;
host-agnostic, renders against the `useTransactionForm` return
value - the `/new` page and the transactions create panel both host it; optional
account - "No account" is first-class, adjustments excepted - plus an
own-currency picker that locks to the account's when one is set (the locked
code reads as text with the account's name, no control); description
autocomplete over frequent descriptions of the picked type, applied only on
explicit Enter/click - the pick also prefills the category/budget and account
fields the user has not touched this session (suggestion last-used values; an
explicit Select pick guards the field against later overwrites, and ids missing
from the loaded options - archived, other-budget - are skipped) and shows the
group's last amount as a "Last: X" hint under the amount field, filled only on
tap; the disclosure
opens pre-expanded when the seeded
transaction carries values), `AmountField` (amount input with a decorative
type-sign prefix and a trailing currency picker - a compact code button that
opens the shared `CurrencyPicker` (local names), disabled while an account pins
the currency and plain-text code in a one-shown-currency account-less form; the
transfer flavor omits the whole
currency group - the currency comes from the From account; an optional `required`
prop draws the `*` marker after the label - display only, the form's validation
stays the gate; an optional `hint`
prop renders a caller-owned row under the error line - the suggestion
Last-amount button), `TransferFormFields`
(the transfer form body: From/To selects plus a More-details disclosure with
the description, the cross-currency received amount and the implied-rate
line - the shared amount/date rows live in the host), `TransactionsTable`
(the 640px+ ledger table: container-query column sets keyed on the table's
own width via SplitView's `@container` wrapper, sticky thead, `h-` row
floors, zebra with a mutually exclusive selected branch, roving-tabindex
keyboard row selection with a form-control guard), `TransactionAddRow` (the
table's inline create row at 1024px+ - the first body row plus a status row
that takes height only while a validation error shows; hosts
`useTransactionForm` in create mode with
inline errors, Enter saves, a leading-sign type picker, and an N hotkey that
focuses the description), `TransactionRecord` (the host-neutral record
content: summary, one-field `EditableField` rows saved through
`useTransactionFieldSave`, belongs-to `LinkedRow`s, Split by category and Receipts
sections,
footer - rendered by the full-page host below 1024px and the side panel at
1024px+), `TransferRecord` (the host-neutral transfer record content:
summary - description, From → To, a one-line kind note, amounts with a
second line when cross-currency - Details rows (date, description, sent
amount, received amount when cross-currency) and From/To rows that are
each either an account (an `EditableField` + a `LinkedRow` to
`/accounts/:id`) or the person's name (`EditableField`) on the side
without an account, saved through `useTransferFieldSave`, with footer
Repeat/Delete as host hooks - rendered
by the full-page host below 1024px and the transfers list's side panel at
1024px+), `TransactionItemsEditor` (the record's Split by category section: loads the stored
parts and saves as the user edits - on blur, at once for a picked category or
a removed part - whole-list replace-items PUTs sent one at a time so the last
one wins, a status line (not saved while blocked, saving, saved), a Try again
on failure, and nothing sent while a number is invalid or the parts exceed
the amount), `TransactionItemsList` (the parts grid both the editor and the
transaction form render: one `SplitRow` per part - name, amount, category,
with quantity and unit price behind a disclosure - plus add and remove, the
per-part category select offered only once the transaction has a category
(unset inherits it), and the server-owned "Everything else" line shown only
when the parts leave a remainder, its category the only editable bit, stable
per-row identity, touch-aware),
`TransactionAttachments` (upload + view/download, extraction - its "Extract
items" result renders inline as `AttachmentReadResult`, under
`components/receipts/`), `PlannedFormFields` (the presentational planned form
body over the `usePlannedForm` return value - name, amount with trailing
currency picker, date, optional account ("No account" sentinel last,
inside the shared account-option list; account-less plans default to the
workspace primary) and an optional
category ("Uncategorized" sentinel first); host-agnostic - the create page and the 1024px+ create panel both
render it, and the record's editors share the hook's option lists),
`RecurringFormFields` (the recurring-rule form body over `useRecurringForm` -
interval kind/count, start date, plan-ahead count, optional end date with the
create-all-until-end-date switch, active toggle, a live plain-language summary
of the schedule, `InfoHint` field hints; a make-recurring seed names a pending
planned row the rule adopts as its first occurrence instead of duplicating it;
the rule page and the 1024px+ rule panel host it), `PayPlannedForm` (the
"Paid differently" body: what was planned, then the amount and date the
payment books instead - presentational: state, error timing and save live in
the pay hook, and the buttons belong to the host), `PlannedRecord` (the
planned item's record content, host-neutral like the transaction/transfer
records: status chip, one-field edit rows through `usePlannedFieldSave`, the
paid and skipped states - a paid item keeps only its name editable and links
its booked transaction once the background link lands; a skipped item is
read-only with a one-tap Restore - and the pay/skip/delete mutations beside
Make recurring and Copy, whose navigations stay host hooks), `PlannedStatusChip`
(one status chip per planned item - Upcoming / Overdue / Paid / Skipped, with
overdue derived from the local today at render - shared by the list row and
the record so the two can never disagree), the 1024px+ panel bodies over
`DetailPanel` - `PlannedCreatePanel` (create/copy over `usePlannedForm`) and
`RecurringFormPanel` (create/edit over `useRecurringForm`, owning the delete
confirm) - and `recordParts.tsx` (`FieldEditorShell`, the blur/keyboard shell
every record editor wraps its controls in, and `Section`, the titled row
group the three records share). `FavoriteChips` (the quick-fill row above the
`/new` type control: one horizontally scrolling chip per favorite - its name,
plus the amount when it carries one; presentational, the host owns the fill
and the focus; transaction mode only, nothing rendered while the list is
empty) and `FavoriteFormModal` (the save/edit favorite prompt over the
record's current values - name, type, description, optional amount behind an
include-amount switch, account, category, note; an id absent from the loaded
active lists resolves to null at the payload seam, so a reference archived
since the favorite was made clears instead of failing the save).

**Receipts** (`components/receipts/`): `ScanReceiptButton` (the capture button: a hidden
multiple file input behind a real button, no `capture` attribute; enabled whenever
extraction is configured, saying "Scanner offline" in visible text when the scanner is
off; per-file progress while uploading, and the user may leave; one stored receipt
opens its own page, several the list), `ReceiptReading` (the reading view for `queued`
and `reading`: the photo strip, the three-step list, the note that waiting is not
needed, and Done, Scan another, Fill it in by hand now), `ReceiptImage` and
`ReceiptImageViewer` (the photo: a strip with "Enlarge photo"; the full view below
1024px is a full-screen overlay, at 1024px and up an inline pane; zoom, pan, rotation
and double tap, each with a visible button; a file tile with "Open" for PDFs and types
the browser cannot draw; one object URL per blob, minted and revoked), `ReceiptRow`
(one list row, a link to the receipt's page: merchant and total once read, capture
time, how many values need checking, a possible-duplicate chip, the uploader's name),
`ReceiptQueueColumn` (the queue pane of the three-pane layout, collapsing to a count
with a menu from 1024 to 1279), `DropUploadZone` (the receipts page as a drop target
for images and PDFs, with per-file progress and no outline at idle),
`ReceiptReadyNotice` (mounted in `MainLayout`: a toast with a "Check" action the first
time a receipt becomes ready while the app is open, never for receipts already ready
at load), `ReceiptCheck` (the check screen for a `ready` receipt: hosts
`useTransactionForm` with `initialValues` and `saveAsReceipt` and renders
`TransactionFormFields`; the summary counts, the description row, the duplicate
banner, `ReceiptItems`, Save, "Save and check next", and Delete with the Undo
window), `CheckField` (the "Check this" wrapper of a flagged field: the tint, the
chip, the sentence and "It is correct"), `ReceiptItems` (the read line items with the
inline row editor, subtotals per category and the reconciliation line in exact
decimals), `ReceiptManual` (hand entry for `waiting` and `failed` receipts),
`AttachmentReadResult` (the inline result of "Extract items" on a saved transaction's
receipt: each read value beside the current one with "Use", the items with
"Replace items" or "Append to items"), `ReceiptFormHost` (the state-to-view switch a
receipt passes through - reading view, check screen or hand entry - shared by the
full page and the three-pane form pane, carrying the saved latch and its guarded
redirect), `ReceiptPaneGuardContext` (the three-pane host's leave guard: the form
reports unsaved edits, every way out asks first). The interaction rules of the flow
are in `design/patterns.md` section 14 and the mobile behavior in `docs/mobile-ux.md`.

**Workspace** (`components/workspace/`): `WorkspaceMark` (a workspace's identity
tile, worn by the sidebar footer row, the selector's collapsed-rail button and
dropdown rows, the phone header's workspace strip and the account menu's
workspace rows: a stored
registry icon renders through `RecordGlyph`
when one is set, otherwise the initial in a palette color - a stored color wins
over the deterministic id-derived pick - and a null workspace renders an empty
muted tile so hosts keep their footprint; decorative, every host carries the
name as text or an aria-label) and `WorkspaceOverview` (the workspace page's
overview grid: role, member, account and budget counts as link rows over
`GET /workspaces/current/summary`, counts in JetBrains Mono, a skeleton while
loading, and rows that render as plain links without figures if the query stalls -
the navigation is the point, the counts are enrichment). The workspace page's
section components live beside them: `WorkspaceGeneralSection` (rename +
icon/color), `WorkspaceTagsSection` (the workspace's tags: each name links into
its transactions, and writers get inline rename plus a confirmed delete - the
server strips a deleted tag from every transaction; new tags are made in a
transaction's tag field), `WorkspaceMembersSection` (the members list and its action sheet -
edit role, send a password reset link, disable 2FA, remove - plus the invite
form), `InviteForm` and `PendingInvitations` (the admin-gated invitation
surface: invite by email, resend - which rotates the link - and revoke),
`WorkspaceDangerSection` (workspace deletion), and `workspaceSections.ts` (the
section registry behind `/workspace?section=`).

## Contexts

### AuthContext

Handles authentication state and operations.

```typescript
interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (credentials: LoginRequest) => Promise<void>;
  register: (data: RegisterRequest) => Promise<void>;
  logout: () => void;
}
```

`login`/`verify2FA` never navigate: post-sign-in routing is owned by the Login page,
whose already-authenticated guard returns the user to the protected route that
bounced them (carried in router state; direct visits land on the stored start
page - the guard waits for the preferences query before navigating, and a
sign-out render carries no return target, so signing back in takes the
start-page landing). The consent
check still runs inside both - reconsent redirects from `checkConsentStatus`
itself, since it is mandatory before any page. `logout` clears every `/new` form
draft belonging to the user (`removeDraftsForUser` in `utils/formDraft`, whose
generation bump also aborts any pending draft write) before wiping tokens and the
query cache.

### WorkspaceContext

Provides current workspace, user role, and workspace management operations.

```typescript
interface WorkspaceContextType {
  workspace: Workspace | null;
  workspaces: Workspace[];
  currentMembership: WorkspaceMember | null;
  userRole: 'owner' | 'admin' | 'member' | 'viewer' | null;
  isLoading: boolean;
  error: Error | null;
  refetch: () => void;
  switchWorkspace: (id: number) => Promise<void>;
  createWorkspace: (
    name: string,
    currencyCodes?: string[],
    icon?: string | null,
    color?: string | null,
    switchTo?: boolean,
    copyFromWorkspaceId?: number | null,
  ) => Promise<Workspace>;
  deleteWorkspace: (id: number) => Promise<void>;
  updateWorkspace: (data: { name: string; icon?: string | null; color?: string | null }) => Promise<Workspace>;
}
```

`createWorkspace` defaults `switchTo` to `true`; only the create form sends
`false`, so creating never switches workspaces on its own. A `switch_to=false`
create invalidates only the `['workspaces']` family - the workspace-scoped cache
still describes the workspace on screen and must survive. A create or delete
that does move the current workspace (the backend picks it server-side), like a
switch, navigates to the same landing a switch uses (`utils/workspaceLanding`),
so the address always points at a page that exists in the workspace now current.

> There is no global account or period context. Accounts and budgets are read
> through the hooks in `hooks/useDomain.ts`; period selection is local state on the
> Budget detail page (periods are per-budget). The old `BudgetAccountContext` /
> `BudgetPeriodContext` were removed in the redesign. The selection is backed by
> a `?period=` URL param: deep links and reloads seed the chosen period,
> user-initiated selections are written back with `{ replace: true }` (selections
> stay out of history), and a garbage or foreign period id falls back to the
> default pick. The periods overview page (`/budgets/:id/periods`) holds no
> selection either - its cards deep-link into the detail page via the same
> `?period=` param.

### ThemeContext

Manages the theme mode. Mounted inside `<AuthProvider>` (beside `LanguageProvider`, so it can read auth state; its own `['user-preferences']` query drives it), wrapping every route so all pages are themed. The stored mode wins whenever the query has data: it applies on each CHANGE (a Settings or account-menu switch updates the page without a reload), latched by mode and cleared on sign-out so the next sign-in applies that user's mode.

```typescript
interface ThemeContextType {
  theme: ThemeMode;   // the stored mode: 'system' | 'light' | 'dark'
  isDark: boolean;    // the theme actually painted ('system' resolved)
  setTheme: (theme: ThemeMode) => void;  // apply locally; the caller persists
}
```

`system` follows `matchMedia('(prefers-color-scheme: dark)')` through a change listener. The context is the single writer of the effective theme - it toggles the `.dark` class and syncs the `theme-color` metas together, and stores the EFFECTIVE theme (`'light'` | `'dark'`) under `owlgarth_theme` as the first-paint hint. An inline script in `index.html` reads that key and sets the `.dark` class on `<html>` before React hydration to prevent a flash of the wrong theme (the same script also syncs `<html lang>` from the stored UI language pre-paint); no stored hint means light, which is what a signed-out visitor sees. Pre-login the hint applies; the PATCH that persists a mode belongs to the control (the account-menu `ThemeToggleRow`, the Settings rows), never the context.

### LanguageContext

Lives in `src/i18n/LanguageContext.tsx` (beside the i18next bootstrap it drives, not under `contexts/`). Mounted inside `<AuthProvider>`, wrapping every route; owns the active UI language and number format.

```typescript
interface LanguageContextType {
  language: string;
  numberFormat: string;
  setLanguage: (code: string) => Promise<void>;
  setNumberFormat: (code: string) => void;
}
```

Resolution precedence: the authenticated server preference (`UserPreferences.language` / `.number_format`, applied silently on load, never re-applied after an in-session switch) > `localStorage` (`owlgarth_language` / `owlgarth_number_format`) > the registry default; i18next's browser detection (localStorage, then navigator) covers anonymous visitors. `setLanguage` switches i18next, persists the choice, syncs `<html lang>` and the API client's `Accept-Language` header, and reconfigures number/date formatting; `setNumberFormat` persists the choice and reconfigures formatting. Both re-apply `configureFormatting` in `src/utils/format.ts`. The full reference (registry, catalogs, lifecycle) is in [docs/i18n.md](../docs/i18n.md).

## Hooks

### usePermissions

Role-based permission checks for UI visibility.

```typescript
const {
  isOwner,
  isAdmin,
  isMember,
  isViewer,
  canManageBudgetAccounts,  // owner, admin
  canManageBudgetData,      // owner, admin, member
  canManageMembers,         // owner, admin
  canEditMember,            // checks role hierarchy
  canResetPasswordFor,      // checks role hierarchy
  canManageAccounts,        // owner, admin (alias of canManageBudgetAccounts)
  canManageCurrencies,      // owner, admin (same check; gates the currencies settings section)
  canWrite,                 // owner, admin, member (alias of canManageBudgetData)
} = usePermissions();
```

## API Client

### Configuration

The API base URL resolves at runtime: `window.__APP_CONFIG__.apiUrl` (from `/config.js`, generated by the deployed ui container at startup) -> `VITE_API_URL` (host Vite dev only) -> `http://localhost:8000/api`. `getRuntimeApiUrl()` in `src/runtimeConfig.ts` reads the runtime value; demo mode resolves the same way via `getRuntimeDemoMode()`. `getApiBaseUrl()` in `api/client.ts` wraps that resolution as the expression's single source: the axios instance and any out-of-band request - the keepalive DELETE in `hooks/useDeferredDelete.tsx`, which must survive page teardown where axios cannot - both go through it.

```typescript
const api = axios.create({
  baseURL: getApiBaseUrl(),
  withCredentials: true,
});
```

### API Modules

| Module | Purpose |
|--------|---------|
| `authApi` | Login, register, current user, preferences (incl. language / number-format), GDPR export/import |
| `workspacesApi` | Workspace management |
| `workspaceMembersApi` | Member management - invite by email, roles, removal, leave, the password reset link, 2FA reset, ownership transfer |
| `workspaceInvitationsApi` | Workspace invitations - list pending, resend (rotates the token), revoke (the public accept is `authApi.acceptInvitation`) |
| `workspaceSettingsApi` | Member settings - the user's per-workspace settings blob (page defaults + Home layout; GET returns the full blob; PATCH sends only the changed page keys) |
| `currenciesApi` | Catalog + enabled currencies (enable/disable/custom/reorder) |
| `accountsApi` | Accounts, archive, computed balance |
| `budgetsApi` | Budgets + nested periods, categories, category-budgets |
| `transactionsApi` | Transactions (single fetch, filters incl. `tag_id`, totals with `group_by` type/category/tag, filtered JSON export, frequent descriptions), line items, attachments, extraction; workspace tags (list/create/update/delete) |
| `favoritesApi` | The current user's personal favorites in the workspace - list, create, full-replace update, one-slot move, delete |
| `receiptsApi` | Stored receipts - upload (multipart, with upload progress), list with counts, detail (suggestions, duplicates), file bytes, retry, delete, confirm as a transaction |
| `transfersApi` | Transfers between accounts or with a person (a null account id marks the person's side, carrying `counterparty`), plus everyone ever sent to or received from with per-currency sent/received totals (`people`) |
| `plannedTransactionsApi` | Planned with execute, totals by `currency`/`category`, filtered JSON export |
| `recurringTransactionsApi` | Recurring rules - list (incl. paused), create (optionally adopting a pending planned row), update, delete (optionally its pending planned rows), forecast (projected occurrences over a start/end range, max 62 days) |
| `reportsApi` | Budget summary (planned vs actual), budget history, current balances, balance history (month-end), cash flow (monthly income/spending/net), period pace, home attention counts, calendar (day entries + per-currency day totals over a range of at most 42 days; an explicit-empty `layers` is sent as a bare `layers=`) |

### Token Management

```typescript
// Set token after login
setAuthToken(access_token);

// Clear token on logout
clearAuthToken();

// Get saved token
const token = getAuthToken();
```

The instance also tracks the UI language: `setApiLanguage(code)` sets the
`Accept-Language` header (seeded from the stored language at startup, updated on
every switch) so backend error details arrive translated. `getApiErrorMessage`
in `utils/errors` renders them - string details pass through, and Django Ninja
422 detail arrays are flattened (deduplicated `msg` strings joined with `; `)
into one line.

## Data Types

### Core Types

```typescript
interface User {
  id: number;
  email: string;
  full_name?: string;
  current_workspace_id?: number;
  is_active: boolean;
  created_at: string;
}

interface Workspace {
  id: number;
  name: string;
  icon: string | null;        // appearance-registry key; update: omitted keeps, explicit null clears
  color: string | null;
  owner_id?: number;
  created_at: string;
}

interface Account {
  id: number;
  workspace_id: number;
  name: string;
  type: 'cash' | 'bank' | 'other';
  currency_code: string;
  opening_balance: string;   // balance is computed, not stored
  is_archived: boolean;
  is_default_for_currency: boolean;  // one default per currency; the form's account auto-pick and a receipt's server-suggested account prefer it
  display_order: number;
  created_at: string;
}

interface Budget {
  id: number;
  workspace_id: number;
  name: string;
  cadence: 'monthly' | 'weeks' | 'custom';
  cadence_weeks: number | null;
  cadence_anchor: string | null;
  is_active: boolean;
  currency_codes: string[];  // ordered set; first = default view
  // …description/color/icon/display_order
}

interface Transaction {
  id: number;
  account_id: number | null;  // null on account-less rows
  account_name: string | null;
  currency_code: string;     // the stored own currency (== the account's when set)
  date: string;
  description: string;
  note: string | null;      // free-text remarks, informational like description; never read by aggregates
  category_id: number | null;
  amount: string;
  type: 'income' | 'expense' | 'adjustment';
  original_amount: string | null;         // "paid in another currency" facet
  original_currency_code: string | null;
  tags: Tag[];               // workspace-shared labels, name-ordered server-side
}

interface Transfer {
  id: number;
  from_account_id: number; to_account_id: number;
  from_amount: string; to_amount: string;
  from_currency_code: string; to_currency_code: string;
  rate: string | null;       // implied rate for cross-currency
  date: string; description: string;
}
```

See `src/types/index.ts` for the full set (Period, Category, CategoryBudget,
PlannedTransaction, TransactionItem, TransactionAttachment, ExtractionResult, …).

## Running

### Development

```bash
cd frontend
npm install
npm run dev                    # Runs at http://localhost:5173 (or VITE_PORT)
npm run dev -- --port 3000    # Override port via CLI
```

Application runs at `http://localhost:{VITE_PORT}` (default: 5173)

### Build

```bash
npm run build
npm run preview  # Preview production build
```

### Translation Tooling (i18n)

```bash
npm run i18n:check                              # Catalog gate: key parity vs en, untranslated/empty values (CI runs this)
npm run i18n:extract                            # i18next-cli: extract keys into the catalogs (i18next.config.ts)
npm run lang:list                               # Print the language registry + locale directories
npm run lang:add <code> <englishName> <nativeName> <dateFnsLocale>  # Scaffold a new language
npm run lang:rm <code>                          # Remove a language (locale dir + registry + i18next.config.ts locales)
npm run key:find <ns.key.path>                  # Find code references to a translation key
npm run key:rm <ns.key.path>                    # Remove a key from every catalog (refuses while still referenced)
```

The full workflow (adding, editing, and removing languages; backend gettext
catalogs) is in [docs/i18n.md](../docs/i18n.md).

### Docker

```bash
# The `ui` service is the nginx production build. The API URL is runtime
# config (API_URL -> /config.js); only VITE_APP_VERSION is baked at build time.
# For frontend work run the dev server on the host instead:
./dev.sh frontend   # Vite + hot reload on UI_PORT, VITE_* from .env
```

The UI imports the shared registries from `backend/common/languages.json` and
`backend/common/fonts.json` via relative paths that escape `frontend/` (the same
reason `vite.config.ts` lets the dev server serve from the repo root). The
production image build therefore needs those files at their repo-relative paths:
compose passes the backend tree as a named build context
(`additional_contexts: backend: ./backend`) and the Dockerfile copies each
registry to `/backend/common/<name>.json`. A hand-rolled `docker build` from
`frontend/` needs the same context (`--build-context backend=../backend`). The
`node` tools container gets the files via a read-only `./backend:/backend` bind
mount instead, so imports that escape `frontend/` resolve there too.

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `API_URL` | Backend API base URL in Docker: the `ui` container writes it into `/config.js` at startup | `http://localhost:8000/api` |
| `DEMO_MODE` | Disable registration in Docker (optional; in `prod/` the same variable the backend reads) | `false` |
| `VITE_API_URL` | Backend API base URL for the Vite dev server (root `.env`); the dev compose also maps it into the `ui` container's `API_URL` | `http://localhost:8000/api` |
| `VITE_DEMO_MODE` | Disable registration on the Vite dev server (optional; root `.env`); the dev compose also maps it into the `ui` container's `DEMO_MODE` | `false` |
| `VITE_PORT` | Dev server port (optional) | `5173` (Vite default) |
| `VITE_APP_VERSION` | App version shown in Settings (baked at image build time) | `dev` |

## Development Notes

### React Query Configuration

```typescript
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000,  // 5 minutes
      retry: 1,
    },
  },
});
```

The client lives in `src/api/queryClient.ts` (its own module, so `main.tsx` and the
contexts can both import it without a cycle). On workspace switch/create/delete the
whole cache is removed except a keep-set of user-scoped keys (`user-preferences`,
`2fa-status`, `extraction-config`) - mounted queries refetch immediately, so nothing
from the previous workspace survives the switch. The exception is a create with
`switchTo=false` (the create form's path): it invalidates only the `['workspaces']`
family, since the workspace on screen did not change.

The domain list hooks in `hooks/useDomain.ts` set `refetchOnWindowFocus: 'always'`:
each browser tab keeps its own cache (a mutation in another tab can't invalidate this
one) and the app-wide 5-minute `staleTime` would otherwise mark a list fresh and skip
the default stale-only focus refetch - so these cheap list GETs converge whenever the
user looks at the tab again.

### Query Keys

```typescript
// Consistent query key patterns. Workspace-scoped families carry the workspace id
// first - wsKey(workspaceId, family) in api/queryKeys.ts, wsPlaceholder(workspaceId)
// on previous-data queries - and every invalidate/get/set/remove on the family
// repeats the same shape (TanStack matches by key prefix, so an access that forgets
// the id silently matches nothing). Families that are NOT workspace-scoped stay
// unprefixed: 'user-preferences', '2fa-status', 'extraction-config' and
// 'notifications' (the switch keep-set), plus 'workspaces', 'workspace-current',
// 'currency-catalog', 'public-currencies', 'account-delete-check'.
[workspaceId, 'accounts', includeArchived]
[workspaceId, 'budgets', includeInactive]
[workspaceId, 'budget-summary', budgetId, periodId]
[workspaceId, 'transactions', page, filters]
[workspaceId, 'transaction-attachments', transactionId]
[workspaceId, 'attachment-blob', transactionId, attachmentId]  // immutable files: staleTime/gcTime Infinity; the cache owns the object URL
[workspaceId, 'receipts', 'list' | 'detail' | 'file', ...]  // built by the key builders in hooks/useReceipts.ts; marked stale through invalidateReceipts, plus one direct detail invalidation from the ready notice's Check button (the photo bytes never go stale)
[workspaceId, 'current-balances', includeArchived]
[workspaceId, 'workspace-members']
[workspaceId, 'workspace-settings']  // personal page-defaults blob - never in the user keep-set
```

### Mutations

```typescript
const mutation = useMutation({
  mutationFn: api.create,
  onSuccess: () => {
    queryClient.invalidateQueries({ queryKey: ['resource'] });
    toast.success('Created successfully');
  },
  onError: (error) => {
    toast.error(error.response?.data?.detail || 'Failed');
  },
});
```

## Styling

### Design System

The app uses an **Architectural Ledger** design system with CSS custom properties in `src/index.css` mapped to Tailwind utility classes via a CSS-first `@theme inline` block (Tailwind CSS 4; no `tailwind.config.js`).

Visual separation uses flat surfaces with borders (`border border-border`) - no gradients or box shadows.

### Tailwind Theme

- **Colors**: 23 CSS custom property tokens (brand, surfaces, borders, text, semantic/financial, budget ledger columns, overlays)
- **Font families**: Geist (`font-sans`) and JetBrains Mono (`font-mono`)
- **Border radius**: `rounded-sm` (4px) and `rounded-none` (0px)
- **Z-index**: Named scale from 100 (dropdowns) to 700 (tooltips)

### Color Tokens

| Use | Token | Tailwind Class |
|-----|-------|----------------|
| Brand / CTAs | `--color-primary` | `bg-primary`, `text-primary` |
| Page background | `--color-background` | `bg-background` |
| Cards, panels | `--color-surface` | `bg-surface` |
| Surface hover | `--color-surface-hover` | `bg-surface-hover` |
| Muted surface | `--color-surface-muted` | `bg-surface-muted` |
| Default borders | `--color-border` | `border-border` |
| Focus rings | `--color-border-focus` | `ring-border-focus` |
| Primary text | `--color-text` | `text-text` |
| Secondary text | `--color-text-muted` | `text-text-muted` |
| Success / income | `--color-positive` | `text-positive`, `bg-positive` (icons, fills, borders) |
| Success / income text | `--color-positive-text` | `text-positive-text` |
| Error / expense | `--color-negative` | `text-negative`, `bg-negative` (icons, fills, borders) |
| Error / expense text | `--color-negative-text` | `text-negative-text` |
| Warnings | `--color-warning` | `text-warning`, `bg-warning` (icons, fills, borders) |
| Warning text | `--color-warning-text` | `text-warning-text` |

> **Dark mode:** a `.dark` block in `src/index.css` overrides all 23 tokens above - see [`design/dark-mode.md`](../design/dark-mode.md) §1. Because `--color-primary` inverts to a light value, a centralized `.dark .bg-primary.text-white { color: var(--color-background); }` rule keeps primary buttons legible.

### Icons

All icons use **Lucide React** exclusively:

```tsx
import { Plus, Pencil, Trash2, X, ChevronDown } from 'lucide-react'
<Plus size={14} />
```

### Fonts

Geist (sans) and JetBrains Mono (monospace) are self-hosted: the woff2 files live in `public/fonts/`, declared by the `@font-face` block at the top of `src/index.css`, and served same-origin from `/fonts/` (nginx, 1-year immutable cache). No icon fonts.
