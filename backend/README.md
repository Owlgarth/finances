# Budget Tracker API (Django)

A Django-Ninja REST API for multi-tenant budget tracking with workspace-based access control.

## Project Structure

```
backend/
├── config/                 # Django project configuration (settings, urls, celery)
├── common/                 # Shared utilities (JWT auth, permissions, storage, mixins)
├── core/                   # Auth + legal endpoints, shared schemas (see Apps Overview)
├── users/                  # Custom user model, GDPR export/import
├── workspaces/             # Multi-tenant workspaces, members, enabled currencies
├── currencies/             # Global ISO 4217 catalog + per-workspace enablement
├── accounts/               # Money-holding accounts + computed balances
├── budgeting/              # Budget, Period, CategoryBudget
├── categories/             # Budget-scoped categories
│   └── tasks.py            # Celery task: cleanup_category_merges (daily beat)
├── transactions/           # Transactions, line items, attachments, extraction, receipts
├── transfers/              # Transfers between accounts, workspaces, or with a person
├── planned_transactions/   # Scheduled + recurring transactions
└── reports/                # Budget summaries, balances, cash flow, pace, home attention, calendar
```

## Apps Overview

| App | Purpose |
|-----|---------|
| `core` | Auth endpoints (`/api/auth/*`: register, login, 2FA, refresh, email verification/change, password reset), legal document endpoints, shared Pydantic schemas (incl. pagination), legal seed templates + management commands (`seed_legal_documents`, `init_storage_buckets`) |
| `users` | Custom User model (email auth); GDPR export/import |
| `workspaces` | Multi-tenant workspaces, role-based access (owner/admin/member/viewer), enabled currencies |
| `currencies` | Global ISO 4217 currency catalog; workspaces enable a subset |
| `accounts` | Money-holding accounts (cash/bank/savings/card/other); balances computed from transactions ± transfers dated up to today |
| `budgeting` | `Budget` (plan + cadence), `BudgetCurrency` (ordered per-budget currency set), derived `Period`, `CategoryBudget` (planned amount per period) |
| `categories` | Persistent, budget-scoped categories; `CategoryMerge` (a merge's transient undo record, deleted after its 24-hour window by a daily beat) |
| `transactions` | Income/expense/adjustment records; `TransactionItem` (line items carrying category spending); `TransactionAttachment` (+ receipt extraction); `ReceiptCapture` (a receipt photo stored and read in the background before it becomes a transaction); `Tag` (workspace-shared transaction labels, M2M to transactions) |
| `transfers` | Money moved between accounts, with a person (`counterparty`) or between two of a user's workspaces (two linked rows, one per workspace), incl. cross-currency with implied rate |
| `planned_transactions` | Scheduled transactions - income, expense or transfer (a transfer plan names its destination: another account or a person, and paying books a real transfer) - with status tracking (pending/done/cancelled); `RecurringTransaction` rules (transfers included: destination copies onto every row) that materialize planned rows ahead of their due date |
| `favorites` | Personal transaction favorites - one user's saved create-form quick fills per workspace, position-ordered |
| `notifications` | Reminder settings (`NotificationSettings`: per-kind in-app/email rules, remind-at time, timezone, muted workspaces) and derived `Notification` rows (pending payments, budget limits, low balances; deduplicated per user, swept after 90 days); management command `check_notifications` |
| `reports` | Read models for the dashboards: budget summary (planned vs actual), budget history, current balances (per account + per currency), balance history (month-end), cash flow (monthly income/spending/net), period pace (cumulative daily actuals with optional comparison), home attention counts, the calendar grid (day entries + per-currency day totals over a range of at most 42 days) |

## Common Module (`common/`)

Shared utilities used across the project:

- **`auth.py`**: JWT authentication
  - `JWTAuth` - Django-Ninja security class; validates access tokens (rejecting `refresh`/`2fa_pending` types), fetches the user, checks `is_active`
  - `WorkspaceJWTAuth` - `JWTAuth` plus an active `current_workspace` and membership check (400/403 when missing); caches the member role on the request
  - `create_access_token(user)` - access JWT with `user_id`, `email`, `current_workspace_id`, `iat`, `exp`
  - `create_refresh_token(user)` / `consume_refresh_token(token)` - long-lived refresh token; consumption is one-time via a `jti` cache entry
  - `create_temp_token(user)` / `consume_temp_token(token)` - single-use 5-minute `2fa_pending` token issued by login when 2FA is enabled
  - `user_to_schema(user)` - Converts User model to API schema
- **`crypto.py`**: `encrypt_secret()` / `decrypt_secret()` - Fernet encryption for 2FA secrets (`TWO_FACTOR_ENCRYPTION_KEY`, with a legacy `SECRET_KEY`-derived fallback)
- **`email.py`**: Email sending via Celery
  - `EmailService.send_email()` - Dispatches email to Celery task (with sync fallback)
  - `EmailService._send_sync()` - Synchronous email rendering and delivery via the configured `EMAIL_MODE` backend
- **`appearance.py` + `appearance.json`**: icon/color registry - `ICON_NAMES` / `COLOR_KEYS` loaded from `appearance.json` (single source of truth shared with the frontend; schema validators read these constants instead of hardcoded lists)
- **`enums.py`**: `TotalsLabel` - shared labels for totals aggregation (the "Uncategorized" bucket)
- **`exceptions.py`**: `ServiceError` base class and subclasses (`NotFoundError`, `AuthenticationError`, `ValidationError`, `PermissionDeniedError`); a global handler in `config/urls.py` maps them to HTTP responses automatically
- **`fonts.py` + `fonts.json`**: font registry - `FONT_CODES` / `DEFAULT_FONT` loaded from `fonts.json` (single source of truth shared with the frontend)
- **`languages.py` + `languages.json`**: language/number-format registry - `LANGUAGE_CODES` / `NUMBER_FORMAT_CODES` (single source of truth shared with the frontend; see docs/i18n.md)
- **`idempotency.py`**: Stripe-style `Idempotency-Key` dedup for transaction and planned-transaction creates (24 h TTL, unique per key + user + workspace)
- **`json_encoder.py`**: `GDPREncoder` - JSON encoder handling `Decimal`/`datetime`/`date` for GDPR exports
- **`models.py`**: `WorkspaceScopedModel` - abstract base with a workspace FK, audit fields, and `for_workspace()` on the default manager
- **`permissions.py`**: `require_role(user, workspace_id, allowed_roles)` - raises 403 unless the user is a workspace member with an allowed role; returns the role
- **`querysets.py`**: `WorkspaceScopedQuerySet` - `.for_workspace(workspace_id)` filtering used by every workspace-scoped model
- **`services/base.py`**: `delete_workspace_financial_records(workspace_id)` - deletes a workspace's domain records in dependency order; the stored attachment and receipt files are collected while the rows exist and swept from object storage after the deletion commits, via `transaction.on_commit` - an aborted deletion leaves every object in place (used by workspace deletion, account deletion, and account reset)
- **`storage.py`**: `StorageService` - S3-compatible object storage operations; methods no-op when `USE_S3_STORAGE` is off
- **`tasks.py`**: Celery tasks
  - `send_email_task` - Async email sending with retry (3 retries, exponential backoff)
- **`throttle.py`**: `rate_limit`, `rate_limit_account`, `rate_limit_by_key` decorators - cache-backed 429 rate limiting (by IP, by account, or by arbitrary key); plus the `AuthenticatedWriteThrottle` class registered as the NinjaAPI default throttle - one per-user bucket for every authenticated write (POST/PUT/PATCH/DELETE) across all routers (`RATE_LIMIT_AUTH_WRITE(_PERIOD)`, 0 disables)
- **`tokens.py`**: `TimestampSigner` token generation/verification for email verification and email change
- **`utils.py`**: `get_client_ip(request)` - client IP honoring `TRUSTED_PROXY_COUNT` (the right-most trusted `X-Forwarded-For` entry, never the spoofable first one)
- **`tests/mixins.py`**: Test utilities
  - `AuthMixin` - Provides authenticated test client with user/workspace setup
  - `APIClientMixin` - HTTP client helpers for API testing

## Service Layer Convention

Business logic is extracted from endpoints into `<app>/services.py` files:

```
transactions/
├── api.py        # Thin wrapper: parse request → call service → return response
├── services.py   # Business logic: create_transaction, update_transaction, delete_transaction
└── tasks.py      # Celery tasks (optional): async side effects dispatched by services
```

Endpoints should not contain database operations beyond workspace validation. All logic that involves multiple model writes, balance updates, or atomic operations lives in services.

Apps with service files: `accounts`, `budgeting`, `categories`, `transactions`, `transfers`, `planned_transactions`, `currencies`, `reports`, `notifications`, `workspaces`.

Apps with Celery tasks: `common` (`send_email_task`), `transactions` (`extract_attachment`, `read_receipt`, `resume_waiting_receipts`), `planned_transactions` (`generate_recurring_transactions`), `categories` (`cleanup_category_merges`), `notifications` (`send_notifications`, `check_user_notifications`) - consistent with `docs/architecture.md`. `generate_recurring_transactions` is the codebase's first periodic task: `CELERY_BEAT_SCHEDULE` runs it nightly (crontab `minute=5, hour=0`, `CELERY_TIMEZONE='UTC'`) to materialize due recurring rules; creating a rule also generates its first due row inline. The same schedule runs `resume_waiting_receipts` every 15 minutes (entry `resume-waiting-receipts`): when the parser is reachable it re-queues `waiting` receipts - and in-flight rows (`queued`, `reading`) stuck longer than batch size times the parse timeout plus one beat interval - for reading, oldest first, at most `RECEIPT_RESUME_BATCH_SIZE` (default 50) per run, and deletes nothing. The same schedule also runs `cleanup-category-merges` daily at 00:30 (crontab `hour=0, minute=30`, kept off the 00:05 materialization slot): it deletes `CategoryMerge` undo records past their 24-hour undo window across all workspaces (idempotent, no retry semantics). The same schedule also runs `send-notifications` every 15 minutes (crontab `minute='*/15'`): it sweeps reminders older than 90 days, then queues one `check_user_notifications` per active user with workspaces, so one user's failure never holds up the others; the kinds with email enabled go out as one email per run to a verified address (the reminder rules in `docs/architecture.md`, the user-facing behavior in `docs/workflow.md`). Services dispatch tasks via `task.delay()` directly - no wrapper methods. Tasks delegate DB operations to service classes (e.g., `TransactionService.create()`).

## JWT Authentication

### How It Works

1. **Login**: User sends email/password → server validates → returns an access + refresh JWT pair; when 2FA is enabled, a short-lived single-use temp token (`2fa_pending`, 5 minutes) is returned instead and exchanged for the pair at `POST /api/auth/verify-2fa`
2. **Access token payload**:
   ```json
   {
     "user_id": "123",
     "email": "user@example.com",
     "current_workspace_id": "456",
     "iat": 1234567890,
     "exp": 1234571490
   }
   ```
3. **Refresh tokens**: type-`refresh` JWTs with a `jti` claim, valid for `JWT_REFRESH_TOKEN_EXPIRE_DAYS` (7 days by default). Each is consumed one-time at `POST /api/auth/refresh` (the `jti` is cached for the token's remaining lifetime), returning a rotated token pair. Refresh tokens issued before the user's last password change are rejected.
4. **Protected Endpoints**: Include `Authorization: Bearer <token>` header
5. **Validation**: `JWTAuth` decodes the token (rejecting `refresh` and `2fa_pending` types), fetches the user, checks `is_active`; `WorkspaceJWTAuth` additionally requires an active current workspace and membership (400/403 when missing) and caches the member role for `require_role`

### Configuration (.env)

```bash
JWT_SECRET_KEY=your-jwt-secret-key-here
JWT_ALGORITHM=HS256
JWT_ACCESS_TOKEN_EXPIRE_MINUTES=60
JWT_REFRESH_TOKEN_EXPIRE_DAYS=7
```

### Usage in Endpoints

```python
from ninja import NinjaAPI
from common.auth import JWTAuth

api = NinjaAPI()


@api.get('/protected', auth=JWTAuth())
def protected_endpoint(request):
    user = request.auth  # Authenticated User instance
    return {'email': user.email}
```

## Role-Based Access Control

The API uses role-based permissions for workspace operations:

| Role | Can Create | Can Update | Can Delete | Notes |
|------|-----------|-----------|-----------|-------|
| `owner` | Yes | Yes | Yes | Full access, can manage members |
| `admin` | Yes | Yes | Yes | Cannot manage other admins |
| `member` | Yes | Yes | Yes | Cannot manage members/settings |
| `viewer` | No | No | No | Read-only access |

## Starter & Demo Fixtures

Every new workspace gets a **usable-but-empty** starter setup via
`create_starter_fixtures()`: a "Main" account (flagged as the default for its
currency), a "General" budget with a few starter categories, and the current
period. Creation (`WorkspaceService.create_workspace` - registration, in-app
create, account reset) first enables the currency set: the primary plus silent
EUR/USD defaults, or exactly an explicit `currency_codes` list (first entry =
primary / Main-account currency); the "General" budget's currency set starts
as `[primary]`.

If the user opts in (the "Start with sample data" checkbox at registration),
`create_demo_fixtures()` additionally seeds a second (Savings) account, sample
transactions across two months (the previous month complete, the current
month up to today), a recurring savings transfer, upcoming planned
transactions, and a per-category budget estimate for every starter category
in both periods - so the dashboard, budget view, and reports have something
to show.

All starter categories are expense-type: sample income transactions are
uncategorized on purpose (income never gets estimates).

## DEMO Mode

Set `DEMO_MODE=true` in `.env` to disable new user registration.

**Use cases**: Public demos, showcases, production environments with controlled user access.

When enabled, `/api/auth/register` returns 403 Forbidden.

## API Endpoints

**Base URL**: `http://127.0.0.1:8000/api`

**Interactive Documentation**: Visit `/api/docs` for Swagger UI

All endpoints require the `Authorization: Bearer <token>` header, except the pre-login auth flows (register, login, verify-2fa, refresh, verify-email, resend-verification, forgot-password, reset-password) and the public currency catalog (`GET /api/currencies/public-catalog`); `request-email-change` and `confirm-email-change` are authenticated.

### Authentication

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/register` | Register new user with workspace (disabled in DEMO_MODE; rate limited per IP and per email - 429) |
| POST | `/api/auth/login` | Login: returns an access + refresh token pair, or a 2FA temp token when enabled (rate limited per IP and per email) |
| POST | `/api/auth/verify-2fa` | Exchange a 2FA temp token + single-use TOTP code for full tokens (rate limited per user) |
| POST | `/api/auth/refresh` | Exchange a one-time refresh token for a rotated pair (tokens issued before the last password change are rejected) |
| POST | `/api/auth/verify-email` | Verify the email address with the token from the verification email |
| POST | `/api/auth/resend-verification` | Resend the verification email (rate limited; the reply does not reveal whether the address exists) |
| POST | `/api/auth/forgot-password` | Request a password reset email (rate limited; the reply does not reveal whether the address exists) |
| POST | `/api/auth/reset-password` | Set a new password using the uidb64 + token from the reset email (rate limited) |
| POST | `/api/auth/request-email-change` | Send a confirmation email to the new address (authenticated; password required) |
| POST | `/api/auth/confirm-email-change` | Complete the email change with the token sent to the new address (authenticated) |

### Users

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/users/me` | Get current user info |
| PATCH | `/api/users/me` | Update user profile |
| PUT | `/api/users/me/password` | Change password |
| GET | `/api/users/me/preferences` | Get user preferences |
| PATCH | `/api/users/me/preferences` | Update user preferences |
| GET | `/api/users/me/consents` | List active consents |
| POST | `/api/users/me/consents` | Record consent (terms/privacy) |
| GET | `/api/users/me/consent-status` | Check if re-consent is needed |
| DELETE | `/api/users/me/consents/{consent_type}` | Withdraw consent |
| GET | `/api/users/me/deletion-check` | Pre-check account deletion impact |
| DELETE | `/api/users/me` | Permanently delete account and all data |
| POST | `/api/users/me/reset` | Reset to a fresh post-registration state: deletes owned workspaces' data (irreversible, password required), keeps the user + credentials + preferences + other members, and rebuilds starter fixtures |
| GET | `/api/users/me/export` | Export all personal data as JSON (rate limited) |
| POST | `/api/users/me/import` | Import data from an export file upload (same-system restore) |
| GET | `/api/users/me/2fa` | Current 2FA status |
| POST | `/api/users/me/2fa/setup` | Begin 2FA setup (returns the provisioning payload for an authenticator app) |
| POST | `/api/users/me/2fa/verify-setup` | Verify a TOTP code and enable 2FA |
| POST | `/api/users/me/2fa/disable` | Disable 2FA (password required) |
| POST | `/api/users/me/2fa/regenerate-codes` | Regenerate backup codes (password required) |

### Legal

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/legal/terms` | Get current Terms of Service |
| GET | `/api/legal/privacy` | Get current Privacy Policy |

Both endpoints live in the `core` app (`core/legal_api.py`); the database is the runtime source of truth (see Legal Documents under Setup). When no active document is configured they return `503` `legal_documents_unavailable` - seed one with `python manage.py seed_legal_documents`.

### Workspaces

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/workspaces` | List user's workspaces |
| POST | `/api/workspaces` | Create new workspace (optional `currency_codes` list, max 20, first = primary - used verbatim; otherwise the primary `currency_code` plus silent EUR/USD defaults) |
| GET | `/api/workspaces/current` | Get current workspace |
| PUT | `/api/workspaces/current` | Update current workspace name and/or appearance (`icon`, `color` - appearance-registry keys; partial by key presence: an omitted key leaves the stored value, an explicit null clears it - so there is a clear-to-none path - while name (no null state) only moves when non-null) (admin+) |
| GET | `/api/workspaces/member-settings` | Get the current member's settings for the current workspace (page defaults + Home layout; personal - every role, viewers included, manages only their own; no role gate; returns the full shape with every facet null when nothing was saved) |
| PATCH | `/api/workspaces/member-settings` | Update the current member's page defaults (personal, any role; only changed page keys are sent - a present page key fully replaces that page's sub-object, absent page keys are untouched; returns the full GET shape) |
| DELETE | `/api/workspaces/{id}` | Delete workspace (owner only) |
| POST | `/api/workspaces/{workspaceId}/switch` | Switch to another workspace |
| PUT | `/api/workspaces/{workspaceId}/default-budget` | Set or clear the workspace's default budget (admin+; takes an explicit workspace id) |

### Currencies

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/currencies` | List the global ISO 4217 catalog |
| GET | `/api/currencies/public-catalog` | The same global catalog without authentication, for signed-out surfaces (the registration form): plain `{code, name, symbol, decimals}` rows only - no ids, never custom currencies; per-IP rate limited (429) and served with `Cache-Control: public, max-age=86400` |
| GET | `/api/workspaces/enabled-currencies` | List currencies enabled in the current workspace (stored position order - the primary first), each row carrying its usage summary (six reference counts plus the budgets whose currency set holds the code) and its hidden flag |
| GET | `/api/workspaces/enabled-currencies/{code}/usage` | What references one enabled currency (the six counts plus the budgets holding it, with id and name) - any member |
| POST | `/api/workspaces/enabled-currencies` | Enable a catalog currency, or create a custom one (`custom: true`; custom currencies are always 2-decimal - no `decimals` param) (admin+) |
| PUT | `/api/workspaces/enabled-currencies` | Reorder the enabled set (`currency_codes` = the full enabled set in its new order, any permutation; 400 `currency_order_mismatch` otherwise; first = primary; making a hidden currency primary clears its hidden flag) (admin+) |
| PATCH | `/api/workspaces/enabled-currencies/{code}` | Hide or un-hide an enabled currency (`is_hidden`; hidden rows stay out of the pickers for new records while existing records keep using it; 400 `main_currency_hidden` on the first row) (admin+) |
| DELETE | `/api/workspaces/enabled-currencies/{code}` | Disable a currency (admin+; blocked while referenced by accounts, planned amounts, planned transactions, transactions storing it as their own currency, or recurring rules - the error names the counts; with `remove_from_budgets=true` the budget currency-set rows holding it are deleted in the same transaction and budgets the delete empties are refilled with the post-removal main currency, while every other reference still blocks; the transaction original-amount facet never blocks) |

### Workspace Members

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/workspaces/{workspaceId}/members` | List workspace members |
| POST | `/api/workspaces/{workspaceId}/members/add` | Invite an email address (admin+): a registered address is added at once, an unknown address gets an email invitation; one response shape for both |
| PUT | `/api/workspaces/{workspaceId}/members/{userId}/role` | Update member role |
| DELETE | `/api/workspaces/{workspaceId}/members/{userId}` | Remove member |
| POST | `/api/workspaces/{workspaceId}/members/leave` | Leave workspace |
| PUT | `/api/workspaces/{workspaceId}/members/{userId}/reset-password` | Send the member a password reset link (the admin never sets a password; the member chooses a new one through the emailed single-use link) |
| POST | `/api/workspaces/{workspaceId}/members/{userId}/reset-2fa` | Reset member 2FA (same hierarchy as reset-password; `400` when the member has no 2FA enabled) |
| POST | `/api/workspaces/{workspaceId}/transfer-ownership` | Transfer ownership to another member (owner only): the target becomes owner, the former owner becomes admin (unlocks leave and account deletion), both notified by email; `400` when the target is the current owner |
| GET | `/api/workspaces/{workspaceId}/invitations` | List pending (unaccepted, unrevoked, unexpired) invitations (admin+) |
| POST | `/api/workspaces/{workspaceId}/invitations/{invitationId}/resend` | Re-send a pending invitation - rotates the token and restarts the 7-day expiry (admin+) |
| DELETE | `/api/workspaces/{workspaceId}/invitations/{invitationId}` | Revoke a pending invitation; the link stops working at once (admin+) |
| POST | `/api/workspaces/invitations/accept` | Public: accept an emailed invitation - `{token}` plus the invitee's own password and the current Terms/Privacy consent versions for a new account (missing or stale versions answer `400`), or no password when signed in as the invited address; expired/revoked/accepted links all return the same `400` (IP- and per-address rate limited) |

### Accounts (admin+ to mutate)

| Method | Endpoint | Query Params | Description |
|--------|----------|--------------|-------------|
| GET | `/api/accounts` | `include_archived` | List accounts |
| GET | `/api/accounts/{id}` | - | Get account |
| POST | `/api/accounts` | - | Create account |
| PUT | `/api/accounts/{id}` | - | Update account (currency immutable) |
| PATCH | `/api/accounts/{id}/archive` | - | Archive / unarchive (archiving the currency's default hands the flag to the first active account in that currency; the response carries `new_default_account_id`, null when nothing moved) |
| PATCH | `/api/accounts/order` | - | Rewrite `display_order` for all active accounts (body `account_ids` must be a permutation of exactly the workspace's active accounts, else `400 account_order_mismatch`) |
| DELETE | `/api/accounts/{id}` | - | Delete a record-free account (the guard counts transactions, transfers, planned items and recurring rules) |
| GET | `/api/accounts/{id}/balance` | - | Computed balance |
| GET | `/api/accounts/{id}/usage` | - | Usage census: per-type record counts, balance, `can_delete` |

### Budgets, Periods, Categories, Category Budgets

Budget + period CRUD is admin+; categories and category-budget amounts are write (member+).

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET/POST | `/api/budgets` | List (`include_inactive`) / create budget (payload carries an ordered `currency_codes` set, max 10, first = default view; an omitted or empty list resolves to the workspace's main currency) |
| GET/PUT/DELETE | `/api/budgets/{id}` | Get / update (incl. `currency_codes` - an explicitly empty list is rejected with 422: a budget always plans in at least one currency) / delete budget |
| PATCH | `/api/budgets/{id}/archive` | Activate / deactivate budget |
| GET/POST | `/api/budgets/{id}/periods` | List / create period |
| GET | `/api/budgets/{id}/periods/current` | Current period (`date`) - materialized on demand |
| GET | `/api/budgets/{id}/periods/next` | Next period preview (newest end + 1, same clamp) - not materialized |
| PUT/DELETE | `/api/budgets/{id}/periods/{pid}` | Update / delete period |
| GET/POST | `/api/budgets/{id}/categories` | List (`include_archived`) / create category |
| PUT/PATCH/DELETE | `/api/budgets/{id}/categories/{cid}` | Update / archive / delete category |
| POST | `/api/budgets/{id}/categories/{cid}/merge` | Merge another category into this one (`source_category_id`): its transactions, items, planned transactions, recurring rules and favorites move here, same-(period, currency) planned amounts are summed, filter bookmarks' category id CSVs are rewritten, and the source is deleted; the response adds `merge_id` - the undo record's id, undoable for 24 hours |
| GET | `/api/budgets/{id}/categories/{sid}/merge-preview` | What merging this category into `into` (the target's id) would change: the five reference counts plus per-(period, currency) plan lines mirroring the merge's sum-or-move logic (member-visible read) |
| GET | `/api/budgets/{id}/categories/{cid}/usage` | What a delete would uncategorize (the same five counts) plus the category's planned amounts per period/currency - the delete sheet's feed (member-visible read) |
| GET | `/api/budgets/{id}/categories/{cid}/merges` | The undoable merges into this category (24-hour window), newest first, each with `undoable_until` (member-visible read) |
| POST | `/api/budgets/{id}/categories/merges/{mid}/undo` | Undo a merge within 24 hours of it: the source category is recreated (new id, old name and archived flag - a name taken since refuses the undo), recorded rows move back, bookmark rewrites and summed plans reverse, and the record is consumed |
| POST | `/api/budgets/{id}/categories/{cid}/move` | Move a category one slot up/down its budget's active ordering (write+) |
| GET | `/api/budgets/categories` | List categories across all of the workspace's budgets (filter pickers; `include_archived`) |
| GET | `/api/budgets/{id}/periods/{pid}/category-budgets` | List planned amounts |
| PUT | `/api/budgets/{id}/periods/{pid}/category-budgets` | Set a category's planned amount |
| DELETE | `/api/budgets/{id}/periods/{pid}/category-budgets/{cbid}` | Clear a planned amount |

### Transactions (write / member+)

| Method | Endpoint | Query Params | Description |
|--------|----------|--------------|-------------|
| GET | `/api/transactions` | `date_from`, `date_to`, `account_id`, `category_id[]`, `budget_id`, `tag_id[]`, `transaction_type[]`, `currency_code[]`, `search`, `amount_gte`, `amount_lte`, `ordering`, `page`, `page_size` | List transactions (paginated; `currency_code` filters by the transaction's stored own currency - account-less rows match their own - never the original-amount facet; `category_id`/`budget_id` OR-match the transaction's own category or any item's explicit category; `tag_id` OR-matches the transaction's tags - unknown ids match nothing) |
| GET | `/api/transactions/totals` | same filters + `group_by` | Totals grouped by `type`, `category`, `tag`, or `type,category` (`category` totals aggregate items by effective category; `tag` sums whole transaction amounts per (tag, currency) - a transaction with several tags counts once under each, untagged transactions form no group); accounts flagged `exclude_from_totals` drop out of the sums unless `account_id` names accounts, and the response reports the skipped rows as `left_out` |
| GET | `/api/transactions/export/` | `date_from`, `date_to`, `transaction_type` | JSON file export (honors only these filters - a single type at most) |
| GET/POST/PUT/DELETE | `/api/transactions[/{id}]` | - | Get / create / update / delete (optional account; own `currency_code`, derived from the account when omitted with an account set, required when account-less; adjustments always require an account; optional `note` - free text, full-replace: an absent or null note clears) |
| GET | `/api/transactions/frequent-descriptions` | `transaction_type[]`, `limit` | Frequent description suggestions; each group also carries its most recent transaction's `last_category_id` / `last_budget_id` / `last_account_id` / `last_amount` (max date, tiebreak max id; an archived category nulls the category AND budget ids, an archived account nulls its id; budget state never consulted) |
| GET/PUT | `/api/transactions/{id}/items` | - | List / replace-all line items (the replace body optionally carries `remainder_category_id` / `remainder_name` for the remainder row; omitted leaves it unchanged, an empty name resets it) |
| GET/POST/DELETE | `/api/transactions/{id}/attachments[/{aid}]` | - | List (metadata only) / upload / delete receipt attachments |
| GET | `/api/transactions/{id}/attachments/{aid}/download` | - | Download an attachment's stored file (any member role - bytes streamed via the API; 404 `file_missing` if the stored object is gone, 503 if storage is off) |
| GET | `/api/transactions/extraction/config` | - | Whether receipt extraction is configured |
| POST | `/api/transactions/{id}/attachments/{aid}/extract` | - | Queue extraction for an attachment |
| GET | `/api/transactions/{id}/attachments/{aid}/extraction` | - | Poll extraction state / result |
| GET | `/api/transactions/tags` | - | List the workspace's tags in name order (any role - tags are workspace-shared) |
| POST | `/api/transactions/tags` | - | Create a tag (case-insensitive unique name per workspace; optional palette-key `color`) (write+) |
| PUT/DELETE | `/api/transactions/tags/{id}` | - | Update / delete a tag (write+; deleting detaches it from every transaction) |

### Favorites (personal - any role, own rows only)

Favorites are one user's saved transaction templates (quick fills on the
create flow) - the bookmarks rule: every role, viewers included, manages only
its own rows. Account/category references are `SET_NULL`: deleting the
referenced record clears the reference instead of blocking.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/favorites` | List the current user's favorites in the workspace, position-ordered |
| POST | `/api/favorites` | Create a favorite (400 duplicate name; 404 unknown, foreign or archived account/category reference; amount must be positive when sent) |
| PUT | `/api/favorites/{id}` | Full-replace update of every editable field - an omitted key stores the schema default and clears it (`position` is not a member: order changes go through move) |
| POST | `/api/favorites/{id}/move` | Swap the favorite one slot (`direction` up/down; moving past the end is a no-op) |
| DELETE | `/api/favorites/{id}` | Delete the favorite |

### Notifications (personal - any role, own rows only)

Notifications are one user's reminders, spanning all their workspaces - the
bookmarks rule: every role, viewers included, manages only its own rows.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/notifications` | The user's newest reminders from every workspace they belong to (with the unread count; rows about a paid, skipped or rescheduled planned payment drop out of the list on their own) |
| GET | `/api/notifications/unread-count` | The bell's unread count |
| POST | `/api/notifications/read` | Mark the given reminders read (all of them when `ids` is left out) |
| GET | `/api/notifications/settings` | The user's reminder settings plus the limits each kind allows |
| PATCH | `/api/notifications/settings` | Update reminder settings (in-app/email per kind, the moments each kind fires at, remind-at time, timezone, muted workspaces; email needs a verified address) |

### Receipts (write / member+)

A stored receipt is a photo uploaded before any transaction exists: a Celery
task (`read_receipt`) reads it in the background and `POST .../confirm` turns
it into a transaction, moving the photo to that transaction's attachments.
Every endpoint needs a write role - a viewer gets `403` - and none of them
needs the parser: without `PARSER_URL` an upload is stored as `waiting` and
can still be saved by hand.

| Method | Endpoint | Query Params | Description |
|--------|----------|--------------|-------------|
| POST | `/api/receipts` | - | Upload a receipt photo (multipart `file`, 15 MB max; 201 with the stored receipt - `queued` when the parser is configured, else `waiting`; 400 for a wrong type or an oversized file, 503 when storage is off) |
| GET | `/api/receipts` | - | List open receipts (every state but `saved`), newest first, with `counts` per state; each row carries `possible_duplicate` |
| GET | `/api/receipts/{id}` | - | Get one receipt, saved ones included (`transaction_id` points at the transaction); an open receipt with a read result also carries `suggestions` (description, category, account and per-item categories from the workspace's history) and `duplicates` (up to three transactions with the same currency and absolute amount, dated within one day) |
| GET | `/api/receipts/{id}/file` | - | Download the stored photo (bytes streamed via the API; 404 `file_missing` once the receipt is saved or the stored object is gone, 503 if storage is off) |
| POST | `/api/receipts/{id}/retry` | - | Queue a new read (200 with the receipt as it stands; a saved receipt is returned unchanged) |
| POST | `/api/receipts/{id}/confirm` | - | Save as a transaction: the transaction create payload (so `items` ride along) plus an optional `remainder_category_id`; the photo becomes the transaction's attachment (`Idempotency-Key` honored; 201 with the transaction, also for a repeat) |
| DELETE | `/api/receipts/{id}` | - | Delete a receipt and its stored file (204) |

### Transfers (write / member+)

| Method | Endpoint | Query Params | Description |
|--------|----------|--------------|-------------|
| GET | `/api/transfers` | `date_from`, `date_to`, `account_id`, `counterparty`, `page`, `page_size` | List transfers (paginated; `account_id` matches either side, `counterparty` a person) |
| GET | `/api/transfers/people` | - | Everyone money was sent to or received from, latest first - one row per person and currency with all-time `sent`/`received` totals and `last_date` |
| GET | `/api/transfers/destinations` | - | Active accounts in the user's other workspaces where they may record money (write role there) - `account_id`, `account_name`, `currency_code`, `workspace_id`, `workspace_name`; ordered by workspace name then account |
| POST | `/api/transfers/between-workspaces` | - | Move money to an account in another workspace (write access in both): one row per workspace, linked; body `from_account_id` (here) + `to_account_id` (a destination) + `from_amount`/`to_amount`/`date`/`description` - `to_amount` follows the same rule as a plain transfer |
| PATCH | `/api/transfers/between-workspaces/{id}` | - | Change both halves at once (write access in both; the accounts stay): optional `from_amount`/`to_amount`/`date`/`description`; both amounts must agree when the halves share one currency |
| GET/POST/PUT/DELETE | `/api/transfers[/{id}]` | - | Get / create / update / delete transfer (create/update take one null account side + `counterparty` for a person); a `PUT` on a between-workspaces transfer is rejected (use the PATCH above), and a `DELETE` takes both halves unless the user lacks write access in the other workspace - then only this half goes |

### Planned Transactions (write / member+)

| Method | Endpoint | Query Params | Description |
|--------|----------|--------------|-------------|
| GET | `/api/planned-transactions` | `status`, `type[]`, `account_id`, `currency_code[]`, `start_date`, `end_date`, `include_overdue`, `ordering`, `page`, `page_size` | List (paginated; `type` filters income/expense/transfer - unknown values match nothing; `currency_code` filters by the planned transaction's own stored currency; `include_overdue=true` extends a `start_date` range back over every pending item dated before it - a no-op without `start_date`; each row carries `paid_amount`/`paid_currency_code`/`paid_date`/`paid_account_name`/`paid_category` from the record that paid it - the linked transaction, or the transfer on a transfer plan - null when unpaid or gone, plus the derived `is_overdue`; a transfer row adds `to_account_id`/`to_account_name`/`to_currency_code`/`counterparty` and `transfer_id` when paid) |
| GET | `/api/planned-transactions/totals` | `status`, `type[]`, `account_id`, `start_date`, `end_date`, `category_id[]`, `budget_id[]`, `currency_code[]`, `search`, `amount_gte`, `amount_lte`, `include_overdue`, `group_by` | Totals grouped by `currency` or `category` (`currency_code` filters by the planned transaction's own stored currency - unknown codes match nothing; the `type` filter and `include_overdue` match the list endpoint's); accounts flagged `exclude_from_totals` drop out of the sums unless `account_id` names accounts, and the response reports the skipped rows as `left_out` |
| GET | `/api/planned-transactions/export/` | `status`, `start_date`, `end_date` | JSON file export (honors only these filters) |
| GET/POST/PUT/DELETE | `/api/planned-transactions[/{id}]` | - | Get / create / update / delete (optional account - required on a transfer plan, where it is the side the money leaves, with the destination as `to_account_id` (another workspace account, differing from it) or `counterparty`, and no category; own `currency_code`, derived from the account when omitted with an account set, required when account-less; paying books in-request - a create with `status: 'done'` and an update of a pending item to `status: 'done'` both return with `transaction_id` set (`transfer_id` on a transfer plan: paying books a `Transfer` via `TransferService.create` to the plan's stored destination, never a transaction), the booking part of the request's transaction, so it works with the Celery worker stopped; an `Idempotency-Key` replay returns the stored row; a done item is read-only over PUT (name excepted) and reverting its status raises - unpay is the way back; pending to cancelled and back are plain field updates) |
| POST | `/api/planned-transactions/{id}/execute` | - | Execute (books in-request, response carries `transaction_id` - `transfer_id` on a transfer plan, where the booking is a `Transfer` to the plan's stored destination and the body takes no `category_id`; optional JSON body `payment_date` + `amount` + `to_amount` + `account_id` + `category_id`: an omitted date books on the plan's own `planned_date` or today when that is still ahead, an omitted amount books the planned amount with `payment_amount` left NULL - as planned, though only on an account in the plan's own currency: an override account in another currency requires an explicit amount, omitted account/category book on the plan's own; on a transfer plan `to_amount` (the amount received) is required when the destination account holds another currency - the rate is known only on the day; the overrides apply to the booking only - the plan's own values are never rewritten, a supplied amount is stored on `payment_amount` and booked instead; the booking carries the picked account's derived currency, the plan's own stored currency when account-less) |
| POST | `/api/planned-transactions/{id}/unpay` | - | Undo a payment: deletes the linked record - the transaction (attachment storage swept with it) or the booked transfer - and returns the item to pending with `payment_date`/`payment_amount` cleared; an item whose transaction or transfer row is already gone (FK `SET_NULL`) just becomes pending |
| POST | `/api/planned-transactions/{id}/restore` | - | Restore a cancelled item to pending (only cancelled items restore; replaces the frontend's old full-replace PUT for the cancel-undo action) |

### Recurring Transactions (write / member+)

Rules keep a window of `upfront_count` pending planned transactions materialized
ahead of today (`materialize_all` with an `end_date` materializes every remaining
occurrence); a daily materialization task (the nightly beat) tops the window up,
and creating or updating a rule - or adopting a planned row into one - also
generates inline.

| Method | Endpoint | Query Params | Description |
|--------|----------|--------------|-------------|
| GET | `/api/recurring-transactions` | `include_inactive` | List rules (non-paginated; active only by default, `include_inactive=true` also returns paused) |
| GET | `/api/recurring-transactions/forecast` | `start_date`, `end_date` | Forecast upcoming occurrences of the workspace's active rules over the range (read-only projection of the schedules - no rows created, no generation pointers moved; each rule contributes from its next unmaterialized occurrence through the range's end and its own end date; dates already holding a planned item from the same rule are skipped; paused and ended rules forecast nothing; the range spans at most 62 days - a longer one answers 400 `calendar_range_too_long`) |
| POST | `/api/recurring-transactions` | - | Create (the window materializes immediately; `adopt_planned_id` in the payload adopts an existing pending planned transaction as the first occurrence instead of duplicating it) |
| GET | `/api/recurring-transactions/{id}` | - | Get a rule (schedule grammar: `interval_kind` x `interval_count` anchored at `start_date`, optional `end_date`, `upfront_count` materialization window + `materialize_all`, `is_active` pause flag) |
| PUT | `/api/recurring-transactions/{id}` | - | Update (full-replace; `is_active` rides the payload - omitted it re-activates a paused rule, `false` pauses; edits are future-only, already-materialized pending rows untouched) |
| DELETE | `/api/recurring-transactions/{id}` | `delete_pending` | Delete (`delete_pending=true` also deletes the rule's linked pending planned rows; done/cancelled rows always survive) |

### Column Sorting (`ordering`)

Transaction and planned-transaction list endpoints accept an optional `ordering`
parameter, validated against a per-endpoint allowlist (regex); anything else returns
`422`. Prefix a field with `-` for descending (ascending is the default). A
deterministic id tiebreaker is always appended so pagination stays stable.

| Endpoint | Sortable fields | Default |
|----------|-----------------|---------|
| `GET /api/transactions` | `date`, `description`, `amount`, `type`, `category__name`, `account__name`, `currency__code` | `-date` |
| `GET /api/planned-transactions` | `name`, `amount`, `status`, `planned_date`, `type`, `category__name`, `account__name`, `currency__code` | `planned_date` |

### Reports

| Method | Endpoint | Query Params | Description |
|--------|----------|--------------|-------------|
| GET | `/api/reports/budget-summary` | `budget_id`, `period_id` | Planned vs actual per category (actuals aggregate items by effective category; accounts flagged `exclude_from_totals` are in no figure - actuals, scheduled, expected income and the outside-budget numbers) |
| GET | `/api/reports/budget-history` | `budget_id`, `limit` | Planned vs actual totals per currency for the budget's most recent periods (oldest first; `limit` 1-24, default 6; accounts flagged `exclude_from_totals` are in no total) |
| GET | `/api/reports/current-balances` | `include_archived` | Balances per account + per-currency totals (accounts flagged `exclude_from_totals` stay in `accounts` with their balance but are summed into a separate `excluded_totals` map instead of `totals`); each account row also carries `reserved`/`incoming`/`available` - what records dated after today take, bring, and leave free - and the response adds `reserved_totals`, per currency what those records claim from the accounts counted in `totals`, netting out same-currency transfers between counted accounts |
| GET | `/api/reports/balance-history` | `months` | Month-end balance per account + per-currency totals, oldest first, ending with the current month (`months` 1-36, default 12; archived accounts and `exclude_from_totals` accounts are omitted entirely); counted up to today, so records dated after today stay out of every month, the current one included |
| GET | `/api/reports/cash-flow` | `months` | Monthly income/spending/net per currency, oldest first, ending with the current month - its row carries `days_counted` because the month is partial until it ends (`months` 1-24, default 6; accounts flagged `exclude_from_totals` are in no figure; figures stay in their own currency, never converted) |
| GET | `/api/reports/period-pace` | `budget_id`, `period_id`, `compare` | Spending pace for one budget period: cumulative actuals per day per currency - accounts flagged `exclude_from_totals` are in no figure - plus an optional comparison series (`compare` `previous`/`last_year`/`none`, default `previous`; a missing comparison period returns `comparison_period` null with every `compare_cumulative` null, not an error) |
| GET | `/api/reports/home-attention` | - | Home attention counts only, no rows: `uncategorized_count` (current calendar month's expenses with no category on themselves or any item), `overdue_planned_count`, `last_transaction_date`, `receipts_to_check` |
| GET | `/api/reports/calendar` | `start_date`, `end_date`, `layers`, `per_day`, `account_id`, `category_id`, `currency_code` | The calendar grid over the range (at most 42 days - a longer one answers 400 `calendar_range_too_long`): per-day entries of the selected `layers` (any of `transactions`, `transfers`, `planned`, `forecast`; default all but transfers - unknown names ignored), each day capped at `per_day` entries (1-50, default 4) with `more` counting the rest, plus per-currency day totals and a whole-range summary; the list-filter params mirror the list endpoints, so a day's spent equals the Transactions list total for the same day and filters; figures stay in their own currency (balance adjustments and planned transfers appear as entries but count in no total - moved money is neither spent nor received - and a paid planned item appears only as its transaction, or as its transfer for a transfer plan; rows on accounts flagged `exclude_from_totals` also stay as entries but count in no figure unless `account_id` names accounts) |

## Import/Export

### Full Data Export/Import (GDPR Portability)

`GET /api/users/me/export` produces a JSON export of all the user's
workspaces (accounts, budgets with their ordered currency sets, periods,
categories, category budgets, transactions with line items + attachments,
open (unsaved) receipts with their photos, transfers, planned transactions,
recurring transaction rules, workspace-shared tags (name-referenced; the
transaction rows carry `tag_names`), plus the member's personal rows:
bookmarks, favorites, per-workspace view settings and the reminder settings
(`notification_settings` - the reminder rows themselves are derived and not
exported)). Appearance keys ride
beside the names (workspace icon/color, category color/icon/display_order).

`POST /api/users/me/import` takes the export as a file upload and restores it
(same-system restore). Receipt
attachments and open (unsaved) receipts - photos as base64, with their read
result - are recreated when object storage is configured; a restored receipt is
`ready` when the export carries a result for it and `waiting` otherwise. The
`notification_settings` block restores with the import (unusable values keep
the current ones); reminders themselves are never imported - the app makes
them again from the restored settings.
- **Conflict strategy**: `rename` (default) renames duplicate workspaces; `skip` skips them.
- **Response**: counts of imported records plus any renamed workspaces and per-row
  `skipped.errors` entries. Restored receipts are counted only service-side:
  the API response's count schema omits `imported_receipts`.
- **Malformed currency rows**: an enabled currency, account, budget currency, or
  category budget row whose `code`/`currency_code` is missing or empty is skipped with
  a per-row error in the response (the rest of the import proceeds) instead of failing
  the whole import.
- **Malformed transaction and recurring rows**: a transaction whose `type` is missing
  or not a valid choice, or a recurring rule whose `interval_count` is not an integer
  in 1-32767, whose `upfront_count` is not an integer in 1-24, or whose `end_date` is
  before its `start_date`, is skipped with a per-row error in the response (the rest
  of the import proceeds) instead of failing the whole import.

## Testing

### Running Tests

```bash
# Run all tests
pytest

# Run specific app tests
pytest transactions/tests.py

# Run with coverage
pytest --cov=. --cov-report=html

# Run verbose output
pytest -v
```

### Test Utilities

**APIClientMixin** - Provides HTTP client helpers:
```python
class MyTestCase(APIClientMixin, TestCase):
    def test_something(self):
        self.get('/api/endpoint', **self.auth_headers())
        self.assertStatus(200)
```

**AuthMixin** - Sets up authenticated user with workspace:
```python
class MyTestCase(AuthMixin, TestCase):
    def test_something(self):
        # User and workspace auto-created
        response = self.client.get('/api/endpoint')
```

## Setup

### Prerequisites

- Python 3.13+
- PostgreSQL 14+
- [uv](https://github.com/astral-sh/uv) for fast Python package management

### Installation

```bash
# Create virtual environment with uv
uv venv

# Activate virtual environment
source .venv/bin/activate  # On macOS/Linux
# or
.venv\Scripts\activate     # On Windows

# uv sync with pyproject.toml
uv sync
```

### Environment Variables

Copy `example.env` to `.env` and configure:

```bash
cp example.env .env
```

Required variables:
```bash
POSTGRES_DB=finances_db
POSTGRES_USER=finances_user
POSTGRES_PASSWORD=finances_pass
POSTGRES_HOST=localhost
POSTGRES_PORT=5432
REDIS_URL=redis://localhost:6379
SECRET_KEY=your-secret-key-here
JWT_SECRET_KEY=your-jwt-secret-key-here
JWT_ACCESS_TOKEN_EXPIRE_MINUTES=60
JWT_REFRESH_TOKEN_EXPIRE_DAYS=7
DEMO_MODE=false
```

Default UI language settings (optional; values are validated against the registry in `common/languages.json` - see [docs/i18n.md](../docs/i18n.md)):
```bash
DEFAULT_LANGUAGE=en       # UI language for new users
DEFAULT_NUMBER_FORMAT=en  # number/date formatting style for new users (en or eu separators)
```

Email delivery (optional; `EMAIL_MODE` selects the backend and an unrecognized value fails at startup):
```bash
EMAIL_MODE=       # 'console', 'file', or 'smtp'; empty = legacy auto (EMAIL_HOST set -> smtp, else console)
EMAIL_FILE_PATH=  # 'file'-mode output dir (default backend/sent-emails/, gitignored; one .log file per email)
EMAIL_HOST=       # SMTP server for smtp mode (plus EMAIL_PORT, EMAIL_HOST_USER, EMAIL_HOST_PASSWORD, EMAIL_USE_TLS)
```

Legal document operator settings (optional, customize for your deployment):
```bash
LEGAL_OPERATOR_NAME=Your Company Name    # Company or individual name
LEGAL_OPERATOR_TYPE=company              # 'company' or 'individual'
LEGAL_CONTACT_EMAIL=legal@example.com    # Contact email
LEGAL_CONTACT_ADDRESS=                   # Physical address (optional)
LEGAL_JURISDICTION=Your Jurisdiction     # Legal jurisdiction
```

These settings customize the operator information in the Privacy Policy and Terms of Service pages. Supports both companies and individuals as data controllers (GDPR compliant).

### Legal Documents

The database is the runtime source of truth for legal documents. Templates serve as a one-time seed.

```bash
# Seed legal documents from templates (idempotent)
python manage.py seed_legal_documents

# Force update even if version matches
python manage.py seed_legal_documents --force
```

For self-hosted deployments, you can also edit legal documents directly via Django Admin at `/admin/core/legaldocument/`. Old versions are preserved for GDPR audit trail.

### Database Setup

```bash
# Run migrations
python manage.py migrate

# Seed the global ISO 4217 currency catalog (idempotent)
python manage.py seed_currencies

# Create superuser (optional, for admin access)
python manage.py createsuperuser
```

### Running the Server

```bash
python manage.py runserver
```

API will be available at `http://127.0.0.1:8000/api`

Interactive docs at `http://127.0.0.1:8000/api/docs`

## Docker Support

A Dockerfile is provided for containerized deployment. The image includes an entrypoint script that automatically runs database migrations, seeds the currency catalog and legal documents, compiles the gettext translation catalogs (`compilemessages`; the image installs gettext), and (when `USE_S3_STORAGE=true`) initializes storage buckets and collects static files before starting the server:

```bash
# Build image
docker build -t finances-backend .

# Run the server (migrations and seeding happen automatically)
docker run -p 8000:8000 --env-file .env finances-backend
```

The entrypoint uses `exec "$@"` to hand off PID 1 to uvicorn, ensuring proper signal handling for graceful shutdowns.

To run one-off commands without the entrypoint (e.g., a Django management command):

```bash
docker run --rm --entrypoint "" --env-file .env finances-backend python manage.py shell
```

## Admin Access

Access Django Admin at `http://127.0.0.1:8000/admin`

Login with superuser credentials created via `createsuperuser`.

All models are registered with admin interfaces for easy data management.
