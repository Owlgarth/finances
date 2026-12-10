---
name: data-deletion-gdpr
description: Model relationship map, deletion ordering (SET_NULL orphans, PROTECT chains), GDPR delete/export rules, import versioning, and the legal document workflow for Owlgarth Finances. Use when adding or removing models or stored or exported fields, changing FKs or on_delete, touching delete_account/export_all_data/import_all_data, or editing the privacy policy or terms.
---

# Data Deletion & GDPR Rules

## Model Relationships Reference (account-based model)

| Parent | Child | FK Field | on_delete | related_name |
|--------|-------|----------|-----------|-------------|
| Workspace | WorkspaceCurrency | `workspace` | CASCADE | `enabled_currencies` |
| Workspace | Account | `workspace` | CASCADE | `accounts` |
| Workspace | Budget | `workspace` | CASCADE | `budgets` |
| Workspace | Tag | `workspace` | CASCADE | `tag_set` |
| Workspace | TransactionFavorite | `workspace` | CASCADE | `transactionfavorite_set` |
| WorkspaceCurrency | Currency (catalog) | `currency` | PROTECT | - |
| Account | Transaction | `account` (nullable) | **PROTECT** | `transactions` |
| Account | Transfer (from/to) | `from_account`/`to_account` | **PROTECT** | `transfers_out`/`_in` |
| Account | PlannedTransaction | `account` (nullable) | **PROTECT** | `planned_transactions` |
| Account | TransactionFavorite | `account` (nullable) | SET_NULL | `favorites` |
| Category | TransactionFavorite | `category` (nullable) | SET_NULL | `favorites` |
| User | TransactionFavorite | `user` | CASCADE | `favorites` |
| Currency (own, stored) | Transaction | `currency` | **PROTECT** | `transactions` |
| Currency (own, stored) | PlannedTransaction | `currency` | **PROTECT** | `planned_transactions` |
| Budget | Category | `budget` | CASCADE | `categories` |
| Budget | Period | `budget` | CASCADE | `periods` |
| Period | CategoryBudget | `period` | CASCADE | `category_budgets` |
| Transaction | TransactionItem | `transaction` | CASCADE | `items` |
| Transaction | TransactionAttachment | `transaction` | CASCADE | `attachments` |
| Transaction | Tag (M2M) | `tags` | - (M2M, through rows CASCADE both sides) | `transactions` |

Transactions and planned transactions may be account-less (nullable `account`) but always
carry their own mandatory `currency` FK - account-less rows PROTECT nothing on the account
side but still pin their currency row. `SET_NULL` references (the favorite's nullable
account/category) never join the deletion ordering - they clear instead of blocking, so
`delete_workspace_financial_records` stays untouched by them.

## PROTECT Chains Must Be Deleted in Dependency Order

Accounts are **PROTECT**-referenced by transactions, transfers, and planned
transactions; catalog currencies are PROTECT-referenced by accounts, category
budgets, and workspace enablements. Deleting out of order raises an
`IntegrityError`. The single source of truth is
`common/services/base.py::delete_workspace_financial_records`, which deletes:

```
transfers → transactions → planned_transactions → category_budgets
  → categories → budgets (cascades periods) → accounts
  → workspace-currency enablements → workspace-custom currency rows
```

Global catalog currencies are shared and never deleted; only workspace-custom
`Currency` rows are removed, and only after everything referencing them is gone.

**Deletion safety under new FK shapes is verified by ORDER, not by code** - transactions
and planned transactions are deleted before accounts and before the custom-currency sweep,
so neither the nullable-account PROTECT nor the transaction/planned-currency PROTECT can
fire (account-less rows protect nothing on the account side but still pin their currency).
Pin ordering invariants like these with a test even when the production code did not change
in the task that noticed them - the pin is what makes the NEXT FK change provable.

> **When adding a new model that PROTECT-references accounts or currencies**:
> add it to `delete_workspace_financial_records` in the correct order, and to
> `UserService.delete_account()` / `export_all_data()` per the GDPR rules below.

