"""Tests for GDPR v3 data import (same-system restore).

The main import handles v3 only; legacy v1/v2 files go through the legacy
import endpoint (B11). These tests cover v3 version gating, conflict
strategies, hierarchy restore, and the export→wipe→import round-trip.
"""

import base64
from datetime import date
from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone

from accounts.factories import AccountFactory
from accounts.models import Account
from bookmarks.factories import BookmarkFactory
from bookmarks.models import Bookmark
from budgeting.factories import BudgetFactory, PeriodFactory
from budgeting.models import Budget, BudgetCurrency, CategoryBudget, Period
from budgeting.services import PeriodService
from categories.factories import CategoryFactory
from categories.models import Category
from common.tests.mixins import APIClientMixin, AuthMixin
from currencies.models import WorkspaceCurrency
from currencies.services import CurrencyCatalogService
from favorites.factories import TransactionFavoriteFactory
from favorites.models import TransactionFavorite
from planned_transactions.factories import PlannedTransactionFactory, RecurringTransactionFactory
from planned_transactions.models import PlannedTransaction, RecurringTransaction
from planned_transactions.services import RecurringTransactionService
from transactions.factories import TagFactory, TransactionFactory, TransactionItemFactory
from transactions.models import ReceiptCapture, Tag, Transaction, TransactionAttachment
from transfers.factories import TransferFactory
from users.services import UserService
from workspaces.factories import UserWorkspaceSettingsFactory, WorkspaceFactory, WorkspaceMemberFactory
from workspaces.models import UserWorkspaceSettings, Workspace
from workspaces.services import UserWorkspaceSettingsService

User = get_user_model()


class V3ImportGatingTests(AuthMixin, TestCase):
    """Version gating and workspace conflict strategies."""

    def _make_import_input(self, data, workspaces=None, conflict_strategy='rename'):
        from core.schemas import FullImportIn

        return FullImportIn(data=data, workspaces=workspaces, conflict_strategy=conflict_strategy)

    def _minimal_v3(self, name='Imported Workspace', **ws_extra):
        ws = {'workspace_name': name, 'enabled_currencies': [], 'accounts': [], 'budgets': []}
        ws.update(ws_extra)
        return {'export_version': '3.0', 'workspaces': [ws]}

    def test_import_rejects_v2(self):
        from common.exceptions import ValidationError

        with self.assertRaises(ValidationError):
            UserService.import_all_data(self.user, self._make_import_input({'export_version': '2.0', 'workspaces': []}))

    def test_import_rejects_v1(self):
        from common.exceptions import ValidationError

        with self.assertRaises(ValidationError):
            UserService.import_all_data(self.user, self._make_import_input({'export_version': '1.0', 'workspaces': []}))

    def test_import_accepts_v3(self):
        result = UserService.import_all_data(self.user, self._make_import_input(self._minimal_v3()))
        self.assertEqual(result['imported_workspaces'], 1)

    def test_import_skip_strategy(self):
        UserService.import_all_data(self.user, self._make_import_input(self._minimal_v3()))
        result = UserService.import_all_data(
            self.user, self._make_import_input(self._minimal_v3(), conflict_strategy='skip')
        )
        self.assertEqual(result['imported_workspaces'], 0)
        self.assertIn('Imported Workspace', result['skipped']['workspaces'])

    def test_import_rename_strategy(self):
        UserService.import_all_data(self.user, self._make_import_input(self._minimal_v3()))
        result = UserService.import_all_data(
            self.user, self._make_import_input(self._minimal_v3(), conflict_strategy='rename')
        )
        self.assertEqual(result['imported_workspaces'], 1)
        self.assertIn('Imported Workspace', result['renamed'])

    def test_conflict_check_scoped_to_own_workspaces(self):
        """Another tenant's workspace with the same name must not trigger a rename (or leak)."""
        WorkspaceFactory(name='Imported Workspace')

        result = UserService.import_all_data(self.user, self._make_import_input(self._minimal_v3()))

        self.assertEqual(result['imported_workspaces'], 1)
        self.assertEqual(result['renamed'], {})
        self.assertTrue(Workspace.objects.filter(owner=self.user, name='Imported Workspace').exists())

    def test_invalid_date_raises_validation_error(self):
        from common.exceptions import ValidationError

        export = self._minimal_v3(
            accounts=[{'name': 'Main', 'currency_code': 'PLN'}],
            transactions=[
                {
                    'date': 'not-a-date',
                    'description': 'Bad row',
                    'amount': '10.00',
                    'type': 'expense',
                    'account_name': 'Main',
                }
            ],
        )

        with self.assertRaises(ValidationError):
            UserService.import_all_data(self.user, self._make_import_input(export))

    def test_import_filter_workspaces(self):
        export_data = {
            'export_version': '3.0',
            'workspaces': [
                {'workspace_name': 'Workspace A', 'accounts': [], 'budgets': []},
                {'workspace_name': 'Workspace B', 'accounts': [], 'budgets': []},
            ],
        }
        result = UserService.import_all_data(
            self.user, self._make_import_input(export_data, workspaces=['Workspace A'])
        )
        self.assertEqual(result['imported_workspaces'], 1)


class V3BudgetCurrencyImportTests(AuthMixin, TestCase):
    """currency_codes import: ordered set, dedupe, empty."""

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _v3_with_budget(self, **budget_fields):
        budget = {'name': 'Household'}
        budget.update(budget_fields)
        return {
            'export_version': '3.0',
            'workspaces': [
                {
                    'workspace_name': 'Imported Workspace',
                    'enabled_currencies': [],
                    'accounts': [],
                    'budgets': [budget],
                }
            ],
        }

    def test_currency_codes_imported_with_positions(self):
        export = self._v3_with_budget(currency_codes=['PLN', 'USD'])

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_budgets'], 1)
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        budget = Budget.objects.get(workspace=ws, name='Household')
        self.assertEqual(list(budget.currencies.values_list('position', 'currency__code')), [(0, 'PLN'), (1, 'USD')])

    def test_duplicate_codes_dedupe_preserving_first(self):
        export = self._v3_with_budget(currency_codes=['USD', 'PLN', 'USD'])

        UserService.import_all_data(self.user, self._make_import_input(export))

        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        budget = Budget.objects.get(workspace=ws, name='Household')
        self.assertEqual(list(budget.currencies.values_list('position', 'currency__code')), [(0, 'USD'), (1, 'PLN')])

    def test_no_currency_field_imports_empty_set(self):
        export = self._v3_with_budget()

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_budgets'], 1)
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        budget = Budget.objects.get(workspace=ws, name='Household')
        self.assertEqual(budget.currencies.count(), 0)

    def test_falsy_code_entry_skips_with_error(self):
        """A falsy currency_codes entry skips just that row, not the whole import."""
        export = self._v3_with_budget(currency_codes=['PLN', None, 'USD'])

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_budgets'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('budget currency missing code', result['skipped']['errors'][0])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        budget = Budget.objects.get(workspace=ws, name='Household')
        # Valid codes import; the skip leaves a sparse position gap, not a renumber.
        self.assertEqual(list(budget.currencies.values_list('position', 'currency__code')), [(0, 'PLN'), (2, 'USD')])


class V3BudgetMonthStartDayImportTests(AuthMixin, TestCase):
    """month_start_day: round-trip, pre-change default, hand-edit degradation."""

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _v3_with_budget(self, **budget_fields):
        budget = {'name': 'Household'}
        budget.update(budget_fields)
        return {
            'export_version': '3.0',
            'workspaces': [
                {
                    'workspace_name': 'Imported Workspace',
                    'enabled_currencies': [],
                    'accounts': [],
                    'budgets': [budget],
                }
            ],
        }

    def _imported_budget(self):
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        return Budget.objects.get(workspace=ws, name='Household')

    def test_round_trips_stored_value(self):
        """A stored non-default start day exports and imports unchanged."""
        BudgetFactory(workspace=self.workspace, name='Household', month_start_day=10)

        export = UserService.export_all_data(self.user)
        exported_budget = export['workspaces'][0]['budgets'][0]
        self.assertEqual(exported_budget['month_start_day'], 10)
        # A real export carries the source workspace's name and the importing
        # user is its member, so the default conflict_strategy='rename' would
        # land the restore under a renamed copy - rewrite to a fresh name so
        # the lookup stays deterministic.
        export['workspaces'][0]['workspace_name'] = 'Restored Workspace'

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Restored Workspace')
        self.assertEqual(Budget.objects.get(workspace=ws, name='Household').month_start_day, 10)

    def test_pre_change_file_without_key_imports_default(self):
        """Older v3 files predate the key: the budget imports with the default 1."""
        export = self._v3_with_budget()
        export['workspaces'][0]['budgets'][0] = {'name': 'Household'}  # no month_start_day key

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_budgets'], 1)
        self.assertEqual(self._imported_budget().month_start_day, 1)

    def test_hand_edited_out_of_range_value_clamps_into_range(self):
        """A hand-edited 99 would fire the check constraint and roll back the
        whole import; it clamps to the nearest valid value instead (no skip
        entry). Non-numeric garbage degrades to the default."""
        export = self._v3_with_budget(month_start_day=99)
        export['workspaces'][0]['budgets'].append({'name': 'Clamped Low', 'month_start_day': 0})
        export['workspaces'][0]['budgets'].append({'name': 'Garbled', 'month_start_day': 'late'})

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_budgets'], 3)
        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        budgets = {b.name: b for b in Budget.objects.filter(workspace=ws)}
        self.assertEqual(budgets['Household'].month_start_day, 28)  # 99 clamps down
        self.assertEqual(budgets['Clamped Low'].month_start_day, 1)  # 0 clamps up
        self.assertEqual(budgets['Garbled'].month_start_day, 1)  # non-numeric -> default


