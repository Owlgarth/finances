# GDPR Compliance Documentation

This directory contains documentation for Owlgarth Finances' GDPR compliance implementation.

## Documents

| Document | Description |
|----------|-------------|
| [Data Processing Records](./data-processing-records.md) | Article 30 records of processing activities |
| [Breach Notification Process](./breach-notification-process.md) | Articles 33/34 incident response procedures |
| Privacy Policy | Available at `/privacy` in the application |
| Terms of Service | Available at `/terms` in the application |

## Technical Implementation

### Consent Management (Articles 6, 7)

- **Model:** `UserConsent` in `backend/users/models.py`
- **Service:** `UserService.record_consent`, `withdraw_consent`, `get_active_consents` in `backend/users/services.py`
- **Endpoints:**
  - `GET /api/users/me/consents` - list active consents
  - `POST /api/users/me/consents` - grant consent
  - `DELETE /api/users/me/consents/{type}` - withdraw consent
- **Registration:** Consent is recorded during user registration (`backend/core/api.py`)
- **Invitation accept:** Consent is recorded when an invited address accepts the invitation and gets a new account (`WorkspaceInvitationService.accept` in `backend/workspaces/services.py`, validated against the active document versions); accepts by a signed-in user of an existing account record none
- **Frontend:** Checkbox on `/register` page requiring acceptance before account creation; the invitation-accept page requires the same acceptance before it submits

### Right to Erasure (Article 17)

- **Service:** `UserService.delete_account` in `backend/users/services.py`
- **Endpoints:**
  - `GET /api/users/me/deletion-check` - pre-deletion impact summary
  - `DELETE /api/users/me` - permanently delete account (requires password)
- **Frontend:** Delete Account section in Settings → Danger zone
- **Cascade behavior:**
  - Solo-owned workspaces: fully deleted with all budget data
  - Shared workspace memberships: membership removed, workspace data preserved
  - `created_by`/`updated_by` on financial records: set to NULL (anonymized)
  - `UserConsent` records: retained with `user=NULL` for GDPR audit trail

### Right to Access & Portability (Articles 15, 20)

- **Service:** `UserService.export_all_data` in `backend/users/services.py`
- **Endpoint:** `GET /api/users/me/export` - downloads JSON file with all personal data
- **Rate limit:** 3 exports per hour
- **Frontend:** Export button in Settings → Data section
- **Includes:** Profile, preferences, consents, all workspace/budget/transaction data,
  and the reminder settings (`NotificationSettings`: per-kind rules, remind-at time,
  timezone, muted workspaces). The reminder rows themselves (`notifications`) are not
  exported - they are derived rows the app makes again while their condition still holds

### Data Import (Portability)

Users can restore data from a previously exported JSON file:

- **Service:** `UserService.import_all_data` in `backend/users/services.py`
- **Endpoint:** `POST /api/users/me/import` - imports all data from an export file
  upload (size capped by `DATA_IMPORT_MAX_MB`, default 200 MB)
- **Frontend:** Import Data button in Settings → Data section
- **Version support:** only files of the current `EXPORT_VERSION`; every change of the file's content raises it
- **Conflict handling:** Duplicate workspace names are renamed automatically (or skipped)
- **Malformed currency rows:** An enabled currency, account, budget currency, or category
  budget row whose `code`/`currency_code` is missing or empty is skipped with a per-row
  error in `skipped.errors` - the rest of the import proceeds
- **Malformed transaction and recurring rows:** A transaction whose `type` is missing or
  not a valid choice, or a recurring rule with an `interval_count` outside 1-32767, an
  `upfront_count` outside 1-24, or an `end_date` before its `start_date`, is skipped with
  a per-row error in `skipped.errors` - the rest of the import proceeds
- **Transfers between workspaces:** each half of a cross-workspace transfer exports as
  its own one-sided row carrying a `link_ref` that is equal on both halves; the import
  connects the two sides again when both workspaces are in the file. A half whose other
  workspace is not in the file still imports, unlinked, and keeps `is_cross_workspace`
- **Reminder settings:** the export's `notification_settings` block restores with the
  import (timezone, remind-at time, per-kind rules, muted workspaces by name); the
  reminders themselves are never imported - the app makes them again from the restored
  settings
- **Response:** Returns counts of imported records and any skipped/renamed items

### Public-Facing Pages

- `/privacy` - Privacy Policy
- `/terms` - Terms of Service

Legal documents are served from the database. Templates serve as a one-time seed.

| Variable | Description |
|----------|-------------|
| `LEGAL_OPERATOR_NAME` | Company or individual name |
| `LEGAL_OPERATOR_TYPE` | `'company'` or `'individual'` |
| `LEGAL_CONTACT_EMAIL` | Contact email address |
| `LEGAL_CONTACT_ADDRESS` | Physical address (optional) |
| `LEGAL_JURISDICTION` | Legal jurisdiction |

To update policies:

**Option 1: Edit templates and reseed**
1. Edit the markdown file in `backend/core/templates/legal/`
2. Bump the `version` in YAML frontmatter
3. Run `python manage.py seed_legal_documents`
4. Users with old versions will be prompted to re-consent

**Option 2: Django Admin (self-hosted)**
1. Open `/admin/core/legaldocument/`
2. Add new record with updated content
3. Check `is_active` and save (previous version auto-deactivates)

## Data Subject Rights Summary

| Right | Implementation |
|-------|---------------|
| Access (Art. 15) | `/api/users/me/export` |
| Rectification (Art. 16) | `/api/users/me` (PATCH) |
| Erasure (Art. 17) | `/api/users/me` (DELETE) |
| Portability (Art. 20) | `/api/users/me/export` (JSON download) |
| Data Import | `/api/users/me/import` (export file upload) |
| Withdraw Consent (Art. 7) | `/api/users/me/consents/{type}` (DELETE) |