## Storage Objects Are Not Cascaded

`TransactionAttachment` rows cascade with their transaction, but the **files in
S3 do not**. The workspace-wide sweep in `delete_workspace_financial_records` is
collect-then-delete: the keys are read while the rows still exist
(`AttachmentService.storage_keys_for_transactions(qs)` plus
`ReceiptService.storage_keys_for_workspace(workspace_id)` - after the row deletes
the keys are unreachable), and the deletion is registered with
`transaction.on_commit`, so it fires only when the caller's transaction commits
(`_delete_workspace_storage_objects` logs failures, never raises - a post-commit
storage failure cannot fail an already-successful operation). Deleting inside the
transaction let an abort (e.g. a deadlock against a receipts confirm) roll the rows
back after the objects were gone - a retry found no files. The single-transaction
delete paths still sweep inline before the row delete via
`AttachmentService.delete_storage_for_transactions(qs)` - they have no wide
transaction worth protecting. Any new model that owns stored objects joins the
collect-then-delete sweep.

## Defense-in-Depth Deletion in `delete_account`

Even models with `on_delete=CASCADE` should be explicitly deleted in the shared deletion core, `UserService._delete_account_core()` - the body `delete_account()` runs after its password check, and the one the `cleanup_probe_users` management command reuses (it cannot password-check and sends no email) - before `user.delete()`. This keeps the flow robust if it's refactored to not delete the User row directly, and makes cleanup order auditable across both entry points:

```python
UserTwoFactor.objects.filter(user=user).delete()  # CASCADE handles this, but explicit for defense-in-depth
user.delete()
```

> **When adding a new model owned by User**: Explicitly delete it in `_delete_account_core()` regardless of `on_delete` behavior.

## GDPR Rules

**When adding or removing a Django model**, always check `backend/users/services.py`:

- `UserService.delete_account()` - ensure the new model's rows are deleted (or cascade correctly) before parent objects are removed. `on_delete=PROTECT` fields must be deleted in dependency order; otherwise account deletion raises an `OperationalError`.
- `UserService.export_all_data()` - include the new model's data in the JSON export (GDPR Art. 20). Export only non-sensitive fields (e.g., `is_enabled`, `created_at`, `last_used_at`). Never include secrets, encrypted values, or hashed tokens. Normalize nullable string fields with `or None` (e.g., `user.pending_email or None`) for cleaner JSON.
- **Optional export sections encode absence by SHAPE: `[]` for list sections, `None` for dict sections.** A list-valued optional section emits `[]` when empty while a dict-valued one emits `None` when no row exists (the `member_settings` preferences idiom) - mixing the forms makes absence detection asymmetric on the import side. Additive key, no `export_version` bump, `.get()` on the import side.

**CASCADE is not a data-classification statement.** `on_delete=CASCADE` to user/workspace is a storage-cleanup concern - a model can cascade with its owner yet be deliberately excluded from `export_all_data()`/`import_all_data()` as a transient operational record (e.g. the idempotency-key dedup map). For such models, verify no export/import path picked them up: `grep -rn <Model> backend/users/ backend/common/services/` must return nothing.

## Import Version Compatibility

The main `import_all_data` handles the current **v3.0** export only (same-system
restore). Legacy v1/v2 exports from before the account-based redesign go through a
separate endpoint, `POST /users/import-legacy` (`LegacyImportService`), which
converts the old shape - symbol→ISO currencies, `Main <CODE>` accounts,
exchanges→transfers, linked-transaction dedup, opening-balance solving - and returns
a per-workspace verification report.

When adding new fields to the v3 export format:
1. Update `export_all_data()` (the `_export_workspace_v3` helper) to include the field.
2. Update `import_all_data()` to read it with a sensible default for older v3 files - always via `data.get('field', default)`, never `data['field']`, since older exports predate the key and would `KeyError`:

   ```python
   Account.objects.create(
       ...,
       is_default_for_currency=acc_data.get('is_default_for_currency', False),
   )
   ```