class V3AccountLessImportTests(AuthMixin, TestCase):
    """Null/missing account_name imports: account-less rows with their own currency."""

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _v3(self, **ws_extra):
        ws = {'workspace_name': 'Imported Workspace', 'enabled_currencies': [], 'accounts': [], 'budgets': []}
        ws.update(ws_extra)
        return {'export_version': '3.0', 'workspaces': [ws]}

    def test_account_less_transaction_and_planned_import(self):
        export = self._v3(
            transactions=[
                {
                    'date': '2026-07-05',
                    'description': 'Tip jar',
                    'amount': '20.00',
                    'type': 'expense',
                    'account_name': None,
                    'currency_code': 'PLN',
                }
            ],
            planned_transactions=[
                {
                    'name': 'Future tips',
                    'amount': '10.00',
                    'planned_date': '2026-08-01',
                    'status': 'pending',
                    'account_name': None,
                    'currency_code': 'PLN',
                }
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_transactions'], 1)
        self.assertEqual(result['imported_planned_transactions'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        tx = Transaction.objects.get(workspace=ws, description='Tip jar')
        self.assertIsNone(tx.account)
        self.assertEqual(tx.currency.code, 'PLN')
        planned = PlannedTransaction.objects.get(workspace=ws, name='Future tips')
        self.assertIsNone(planned.account)
        self.assertEqual(planned.currency.code, 'PLN')

    def test_missing_account_name_key_imports_account_less(self):
        """A row without the account_name key at all imports account-less too."""
        export = self._v3(
            transactions=[
                {
                    'date': '2026-07-05',
                    'description': 'No key row',
                    'amount': '5.00',
                    'type': 'expense',
                    'currency_code': 'PLN',
                }
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_transactions'], 1)
        tx = Transaction.objects.get(description='No key row')
        self.assertIsNone(tx.account)
        self.assertEqual(tx.currency.code, 'PLN')

    def test_account_having_row_still_binds_account(self):
        export = self._v3(
            accounts=[{'name': 'Main', 'currency_code': 'PLN'}],
            transactions=[
                {
                    'date': '2026-07-05',
                    'description': 'Salary',
                    'amount': '100.00',
                    'type': 'income',
                    'account_name': 'Main',
                    'currency_code': 'PLN',
                }
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_transactions'], 1)
        tx = Transaction.objects.get(description='Salary')
        self.assertEqual(tx.account.name, 'Main')
        self.assertEqual(tx.currency.code, 'PLN')

    def test_unknown_account_name_still_skips_with_error(self):
        export = self._v3(
            transactions=[
                {
                    'date': '2026-07-05',
                    'description': 'Ghost',
                    'amount': '1.00',
                    'type': 'expense',
                    'account_name': 'Nope',
                    'currency_code': 'PLN',
                }
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_transactions'], 0)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('unknown account', result['skipped']['errors'][0])

    def test_account_less_unknown_currency_creates_custom(self):
        export = self._v3(
            transactions=[
                {
                    'date': '2026-07-05',
                    'description': 'Exotic tip',
                    'amount': '7.00',
                    'type': 'expense',
                    'account_name': None,
                    'currency_code': 'GOLD',
                }
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_transactions'], 1)
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        tx = Transaction.objects.get(description='Exotic tip')
        self.assertEqual(tx.currency.code, 'GOLD')
        self.assertTrue(tx.currency.is_custom)
        self.assertTrue(WorkspaceCurrency.objects.filter(workspace=ws, currency=tx.currency).exists())

    def test_account_less_row_without_currency_skips_with_error(self):
        export = self._v3(
            transactions=[
                {
                    'date': '2026-07-05',
                    'description': 'No currency',
                    'amount': '5.00',
                    'type': 'expense',
                    'account_name': None,
                }
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_transactions'], 0)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('missing currency_code', result['skipped']['errors'][0])


class V3MalformedRowImportTests(AuthMixin, APIClientMixin, TestCase):
    """Hand-edited malformed rows skip with an error instead of 500ing.

    A falsy currency code reaching _resolve_import_currency would attempt
    Currency.objects.create(code=None) inside the import's atomic block -
    an IntegrityError (endpoint 500) and a full rollback for one malformed row.
    The same holds for receipt/attachment entries whose content_b64 is not a
    string, whose filename exceeds the column width, or whose merchant is
    not a string.
    """

    def _malformed_export(self):
        return {
            'export_version': '3.0',
            'workspaces': [
                {
                    'workspace_name': 'Imported Workspace',
                    'enabled_currencies': [
                        {'code': 'PLN', 'name': 'Zloty', 'symbol': 'zł', 'decimals': 2},
                        {'name': 'Ghost Currency'},
                    ],
                    'accounts': [
                        {'name': 'Main', 'currency_code': 'PLN'},
                        {'name': 'Broken Account'},
                    ],
                    'budgets': [
                        {
                            'name': 'Household',
                            'categories': [{'name': 'Groceries'}],
                            'periods': [
                                {
                                    'name': 'July 2026',
                                    'start_date': '2026-07-01',
                                    'end_date': '2026-07-31',
                                    'category_budgets': [
                                        {'category_name': 'Groceries', 'currency_code': 'PLN', 'amount': '800.00'},
                                        {'category_name': 'Groceries', 'amount': '5.00'},
                                    ],
                                }
                            ],
                        }
                    ],
                    'transactions': [
                        {
                            'date': '2026-07-05',
                            'description': 'Salary',
                            'amount': '100.00',
                            'type': 'income',
                            'account_name': 'Main',
                            'currency_code': 'PLN',
                        }
                    ],
                }
            ],
        }

    def test_malformed_rows_skip_instead_of_500(self):
        result = self.post('/api/users/me/import', {'data': self._malformed_export()}, **self.auth_headers())
        self.assertStatus(200)

        errors = result['skipped']['errors']
        self.assertEqual(len(errors), 3)
        self.assertIn('enabled currency missing code', errors[0])
        self.assertIn('account missing currency_code', errors[1])
        self.assertIn('category budget missing currency_code', errors[2])
        for error in errors:
            self.assertIn('Imported Workspace', error)

        # Counts exclude the skipped rows; the well-formed rows imported.
        self.assertEqual(result['imported_workspaces'], 1)
        self.assertEqual(result['imported_accounts'], 1)
        self.assertEqual(result['imported_budgets'], 1)
        self.assertEqual(result['imported_categories'], 1)
        self.assertEqual(result['imported_transactions'], 1)

        # Nothing rolled back: the good rows are in the DB, the bad ones are not.
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertTrue(Account.objects.filter(workspace=ws, name='Main').exists())
        self.assertFalse(Account.objects.filter(workspace=ws, name='Broken Account').exists())
        self.assertEqual(CategoryBudget.objects.filter(workspace=ws).count(), 1)
        self.assertTrue(Transaction.objects.filter(workspace=ws, description='Salary').exists())

    def test_malformed_receipt_and_attachment_rows_skip_instead_of_500(self):
        """A file with a numeric merchant, a numeric content_b64 and a
        300-character filename imports everything else and reports the
        three skips. Without the guards all three would raise
        (TypeError on normalize_merchant/len, DataError on the 255-wide
        filename column) inside the atomic block and roll back the whole
        import."""
        good_b64 = base64.b64encode(b'png bytes').decode('ascii')
        export = {
            'export_version': '3.0',
            'workspaces': [
                {
                    'workspace_name': 'Imported Workspace',
                    'enabled_currencies': [{'code': 'PLN', 'name': 'Zloty', 'symbol': 'zł', 'decimals': 2}],
                    'accounts': [{'name': 'Main', 'currency_code': 'PLN'}],
                    'budgets': [],
                    'transactions': [
                        {
                            'date': '2026-07-05',
                            'description': 'Salary',
                            'amount': '100.00',
                            'type': 'income',
                            'account_name': 'Main',
                            'currency_code': 'PLN',
                            'attachments': [
                                {
                                    'filename': 'x' * 300,
                                    'content_type': 'image/png',
                                    'size': 9,
                                    'content_b64': good_b64,
                                }
                            ],
                        }
                    ],
                    'receipts': [
                        {
                            'filename': 'shop.png',
                            'content_type': 'image/png',
                            'size': 9,
                            'result': {'merchant': 12345, 'total': '87.43'},
                            'content_b64': good_b64,
                        },
                        {
                            'filename': 'numeric.png',
                            'content_type': 'image/png',
                            'size': 9,
                            'result': None,
                            'content_b64': 12345,
                        },
                    ],
                }
            ],
        }

        # Receipts only restore when storage is configured; patch it like the
        # receipt lifecycle tests do (transactions.attachments.StorageService).
        with mock.patch('transactions.attachments.StorageService') as storage:
            storage._is_enabled.return_value = True
            storage.save_file.side_effect = lambda bucket, key, content, content_type: key
            result = self.post('/api/users/me/import', {'data': export}, **self.auth_headers())
        self.assertStatus(200)

        # Three report lines, each naming the workspace. Order is the import
        # order: the attachment rides the transaction loop, the two receipt
        # lines follow in the receipts list's order.
        errors = result['skipped']['errors']
        self.assertEqual(len(errors), 3)
        self.assertIn('attachment has invalid filename', errors[0])
        self.assertIn('receipt result has invalid merchant', errors[1])
        self.assertIn('receipt has invalid content_b64', errors[2])
        for error in errors:
            self.assertIn('Imported Workspace', error)

        # Everything else imported: the transaction, and the one receipt
        # whose only defect was the merchant (degraded to no merchant key).
        self.assertEqual(result['imported_workspaces'], 1)
        self.assertEqual(result['imported_transactions'], 1)
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertTrue(Transaction.objects.filter(workspace=ws, description='Salary').exists())
        self.assertEqual(TransactionAttachment.objects.count(), 0)
        receipts = ReceiptCapture.objects.for_workspace(ws.id)
        self.assertEqual(receipts.count(), 1)
        ready = receipts.get()
        self.assertEqual(ready.state, ReceiptCapture.READY)
        self.assertIsNone(ready.merchant_key)
        self.assertEqual(ready.filename, 'shop.png')
        # Only the good receipt reached storage; both skipped entries wrote nothing.
        self.assertEqual(storage.save_file.call_count, 1)


class V3PeriodPlanCopyImportTests(AuthMixin, TestCase):
    """plan_copied_from_start round-trip; pre-link files import null (no version bump).

    Same additive contract as the note field: older readers ignore the key,
    newer readers handle its absence via .get().
    """

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _imported_workspace(self):
        """The one workspace the import created besides AuthMixin's."""
        return Workspace.objects.filter(owner=self.user).exclude(id=self.workspace.id).get()

    def _copied_period_workspace(self):
        """A budget whose August period carries a copy link to July plus one planned row."""
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        budget = BudgetFactory(workspace=self.workspace, name='Household')
        category = CategoryFactory(budget=budget, workspace=self.workspace, name='Groceries')
        july = PeriodFactory(budget=budget, name='July 2026', start_date=date(2026, 7, 1), end_date=date(2026, 7, 31))
        august = PeriodFactory(
            budget=budget, name='August 2026', start_date=date(2026, 8, 1), end_date=date(2026, 8, 31)
        )
        august.plan_copied_from = july
        august.save(update_fields=['plan_copied_from'])
        CategoryBudget.objects.create(
            workspace=self.workspace,
            period=august,
            category=category,
            currency=CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN'),
            amount=Decimal('1500.00'),
        )
        return budget

    def test_plan_copy_link_round_trips(self):
        self._copied_period_workspace()

        export = UserService.export_all_data(self.user)
        exported_periods = export['workspaces'][0]['budgets'][0]['periods']
        august_export = next(p for p in exported_periods if p['start_date'] == '2026-08-01')
        self.assertEqual(august_export['plan_copied_from_start'], '2026-07-01')
        self.assertIsNone(
            next(p for p in exported_periods if p['start_date'] == '2026-07-01')['plan_copied_from_start']
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        imported_budget = Budget.objects.get(workspace=self._imported_workspace(), name='Household')
        august = imported_budget.periods.get(start_date=date(2026, 8, 1))
        july = imported_budget.periods.get(start_date=date(2026, 7, 1))
        # The link resolves to the RECREATED July, not the export's ids.
        self.assertEqual(august.plan_copied_from_id, july.id)
        self.assertIsNone(july.plan_copied_from_id)

    def test_export_without_copy_key_imports_null(self):
        """A pre-change export (no plan_copied_from_start keys) imports cleanly; links land null."""
        self._copied_period_workspace()

        export = UserService.export_all_data(self.user)
        for budget in export['workspaces'][0]['budgets']:
            for period in budget['periods']:
                period.pop('plan_copied_from_start', None)

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        for period in Period.objects.filter(workspace=self._imported_workspace()):
            self.assertIsNone(period.plan_copied_from_id)

    def test_unresolvable_copy_start_imports_null_without_skip(self):
        """A dangling start date degrades to a null link - no skip entry, no rollback."""
        self._copied_period_workspace()

        export = UserService.export_all_data(self.user)
        for budget in export['workspaces'][0]['budgets']:
            for period in budget['periods']:
                if period.get('plan_copied_from_start') == '2026-07-01':
                    period['plan_copied_from_start'] = '2020-01-01'  # no such period

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        august = Period.objects.get(workspace=self._imported_workspace(), start_date=date(2026, 8, 1))
        self.assertIsNone(august.plan_copied_from_id)


class V3TransactionNoteImportTests(AuthMixin, TestCase):
    """The optional transaction note: export→import round-trip plus legacy note-less v3 files.

    No export_version bump: an additive optional field with a safe default -
    older readers ignore the key, newer readers handle its absence (.get → None).
    """

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _noted_workspace(self):
        account = AccountFactory(workspace=self.workspace)
        TransactionFactory(
            account=account,
            workspace=self.workspace,
            description='Noted expense',
            note='Reimbursable',
            amount=Decimal('15.00'),
            type='expense',
        )

    def _imported_workspace(self):
        """The one workspace the import created besides AuthMixin's."""
        return Workspace.objects.filter(owner=self.user).exclude(id=self.workspace.id).get()

    def test_note_survives_export_import_round_trip(self):
        self._noted_workspace()

        export_data = UserService.export_all_data(self.user)
        exported_tx = next(
            t for t in export_data['workspaces'][0]['transactions'] if t['description'] == 'Noted expense'
        )
        self.assertEqual(exported_tx['note'], 'Reimbursable')

        result = UserService.import_all_data(self.user, self._make_import_input(export_data))

        self.assertEqual(result['imported_transactions'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        tx = Transaction.objects.get(workspace=self._imported_workspace(), description='Noted expense')
        self.assertEqual(tx.note, 'Reimbursable')

    def test_legacy_note_less_export_imports_none(self):
        """A v3 export from before the note field existed still imports; note lands None."""
        self._noted_workspace()

        export_data = UserService.export_all_data(self.user)
        for tx in export_data['workspaces'][0]['transactions']:
            tx.pop('note', None)

        result = UserService.import_all_data(self.user, self._make_import_input(export_data))

        self.assertEqual(result['imported_transactions'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        tx = Transaction.objects.get(workspace=self._imported_workspace(), description='Noted expense')
        self.assertIsNone(tx.note)


class V3TagImportTests(AuthMixin, TestCase):
    """Workspace-shared tags round-trip; stale files degrade to zero tags."""

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _imported_workspace(self):
        """The one workspace the import created besides AuthMixin's."""
        return Workspace.objects.filter(owner=self.user).exclude(id=self.workspace.id).get()

    def _tagged_workspace(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        account = AccountFactory(workspace=self.workspace, name='Main')
        food = TagFactory(workspace=self.workspace, name='Food', color='blue')
        travel = TagFactory(workspace=self.workspace, name='Travel')
        trans = TransactionFactory(
            account=account,
            workspace=self.workspace,
            date=date(2026, 7, 10),
            description='Tagged expense',
            amount=Decimal('20.00'),
            type='expense',
        )
        trans.tags.set([travel, food])
        return trans

    def test_tags_round_trip_restores_rows_and_links(self):
        self._tagged_workspace()

        export = UserService.export_all_data(self.user)
        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_tags'], 2)
        self.assertEqual(result['skipped']['errors'], [])
        imported_ws = self._imported_workspace()
        food = Tag.objects.get(workspace=imported_ws, name='Food')
        self.assertEqual(food.color, 'blue')
        travel = Tag.objects.get(workspace=imported_ws, name='Travel')
        self.assertIsNone(travel.color)
        restored = Transaction.objects.get(workspace=imported_ws, description='Tagged expense')
        # Links resolve through the RECREATED tags (new workspace, new ids).
        self.assertEqual(set(restored.tags.all()), {food, travel})

    def test_file_without_tags_or_tag_names_imports_zero_tags(self):
        """A v3 export from before tags existed: no crash, no rows, no errors."""
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        account = AccountFactory(workspace=self.workspace, name='Main')
        TransactionFactory(
            account=account,
            workspace=self.workspace,
            date=date(2026, 7, 10),
            description='Plain expense',
            amount=Decimal('20.00'),
            type='expense',
        )

        export = UserService.export_all_data(self.user)
        ws = export['workspaces'][0]
        ws.pop('tags', None)
        for tx in ws['transactions']:
            tx.pop('tag_names', None)

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_tags'], 0)
        self.assertEqual(result['skipped']['errors'], [])
        restored = Transaction.objects.get(workspace=self._imported_workspace(), description='Plain expense')
        self.assertEqual(list(restored.tags.all()), [])

    def test_duplicate_tag_name_in_file_skips_second_row(self):
        """The CI unique constraint would IntegrityError the whole atomic
        import; the guard degrades to skipping the duplicate tag row, and
        the transaction's links resolve against the created one."""
        export = {
            'export_version': '3.0',
            'workspaces': [
                {
                    'workspace_name': 'Imported Workspace',
                    'enabled_currencies': [],
                    'accounts': [{'name': 'Main', 'currency_code': 'PLN'}],
                    'budgets': [],
                    'tags': [{'name': 'Food', 'color': 'blue'}, {'name': 'food'}],
                    'transactions': [
                        {
                            'date': '2026-07-10',
                            'description': 'Tagged expense',
                            'amount': '20.00',
                            'type': 'expense',
                            'account_name': 'Main',
                            'currency_code': 'PLN',
                            'items': [],
                            'tag_names': ['Food'],
                        }
                    ],
                }
            ],
        }

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_tags'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('duplicate name', result['skipped']['errors'][0])
        imported_ws = self._imported_workspace()
        restored = Transaction.objects.get(workspace=imported_ws, description='Tagged expense')
        self.assertEqual([tag.name for tag in restored.tags.all()], ['Food'])

    def test_missing_tag_name_skips_row(self):
        export = {
            'export_version': '3.0',
            'workspaces': [
                {
                    'workspace_name': 'Imported Workspace',
                    'enabled_currencies': [],
                    'accounts': [],
                    'budgets': [],
                    'tags': [{'color': 'blue'}],
                }
            ],
        }

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_tags'], 0)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('missing name', result['skipped']['errors'][0])

    def test_unknown_tag_names_entry_dropped_no_error(self):
        """A hand-edited tag_names entry the tags section lacks is dropped;
        the transaction imports whole with no error entry."""
        export = {
            'export_version': '3.0',
            'workspaces': [
                {
                    'workspace_name': 'Imported Workspace',
                    'enabled_currencies': [],
                    'accounts': [{'name': 'Main', 'currency_code': 'PLN'}],
                    'budgets': [],
                    'tags': [{'name': 'Food', 'color': 'blue'}],
                    'transactions': [
                        {
                            'date': '2026-07-10',
                            'description': 'Tagged expense',
                            'amount': '20.00',
                            'type': 'expense',
                            'account_name': 'Main',
                            'currency_code': 'PLN',
                            'items': [],
                            'tag_names': ['Food', 'Ghost'],
                        }
                    ],
                }
            ],
        }

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_tags'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        imported_ws = self._imported_workspace()
        restored = Transaction.objects.get(workspace=imported_ws, description='Tagged expense')
        self.assertEqual([tag.name for tag in restored.tags.all()], ['Food'])


class V3FacetAdjustmentImportTests(AuthMixin, TestCase):
    """Linked auto-adjustments round-trip: the export skips the derived row, the
    import regenerates it via the create-path helper. Additive field with a
    safe default - no export_version bump (same contract as the note)."""

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _imported_workspace(self):
        """The one workspace the import created besides AuthMixin's."""
        return Workspace.objects.filter(owner=self.user).exclude(id=self.workspace.id).get()

    def _linked_pair(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        pln = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')
        cash_pln = AccountFactory(workspace=self.workspace, name='Cash PLN', currency=pln)
        card_usd = AccountFactory(workspace=self.workspace, name='Card USD', currency=usd)
        source = TransactionFactory(
            account=card_usd,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            description='Converted card payment',
            amount=Decimal('51.20'),
            type='expense',
            original_amount=Decimal('200.00'),
            original_currency=pln,
        )
        TransactionFactory(
            account=cash_pln,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            description='Auto adjustment',
            amount=Decimal('-200.00'),
            type='adjustment',
            source_transaction=source,
        )
        return cash_pln, card_usd

    def _exported_source(self, export_data):
        return next(
            t for t in export_data['workspaces'][0]['transactions'] if t['description'] == 'Converted card payment'
        )

    def test_pair_round_trips_with_link_and_balances(self):
        from accounts.services import AccountService

        cash_pln, card_usd = self._linked_pair()
        TransactionFactory(
            account=card_usd,
            workspace=self.workspace,
            description='Plain expense',
            amount=Decimal('10.00'),
            type='expense',
        )
        cash_balance = AccountService.balance(cash_pln)
        card_balance = AccountService.balance(card_usd)

        export_data = UserService.export_all_data(self.user)
        # Derived adjustment is NOT serialized; source carries the facet account.
        rows = export_data['workspaces'][0]['transactions']
        self.assertEqual(len(rows), 2)
        self.assertEqual(self._exported_source(export_data)['original_account_name'], 'Cash PLN')

        result = UserService.import_all_data(self.user, self._make_import_input(export_data))
        self.assertEqual(result['imported_transactions'], 2)
        self.assertEqual(result['skipped']['errors'], [])

        ws = self._imported_workspace()
        new_source = Transaction.objects.get(workspace=ws, description='Converted card payment')
        adjustment = Transaction.objects.get(workspace=ws, type='adjustment')
        self.assertEqual(adjustment.source_transaction_id, new_source.id)
        self.assertEqual(adjustment.account.name, 'Cash PLN')
        self.assertEqual(adjustment.amount, Decimal('-200.00'))
        self.assertEqual(adjustment.date, new_source.date)
        # Balance parity: the regenerated pair reproduces both account balances.
        self.assertEqual(AccountService.balance(Account.objects.get(workspace=ws, name='Cash PLN')), cash_balance)
        self.assertEqual(AccountService.balance(Account.objects.get(workspace=ws, name='Card USD')), card_balance)

    def test_pair_round_trips_through_json_file(self):
        """The real download/upload path: GDPREncoder writes Decimals as strings,
        so the importer hands the adjustment helper a raw "200.00" - the signed
        amount must still come out as Decimal('-200.00') for an expense."""
        import json

        from common.json_encoder import GDPREncoder

        self._linked_pair()
        export_data = json.loads(json.dumps(UserService.export_all_data(self.user), cls=GDPREncoder))

        result = UserService.import_all_data(self.user, self._make_import_input(export_data))

        self.assertEqual(result['skipped']['errors'], [])
        ws = self._imported_workspace()
        adjustment = Transaction.objects.get(workspace=ws, type='adjustment')
        self.assertEqual(adjustment.amount, Decimal('-200.00'))
        self.assertEqual(adjustment.source_transaction.description, 'Converted card payment')

    def test_informational_facet_stays_informational(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        pln = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')
        card_usd = AccountFactory(workspace=self.workspace, currency=usd)
        TransactionFactory(
            account=card_usd,
            workspace=self.workspace,
            description='Info facet',
            amount=Decimal('10.00'),
            type='expense',
            original_amount=Decimal('40.00'),
            original_currency=pln,
        )

        export_data = UserService.export_all_data(self.user)
        self.assertIsNone(self._exported_source_like(export_data, 'Info facet')['original_account_name'])

        result = UserService.import_all_data(self.user, self._make_import_input(export_data))

        self.assertEqual(result['imported_transactions'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        ws = self._imported_workspace()
        self.assertFalse(Transaction.objects.filter(workspace=ws, type='adjustment').exists())
        source = Transaction.objects.get(workspace=ws, description='Info facet')
        self.assertEqual(source.original_amount, Decimal('40.00'))

    def _exported_source_like(self, export_data, description):
        return next(t for t in export_data['workspaces'][0]['transactions'] if t['description'] == description)

    def test_legacy_export_without_original_account_name_key(self):
        """A v3 export from before the field existed still imports: facet lands,
        no adjustment, no crash (old-reader/old-writer backward compat)."""
        self._linked_pair()

        export_data = UserService.export_all_data(self.user)
        for tx in export_data['workspaces'][0]['transactions']:
            tx.pop('original_account_name', None)

        result = UserService.import_all_data(self.user, self._make_import_input(export_data))

        self.assertEqual(result['imported_transactions'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        ws = self._imported_workspace()
        source = Transaction.objects.get(workspace=ws, description='Converted card payment')
        self.assertEqual(source.original_amount, Decimal('200.00'))
        self.assertEqual(source.original_currency.code, 'PLN')
        self.assertFalse(Transaction.objects.filter(workspace=ws, type='adjustment').exists())

    def test_unresolvable_facet_account_records_error_and_imports_source(self):
        self._linked_pair()

        export_data = UserService.export_all_data(self.user)
        self._exported_source(export_data)['original_account_name'] = 'Ghost Account'

        result = UserService.import_all_data(self.user, self._make_import_input(export_data))

        self.assertEqual(result['imported_transactions'], 1)
        self.assertTrue(result['skipped']['errors'])
        ws = self._imported_workspace()
        source = Transaction.objects.get(workspace=ws, description='Converted card payment')
        self.assertEqual(source.original_amount, Decimal('200.00'))
        self.assertFalse(Transaction.objects.filter(workspace=ws, type='adjustment').exists())

    def test_facet_account_currency_mismatch_records_error(self):
        """Hand-edited file only: a resolvable name on the wrong-currency
        account imports the facet informational and reports the mismatch."""
        self._linked_pair()

        export_data = UserService.export_all_data(self.user)
        self._exported_source(export_data)['original_account_name'] = 'Card USD'  # USD, facet is PLN

        result = UserService.import_all_data(self.user, self._make_import_input(export_data))

        self.assertEqual(result['imported_transactions'], 1)
        self.assertTrue(result['skipped']['errors'])
        ws = self._imported_workspace()
        self.assertFalse(Transaction.objects.filter(workspace=ws, type='adjustment').exists())


class V3ItemCategoryImportTests(AuthMixin, TestCase):
    """Item categories + remainder rows round-trip; additive keys are optional.

    No export_version bump: category_name/is_remainder are additive with safe
    defaults - older v3 exports import with category None (inherit) and no
    remainder rows, and per-transaction coverage normalization tops the items
    up to the transaction amount (same contract family as the note field).
    """

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _imported_workspace(self):
        """The one workspace the import created besides AuthMixin's."""
        return Workspace.objects.filter(owner=self.user).exclude(id=self.workspace.id).get()

    def _categorized_workspace(self):
        """One tx: two explicitly categorized items + a remainder row."""
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        account = AccountFactory(workspace=self.workspace)
        budget = BudgetFactory(workspace=self.workspace, name='Household')
        food = CategoryFactory(budget=budget, workspace=self.workspace, name='Food')
        home = CategoryFactory(budget=budget, workspace=self.workspace, name='Home')
        shop = TransactionFactory(
            account=account,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            description='Weekly shop',
            category=food,
            amount=Decimal('20.00'),
            type='expense',
        )
        TransactionItemFactory(transaction=shop, position=0, name='Bread', line_total=Decimal('3.00'), category=food)
        TransactionItemFactory(
            transaction=shop, position=1, name='Detergent', line_total=Decimal('5.00'), category=home
        )
        TransactionItemFactory(
            transaction=shop,
            position=2,
            name='Rest',
            quantity=Decimal('1'),
            unit_price=None,
            line_total=Decimal('12.00'),
            category=None,
            is_remainder=True,
        )
        return budget

    def _exported_shop(self, export_data, description='Weekly shop'):
        return next(t for t in export_data['workspaces'][0]['transactions'] if t['description'] == description)

    def test_item_categories_and_remainder_round_trip(self):
        self._categorized_workspace()

        export_data = UserService.export_all_data(self.user)
        self.assertEqual(
            [(i['category_name'], i['is_remainder']) for i in self._exported_shop(export_data)['items']],
            [('Food', False), ('Home', False), (None, True)],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export_data))

        self.assertEqual(result['imported_transactions'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        ws = self._imported_workspace()
        new_food = Category.objects.get(workspace=ws, name='Food')
        new_home = Category.objects.get(workspace=ws, name='Home')
        shop = Transaction.objects.get(workspace=ws, description='Weekly shop')
        # Categories resolved by name against the NEW workspace's categories.
        items = list(shop.items.order_by('position', 'id'))
        self.assertEqual(
            [(i.name, i.category_id) for i in items[:2]], [('Bread', new_food.id), ('Detergent', new_home.id)]
        )
        # The remainder row round-trips as a remainder with its name and size.
        remainder = items[2]
        self.assertTrue(remainder.is_remainder)
        self.assertEqual(remainder.name, 'Rest')
        self.assertIsNone(remainder.category_id)
        self.assertEqual(remainder.line_total, Decimal('12.00'))
        # Coverage invariant: exactly one remainder, items sum to the amount.
        self.assertEqual(shop.items.filter(is_remainder=True).count(), 1)
        self.assertEqual(sum(i.line_total for i in items), Decimal('20.00'))

    def test_legacy_export_without_item_category_keys(self):
        """A v3 export from before item categories existed still imports:
        categories land None (inherit) and normalization tops the item set
        up to coverage with a fresh remainder row."""
        self._categorized_workspace()

        export_data = UserService.export_all_data(self.user)
        exported_items = self._exported_shop(export_data)['items']
        # A pre-item-category export predates remainder rows entirely - drop
        # the remainder from the export, then strip the additive keys.
        exported_items[:] = [i for i in exported_items if not i['is_remainder']]
        for item in exported_items:
            item.pop('category_name', None)
            item.pop('is_remainder', None)

        result = UserService.import_all_data(self.user, self._make_import_input(export_data))

        self.assertEqual(result['imported_transactions'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        ws = self._imported_workspace()
        shop = Transaction.objects.get(workspace=ws, description='Weekly shop')
        self.assertEqual(shop.items.filter(is_remainder=False).count(), 2)
        self.assertTrue(all(i.category_id is None for i in shop.items.all()))
        # 20.00 - 3.00 - 5.00: the top-up remainder fills the gap.
        remainder = shop.items.get(is_remainder=True)
        self.assertEqual(remainder.line_total, Decimal('12.00'))

    def test_unresolvable_item_category_self_heals_to_inherit(self):
        """Hand-edited files only: an unknown category name imports the item
        NULL-inherit and records one skip error - the tx still imports."""
        self._categorized_workspace()

        export_data = UserService.export_all_data(self.user)
        self._exported_shop(export_data)['items'][1]['category_name'] = 'Ghost Category'

        result = UserService.import_all_data(self.user, self._make_import_input(export_data))

        self.assertEqual(result['imported_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('unknown category', result['skipped']['errors'][0])
        ws = self._imported_workspace()
        shop = Transaction.objects.get(workspace=ws, description='Weekly shop')
        detergent = shop.items.get(name='Detergent')
        self.assertIsNone(detergent.category_id)
        # Coverage still holds with the self-healed row.
        self.assertEqual(sum(i.line_total for i in shop.items.all()), Decimal('20.00'))

    def test_cross_budget_item_category_self_heals_to_inherit(self):
        """A category name that exists only in a DIFFERENT budget of the same
        export does not resolve: resolution is scoped to the tx's own budget,
        so the item imports NULL-inherit with a skip error."""
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        account = AccountFactory(workspace=self.workspace)
        household = BudgetFactory(workspace=self.workspace, name='Household')
        food = CategoryFactory(budget=household, workspace=self.workspace, name='Food')
        trips = BudgetFactory(workspace=self.workspace, name='Trips')
        CategoryFactory(budget=trips, workspace=self.workspace, name='Fuel')
        shop = TransactionFactory(
            account=account,
            workspace=self.workspace,
            description='Mixed shop',
            category=food,
            amount=Decimal('10.00'),
            type='expense',
        )
        TransactionItemFactory(transaction=shop, position=0, name='Bread', line_total=Decimal('10.00'), category=food)
        # Hand-edit: claim the other budget's category.
        export_data = UserService.export_all_data(self.user)
        self._exported_shop(export_data, 'Mixed shop')['items'][0]['category_name'] = 'Fuel'

        result = UserService.import_all_data(self.user, self._make_import_input(export_data))

        self.assertEqual(result['imported_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('unknown category', result['skipped']['errors'][0])
        ws = self._imported_workspace()
        shop = Transaction.objects.get(workspace=ws, description='Mixed shop')
        self.assertIsNone(shop.items.get(name='Bread').category_id)


class V3PlannedTypeImportTests(AuthMixin, TestCase):
    """The planned `type` key: additive on the v3 export, defaulted on import."""

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _v3(self, **ws_extra):
        ws = {'workspace_name': 'Imported Workspace', 'enabled_currencies': [], 'accounts': [], 'budgets': []}
        ws.update(ws_extra)
        return {'export_version': '3.0', 'workspaces': [ws]}

    def test_older_export_without_type_imports_expense(self):
        """Older v3 exports predate the key - every planned
        row imports as expense (the model default)."""
        export = self._v3(
            planned_transactions=[
                {
                    'name': 'Old rent',
                    'amount': '10.00',
                    'planned_date': '2026-08-01',
                    'status': 'pending',
                    'account_name': None,
                    'currency_code': 'PLN',
                }
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_planned_transactions'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        planned = PlannedTransaction.objects.get(workspace__owner=self.user, name='Old rent')
        self.assertEqual(planned.type, 'expense')

    def test_explicit_income_imports_as_income(self):
        export = self._v3(
            planned_transactions=[
                {
                    'name': 'Salary',
                    'amount': '5000.00',
                    'type': 'income',
                    'planned_date': '2026-08-01',
                    'status': 'pending',
                    'account_name': None,
                    'currency_code': 'PLN',
                }
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_planned_transactions'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        planned = PlannedTransaction.objects.get(workspace__owner=self.user, name='Salary')
        self.assertEqual(planned.type, 'income')

    def test_bogus_type_skips_row_and_imports_the_rest(self):
        """A hand-edited type='bonus' skips that one row with an error; every
        other row in the same file still imports (one malformed row never
        rolls back the import, and no bogus row strands on a later booking)."""
        export = self._v3(
            planned_transactions=[
                {
                    'name': 'Bonus plan',
                    'amount': '10.00',
                    'type': 'bonus',
                    'planned_date': '2026-08-01',
                    'status': 'pending',
                    'account_name': None,
                    'currency_code': 'PLN',
                },
                {
                    'name': 'Salary',
                    'amount': '5000.00',
                    'type': 'income',
                    'planned_date': '2026-08-01',
                    'status': 'pending',
                    'account_name': None,
                    'currency_code': 'PLN',
                },
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_planned_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('invalid type', result['skipped']['errors'][0])
        self.assertIn('Imported Workspace', result['skipped']['errors'][0])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertFalse(PlannedTransaction.objects.filter(workspace=ws, name='Bonus plan').exists())
        self.assertEqual(PlannedTransaction.objects.get(workspace=ws, name='Salary').type, 'income')

    def test_unhashable_type_list_skips_row_and_imports_the_rest(self):
        """A hand-edited type value of an unhashable shape (JSON list) skips
        like a bogus string: one report line, no 500, no rollback. Membership
        against a dict or set would HASH the value and TypeError inside the
        atomic import - exactly the failure class the phase exists to
        prevent."""
        export = self._v3(
            planned_transactions=[
                {
                    'name': 'List plan',
                    'amount': '10.00',
                    'type': ['income'],
                    'planned_date': '2026-08-01',
                    'status': 'pending',
                    'account_name': None,
                    'currency_code': 'PLN',
                },
                {
                    'name': 'Salary',
                    'amount': '5000.00',
                    'type': 'income',
                    'planned_date': '2026-08-01',
                    'status': 'pending',
                    'account_name': None,
                    'currency_code': 'PLN',
                },
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_planned_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('invalid type', result['skipped']['errors'][0])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertFalse(PlannedTransaction.objects.filter(workspace=ws, name='List plan').exists())
        self.assertEqual(PlannedTransaction.objects.get(workspace=ws, name='Salary').type, 'income')


class V3PlannedStatusImportTests(AuthMixin, TestCase):
    """The planned `status` key: an unknown value skips the row with an error."""

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _v3(self, **ws_extra):
        ws = {'workspace_name': 'Imported Workspace', 'enabled_currencies': [], 'accounts': [], 'budgets': []}
        ws.update(ws_extra)
        return {'export_version': '3.0', 'workspaces': [ws]}

    def test_unknown_status_skips_row_and_imports_the_rest(self):
        """A hand-edited status='archived' skips that one row with an error;
        every other row still imports, including a valid non-default status."""
        export = self._v3(
            planned_transactions=[
                {
                    'name': 'Ghost plan',
                    'amount': '10.00',
                    'type': 'expense',
                    'planned_date': '2026-08-01',
                    'status': 'archived',
                    'account_name': None,
                    'currency_code': 'PLN',
                },
                {
                    'name': 'Rent plan',
                    'amount': '800.00',
                    'type': 'expense',
                    'planned_date': '2026-08-01',
                    'status': 'done',
                    'account_name': None,
                    'currency_code': 'PLN',
                },
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_planned_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('invalid status', result['skipped']['errors'][0])
        self.assertIn('Imported Workspace', result['skipped']['errors'][0])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertFalse(PlannedTransaction.objects.filter(workspace=ws, name='Ghost plan').exists())
        self.assertEqual(PlannedTransaction.objects.get(workspace=ws, name='Rent plan').status, 'done')

    def test_unhashable_status_dict_skips_row_and_imports_the_rest(self):
        """A hand-edited status value of an unhashable shape (JSON dict)
        skips like a bogus string: one report line, the other rows still
        import (dict membership would hash the value and TypeError)."""
        export = self._v3(
            planned_transactions=[
                {
                    'name': 'Dict plan',
                    'amount': '10.00',
                    'type': 'expense',
                    'planned_date': '2026-08-01',
                    'status': {'x': 1},
                    'account_name': None,
                    'currency_code': 'PLN',
                },
                {
                    'name': 'Rent plan',
                    'amount': '800.00',
                    'type': 'expense',
                    'planned_date': '2026-08-01',
                    'status': 'done',
                    'account_name': None,
                    'currency_code': 'PLN',
                },
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_planned_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('invalid status', result['skipped']['errors'][0])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertFalse(PlannedTransaction.objects.filter(workspace=ws, name='Dict plan').exists())
        self.assertEqual(PlannedTransaction.objects.get(workspace=ws, name='Rent plan').status, 'done')


class V3RecurringImportTests(AuthMixin, TestCase):
    """Recurring rules round-trip; the occurrence pointer survives restore."""

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _v3(self, **ws_extra):
        ws = {'workspace_name': 'Imported Workspace', 'enabled_currencies': [], 'accounts': [], 'budgets': []}
        ws.update(ws_extra)
        return {'export_version': '3.0', 'workspaces': [ws]}

    def test_recurring_round_trip_preserves_last_generated_date(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        account = AccountFactory(workspace=self.workspace, name='Cash')
        RecurringTransactionFactory(
            account=account,
            workspace=self.workspace,
            currency=account.currency,
            name='Rent',
            interval_kind='monthly',
            start_date=date(2026, 1, 5),
            upfront_count=3,
            last_generated_date=date(2026, 10, 5),
        )

        export = UserService.export_all_data(self.user)
        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        restored = (
            RecurringTransaction.objects.filter(name='Rent', workspace__owner=self.user)
            .exclude(workspace=self.workspace)
            .get()
        )
        # The pointer survives verbatim: next_occurrence_date lands strictly
        # after it, so the restored rule never re-generates a past occurrence.
        self.assertEqual(restored.last_generated_date, date(2026, 10, 5))
        self.assertEqual(restored.next_occurrence_date, date(2026, 11, 5))
        self.assertEqual(restored.account.name, 'Cash')
        self.assertEqual(restored.type, 'expense')
        self.assertTrue(restored.is_active)
        self.assertEqual(restored.upfront_count, 3)
        self.assertFalse(restored.materialize_all)

    def test_legacy_export_without_recurring_section_imports_clean(self):
        """Older v3 files (pre-recurring) lack the key entirely - no errors, no rules."""
        export = self._v3(
            accounts=[{'name': 'Main', 'currency_code': 'PLN'}],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 0)
        self.assertEqual(result['skipped']['errors'], [])
        self.assertEqual(RecurringTransaction.objects.filter(workspace__owner=self.user).count(), 0)

    def test_account_less_recurring_rule_imports_account_less(self):
        export = self._v3(
            recurring_transactions=[
                {
                    'name': 'Tip rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'budget_name': None,
                    'category_name': None,
                    'interval_kind': 'weekly',
                    'interval_count': 2,
                    'start_date': '2026-10-01',
                    'upfront_count': 2,
                    'end_date': None,
                    'is_active': False,
                    'last_generated_date': None,
                }
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 1)
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        rule = RecurringTransaction.objects.get(workspace=ws, name='Tip rule')
        self.assertIsNone(rule.account)
        self.assertEqual(rule.currency.code, 'PLN')
        self.assertEqual(rule.interval_kind, 'weekly')
        self.assertEqual(rule.interval_count, 2)
        self.assertFalse(rule.is_active)
        self.assertIsNone(rule.last_generated_date)
        self.assertEqual(rule.upfront_count, 2)
        self.assertFalse(rule.materialize_all)

    def test_unknown_account_name_skips_with_error(self):
        export = self._v3(
            recurring_transactions=[
                {
                    'name': 'Ghost rule',
                    'amount': '1.00',
                    'account_name': 'Nope',
                    'currency_code': 'PLN',
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                }
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 0)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('unknown account', result['skipped']['errors'][0])

    def test_legacy_export_without_upfront_fields_imports_defaults(self):
        """Pre-change v3 files carry lead_days and lack both new keys - the
        legacy key is ignored (the field is gone) and the new fields land on
        the model defaults."""
        export = self._v3(
            recurring_transactions=[
                {
                    'name': 'Old rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'budget_name': None,
                    'category_name': None,
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'lead_days': 4,
                    'end_date': None,
                    'is_active': True,
                    'last_generated_date': None,
                }
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        rule = RecurringTransaction.objects.get(workspace__owner=self.user, name='Old rule')
        self.assertEqual(rule.upfront_count, 1)
        self.assertFalse(rule.materialize_all)

    def test_type_key_defaults_expense_on_old_exports_and_rides_income(self):
        """Additive contract, same shape as upfront_count above: pre-type
        files lack the key and import expense; an explicit income rides through."""
        export = self._v3(
            recurring_transactions=[
                {
                    'name': 'Old rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'budget_name': None,
                    'category_name': None,
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
                {
                    'name': 'Salary rule',
                    'amount': '5.00',
                    'type': 'income',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'budget_name': None,
                    'category_name': None,
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 2)
        self.assertEqual(result['skipped']['errors'], [])
        old = RecurringTransaction.objects.get(workspace__owner=self.user, name='Old rule')
        self.assertEqual(old.type, 'expense')
        salary = RecurringTransaction.objects.get(workspace__owner=self.user, name='Salary rule')
        self.assertEqual(salary.type, 'income')

    def test_bogus_type_skips_rule_and_imports_the_rest(self):
        """A hand-edited type='bonus' skips that one rule with an error; every
        other rule in the same file still imports."""
        export = self._v3(
            recurring_transactions=[
                {
                    'name': 'Ghost rule',
                    'amount': '5.00',
                    'type': 'bonus',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'budget_name': None,
                    'category_name': None,
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
                {
                    'name': 'Salary rule',
                    'amount': '5.00',
                    'type': 'income',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'budget_name': None,
                    'category_name': None,
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('invalid type', result['skipped']['errors'][0])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertFalse(RecurringTransaction.objects.filter(workspace=ws, name='Ghost rule').exists())
        self.assertEqual(RecurringTransaction.objects.get(workspace=ws, name='Salary rule').type, 'income')

    def test_unhashable_type_dict_skips_rule_and_imports_the_rest(self):
        """A hand-edited recurring type of an unhashable shape (JSON dict)
        skips like a bogus string: one report line, no 500, no rollback."""
        export = self._v3(
            recurring_transactions=[
                {
                    'name': 'Dict rule',
                    'amount': '5.00',
                    'type': {'kind': 'bonus'},
                    'account_name': None,
                    'currency_code': 'PLN',
                    'budget_name': None,
                    'category_name': None,
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
                {
                    'name': 'Salary rule',
                    'amount': '5.00',
                    'type': 'income',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'budget_name': None,
                    'category_name': None,
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('invalid type', result['skipped']['errors'][0])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertFalse(RecurringTransaction.objects.filter(workspace=ws, name='Dict rule').exists())
        self.assertEqual(RecurringTransaction.objects.get(workspace=ws, name='Salary rule').type, 'income')

    def test_bogus_interval_count_string_skips_rule_and_imports_the_rest(self):
        """A hand-edited string interval_count would TypeError inside the
        materialize walk (timedelta(days='2')) and roll back the whole
        import - the row skips with one report line and the rest imports
        verbatim, including a valid non-default interval_count."""
        export = self._v3(
            recurring_transactions=[
                {
                    'name': 'Ghost rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'daily',
                    'interval_count': '2',
                    'materialize_all': True,
                    'end_date': '2100-01-01',
                    'start_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
                {
                    'name': 'Salary rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'weekly',
                    'interval_count': 2,
                    'start_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('invalid interval_count', result['skipped']['errors'][0])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertFalse(RecurringTransaction.objects.filter(workspace=ws, name='Ghost rule').exists())
        salary = RecurringTransaction.objects.get(workspace=ws, name='Salary rule')
        self.assertEqual(salary.interval_count, 2)
        self.assertEqual(salary.interval_kind, 'weekly')

    def test_zero_interval_count_skips_rule_and_imports_the_rest(self):
        """A 0 interval_count would hang the materialize walk forever (its
        stepper advances by timedelta(days=0)) - without the guard this
        test never returns; with it the row skips with one report line and
        the rest imports."""
        export = self._v3(
            recurring_transactions=[
                {
                    'name': 'Ghost rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'daily',
                    'interval_count': 0,
                    'materialize_all': True,
                    'end_date': '2100-01-01',
                    'start_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
                {
                    'name': 'Salary rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('invalid interval_count', result['skipped']['errors'][0])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertFalse(RecurringTransaction.objects.filter(workspace=ws, name='Ghost rule').exists())
        salary = RecurringTransaction.objects.get(workspace=ws, name='Salary rule')
        self.assertEqual(salary.interval_count, 1)

    def test_materialize_all_without_end_date_coerces_to_false(self):
        """A hand-edited materialize_all=true with no end_date would
        IntegrityError the whole atomic import (the
        recurring_materialize_all_requires_end check) - the flag degrades to
        False instead of skipping the rule (category-resolution precedent)."""
        export = self._v3(
            recurring_transactions=[
                {
                    'name': 'Hand edited',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'upfront_count': 2,
                    'materialize_all': True,
                    'end_date': None,
                    'is_active': True,
                    'last_generated_date': None,
                }
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        rule = RecurringTransaction.objects.get(workspace__owner=self.user, name='Hand edited')
        self.assertFalse(rule.materialize_all)
        self.assertEqual(rule.upfront_count, 2)

    def test_materialize_all_past_cap_degrades_to_rolling_rule(self):
        """A hand-edited daily materialize_all=true rule with a far-future
        end_date and no pointer exceeds the 500-occurrence cap the
        create/update path enforces - the flag degrades to False with a
        report line (the rule keeps working as a rolling rule), and the
        nightly run materializes only its window, not every occurrence
        out to end_date."""
        export = self._v3(
            recurring_transactions=[
                {
                    'name': 'Hand edited daily',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'daily',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'upfront_count': 2,
                    'materialize_all': True,
                    'end_date': '2100-01-01',
                    'is_active': True,
                    'last_generated_date': None,
                }
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('materialize_all', result['skipped']['errors'][0])
        rule = RecurringTransaction.objects.get(workspace__owner=self.user, name='Hand edited daily')
        self.assertFalse(rule.materialize_all)
        self.assertEqual(rule.end_date, date(2100, 1, 1))
        # Rolling window only: a daily rule seeded at today (the import
        # run) always finds today's occurrence (catch-up) plus the
        # upfront_count future window - 3 rows, not the ~27k occurrences
        # out to 2100 an uncapped materialize_all run would create.
        created = RecurringTransactionService.generate_due(today=timezone.now().date())
        self.assertEqual(created, 3)
        self.assertEqual(PlannedTransaction.objects.count(), 3)

    def test_materialize_all_rule_round_trip_generates_nothing(self):
        """A materialize_all rule whose pointer covers every occurrence up to
        end_date restores WITHOUT generating: the importer uses plain
        objects.create (never the service create), so restored rules never
        re-materialize what the source system generated."""
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        account = AccountFactory(workspace=self.workspace, name='Cash')
        RecurringTransactionFactory(
            account=account,
            workspace=self.workspace,
            currency=account.currency,
            name='Gym',
            interval_kind='monthly',
            start_date=date(2026, 1, 5),
            upfront_count=1,
            materialize_all=True,
            end_date=date(2026, 6, 5),
            last_generated_date=date(2026, 6, 5),
        )

        export = UserService.export_all_data(self.user)
        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        restored = (
            RecurringTransaction.objects.filter(name='Gym', workspace__owner=self.user)
            .exclude(workspace=self.workspace)
            .get()
        )
        self.assertTrue(restored.materialize_all)
        self.assertEqual(restored.end_date, date(2026, 6, 5))
        self.assertEqual(restored.last_generated_date, date(2026, 6, 5))
        # Import generated nothing on its own (no planned rows anywhere).
        self.assertEqual(PlannedTransaction.objects.count(), 0)
        # The pointer holds, mirroring the round-trip pointer test above:
        # the next occurrence would fall past end_date...
        self.assertIsNone(restored.next_occurrence_date)
        # ...and an explicit-clock pass over every rule (source and restored -
        # both exhausted) creates nothing further.
        self.assertEqual(RecurringTransactionService.generate_due(today=date(2026, 12, 31)), 0)
        self.assertEqual(PlannedTransaction.objects.count(), 0)


class V3ImportConstraintGuardTests(AuthMixin, TestCase):
    """Hand-edited rows violating a model-level rule the import loop guards
    (recurring check-constraint values, Transaction.type choices) skip with
    one report line while the rest of the file imports - each guard mirrors
    one DB-side rule the INSERT would otherwise trip inside the atomic
    import."""

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _v3(self, **ws_extra):
        ws = {'workspace_name': 'Imported Workspace', 'enabled_currencies': [], 'accounts': [], 'budgets': []}
        ws.update(ws_extra)
        return {'export_version': '3.0', 'workspaces': [ws]}

    def test_end_date_before_start_date_skips_rule_and_imports_the_rest(self):
        """A hand-edited end_date earlier than start_date would fire the
        recurring_end_gte_start check at the INSERT inside the atomic import
        (500 + full rollback) - the rule skips with one report line while a
        same-day boundary (end_date == start_date) and a normal rule import."""
        export = self._v3(
            recurring_transactions=[
                {
                    'name': 'Ghost rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-06-01',
                    'upfront_count': 2,
                    'end_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
                {
                    'name': 'Boundary rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'upfront_count': 2,
                    'end_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
                {
                    'name': 'Salary rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'upfront_count': 2,
                    'end_date': '2027-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 2)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('end_date before start_date', result['skipped']['errors'][0])
        self.assertIn('Imported Workspace', result['skipped']['errors'][0])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertFalse(RecurringTransaction.objects.filter(workspace=ws, name='Ghost rule').exists())
        boundary = RecurringTransaction.objects.get(workspace=ws, name='Boundary rule')
        self.assertEqual(boundary.start_date, date(2026, 1, 5))
        self.assertEqual(boundary.end_date, date(2026, 1, 5))
        salary = RecurringTransaction.objects.get(workspace=ws, name='Salary rule')
        self.assertEqual(salary.end_date, date(2027, 1, 5))

    def test_upfront_count_out_of_range_skips_rule_and_imports_the_rest(self):
        """A hand-edited upfront_count outside the DB's 1-24 range
        (recurring_upfront_count_range), or a non-int that breaks the INSERT
        typing, skips the rule with one report line; the range's upper
        boundary (24) still imports."""
        export = self._v3(
            recurring_transactions=[
                {
                    'name': 'Zero rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'upfront_count': 0,
                    'is_active': True,
                    'last_generated_date': None,
                },
                {
                    'name': 'Big rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'upfront_count': 25,
                    'is_active': True,
                    'last_generated_date': None,
                },
                {
                    'name': 'Text rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'upfront_count': '2',
                    'is_active': True,
                    'last_generated_date': None,
                },
                {
                    'name': 'Boundary rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'monthly',
                    'interval_count': 1,
                    'start_date': '2026-01-05',
                    'upfront_count': 24,
                    'is_active': True,
                    'last_generated_date': None,
                },
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 3)
        for error in result['skipped']['errors']:
            self.assertIn('invalid upfront_count', error)
            self.assertIn('Imported Workspace', error)
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        for name in ('Zero rule', 'Big rule', 'Text rule'):
            self.assertFalse(RecurringTransaction.objects.filter(workspace=ws, name=name).exists())
        self.assertEqual(RecurringTransaction.objects.get(workspace=ws, name='Boundary rule').upfront_count, 24)

    def test_interval_count_above_smallint_ceiling_skips_rule_and_imports_the_rest(self):
        """A hand-edited interval_count above 32767 (the
        PositiveSmallIntegerField ceiling) would fail the INSERT with an
        out-of-range error inside the atomic import - the same guard that
        rejects 0/negative/string values skips it with one report line, and
        the ceiling value itself still imports."""
        export = self._v3(
            recurring_transactions=[
                {
                    'name': 'Ghost rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'daily',
                    'interval_count': 32768,
                    'start_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
                {
                    'name': 'Boundary rule',
                    'amount': '5.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                    'interval_kind': 'daily',
                    'interval_count': 32767,
                    'start_date': '2026-01-05',
                    'is_active': True,
                    'last_generated_date': None,
                },
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_recurring_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('invalid interval_count', result['skipped']['errors'][0])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertFalse(RecurringTransaction.objects.filter(workspace=ws, name='Ghost rule').exists())
        self.assertEqual(RecurringTransaction.objects.get(workspace=ws, name='Boundary rule').interval_count, 32767)

    def test_bogus_or_missing_transaction_type_skips_row_and_imports_the_rest(self):
        """Transaction.type has no DB constraint - the choices live only on
        the field - so a hand-edited bogus value imports silently without
        the guard, and a missing key would fail the NOT NULL INSERT. Both
        skip with one report line each; the non-default adjustment type
        still imports."""
        export = self._v3(
            transactions=[
                {
                    'name': 'Ghost tx',
                    'date': '2026-01-05',
                    'description': 'Bogus type',
                    'amount': '10.00',
                    'type': 'bonus',
                    'account_name': None,
                    'currency_code': 'PLN',
                },
                {
                    'name': 'Keyless tx',
                    'date': '2026-01-05',
                    'description': 'Type key missing',
                    'amount': '10.00',
                    'account_name': None,
                    'currency_code': 'PLN',
                },
                {
                    'name': 'Fee tx',
                    'date': '2026-01-05',
                    'description': 'Bank fee',
                    'amount': '3.00',
                    'type': 'adjustment',
                    'account_name': None,
                    'currency_code': 'PLN',
                },
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 2)
        for error in result['skipped']['errors']:
            self.assertIn('invalid type', error)
            self.assertIn('Imported Workspace', error)
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertFalse(Transaction.objects.filter(workspace=ws, description='Bogus type').exists())
        self.assertFalse(Transaction.objects.filter(workspace=ws, description='Type key missing').exists())
        self.assertEqual(Transaction.objects.get(workspace=ws, description='Bank fee').type, 'adjustment')

    def test_unhashable_transaction_type_list_skips_row_and_imports_the_rest(self):
        """A hand-edited transaction type of an unhashable shape (JSON list)
        skips like a bogus string: one report line, no 500, no rollback
        (set/dict membership would hash the value and TypeError inside the
        atomic import)."""
        export = self._v3(
            transactions=[
                {
                    'name': 'List tx',
                    'date': '2026-01-05',
                    'description': 'List type',
                    'amount': '10.00',
                    'type': ['income'],
                    'account_name': None,
                    'currency_code': 'PLN',
                },
                {
                    'name': 'Rent tx',
                    'date': '2026-01-05',
                    'description': 'Rent',
                    'amount': '800.00',
                    'type': 'expense',
                    'account_name': None,
                    'currency_code': 'PLN',
                },
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_transactions'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('invalid type', result['skipped']['errors'][0])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertFalse(Transaction.objects.filter(workspace=ws, description='List type').exists())
        self.assertEqual(Transaction.objects.get(workspace=ws, description='Rent').type, 'expense')


class V3RoundTripTests(AuthMixin, TestCase):
    """Export → wipe → import reproduces the full hierarchy and balances."""

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _build_rich_workspace(self):
        """Populate self.workspace with the whole domain surface."""
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        pln = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')

        checking = AccountFactory(workspace=self.workspace, name='Checking', opening_balance=Decimal('1000.00'))
        savings = AccountFactory(workspace=self.workspace, name='Savings', opening_balance=Decimal('200.00'))
        dollars = AccountFactory(workspace=self.workspace, name='Dollars', currency=usd)

        budget = BudgetFactory(workspace=self.workspace, name='Household')
        BudgetCurrency.objects.create(budget=budget, currency=pln, position=0)
        BudgetCurrency.objects.create(budget=budget, currency=usd, position=1)
        groceries = CategoryFactory(budget=budget, workspace=self.workspace, name='Groceries')
        CategoryFactory(budget=budget, workspace=self.workspace, name='Retired', is_archived=True)
        period = PeriodService.get_or_create_for_date(self.user, budget, date(2026, 7, 15))
        CategoryBudget.objects.create(
            period=period,
            workspace_id=self.workspace.id,
            category=groceries,
            currency=pln,
            amount=Decimal('800.00'),
            created_by=self.user,
        )

        shop = TransactionFactory(
            account=checking,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            description='Weekly shop',
            category=groceries,
            amount=Decimal('120.00'),
            type='expense',
        )
        TransactionItemFactory(
            transaction=shop,
            position=0,
            name='Bread',
            quantity=Decimal('1'),
            unit_price=Decimal('4.99'),
            line_total=Decimal('4.99'),
        )
        TransactionItemFactory(
            transaction=shop,
            position=1,
            name='Tomatoes',
            quantity=Decimal('0.782'),
            unit_price=Decimal('9.99'),
            line_total=Decimal('7.81'),
        )
        TransactionFactory(
            account=dollars,
            workspace=self.workspace,
            date=date(2026, 7, 6),
            description='Converted card payment',
            amount=Decimal('51.20'),
            type='expense',
            original_amount=Decimal('12.99'),
            original_currency=pln,
        )
        TransferFactory(
            from_account=checking,
            to_account=savings,
            workspace=self.workspace,
            from_amount=Decimal('100.00'),
            to_amount=Decimal('100.00'),
            date=date(2026, 7, 7),
        )
        PlannedTransactionFactory(
            account=checking,
            workspace=self.workspace,
            name='Rent',
            amount=Decimal('2000.00'),
            category=groceries,
            planned_date=date(2026, 8, 1),
            status='pending',
        )
        TransactionFactory(
            account=None,
            currency=pln,
            workspace=self.workspace,
            date=date(2026, 7, 8),
            description='Street tips',
            amount=Decimal('20.00'),
            type='expense',
        )
        PlannedTransactionFactory(
            account=None,
            currency=pln,
            workspace=self.workspace,
            name='Cash gift',
            amount=Decimal('50.00'),
            planned_date=date(2026, 8, 15),
            status='pending',
        )
        return checking, dollars

    def test_full_round_trip_reproduces_hierarchy_and_balances(self):
        from accounts.services import AccountService

        checking, dollars = self._build_rich_workspace()
        checking.is_default_for_currency = True
        checking.save()
        checking_balance = AccountService.balance(checking)
        dollars_balance = AccountService.balance(dollars)

        export_data = UserService.export_all_data(self.user)
        self.assertEqual(export_data['export_version'], '3.0')
        # The default-for-currency flag is serialized into the v3 export.
        exported_checking = next(a for a in export_data['workspaces'][0]['accounts'] if a['name'] == 'Checking')
        self.assertTrue(exported_checking['is_default_for_currency'])
        # The budget currency set is serialized in position order.
        exported_budget = next(b for b in export_data['workspaces'][0]['budgets'] if b['name'] == 'Household')
        self.assertEqual(exported_budget['currency_codes'], ['PLN', 'USD'])

        UserService.delete_account(self.user, self.user_password)
        self.assertFalse(User.objects.filter(email=self.user.email).exists())

        from common.tests.factories import UserFactory

        new_user = UserFactory(email='restored@test.com')
        new_user.set_password('newpass123')
        new_user.save()

        result = UserService.import_all_data(new_user, self._make_import_input(export_data))
        self.assertEqual(result['imported_workspaces'], 1)
        self.assertEqual(result['imported_accounts'], 3)
        self.assertEqual(result['imported_budgets'], 1)
        self.assertEqual(result['imported_categories'], 2)
        self.assertEqual(result['imported_transactions'], 3)
        self.assertEqual(result['imported_transfers'], 1)
        self.assertEqual(result['imported_planned_transactions'], 2)

        ws = Workspace.objects.get(owner=new_user)

        # Budgeting hierarchy restored
        budget = Budget.objects.get(workspace=ws, name='Household')
        self.assertEqual(Category.objects.filter(budget=budget).count(), 2)
        self.assertTrue(Category.objects.filter(budget=budget, name='Retired', is_archived=True).exists())
        self.assertEqual(Period.objects.filter(budget=budget).count(), 1)
        self.assertEqual(CategoryBudget.objects.filter(workspace=ws).count(), 1)
        # Budget currency set restored in order with positions.
        self.assertEqual(list(budget.currencies.values_list('position', 'currency__code')), [(0, 'PLN'), (1, 'USD')])

        # Transaction category + original facet restored
        converted = Transaction.objects.get(workspace=ws, description='Converted card payment')
        self.assertEqual(converted.original_amount, Decimal('12.99'))
        self.assertEqual(converted.original_currency.code, 'PLN')
        shop = Transaction.objects.get(workspace=ws, description='Weekly shop')
        self.assertEqual(shop.category.name, 'Groceries')

        # Account-less rows round-trip account-less with their own currency;
        # balances are unaffected (account-less rows enter no balance).
        tips = Transaction.objects.get(workspace=ws, description='Street tips')
        self.assertIsNone(tips.account)
        self.assertEqual(tips.currency.code, 'PLN')
        gift = PlannedTransaction.objects.get(workspace=ws, name='Cash gift')
        self.assertIsNone(gift.account)
        self.assertEqual(gift.currency.code, 'PLN')

        # Line items restored in order; the source fixtures predate remainder
        # rows, so import-time normalization tops the item set up to coverage
        # (120.00 - 4.99 - 7.81) with a fresh remainder row.
        items = list(shop.items.filter(is_remainder=False))
        self.assertEqual([i.name for i in items], ['Bread', 'Tomatoes'])
        self.assertEqual(items[1].quantity, Decimal('0.782'))
        self.assertEqual(items[1].line_total, Decimal('7.81'))
        remainder = shop.items.get(is_remainder=True)
        self.assertEqual(remainder.line_total, Decimal('107.20'))

        # Balances reproduced exactly
        new_checking = Account.objects.get(workspace=ws, name='Checking')
        new_dollars = Account.objects.get(workspace=ws, name='Dollars')
        self.assertEqual(AccountService.balance(new_checking), checking_balance)
        self.assertEqual(AccountService.balance(new_dollars), dollars_balance)
        # The default-for-currency flag survives the export→wipe→import round-trip.
        self.assertTrue(new_checking.is_default_for_currency)
        self.assertFalse(new_dollars.is_default_for_currency)

    def test_multiple_workspaces_round_trip(self):
        self._build_rich_workspace()
        workspace2 = WorkspaceFactory(name='Second Workspace')
        WorkspaceMemberFactory(workspace=workspace2, user=self.user, role='owner')
        workspace2.owner = self.user
        workspace2.save()
        AccountFactory(workspace=workspace2, name='Second Main')

        export_data = UserService.export_all_data(self.user)
        self.assertEqual(len(export_data['workspaces']), 2)

        from common.tests.factories import UserFactory

        new_user = UserFactory(email='multi@test.com')
        new_user.set_password('pass12345')
        new_user.save()
        result = UserService.import_all_data(new_user, self._make_import_input(export_data))
        self.assertEqual(result['imported_workspaces'], 2)


class AccountDeletionOrphanTests(AuthMixin, TestCase):
    """delete_account leaves zero orphans across the PROTECT chains."""

    def test_delete_account_with_custom_currency_and_full_hierarchy(self):
        CurrencyCatalogService.create_custom(self.user, self.workspace.id, code='GOLD', name='Gold', symbol='g')
        gold = CurrencyCatalogService.get_enabled(self.workspace.id, 'GOLD')
        account = AccountFactory(workspace=self.workspace, name='Vault', currency=gold)
        budget = BudgetFactory(workspace=self.workspace)
        category = CategoryFactory(budget=budget, workspace=self.workspace, name='Bars')
        period = PeriodService.get_or_create_for_date(self.user, budget, date(2026, 7, 15))
        CategoryBudget.objects.create(
            period=period,
            workspace_id=self.workspace.id,
            category=category,
            currency=gold,
            amount=Decimal('5.00'),
            created_by=self.user,
        )
        TransactionFactory(
            account=account, workspace=self.workspace, category=category, amount=Decimal('1'), type='expense'
        )

        ws_id = self.workspace.id
        UserService.delete_account(self.user, self.user_password)

        # Everything workspace-scoped is gone; no PROTECT error was raised.
        self.assertFalse(Workspace.objects.filter(id=ws_id).exists())
        self.assertFalse(Account.objects.filter(workspace_id=ws_id).exists())
        self.assertFalse(Transaction.objects.filter(workspace_id=ws_id).exists())
        self.assertFalse(CategoryBudget.objects.filter(workspace_id=ws_id).exists())
        # The workspace-custom currency row is cleaned up too
        from currencies.models import Currency, WorkspaceCurrency

        self.assertFalse(Currency.objects.filter(workspace_id=ws_id).exists())
        self.assertFalse(WorkspaceCurrency.objects.filter(workspace_id=ws_id).exists())
        # Global catalog rows survive
        self.assertTrue(Currency.objects.filter(workspace__isnull=True, code='PLN').exists())

    def test_delete_account_with_account_less_rows_and_custom_currency(self):
        """Account-less rows + the own-currency FK add no orphan class to deletion."""
        CurrencyCatalogService.create_custom(self.user, self.workspace.id, code='GOLD', name='Gold', symbol='g')
        gold = CurrencyCatalogService.get_enabled(self.workspace.id, 'GOLD')
        TransactionFactory(account=None, currency=gold, workspace=self.workspace, amount=Decimal('1'), type='expense')
        PlannedTransactionFactory(account=None, currency=gold, workspace=self.workspace, amount=Decimal('2'))

        ws_id = self.workspace.id
        UserService.delete_account(self.user, self.user_password)

        self.assertFalse(Workspace.objects.filter(id=ws_id).exists())
        self.assertFalse(Transaction.objects.filter(workspace_id=ws_id).exists())
        self.assertFalse(PlannedTransaction.objects.filter(workspace_id=ws_id).exists())
        from currencies.models import Currency

        self.assertFalse(Currency.objects.filter(workspace_id=ws_id).exists())

    def _source_and_adjustment_rows(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        pln = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')
        cash_pln = AccountFactory(workspace=self.workspace, currency=pln)
        card_usd = AccountFactory(workspace=self.workspace, currency=usd)
        source = TransactionFactory(
            account=card_usd,
            workspace=self.workspace,
            amount=Decimal('51.20'),
            type='expense',
            original_amount=Decimal('200.00'),
            original_currency=pln,
        )
        TransactionFactory(
            account=cash_pln,
            workspace=self.workspace,
            amount=Decimal('-200.00'),
            type='adjustment',
            source_transaction=source,
        )

    def test_delete_account_with_source_and_adjustment_rows(self):
        """The self-referential CASCADE inside the transactions table (linked
        auto-adjustments) adds no orphan class to account deletion."""
        self._source_and_adjustment_rows()

        ws_id = self.workspace.id
        UserService.delete_account(self.user, self.user_password)

        self.assertFalse(Workspace.objects.filter(id=ws_id).exists())
        self.assertFalse(Transaction.objects.filter(workspace_id=ws_id).exists())
        self.assertFalse(Account.objects.filter(workspace_id=ws_id).exists())

    def test_delete_workspace_financial_records_with_linked_adjustments(self):
        """Direct pin on the bulk delete: mixed source + generated rows in one
        table delete cleanly (the ordering invariant the workspace-delete and
        reset flows rely on - pinned per the data-deletion skill even though
        this task changes no production deletion code)."""
        self._source_and_adjustment_rows()

        from common.services.base import delete_workspace_financial_records

        ws_id = self.workspace.id
        delete_workspace_financial_records(ws_id)

        self.assertFalse(Transaction.objects.filter(workspace_id=ws_id).exists())
        self.assertFalse(Account.objects.filter(workspace_id=ws_id).exists())

    def test_delete_workspace_financial_records_with_recurring_rules(self):
        """A rule + a materialized row + the PROTECT-referenced account clear in
        one helper call (ordering invariant: rules delete after planned rows and
        before category budgets/accounts - pinned per the data-deletion skill so
        the NEXT FK change stays provable)."""
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        account = AccountFactory(workspace=self.workspace, name='Cash')
        rule = RecurringTransactionFactory(
            account=account,
            workspace=self.workspace,
            currency=account.currency,
            name='Rent',
            last_generated_date=date(2026, 10, 5),
        )
        PlannedTransactionFactory(
            account=account,
            workspace=self.workspace,
            currency=account.currency,
            name='Rent occurrence',
            recurring=rule,
        )

        from common.services.base import delete_workspace_financial_records

        ws_id = self.workspace.id
        delete_workspace_financial_records(ws_id)

        self.assertFalse(RecurringTransaction.objects.filter(workspace_id=ws_id).exists())
        self.assertFalse(PlannedTransaction.objects.filter(workspace_id=ws_id).exists())
        self.assertFalse(Account.objects.filter(workspace_id=ws_id).exists())


class V3BookmarkImportTests(AuthMixin, TestCase):
    """Bookmark round-trip, stale-file tolerance, hand-edited degradation."""

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _v3(self, **ws_extra):
        ws = {'workspace_name': 'Imported Workspace', 'enabled_currencies': [], 'accounts': [], 'budgets': []}
        ws.update(ws_extra)
        return {'export_version': '3.0', 'workspaces': [ws]}

    def _bookmark_row(self, **overrides):
        row = {
            'name': 'Card spends',
            'icon': 'bookmark',
            'color': 'neutral',
            'kind': 'transactions',
            'budget_name': None,
            'account_name': None,
            'currency_code': None,
            'params_names': {},
            'position': 0,
            'is_pinned': True,
        }
        row.update(overrides)
        return row

    def test_bookmarks_round_trip_preserves_targets_order_flags_and_cap(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        cash = AccountFactory(workspace=self.workspace, name='Cash')
        card = AccountFactory(workspace=self.workspace, name='Card', currency=cash.currency)
        budget = BudgetFactory(workspace=self.workspace, name='Household')
        food = CategoryFactory(budget=budget, workspace=self.workspace, name='Food')
        BookmarkFactory(
            user=self.user,
            workspace=self.workspace,
            created_by=self.user,
            updated_by=self.user,
            budget=budget,
            currency_code='PLN',
            name='Household PLN',
            position=0,
        )
        BookmarkFactory(
            user=self.user,
            budget=None,
            currency_code=None,
            workspace=self.workspace,
            created_by=self.user,
            updated_by=self.user,
            kind='transactions',
            name='Card spends',
            position=1,
            is_pinned=False,
            params={'account': f'{cash.id},{card.id}', 'category': str(food.id), 'type': 'expense'},
        )
        BookmarkFactory(
            user=self.user,
            budget=None,
            currency_code=None,
            workspace=self.workspace,
            created_by=self.user,
            updated_by=self.user,
            kind='planned',
            name='All planned',
            position=2,
            is_pinned=False,
        )
        preferences = UserService.get_or_create_preferences(self.user)
        preferences.bookmark_visible_limit = 8
        preferences.save(update_fields=['bookmark_visible_limit'])

        export = UserService.export_all_data(self.user)
        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_bookmarks'], 3)
        self.assertEqual(result['skipped']['errors'], [])
        # Workspace ambiguity (skill rule): the imported copy is renamed, so
        # exclude the AuthMixin workspace instead of matching the new name.
        imported_ws = Workspace.objects.filter(owner=self.user).exclude(id=self.workspace.id).get()
        restored = list(Bookmark.objects.filter(user=self.user, workspace=imported_ws).order_by('position', 'id'))
        self.assertEqual([b.name for b in restored], ['Household PLN', 'Card spends', 'All planned'])
        self.assertEqual([b.position for b in restored], [0, 1, 2])
        budget_bm, tx_bm, planned_bm = restored
        # SAME resolved ids, derived from the RECREATED entities (names in
        # the new workspace), not from the source workspace's ids.
        new_cash = Account.objects.get(workspace=imported_ws, name='Cash')
        new_card = Account.objects.get(workspace=imported_ws, name='Card')
        new_food = Category.objects.get(workspace=imported_ws, name='Food')
        self.assertEqual(budget_bm.budget_id, Budget.objects.get(workspace=imported_ws, name='Household').id)
        self.assertEqual(budget_bm.currency_code, 'PLN')
        self.assertEqual(
            tx_bm.params,
            {'account': f'{new_cash.id},{new_card.id}', 'category': str(new_food.id), 'type': 'expense'},
        )
        self.assertFalse(tx_bm.is_pinned)
        self.assertFalse(planned_bm.is_pinned)
        self.assertEqual(planned_bm.params, {})
        preferences.refresh_from_db()
        self.assertEqual(preferences.bookmark_visible_limit, 8)

    def test_account_bookmark_round_trip_by_account_name(self):
        """Account bookmarks round-trip by account_name, mirroring budget_name."""
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        cash = AccountFactory(workspace=self.workspace, name='Cash')
        BookmarkFactory(
            user=self.user,
            workspace=self.workspace,
            created_by=self.user,
            updated_by=self.user,
            kind='account',
            budget=None,
            currency_code=None,
            account=cash,
            name='Cash page',
            position=0,
        )

        export = UserService.export_all_data(self.user)
        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_bookmarks'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        imported_ws = Workspace.objects.filter(owner=self.user).exclude(id=self.workspace.id).get()
        bm = Bookmark.objects.get(user=self.user, workspace=imported_ws, name='Cash page')
        self.assertEqual(bm.kind, 'account')
        self.assertEqual(bm.account_id, Account.objects.get(workspace=imported_ws, name='Cash').id)
        self.assertIsNone(bm.budget_id)
        self.assertIsNone(bm.currency_code)
        self.assertEqual(bm.params, {})

    def test_unresolvable_account_name_on_account_bookmark_skips_row(self):
        """The graceful-skip rule budget bookmarks follow: the account IS the
        bookmark, so an unresolvable account_name skips the row whole."""
        export = self._v3(
            accounts=[{'name': 'Main', 'currency_code': 'PLN'}],
            bookmarks=[self._bookmark_row(kind='account', budget_name=None, currency_code=None, account_name='Ghost')],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_bookmarks'], 0)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('unknown account', result['skipped']['errors'][0])
        self.assertEqual(Bookmark.objects.filter(user=self.user).exclude(workspace=self.workspace).count(), 0)

    def test_transfers_bookmark_imports_with_params(self):
        """The transfers kind is a list kind: params import (ids resolved)."""
        export = self._v3(
            accounts=[{'name': 'Main', 'currency_code': 'PLN'}],
            bookmarks=[self._bookmark_row(kind='transfers', params_names={'account': 'Main'})],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_bookmarks'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        bm = Bookmark.objects.get(workspace=ws, name='Card spends')
        self.assertEqual(bm.kind, 'transfers')
        self.assertEqual(bm.params, {'account': str(Account.objects.get(workspace=ws, name='Main').id)})

    def test_pre_pinned_export_flags_map_as_migration_does(self):
        """Pre-rename files carry is_active/is_archived (no is_pinned key):
        pinned derives exactly as the data migration does (active and not
        archived). is_pinned=None in the row builder removes the current key
        so the legacy mapping path is exercised."""
        export = self._v3(
            accounts=[{'name': 'Main', 'currency_code': 'PLN'}],
            bookmarks=[
                self._bookmark_row(name='Still pinned', is_pinned=None, is_active=True, is_archived=False),
                self._bookmark_row(name='Deactivated', is_pinned=None, is_active=False, is_archived=False),
                self._bookmark_row(name='Was archived', is_pinned=None, is_active=True, is_archived=True),
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_bookmarks'], 3)
        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        pinned_by_name = dict(Bookmark.objects.filter(workspace=ws).values_list('name', 'is_pinned'))
        self.assertEqual(pinned_by_name, {'Still pinned': True, 'Deactivated': False, 'Was archived': False})

    def test_legacy_export_without_bookmarks_section_imports_clean(self):
        """Pre-bookmarks v3 files lack the key (and the preferences key) - no crash, no rows."""
        export = self._v3(accounts=[{'name': 'Main', 'currency_code': 'PLN'}])

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_bookmarks'], 0)
        self.assertEqual(result['skipped']['errors'], [])
        self.assertEqual(Bookmark.objects.filter(user=self.user).exclude(workspace=self.workspace).count(), 0)

    def test_unresolvable_account_in_params_drops_id_with_error(self):
        """The recorded divergence: one bad id drops, the bookmark still imports."""
        export = self._v3(
            accounts=[{'name': 'Main', 'currency_code': 'PLN'}],
            bookmarks=[self._bookmark_row(params_names={'account': 'Main, Ghost', 'type': 'expense'})],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_bookmarks'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('unknown account', result['skipped']['errors'][0])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        bm = Bookmark.objects.get(workspace=ws, name='Card spends')
        main = Account.objects.get(workspace=ws, name='Main')
        self.assertEqual(bm.params, {'account': str(main.id), 'type': 'expense'})

    def test_all_unresolvable_category_drops_the_key_entirely(self):
        """A translated key with zero resolvable ids is removed - an empty CSV
        filter would narrow the bookmark to nothing."""
        export = self._v3(bookmarks=[self._bookmark_row(params_names={'category': 'A::B', 'type': 'expense'})])

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_bookmarks'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('unknown category', result['skipped']['errors'][0])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertEqual(Bookmark.objects.get(workspace=ws, name='Card spends').params, {'type': 'expense'})

    def test_unresolvable_budget_name_on_budget_bookmark_skips_row(self):
        export = self._v3(
            bookmarks=[self._bookmark_row(kind='budget', budget_name='Nope', currency_code='PLN')],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_bookmarks'], 0)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('unknown budget', result['skipped']['errors'][0])
        self.assertEqual(Bookmark.objects.filter(user=self.user).exclude(workspace=self.workspace).count(), 0)

    def test_unknown_kind_skips_row(self):
        export = self._v3(bookmarks=[self._bookmark_row(kind='weather')])

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_bookmarks'], 0)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('invalid kind', result['skipped']['errors'][0])

    def test_missing_name_or_kind_skips_row(self):
        export = self._v3(
            bookmarks=[
                self._bookmark_row(name=None),
                self._bookmark_row(name='No kind', kind=None),
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_bookmarks'], 0)
        self.assertEqual(len(result['skipped']['errors']), 2)
        self.assertIn('missing name or kind', result['skipped']['errors'][0])
        self.assertIn('missing name or kind', result['skipped']['errors'][1])

    def test_duplicate_names_within_file_skip_second_row(self):
        """The CI unique constraint would IntegrityError the whole atomic
        import; the guard degrades to skipping the duplicate row."""
        export = self._v3(bookmarks=[self._bookmark_row(), self._bookmark_row(name='card spends')])

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_bookmarks'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('duplicate name', result['skipped']['errors'][0])

    def test_bookmark_visible_limit_degrades_on_invalid_value(self):
        export = self._v3()
        export['preferences'] = {'bookmark_visible_limit': 'lots'}

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        preferences = UserService.get_or_create_preferences(self.user)
        self.assertEqual(preferences.bookmark_visible_limit, 5)


class V3FavoriteImportTests(AuthMixin, TestCase):
    """Favorite round-trip, stale-file tolerance, hand-edited degradation."""

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _v3(self, **ws_extra):
        ws = {'workspace_name': 'Imported Workspace', 'enabled_currencies': [], 'accounts': [], 'budgets': []}
        ws.update(ws_extra)
        return {'export_version': '3.0', 'workspaces': [ws]}

    def _favorite_row(self, **overrides):
        row = {
            'name': 'Coffee',
            'type': 'expense',
            'description': 'Latte',
            'amount': '4.50',
            'account_name': None,
            'budget_name': None,
            'category_name': None,
            'note': None,
            'position': 0,
        }
        row.update(overrides)
        return row

    def test_favorites_round_trip_preserves_fields_refs_and_positions(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        cash = AccountFactory(workspace=self.workspace, name='Cash')
        budget = BudgetFactory(workspace=self.workspace, name='Household')
        food = CategoryFactory(budget=budget, workspace=self.workspace, name='Food')
        TransactionFavoriteFactory(
            user=self.user,
            workspace=self.workspace,
            created_by=self.user,
            updated_by=self.user,
            name='Coffee',
            type='expense',
            description='Latte',
            amount=Decimal('4.50'),
            account=cash,
            category=food,
            note='Oat milk',
            position=0,
        )
        TransactionFavoriteFactory(
            user=self.user,
            workspace=self.workspace,
            created_by=self.user,
            updated_by=self.user,
            name='Salary',
            type='income',
            description='Monthly salary',
            amount=None,
            account=None,
            category=None,
            note=None,
            position=1,
        )

        export = UserService.export_all_data(self.user)
        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_favorites'], 2)
        self.assertEqual(result['skipped']['errors'], [])
        # Workspace ambiguity (skill rule): the imported copy is renamed, so
        # exclude the AuthMixin workspace instead of matching the new name.
        imported_ws = Workspace.objects.filter(owner=self.user).exclude(id=self.workspace.id).get()
        restored = list(
            TransactionFavorite.objects.filter(user=self.user, workspace=imported_ws).order_by('position', 'id')
        )
        self.assertEqual([f.name for f in restored], ['Coffee', 'Salary'])
        self.assertEqual([f.position for f in restored], [0, 1])
        coffee, salary = restored
        # SAME resolved ids, derived from the RECREATED entities (names in
        # the new workspace), not from the source workspace's ids.
        new_cash = Account.objects.get(workspace=imported_ws, name='Cash')
        new_food = Category.objects.get(workspace=imported_ws, name='Food')
        self.assertEqual(coffee.type, 'expense')
        self.assertEqual(coffee.description, 'Latte')
        self.assertEqual(coffee.amount, Decimal('4.50'))
        self.assertEqual(coffee.account_id, new_cash.id)
        self.assertEqual(coffee.category_id, new_food.id)
        self.assertEqual(coffee.budget_id, new_food.budget_id)
        self.assertEqual(coffee.note, 'Oat milk')
        self.assertIsNone(salary.amount)
        self.assertIsNone(salary.account_id)
        self.assertIsNone(salary.category_id)

    def test_legacy_export_without_favorites_section_imports_clean(self):
        """Pre-favorites v3 files lack the key - no crash, no rows, no errors."""
        export = self._v3(accounts=[{'name': 'Main', 'currency_code': 'PLN'}])

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_favorites'], 0)
        self.assertEqual(result['skipped']['errors'], [])
        self.assertEqual(
            TransactionFavorite.objects.filter(user=self.user).exclude(workspace=self.workspace).count(), 0
        )

    def test_unresolvable_account_name_imports_null_no_error(self):
        """A favorite is a convenience template: the row stays, the
        unresolvable reference clears (no error - the bookmark-params
        divergence does not apply; there is no partial utility to preserve
        per id, the whole reference is optional)."""
        export = self._v3(
            accounts=[{'name': 'Main', 'currency_code': 'PLN'}],
            favorites=[self._favorite_row(account_name='Ghost')],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_favorites'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        favorite = TransactionFavorite.objects.get(workspace=ws, name='Coffee')
        self.assertIsNone(favorite.account_id)
        self.assertEqual(favorite.description, 'Latte')

    def test_unresolvable_category_name_imports_null_no_error(self):
        export = self._v3(favorites=[self._favorite_row(budget_name='Nope', category_name='Food')])

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_favorites'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        favorite = TransactionFavorite.objects.get(workspace=ws, name='Coffee')
        self.assertIsNone(favorite.category_id)

    def test_resolvable_refs_rebuild_ids(self):
        export = self._v3(
            accounts=[{'name': 'Main', 'currency_code': 'PLN'}],
            budgets=[
                {
                    'name': 'Household',
                    'categories': [{'name': 'Food', 'is_archived': False}],
                }
            ],
            favorites=[self._favorite_row(account_name='Main', budget_name='Household', category_name='Food')],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_favorites'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        favorite = TransactionFavorite.objects.get(workspace=ws, name='Coffee')
        self.assertEqual(favorite.account_id, Account.objects.get(workspace=ws, name='Main').id)
        self.assertEqual(favorite.category_id, Category.objects.get(workspace=ws, name='Food').id)

    def test_unknown_type_skips_row(self):
        export = self._v3(favorites=[self._favorite_row(type='transfer')])

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_favorites'], 0)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('invalid type', result['skipped']['errors'][0])

    def test_missing_name_type_or_description_skips_row(self):
        export = self._v3(
            favorites=[
                self._favorite_row(name=None),
                self._favorite_row(type=None),
                self._favorite_row(description=None),
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_favorites'], 0)
        self.assertEqual(len(result['skipped']['errors']), 3)
        for error in result['skipped']['errors']:
            self.assertIn('missing name, type or description', error)

    def test_duplicate_names_within_file_skip_second_row(self):
        """The CI unique constraint would IntegrityError the whole atomic
        import; the guard degrades to skipping the duplicate row."""
        export = self._v3(favorites=[self._favorite_row(), self._favorite_row(name='coffee')])

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_favorites'], 1)
        self.assertEqual(len(result['skipped']['errors']), 1)
        self.assertIn('duplicate name', result['skipped']['errors'][0])

    def test_non_numeric_amount_degrades_to_null(self):
        """A hand-edited non-numeric amount would DataError inside the
        atomic import; it degrades to None instead of skipping the row."""
        export = self._v3(favorites=[self._favorite_row(amount='lots')])

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['imported_favorites'], 1)
        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertIsNone(TransactionFavorite.objects.get(workspace=ws, name='Coffee').amount)


class V3DisplayPreferencesImportTests(AuthMixin, TestCase):
    """Theme, start_page and density round-trip; stale files degrade to defaults."""

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _v3(self, **ws_extra):
        ws = {'workspace_name': 'Imported Workspace', 'enabled_currencies': [], 'accounts': [], 'budgets': []}
        ws.update(ws_extra)
        return {'export_version': '3.0', 'workspaces': [ws]}

    def _set_display_preferences(self, theme, start_page, density):
        preferences = UserService.get_or_create_preferences(self.user)
        preferences.theme = theme
        preferences.start_page = start_page
        preferences.density = density
        preferences.save(update_fields=['theme', 'start_page', 'density'])
        return preferences

    def test_display_preferences_round_trip(self):
        """The exported values restore, replacing the account's current ones."""
        preferences = self._set_display_preferences('dark', 'budget', 'compact')

        export = UserService.export_all_data(self.user)
        # Change the stored values so the import must carry the EXPORTED ones.
        self._set_display_preferences('light', 'activity', 'comfortable')

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        preferences.refresh_from_db()
        self.assertEqual(preferences.theme, 'dark')
        self.assertEqual(preferences.start_page, 'budget')
        self.assertEqual(preferences.density, 'compact')

    def test_file_without_display_keys_leaves_account_values_untouched(self):
        """An older file whose preferences carry only the bookmark key leaves
        the three display choices alone (and still restores the key it has)."""
        preferences = self._set_display_preferences('dark', 'budget', 'compact')

        export = self._v3()
        export['preferences'] = {'bookmark_visible_limit': 3}

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        preferences.refresh_from_db()
        self.assertEqual(preferences.theme, 'dark')
        self.assertEqual(preferences.start_page, 'budget')
        self.assertEqual(preferences.density, 'compact')
        self.assertEqual(preferences.bookmark_visible_limit, 3)

    def test_unknown_theme_degrades_to_model_default(self):
        """A hand-edited unknown theme restores the theme model default and
        leaves the other display keys alone."""
        preferences = self._set_display_preferences('dark', 'budget', 'compact')

        export = self._v3()
        export['preferences'] = {'theme': 'neon'}

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        preferences.refresh_from_db()
        self.assertEqual(preferences.theme, 'system')
        self.assertEqual(preferences.start_page, 'budget')
        self.assertEqual(preferences.density, 'compact')

    def test_unknown_start_page_degrades_to_model_default(self):
        """A hand-edited unknown start_page restores the start_page model
        default and leaves the other display keys alone."""
        preferences = self._set_display_preferences('dark', 'budget', 'compact')

        export = self._v3()
        export['preferences'] = {'start_page': 7}

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        preferences.refresh_from_db()
        self.assertEqual(preferences.theme, 'dark')
        self.assertEqual(preferences.start_page, 'home')
        self.assertEqual(preferences.density, 'compact')

    def test_unknown_density_degrades_to_model_default(self):
        """A hand-edited unknown density (a bool) restores the density model
        default and leaves the other display keys alone."""
        preferences = self._set_display_preferences('dark', 'budget', 'compact')

        export = self._v3()
        export['preferences'] = {'density': True}

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        preferences.refresh_from_db()
        self.assertEqual(preferences.theme, 'dark')
        self.assertEqual(preferences.start_page, 'budget')
        self.assertEqual(preferences.density, 'comfortable')

    def test_language_font_and_number_format_stay_unimported(self):
        """The UX preferences that never round-tripped still do not, even when
        the file carries other values for them."""
        preferences = UserService.get_or_create_preferences(self.user)
        preferences.language = 'pl'
        preferences.font_family = 'jetbrains-mono'
        preferences.number_format = 'eu'
        preferences.save(update_fields=['language', 'font_family', 'number_format'])

        export = self._v3()
        export['preferences'] = {'language': 'uk', 'font_family': 'geist', 'number_format': 'en'}

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        preferences.refresh_from_db()
        self.assertEqual(preferences.language, 'pl')
        self.assertEqual(preferences.font_family, 'jetbrains-mono')
        self.assertEqual(preferences.number_format, 'eu')


class V3MemberSettingsImportTests(AuthMixin, TestCase):
    """Member view-settings round-trip, stale-file tolerance, hand-edited degradation."""

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _v3(self, **ws_extra):
        ws = {'workspace_name': 'Imported Workspace', 'enabled_currencies': [], 'accounts': [], 'budgets': []}
        ws.update(ws_extra)
        return {'export_version': '3.0', 'workspaces': [ws]}

    def test_member_settings_round_trip(self):
        blob = {
            'planned': {'status': 'pending', 'range': 'month', 'view': 'recurring', 'ordering': 'name'},
            'transactions': {'range': None, 'type': ['income', 'expense'], 'ordering': '-date'},
            'transfers': {'range': 'week'},
        }
        UserWorkspaceSettingsFactory(
            workspace=self.workspace,
            user=self.user,
            created_by=self.user,
            updated_by=self.user,
            settings=blob,
        )

        export = UserService.export_all_data(self.user)
        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        # Workspace ambiguity (skill rule): the imported copy is renamed, so
        # exclude the AuthMixin workspace instead of matching the new name.
        imported_ws = Workspace.objects.filter(owner=self.user).exclude(id=self.workspace.id).get()
        row = UserWorkspaceSettings.objects.get(workspace=imported_ws, user=self.user)
        # The import stores the NORMALIZED blob: the raw stored v1 blob
        # gains the home facet on restore (the read shape it now serves as,
        # with the chart facets at their null defaults) and the
        # calendar saved-view facet at its null defaults (v4).
        self.assertEqual(
            row.settings,
            {
                **blob,
                'home': {'sections': None, 'charts': None, 'pinned_category_ids': None},
                'calendar': {'view': None, 'layers': None},
            },
        )
        self.assertEqual(row.version, UserWorkspaceSettingsService.CURRENT_VERSION)
        self.assertEqual(row.created_by, self.user)

    def test_stale_export_without_member_settings_imports_clean(self):
        """Pre-member-settings v3 files lack the key - no KeyError, no row, no errors."""
        export = self._v3(accounts=[{'name': 'Main', 'currency_code': 'PLN'}])

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        self.assertEqual(
            UserWorkspaceSettings.objects.filter(user=self.user).exclude(workspace=self.workspace).count(), 0
        )

    def test_hand_edited_blob_normalizes_on_import(self):
        """Garbage facet values degrade to null and unknown keys drop - the
        file never writes junk into the restored blob."""
        export = self._v3(
            member_settings={
                'planned': {'status': 'garbage', 'range': 'year', 'view': 'recurring', 'ordering': 'name'},
                'unknown_page': {'anything': True},
            }
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        row = UserWorkspaceSettings.objects.get(workspace=ws, user=self.user)
        self.assertEqual(
            row.settings,
            {
                'planned': {'status': None, 'range': 'year', 'view': 'recurring', 'ordering': 'name'},
                'transactions': {'range': None, 'type': None, 'ordering': None},
                'transfers': {'range': None},
                'calendar': {'view': None, 'layers': None},
                'home': {'sections': None, 'charts': None, 'pinned_category_ids': None},
            },
        )

    def test_all_null_blob_creates_no_row(self):
        """A blob with zero information (all values unknown) creates nothing -
        the leanest correct restore; the member's next GET materializes
        fresh defaults."""
        export = self._v3(member_settings={'planned': {'status': 'garbage'}, 'transfers': {'range': 'nope'}})

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertEqual(UserWorkspaceSettings.objects.filter(workspace=ws).count(), 0)


class V3WorkspaceAppearanceImportTests(AuthMixin, TestCase):
    """Workspace icon/color round trip; pre-appearance v3 files import None.

    The import path restores the keys AS GIVEN without re-validating
    through the schemas (the bookmarks/appearance precedent).
    """

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def test_workspace_icon_and_color_round_trip(self):
        self.workspace.icon = 'wallet'
        self.workspace.color = 'blue'
        self.workspace.save(update_fields=['icon', 'color'])

        export = UserService.export_all_data(self.user)
        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        # Workspace ambiguity (skill rule): the imported copy is renamed
        # (conflict_strategy='rename'), so exclude the source workspace.
        imported_ws = Workspace.objects.filter(owner=self.user).exclude(id=self.workspace.id).get()
        self.assertEqual(imported_ws.icon, 'wallet')
        self.assertEqual(imported_ws.color, 'blue')

    def test_older_v3_file_imports_null_workspace_appearance(self):
        """A v3 file without the icon/color keys imports None for both."""
        export = {
            'export_version': '3.0',
            'workspaces': [
                {'workspace_name': 'Imported Workspace', 'enabled_currencies': [], 'accounts': [], 'budgets': []}
            ],
        }

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertIsNone(ws.icon)
        self.assertIsNone(ws.color)


class V3AppearanceImportTests(AuthMixin, TestCase):
    """Account color/icon/note/exclusion and category appearance restore.

    Older v3 files whose rows predate the keys import the defaults; a
    hand-edited invalid color imports AS GIVEN - the import path restores
    raw rows without re-validating through the schemas (the bookmarks
    precedent).
    """

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _v3(self, accounts=None, budgets=None):
        ws = {
            'workspace_name': 'Imported Workspace',
            'enabled_currencies': [],
            'accounts': accounts or [],
            'budgets': budgets or [],
        }
        return {'export_version': '3.0', 'workspaces': [ws]}

    def test_appearance_fields_round_trip(self):
        export = self._v3(
            accounts=[
                {
                    'name': 'Cash',
                    'type': 'cash',
                    'currency_code': 'PLN',
                    'color': 'positive',
                    'icon': 'wallet',
                    'note': 'Travel cash',
                    'exclude_from_totals': True,
                }
            ],
            budgets=[
                {
                    'name': 'Household',
                    'color': 'violet',
                    'icon': 'home',
                    'categories': [
                        {'name': 'Food', 'color': 'blue', 'icon': 'utensils', 'display_order': 2},
                    ],
                }
            ],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        account = Account.objects.get(workspace=ws, name='Cash')
        self.assertEqual(account.color, 'positive')
        self.assertEqual(account.icon, 'wallet')
        self.assertEqual(account.note, 'Travel cash')
        self.assertTrue(account.exclude_from_totals)
        category = Category.objects.get(workspace=ws, name='Food')
        self.assertEqual(category.color, 'blue')
        self.assertEqual(category.icon, 'utensils')
        self.assertEqual(category.display_order, 2)

    def test_older_v3_file_imports_defaults(self):
        """Rows without the keys restore the model defaults (older exports
        import with defaults)."""
        export = self._v3(
            accounts=[{'name': 'Plain', 'currency_code': 'PLN'}],
            budgets=[{'name': 'General', 'categories': [{'name': 'Food'}]}],
        )

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        account = Account.objects.get(workspace=ws, name='Plain')
        self.assertIsNone(account.color)
        self.assertIsNone(account.icon)
        self.assertIsNone(account.note)
        self.assertFalse(account.exclude_from_totals)
        category = Category.objects.get(workspace=ws, name='Food')
        self.assertIsNone(category.color)
        self.assertIsNone(category.icon)
        self.assertEqual(category.display_order, 0)

    def test_invalid_color_imports_as_given(self):
        # Import never validates through the schemas (the bookmarks precedent):
        # a hand-edited non-member color round-trips verbatim instead of being
        # rejected or nulled.
        export = self._v3(accounts=[{'name': 'Odd', 'currency_code': 'PLN', 'color': 'neon'}])

        result = UserService.import_all_data(self.user, self._make_import_input(export))

        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        account = Account.objects.get(workspace=ws, name='Odd')
        self.assertEqual(account.color, 'neon')