3. Attachments travel as base64 in the export; items travel inline on each
   transaction. Keep both round-tripping when you touch the transaction export.
4. Bump `export_version` only for **breaking** changes (renames, type changes, semantic shifts). An additive field with a safe default (e.g. a new boolean defaulting to `False`) does **not** bump the version - an older reader ignores the new key; a newer reader handles its absence.

**A nullable FK reference in an import row is a two-branch contract, not one.** `account = account_map.get(name) if name else None` imports the row account-less when the name is missing OR explicitly null (`.get()` returns `None` either way - the two shapes behave identically), while a NON-null unresolvable name still skips the row with an error - the file references an account the export lacks, a different failure class from a deliberate account-less row.

**Guard malformed-row inputs BEFORE calling resolvers that write.** `_resolve_import_currency(workspace, None)` would attempt `Currency.objects.create(code=None)` inside the import's atomic block - a 500 and a full rollback for one malformed row. The skip-with-error guard mirrors the adjacent unknown-account branch; only hand-edited files can reach it (well-formed exports always carry the code), but the guard keeps one bad row from destroying the whole import. Skip messages follow the report's uniform shape - `_('%(name)s: ...') % {'name': workspace_name}`, one interpolated value (the workspace name), entity type in the description - so every skip reason reads alike; new guards match it.

**An import enum guard never hashes the file value.** Test membership against a hoisted tuple of the choice VALUES (`tuple(value for value, _label in <Model>.CHOICES)`) or isinstance-check first - never `not in dict(<Model>.CHOICES)`, a set, or any construct that hashes the raw value: a hand-edited list/dict `type`/`status` raises TypeError inside the atomic block (500 + full rollback, the exact failure class the guard exists to prevent), and `dict(CHOICES)` membership looks idiomatic while passing every bogus-string test.

**A hand-edited value that violates a DB check constraint DEGRADES - coerced to the nearest valid value - rather than skipping the row.** A `materialize_all=true` row without `end_date` would fire the `recurring_materialize_all_requires_end` constraint inside `import_all_data`'s single atomic block and roll back every workspace in the file for one bad row; coercing the bit (`materialize_all=rt_data.get('materialize_all', False) and rt_data.get('end_date') is not None`) imports the rule and loses only the unrepresentable flag. The split against the skip-with-error guard above: an unresolvable reference makes the row meaningless (skip it), a single unrepresentable bit does not (coerce it - the category-resolution precedent).

**Guard the step value before any bounded walk over file data.** A generation/validation walk whose advancement depends on a file-supplied value (interval counts, step sizes) gets that raw value guarded first - int, not bool (an int subclass that would pose as 1), >= 1 - with the skip-plus-report line: a `0` step never advances, an infinite loop that HANGS the import with no atomic recovery (worse than a rollback), and a string `"2"` raises TypeError past the walk's narrow except.

**A dropped export key needs no version bump when old files still import.** The importer simply stops reading the dead key and raw dicts tolerate extras, while `.get()` defaults cover the new fields on pre-change files (`lead_days` -> `upfront_count`/`materialize_all`). Pin that tolerance in the round-trip tests with one deliberately stale payload key (a legacy `'lead_days': 4` line) - the one sanctioned place a dead-name census grep finds a hit.

**Importers re-enter data invariants through the owning service's single-writer helper - never re-implement the math in the import path.** The v3 importer and the legacy restore loop both call `TransactionService._normalize_coverage(trans)` after their item creates instead of trusting the file's derived rows: a second implementation of a coverage rule drifts from the service's, and a hand-edited file's derived rows are exactly what the invariant exists to correct. Call it unconditionally where the owning service's create path does - the helper's own early-returns (adjustments) absorb the rows a call-site gate would duplicate.

**Import restores rows via `Model.objects.create` directly - never through the owning service's `create()` - while invariants re-enter through that service's pure helpers (the rule above).** A service create that fires side effects (recurring-rule create sync-generates its first occurrence) would re-trigger that work during import and duplicate rows the export already carries; row restoration is plain `objects.create` field-by-field with `.get()` defaults. The split is what is called: side-effect-free helpers yes, side-effecting service flows no. When the entity carries a generator watermark (a "generated up to" pointer like `RecurringTransaction.last_generated_date`), it must round-trip verbatim: a lost (NULL) pointer reads as "never generated", so the first materialization run after import re-generates occurrences the source system already produced - and their materialized rows imported as ordinary rows, so no constraint dedups them.

**An optional preference section imports only when the normalized payload still carries information.** Normalize through the owning service's side-effect-free pure helper, restore via `objects.create`, and gate the create on any-facet-non-null: an all-null normalized blob is zero information - the member's next read materializes fresh defaults via get_or_create, so importing such a row just occupies the unique (user, workspace) constraint with a no-preference row for no reason. When the section's enums are plain wire strings (no entity ids), the blob rides VERBATIM with no id translation - the read path normalizes anyway, and export-side normalization would blur "what the user saved" into "what the server would return". An absent/null/non-dict payload is not an error: never append a `skipped['errors']` entry for it, and add no counts key (the `bookmark_visible_limit` restore is the no-count precedent).

**A typed-arithmetic field needs `refresh_from_db()` after `objects.create` only when the import source supplies it as a string.** A JSON-round-tripped export carries `amount` as a string, and `Transaction.objects.create(amount='5.00')` keeps the raw `str` on the in-memory instance (Django coerces only on the DB round-trip) - later in-memory Decimal arithmetic on it crashes. Reload before calling the helper. The inverse is equally deliberate: a locally-built Decimal needs no reload - state the field's type provenance wherever the reload is skipped. A fresh post-create instance has no unsaved state, so the usual mid-update `refresh_from_db` caution does not apply.

**Child entities resolve through the SAME entity map the parent row used, scoped to the RESOLVED parent.** Item categories resolve via the transaction row's `category_map`, keyed by the resolved transaction category's budget - a transaction whose category failed resolution leaves its items NULL-inherit (the create-path rule), and a cross-budget name self-heals to NULL-inherit plus one skip error while the row still imports (the unknown-account mirror).

## Legal Documents

**When adding new data fields, processing purposes, or third-party integrations**, update the legal pages:
- `backend/core/templates/legal/privacy-policy.md` - reflect new data collected or how it is used
- `backend/core/templates/legal/terms-of-service.md` - reflect new features or usage rules

These files use Django template syntax with variables from environment settings:
- `{{ operator_name }}` - Company or individual name (LEGAL_OPERATOR_NAME)
- `{{ contact_email }}` - Contact email (LEGAL_CONTACT_EMAIL)
- `{{ jurisdiction }}` - Legal jurisdiction (LEGAL_JURISDICTION)
- `{% if is_individual %}...{% endif %}` - Conditional for individuals vs companies

After editing, bump the `version` in the YAML frontmatter to trigger re-consent prompts.

**Every template version bump forces a test-payload sweep across four files.** Register-schema validators compare `accepted_terms_version`/`accepted_privacy_version` against the ACTIVE DB version (registration validates, it does not "only record"), and the session conftest seeds legal docs from the templates - so a 2.2 -> 2.3 bump turns every registration-carrying test red until the payloads follow. Sweep `users/tests/test_consent.py`, `core/tests/test_auth.py` (~17 payloads), `core/tests/test_email_verification.py`, and `currencies/tests.py` in the same commit as the bump (precedent: the 2.3 bump commit updated exactly those four). Failing to sweep ships a red suite; trusting a spec that claims registration "only records" the version ships the same red suite one review later.

**Deploying legal document updates**: The database is the runtime source of truth. After bumping template versions, run:

```bash
python manage.py seed_legal_documents          # Seeds from templates if version changed
python manage.py seed_legal_documents --force  # Force update even if version matches
```

Alternatively, use Django admin to create/edit `LegalDocument` records directly.
