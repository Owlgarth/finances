"""Tests for reports API endpoints (rebuilt on the account/budgeting models)."""

from datetime import date, timedelta
from decimal import Decimal

from django.test import TestCase
from django.utils import timezone

from accounts.factories import AccountFactory
from accounts.services import AccountService
from budgeting.factories import BudgetFactory
from budgeting.models import CategoryBudget
from budgeting.services import PeriodService
from categories.factories import CategoryFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from currencies.services import CurrencyCatalogService
from planned_transactions.factories import PlannedTransactionFactory, RecurringTransactionFactory
from transactions.factories import ReceiptCaptureFactory, TransactionFactory, TransactionItemFactory
from transactions.models import ReceiptCapture
from transfers.factories import TransferFactory


def _covered_transaction(**kwargs):
    """TransactionFactory wrapper giving non-adjustment rows a full-coverage
    remainder item, so item-based aggregates see the transaction's amount."""
    tx = TransactionFactory(**kwargs)
    if tx.type != 'adjustment':
        TransactionItemFactory(
            transaction=tx,
            position=0,
            name='',
            quantity=Decimal('1'),
            unit_price=None,
            line_total=tx.amount,
            is_remainder=True,
        )
    return tx


class ReportsTestCase(AuthMixin, APIClientMixin, TestCase):
    """Base setup: PLN + USD accounts, a monthly budget, categories."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')

        self.checking = AccountFactory(workspace=self.workspace, name='Checking', opening_balance=Decimal('1000.00'))
        self.dollars = AccountFactory(workspace=self.workspace, name='Dollars', currency=usd)

        self.budget = BudgetFactory(workspace=self.workspace)
        self.groceries = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Groceries')
        self.transport = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Transport')
        self.period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        self.pln = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')


class TestBudgetSummary(ReportsTestCase):
    def setUp(self):
        super().setUp()
        CategoryBudget.objects.create(
            period=self.period,
            workspace_id=self.workspace.id,
            category=self.groceries,
            currency=self.pln,
            amount=Decimal('1000.00'),
            created_by=self.user,
        )
        CategoryBudget.objects.create(
            period=self.period,
            workspace_id=self.workspace.id,
            category=self.transport,
            currency=self.pln,
            amount=Decimal('500.00'),
            created_by=self.user,
        )

    def test_budget_summary_planned_vs_actual(self):
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            category=self.groceries,
            amount=Decimal('250.00'),
            type='expense',
        )
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 10),
            category=self.transport,
            amount=Decimal('50.00'),
            type='expense',
        )

        data = self.get(
            f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id={self.period.id}',
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['budget']['id'], self.budget.id)
        self.assertEqual(data['period']['id'], self.period.id)

        by_category = {item['category_name']: item for item in data['items']}
        self.assertEqual(by_category['Groceries']['planned'], '1000.00')
        self.assertEqual(by_category['Groceries']['actual'], '250.00')
        self.assertEqual(by_category['Groceries']['remaining'], '750.00')
        self.assertEqual(by_category['Transport']['actual'], '50.00')

        self.assertEqual(data['totals']['PLN']['planned'], '1500.00')
        self.assertEqual(data['totals']['PLN']['actual'], '300.00')

    def test_budget_summary_counts_account_less_actuals_by_own_currency(self):
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        _covered_transaction(
            account=None,
            currency=usd,
            workspace=self.workspace,
            date=date(2026, 7, 8),
            category=self.groceries,
            amount=Decimal('80.00'),
            type='expense',
        )

        data = self.get(
            f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id={self.period.id}',
            **self.auth_headers(),
        )
        self.assertStatus(200)
        by_key = {(i['category_name'], i['currency_code']): i for i in data['items']}
        self.assertEqual(by_key[('Groceries', 'USD')]['actual'], '80.00')
        self.assertEqual(by_key[('Groceries', 'USD')]['planned'], '0.00')
        self.assertEqual(data['totals']['USD']['actual'], '80.00')
        self.assertEqual(data['totals']['PLN']['planned'], '1500.00')

    def test_budget_summary_excludes_adjustments_and_income(self):
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            category=self.groceries,
            amount=Decimal('100.00'),
            type='expense',
        )
        # Adjustments are uncategorized and excluded; income is not an actual.
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 6),
            amount=Decimal('-30.00'),
            type='adjustment',
        )

        data = self.get(
            f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id={self.period.id}',
            **self.auth_headers(),
        )
        by_category = {item['category_name']: item for item in data['items']}
        self.assertEqual(by_category['Groceries']['actual'], '100.00')
        # The uncategorized adjustment feeds no outside figure either
        # (adjustments never count).
        self.assertEqual(data['outside_budget'], {})

    def test_budget_summary_actual_outside_period_ignored(self):
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 8, 5),  # next month
            category=self.groceries,
            amount=Decimal('999.00'),
            type='expense',
        )

        data = self.get(
            f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id={self.period.id}',
            **self.auth_headers(),
        )
        by_category = {item['category_name']: item for item in data['items']}
        self.assertEqual(by_category['Groceries']['actual'], '0.00')

    def test_budget_summary_splits_transaction_items_across_categories(self):
        tx = TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            category=self.groceries,
            amount=Decimal('100.00'),
            type='expense',
        )
        # Remainder carries the uncovered 30.00 and inherits groceries.
        TransactionItemFactory(
            transaction=tx,
            position=0,
            name='',
            is_remainder=True,
            quantity=Decimal('1'),
            unit_price=None,
            line_total=Decimal('30.00'),
        )
        # Inherited item, no line_total: effective total = quantity x unit_price.
        TransactionItemFactory(
            transaction=tx,
            position=1,
            name='Apples',
            quantity=Decimal('2'),
            unit_price=Decimal('20.00'),
            line_total=None,
        )
        # Explicit per-item category in the same budget.
        TransactionItemFactory(
            transaction=tx,
            position=2,
            name='Bus ticket',
            line_total=Decimal('30.00'),
            category=self.transport,
        )

        data = self.get(
            f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id={self.period.id}',
            **self.auth_headers(),
        )
        self.assertStatus(200)
        by_category = {item['category_name']: item for item in data['items']}
        # 40.00 inherited apples + 30.00 remainder under groceries; 30.00 explicit transport.
        self.assertEqual(by_category['Groceries']['actual'], '70.00')
        self.assertEqual(by_category['Groceries']['remaining'], '930.00')
        self.assertEqual(by_category['Transport']['actual'], '30.00')
        self.assertEqual(data['totals']['PLN']['actual'], '100.00')

    def test_budget_summary_excludes_cross_budget_explicit_items(self):
        other_budget = BudgetFactory(workspace=self.workspace)
        rent = CategoryFactory(budget=other_budget, workspace=self.workspace, name='Rent')
        other_period = PeriodService.get_or_create_for_date(self.user, other_budget, date(2026, 7, 15))
        # Read-side fixture only: the write paths reject cross-budget item
        # categories; the aggregation must still attribute by the
        # item's own category, never the transaction's.
        tx = TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            category=self.groceries,
            amount=Decimal('100.00'),
            type='expense',
        )
        TransactionItemFactory(
            transaction=tx,
            position=0,
            name='',
            is_remainder=True,
            quantity=Decimal('1'),
            unit_price=None,
            line_total=Decimal('75.00'),
        )
        TransactionItemFactory(
            transaction=tx,
            position=1,
            name='Rent share',
            line_total=Decimal('25.00'),
            category=rent,
        )

        data = self.get(
            f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id={self.period.id}',
            **self.auth_headers(),
        )
        by_category = {item['category_name']: item for item in data['items']}
        self.assertEqual(by_category['Groceries']['actual'], '75.00')
        self.assertNotIn('Rent', by_category)

        other = self.get(
            f'/api/reports/budget-summary?budget_id={other_budget.id}&period_id={other_period.id}',
            **self.auth_headers(),
        )
        other_by = {item['category_name']: item for item in other['items']}
        self.assertEqual(other_by['Rent']['actual'], '25.00')

    def test_budget_summary_excludes_income_items(self):
        income = TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 6),
            category=self.groceries,
            amount=Decimal('500.00'),
            type='income',
        )
        TransactionItemFactory(
            transaction=income,
            position=0,
            name='',
            is_remainder=True,
            quantity=Decimal('1'),
            unit_price=None,
            line_total=Decimal('500.00'),
        )

        data = self.get(
            f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id={self.period.id}',
            **self.auth_headers(),
        )
        by_category = {item['category_name']: item for item in data['items']}
        self.assertEqual(by_category['Groceries']['actual'], '0.00')
        # Income lands in the workspace-wide outside figure - categorized
        # or not - and never in a category row or the totals' actual.
        self.assertEqual(
            data['outside_budget'],
            {'PLN': {'uncategorized_spending': '0.00', 'uncategorized_count': 0, 'income': '500.00'}},
        )
        self.assertEqual(data['totals']['PLN']['actual'], '0.00')

    def test_budget_summary_period_not_found(self):
        self.get(
            f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id=99999',
            **self.auth_headers(),
        )
        self.assertStatus(404)

    def test_budget_summary_without_auth_fails(self):
        self.get(f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id={self.period.id}')
        self.assertStatus(401)


class TestBudgetSummaryScheduledFigures(ReportsTestCase):
    """Scheduled figures per category and the top-level expected income.

    Scheduled = planned items of the budget's categories dated in the
    period, cancelled excluded; done items count at what was paid
    (payment_amount, else amount) while scheduled_pending stays pending
    only. The item count splits the same way: scheduled_count is pending
    plus done, scheduled_pending_count only what is still to pay. Next
    scheduled is the earliest pending item (planned_date, then id); last
    paid is the latest payment_date, else planned_date, among done
    items. Income items feed only the top-level expected_income.
    """

    def setUp(self):
        super().setUp()
        CategoryBudget.objects.create(
            period=self.period,
            workspace_id=self.workspace.id,
            category=self.groceries,
            currency=self.pln,
            amount=Decimal('1000.00'),
            created_by=self.user,
        )

    def _planned(self, **kwargs):
        defaults = {
            'account': self.checking,
            'workspace': self.workspace,
            'currency': self.pln,
            'category': self.groceries,
            'planned_date': date(2026, 7, 15),
            'status': 'pending',
            'type': 'expense',
            'created_by': self.user,
        }
        defaults.update(kwargs)
        return PlannedTransactionFactory(**defaults)

    def _get_summary(self):
        data = self.get(
            f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id={self.period.id}',
            **self.auth_headers(),
        )
        self.assertStatus(200)
        return data

    def _row(self, data, name, currency='PLN'):
        return {(i['category_name'], i['currency_code']): i for i in data['items']}[(name, currency)]

    def test_scheduled_pending_and_done_figures(self):
        self._planned(name='Rent', planned_date=date(2026, 7, 20), amount=Decimal('100.00'))
        self._planned(
            name='Store run',
            planned_date=date(2026, 7, 12),
            payment_date=date(2026, 7, 10),
            payment_amount=Decimal('250.00'),
            amount=Decimal('300.00'),
            status='done',
        )
        # Done without a recorded payment books as planned (effective_amount).
        self._planned(name='Top up', planned_date=date(2026, 7, 18), amount=Decimal('120.00'), status='done')

        data = self._get_summary()
        row = self._row(data, 'Groceries')
        # 100 pending as planned + 250 paid + 120 done as planned = 470.
        self.assertEqual(row['scheduled'], '470.00')
        self.assertEqual(row['scheduled_pending'], '100.00')
        self.assertEqual(row['scheduled_count'], 3)
        self.assertEqual(row['scheduled_pending_count'], 1)
        self.assertEqual(row['next_scheduled'], {'name': 'Rent', 'planned_date': '2026-07-20'})
        # Latest paid: the unpaid done item's planned_date (2026-07-18)
        # beats the paid one's payment_date (2026-07-10).
        self.assertEqual(row['last_paid_date'], '2026-07-18')
        # Existing fields keep their values alongside the new figures.
        self.assertEqual(row['planned'], '1000.00')
        self.assertEqual(row['actual'], '0.00')
        self.assertEqual(row['remaining'], '1000.00')
        self.assertEqual(data['totals']['PLN']['scheduled'], '470.00')
        self.assertEqual(data['totals']['PLN']['scheduled_pending'], '100.00')
        self.assertEqual(data['totals']['PLN']['free_after_scheduled'], '900.00')

    def test_paying_one_of_two_counts_only_still_to_pay(self):
        first = self._planned(name='First', planned_date=date(2026, 7, 10), amount=Decimal('20.00'))
        self._planned(name='Second', planned_date=date(2026, 7, 20), amount=Decimal('80.00'))

        row = self._row(self._get_summary(), 'Groceries')
        self.assertEqual(row['scheduled_count'], 2)
        self.assertEqual(row['scheduled_pending_count'], 2)

        self.post(f'/api/planned-transactions/{first.id}/execute', {}, **self.auth_headers())
        self.assertStatus(200)

        # One of the two is paid: the total count stays 2 while the
        # still-to-pay count drops to 1 - paid items leave "N items".
        row = self._row(self._get_summary(), 'Groceries')
        self.assertEqual(row['scheduled'], '100.00')
        self.assertEqual(row['scheduled_pending'], '80.00')
        self.assertEqual(row['scheduled_count'], 2)
        self.assertEqual(row['scheduled_pending_count'], 1)

    def test_scheduled_excludes_cancelled(self):
        self._planned(name='Killed plan', planned_date=date(2026, 7, 5), amount=Decimal('999.00'), status='cancelled')
        # Even a paid-then-cancelled row counts nowhere.
        self._planned(
            name='Paid then cancelled',
            planned_date=date(2026, 7, 6),
            payment_date=date(2026, 7, 6),
            payment_amount=Decimal('50.00'),
            amount=Decimal('80.00'),
            status='cancelled',
        )

        data = self._get_summary()
        row = self._row(data, 'Groceries')
        self.assertEqual(row['scheduled'], '0.00')
        self.assertEqual(row['scheduled_pending'], '0.00')
        self.assertEqual(row['scheduled_count'], 0)
        self.assertEqual(row['scheduled_pending_count'], 0)
        self.assertIsNone(row['next_scheduled'])
        self.assertIsNone(row['last_paid_date'])
        self.assertEqual(data['totals']['PLN']['scheduled'], '0.00')
        self.assertEqual(data['totals']['PLN']['free_after_scheduled'], '1000.00')

    def test_scheduled_excludes_outside_period_and_other_budget(self):
        self._planned(name='Next month', planned_date=date(2026, 8, 3), amount=Decimal('400.00'))
        other_budget = BudgetFactory(workspace=self.workspace)
        rent = CategoryFactory(budget=other_budget, workspace=self.workspace, name='Rent')
        self._planned(name='Other budget', planned_date=date(2026, 7, 9), amount=Decimal('300.00'), category=rent)

        data = self._get_summary()
        row = self._row(data, 'Groceries')
        self.assertEqual(row['scheduled'], '0.00')
        self.assertEqual(row['scheduled_pending'], '0.00')
        self.assertEqual(row['scheduled_count'], 0)
        self.assertIsNone(row['next_scheduled'])
        # The other budget's category never appears in this budget's rows.
        self.assertNotIn('Rent', {i['category_name'] for i in data['items']})

    def test_scheduled_only_category_appears_as_row(self):
        fun = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Fun')
        self._planned(name='Cinema', planned_date=date(2026, 7, 22), amount=Decimal('60.00'), category=fun)

        data = self._get_summary()
        row = self._row(data, 'Fun')
        self.assertEqual(row['planned'], '0.00')
        self.assertEqual(row['actual'], '0.00')
        self.assertEqual(row['remaining'], '0.00')
        self.assertEqual(row['scheduled'], '60.00')
        self.assertEqual(row['scheduled_pending'], '60.00')
        self.assertEqual(row['scheduled_count'], 1)
        self.assertEqual(row['scheduled_pending_count'], 1)
        self.assertEqual(row['next_scheduled'], {'name': 'Cinema', 'planned_date': '2026-07-22'})
        self.assertIsNone(row['last_paid_date'])
        # Exact totals sum: groceries adds +1000.00 remaining (nothing
        # pending), Fun adds -60.00 (60 pending against 0 planned).
        self.assertEqual(data['totals']['PLN']['free_after_scheduled'], '940.00')

    def test_next_scheduled_prefers_earliest_pending(self):
        self._planned(name='Later', planned_date=date(2026, 7, 25), amount=Decimal('10.00'))
        self._planned(name='Sooner', planned_date=date(2026, 7, 9), amount=Decimal('20.00'))
        # An earlier done item is not "next scheduled".
        self._planned(name='Already paid', planned_date=date(2026, 7, 2), amount=Decimal('30.00'), status='done')

        data = self._get_summary()
        row = self._row(data, 'Groceries')
        self.assertEqual(row['next_scheduled'], {'name': 'Sooner', 'planned_date': '2026-07-09'})
        # Two still to pay against three scheduled overall.
        self.assertEqual(row['scheduled_count'], 3)
        self.assertEqual(row['scheduled_pending_count'], 2)

    def test_next_scheduled_breaks_date_tie_by_id(self):
        self._planned(name='First', planned_date=date(2026, 7, 11), amount=Decimal('10.00'))
        self._planned(name='Second', planned_date=date(2026, 7, 11), amount=Decimal('20.00'))

        data = self._get_summary()
        row = self._row(data, 'Groceries')
        self.assertEqual(row['next_scheduled'], {'name': 'First', 'planned_date': '2026-07-11'})

    def test_expected_income_per_currency(self):
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        other_budget = BudgetFactory(workspace=self.workspace)
        rent = CategoryFactory(budget=other_budget, workspace=self.workspace, name='Rent')

        self._planned(name='Salary', planned_date=date(2026, 7, 25), amount=Decimal('5000.00'), type='income')
        self._planned(
            name='Refund',
            planned_date=date(2026, 7, 5),
            payment_date=date(2026, 7, 5),
            payment_amount=Decimal('3200.00'),
            amount=Decimal('3000.00'),
            type='income',
            status='done',
        )
        # Uncategorized income counts nowhere on a budget.
        self._planned(
            name='Uncategorized', planned_date=date(2026, 7, 8), amount=Decimal('700.00'), type='income', category=None
        )
        # Another budget's category never feeds this budget.
        self._planned(
            name='Side rent', planned_date=date(2026, 7, 12), amount=Decimal('999.00'), type='income', category=rent
        )
        # Cancelled and out-of-period income items never count.
        self._planned(
            name='Dropped', planned_date=date(2026, 7, 14), amount=Decimal('400.00'), type='income', status='cancelled'
        )
        self._planned(name='Later', planned_date=date(2026, 8, 2), amount=Decimal('800.00'), type='income')
        # A second currency rides its own key.
        self._planned(
            name='Gift',
            planned_date=date(2026, 7, 18),
            amount=Decimal('100.00'),
            type='income',
            account=self.dollars,
            currency=usd,
        )

        data = self._get_summary()
        self.assertEqual(data['expected_income'], {'PLN': '8200.00', 'USD': '100.00'})
        # Income items neither add a category row nor inflate one.
        self.assertEqual({i['category_name'] for i in data['items']}, {'Groceries'})
        row = self._row(data, 'Groceries')
        self.assertEqual(row['scheduled'], '0.00')
        self.assertEqual(data['totals']['PLN']['scheduled'], '0.00')

    def test_query_count_constant_in_category_count(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        self._planned(name='Groceries plan', planned_date=date(2026, 7, 6), amount=Decimal('10.00'))

        with CaptureQueriesContext(connection) as one:
            data_one = self._get_summary()

        aaa = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Aaa')
        bbb = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Bbb')
        self._planned(name='Aaa plan', planned_date=date(2026, 7, 7), amount=Decimal('20.00'), category=aaa)
        self._planned(name='Bbb plan', planned_date=date(2026, 7, 8), amount=Decimal('30.00'), category=bbb)

        with CaptureQueriesContext(connection) as many:
            data_many = self._get_summary()

        self.assertEqual(len(data_one['items']), 1)
        self.assertEqual(len(data_many['items']), 3)
        rows = {i['category_name']: i for i in data_many['items']}
        self.assertEqual(rows['Aaa']['scheduled'], '20.00')
        self.assertEqual(rows['Bbb']['scheduled'], '30.00')
        # Fixed query budget (auth + budget/period + planned + actuals +
        # uncategorized/income + grouped scheduled + one window query)
        # regardless of how many categories carry plans.
        self.assertGreaterEqual(len(one.captured_queries), 5)
        self.assertEqual(len(one.captured_queries), len(many.captured_queries))

    # Regression group: a (category, currency, type) group whose every
    # item is done leaves the grouped query's filtered pending sum empty.
    # The seam must read it as 0 (Coalesce in scheduled_by_category);
    # before the fix every done-only expense-group summary request below
    # answered 500 and the budget page rendered placeholders. The income
    # requests did not: the income branch feeds expected income from the
    # `scheduled` sum alone and never reads the group's pending sum.

    def test_done_only_group_returns_paid_figures(self):
        self._planned(
            name='Phone bill',
            planned_date=date(2026, 7, 15),
            payment_date=date(2026, 7, 10),
            payment_amount=Decimal('80.00'),
            amount=Decimal('75.00'),
            status='done',
        )

        data = self._get_summary()
        row = self._row(data, 'Groceries')
        self.assertEqual(row['scheduled'], '80.00')
        self.assertEqual(row['scheduled_pending'], '0.00')
        self.assertEqual(row['scheduled_count'], 1)
        self.assertEqual(row['scheduled_pending_count'], 0)
        self.assertIsNone(row['next_scheduled'])
        self.assertEqual(row['last_paid_date'], '2026-07-10')
        self.assertEqual(data['totals']['PLN']['scheduled'], '80.00')
        self.assertEqual(data['totals']['PLN']['scheduled_pending'], '0.00')
        # Nothing is pending, so free_after_scheduled equals remaining.
        self.assertEqual(data['totals']['PLN']['remaining'], '1000.00')
        self.assertEqual(data['totals']['PLN']['free_after_scheduled'], '1000.00')

    def test_done_only_group_as_planned_books_at_planned_amount(self):
        self._planned(name='As planned', planned_date=date(2026, 7, 12), amount=Decimal('45.00'), status='done')

        data = self._get_summary()
        row = self._row(data, 'Groceries')
        self.assertEqual(row['scheduled'], '45.00')
        self.assertEqual(row['scheduled_pending'], '0.00')
        # Last paid falls back to the planned date (PAID_DATE coalesce).
        self.assertEqual(row['last_paid_date'], '2026-07-12')

    def test_executing_last_pending_item_keeps_summary_at_200(self):
        item = self._planned(name='Rent', planned_date=date(2026, 7, 20), amount=Decimal('100.00'))

        data = self._get_summary()
        row = self._row(data, 'Groceries')
        self.assertEqual(row['scheduled'], '100.00')
        self.assertEqual(row['scheduled_pending'], '100.00')
        self.assertEqual(row['scheduled_count'], 1)
        self.assertEqual(row['scheduled_pending_count'], 1)
        self.assertEqual(row['next_scheduled'], {'name': 'Rent', 'planned_date': '2026-07-20'})

        self.post(f'/api/planned-transactions/{item.id}/execute', {}, **self.auth_headers())
        self.assertStatus(200)

        data = self._get_summary()
        row = self._row(data, 'Groceries')
        self.assertEqual(row['scheduled'], '100.00')
        self.assertEqual(row['scheduled_pending'], '0.00')
        self.assertEqual(row['scheduled_count'], 1)
        self.assertEqual(row['scheduled_pending_count'], 0)
        self.assertIsNone(row['next_scheduled'])
        self.assertEqual(row['last_paid_date'], '2026-07-20')
        # The executed mirror became the actual (planned 1000 - actual 100);
        # with nothing pending left, free_after_scheduled equals remaining.
        self.assertEqual(row['remaining'], '900.00')
        self.assertEqual(data['totals']['PLN']['free_after_scheduled'], '900.00')

    def test_done_only_income_feeds_expected_income(self):
        self._planned(
            name='Salary',
            planned_date=date(2026, 7, 25),
            payment_date=date(2026, 7, 22),
            payment_amount=Decimal('5000.00'),
            amount=Decimal('4800.00'),
            type='income',
            status='done',
        )

        data = self._get_summary()
        self.assertEqual(data['expected_income'], {'PLN': '5000.00'})
        # Income items neither create a category row nor inflate one.
        self.assertEqual({i['category_name'] for i in data['items']}, {'Groceries'})

    def test_done_only_group_in_second_currency(self):
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        self._planned(
            name='Streaming',
            planned_date=date(2026, 7, 9),
            payment_date=date(2026, 7, 8),
            payment_amount=Decimal('12.00'),
            amount=Decimal('15.00'),
            status='done',
            account=self.dollars,
            currency=usd,
        )

        data = self._get_summary()
        row = self._row(data, 'Groceries', currency='USD')
        self.assertEqual(row['scheduled'], '12.00')
        self.assertEqual(row['scheduled_pending'], '0.00')
        self.assertEqual(row['scheduled_count'], 1)
        self.assertEqual(row['scheduled_pending_count'], 0)
        self.assertIsNone(row['next_scheduled'])
        self.assertEqual(row['last_paid_date'], '2026-07-08')
        self.assertEqual(data['totals']['USD']['scheduled'], '12.00')

    # Regression: a pending row that still carries a payment_amount (no
    # API write path sets one - the data import and direct writes can)
    # must book as planned. The old blanket Coalesce read it at the paid
    # figure and drove scheduled below scheduled_pending, i.e. a negative
    # "paid" amount (scheduled - scheduled_pending).

    def test_pending_row_carrying_payment_amount_books_at_planned_amount(self):
        self._planned(
            name='Stray payment',
            planned_date=date(2026, 7, 14),
            payment_amount=Decimal('60.00'),
            amount=Decimal('100.00'),
        )

        data = self._get_summary()
        row = self._row(data, 'Groceries')
        # The pending row books its planned amount, never its payment_amount.
        self.assertEqual(row['scheduled'], '100.00')
        self.assertEqual(row['scheduled_pending'], '100.00')
        self.assertEqual(row['scheduled_count'], 1)
        self.assertEqual(row['scheduled_pending_count'], 1)
        self.assertIsNone(row['last_paid_date'])
        # The implied paid figure (scheduled - scheduled_pending) stays
        # non-negative: 100 - 100 = 0, not 60 - 100 = -40.
        self.assertGreaterEqual(Decimal(row['scheduled']), Decimal(row['scheduled_pending']))
        self.assertEqual(data['totals']['PLN']['scheduled'], '100.00')
        self.assertEqual(data['totals']['PLN']['scheduled_pending'], '100.00')
        self.assertEqual(data['totals']['PLN']['free_after_scheduled'], '900.00')

    def test_pending_income_carrying_payment_amount_feeds_expected_income(self):
        self._planned(
            name='Deposit back',
            planned_date=date(2026, 7, 21),
            payment_amount=Decimal('100.00'),
            amount=Decimal('3000.00'),
            type='income',
        )

        data = self._get_summary()
        self.assertEqual(data['expected_income'], {'PLN': '3000.00'})
        # Income items neither create a category row nor inflate one.
        self.assertEqual({i['category_name'] for i in data['items']}, {'Groceries'})


class TestBudgetSummaryOutsideFigures(ReportsTestCase):
    """Workspace-wide outside figures: uncategorized spending/count and income.

    Uncategorized aggregates expense ITEM rows whose effective category is
    NULL (per-item, never whole-transaction sums); the count is distinct
    transactions. Income sums whole income transaction amounts. Both are
    workspace-wide over the period's date range, grouped by the
    transaction's own currency, adjustments excluded, and never part of any
    category row's actual or the totals' actual.
    """

    def _get_summary(self):
        data = self.get(
            f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id={self.period.id}',
            **self.auth_headers(),
        )
        self.assertStatus(200)
        return data

    def _row(self, data, name, currency='PLN'):
        return {(i['category_name'], i['currency_code']): i for i in data['items']}[(name, currency)]

    def test_mixed_transaction_counts_only_uncategorized_item(self):
        # Read-side fixture only: the write paths reject an item category
        # on a category-less transaction (the cross-budget precedent); the
        # aggregation must still attribute per item - only the
        # uncategorized part counts.
        tx = TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            amount=Decimal('100.00'),
            type='expense',
        )
        TransactionItemFactory(
            transaction=tx,
            position=0,
            name='Categorized part',
            line_total=Decimal('70.00'),
            category=self.groceries,
        )
        TransactionItemFactory(
            transaction=tx,
            position=1,
            name='Uncategorized part',
            line_total=Decimal('30.00'),
        )

        data = self._get_summary()
        self.assertEqual(
            data['outside_budget']['PLN'],
            {'uncategorized_spending': '30.00', 'uncategorized_count': 1, 'income': '0.00'},
        )
        # The categorized part stays a budget actual; the uncategorized
        # part is in neither the category rows nor the totals' actual.
        self.assertEqual(self._row(data, 'Groceries')['actual'], '70.00')
        self.assertEqual(data['totals']['PLN']['actual'], '70.00')

    def test_uncategorized_count_is_transactions_not_items(self):
        # One fully uncategorized transaction with two items counts once.
        multi = TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            amount=Decimal('42.00'),
            type='expense',
        )
        TransactionItemFactory(transaction=multi, position=0, name='First', line_total=Decimal('30.00'))
        TransactionItemFactory(transaction=multi, position=1, name='Second', line_total=Decimal('12.00'))
        # A second uncategorized transaction with a single remainder item.
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 6),
            amount=Decimal('25.00'),
            type='expense',
        )

        data = self._get_summary()
        outside = data['outside_budget']['PLN']
        self.assertEqual(outside['uncategorized_spending'], '67.00')
        self.assertEqual(outside['uncategorized_count'], 2)

    def test_outside_figures_exclude_out_of_period_rows(self):
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 8, 5),  # next month
            amount=Decimal('99.00'),
            type='expense',
        )

        data = self._get_summary()
        self.assertEqual(data['outside_budget'], {})

    def test_outside_income_and_uncategorized_split_by_currency(self):
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        # Account-less uncategorized rows count, each under its own currency
        # (the actuals precedent).
        _covered_transaction(
            account=None,
            currency=usd,
            workspace=self.workspace,
            date=date(2026, 7, 8),
            amount=Decimal('80.00'),
            type='expense',
        )
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 9),
            amount=Decimal('20.00'),
            type='expense',
        )
        # Item-less income rows count at whole amount (transaction-level sum).
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 10),
            amount=Decimal('5000.00'),
            type='income',
        )
        TransactionFactory(
            account=self.dollars,
            workspace=self.workspace,
            date=date(2026, 7, 11),
            amount=Decimal('100.00'),
            type='income',
        )

        data = self._get_summary()
        self.assertEqual(
            data['outside_budget'],
            {
                'PLN': {'uncategorized_spending': '20.00', 'uncategorized_count': 1, 'income': '5000.00'},
                'USD': {'uncategorized_spending': '80.00', 'uncategorized_count': 1, 'income': '100.00'},
            },
        )

    def test_outside_figures_are_workspace_wide_not_budget_scoped(self):
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            amount=Decimal('60.00'),
            type='expense',
        )
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 6),
            amount=Decimal('300.00'),
            type='income',
        )
        other_budget = BudgetFactory(workspace=self.workspace)
        other_period = PeriodService.get_or_create_for_date(self.user, other_budget, date(2026, 7, 15))

        here = self._get_summary()
        other = self.get(
            f'/api/reports/budget-summary?budget_id={other_budget.id}&period_id={other_period.id}',
            **self.auth_headers(),
        )
        expected = {'PLN': {'uncategorized_spending': '60.00', 'uncategorized_count': 1, 'income': '300.00'}}
        self.assertEqual(here['outside_budget'], expected)
        self.assertEqual(other['outside_budget'], expected)


class TestCurrentBalances(ReportsTestCase):
    def test_current_balances_per_account_and_currency(self):
        TransactionFactory(account=self.checking, workspace=self.workspace, amount=Decimal('200.00'), type='income')
        TransactionFactory(account=self.dollars, workspace=self.workspace, amount=Decimal('50.00'), type='income')

        data = self.get('/api/reports/current-balances', **self.auth_headers())
        self.assertStatus(200)

        by_account = {row['account_name']: row for row in data['accounts']}
        self.assertEqual(by_account['Checking']['balance'], '1200.00')  # 1000 opening + 200
        self.assertEqual(by_account['Dollars']['balance'], '50.00')

        self.assertEqual(data['totals']['PLN'], '1200.00')
        self.assertEqual(data['totals']['USD'], '50.00')

    def test_current_balances_excludes_archived_by_default(self):
        self.dollars.is_archived = True
        self.dollars.save()

        data = self.get('/api/reports/current-balances', **self.auth_headers())
        names = [row['account_name'] for row in data['accounts']]
        self.assertNotIn('Dollars', names)

        data = self.get('/api/reports/current-balances?include_archived=true', **self.auth_headers())
        names = [row['account_name'] for row in data['accounts']]
        self.assertIn('Dollars', names)

    def test_current_balances_without_auth_fails(self):
        self.get('/api/reports/current-balances')
        self.assertStatus(401)

    def test_current_balances_ignore_account_less_transactions(self):
        """Account-less rows contribute to no balance (reverse-FK exclusion is structural)."""
        TransactionFactory(
            account=None,
            currency=self.pln,
            workspace=self.workspace,
            amount=Decimal('500.00'),
            type='income',
        )

        data = self.get('/api/reports/current-balances', **self.auth_headers())
        self.assertStatus(200)
        # Checking stays at its 1000.00 opening balance; the 500.00 account-less
        # income moves nothing. Totals come from accounts only.
        self.assertEqual(data['totals'], {'PLN': '1000.00', 'USD': '0.00'})

    def test_exclude_from_totals_splits_flagged_account_out_of_totals(self):
        self.dollars.exclude_from_totals = True
        self.dollars.save()

        data = self.get('/api/reports/current-balances', **self.auth_headers())
        self.assertStatus(200)

        # Both rows stay in `accounts` with their balances; the flagged row is
        # marked and its zero balance moves to excluded_totals, not totals.
        by_account = {row['account_name']: row for row in data['accounts']}
        self.assertIn('Dollars', by_account)
        self.assertTrue(by_account['Dollars']['exclude_from_totals'])
        self.assertFalse(by_account['Checking']['exclude_from_totals'])
        self.assertNotIn('USD', data['totals'])
        self.assertEqual(data['excluded_totals']['USD'], '0.00')

    def test_flagged_account_balance_is_summed_into_excluded_totals(self):
        AccountFactory(
            workspace=self.workspace,
            name='Hidden',
            opening_balance=Decimal('500.00'),
            exclude_from_totals=True,
        )

        data = self.get('/api/reports/current-balances', **self.auth_headers())
        self.assertStatus(200)

        # Two PLN accounts: the flagged 500.00 sits in excluded_totals only.
        self.assertEqual(data['totals']['PLN'], '1000.00')
        self.assertEqual(data['excluded_totals']['PLN'], '500.00')
        self.assertNotIn('USD', data['excluded_totals'])
        by_account = {row['account_name']: row for row in data['accounts']}
        self.assertTrue(by_account['Hidden']['exclude_from_totals'])
        self.assertEqual(by_account['Hidden']['balance'], '500.00')

    def test_no_flagged_accounts_means_empty_excluded_totals(self):
        data = self.get('/api/reports/current-balances', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['excluded_totals'], {})

    def test_flagged_archived_account_gated_by_include_archived(self):
        self.checking.exclude_from_totals = True
        self.checking.is_archived = True
        self.checking.save()

        data = self.get('/api/reports/current-balances', **self.auth_headers())
        names = [row['account_name'] for row in data['accounts']]
        self.assertNotIn('Checking', names)
        self.assertNotIn('PLN', data['excluded_totals'])

        data = self.get('/api/reports/current-balances?include_archived=true', **self.auth_headers())
        names = [row['account_name'] for row in data['accounts']]
        self.assertIn('Checking', names)
        self.assertEqual(data['excluded_totals']['PLN'], '1000.00')
        self.assertNotIn('PLN', data['totals'])


class TestBudgetHistory(ReportsTestCase):
    def setUp(self):
        super().setUp()
        self.june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        for period, amount in ((self.june, '900.00'), (self.period, '1000.00')):
            CategoryBudget.objects.create(
                period=period,
                workspace_id=self.workspace.id,
                category=self.groceries,
                currency=self.pln,
                amount=Decimal(amount),
                created_by=self.user,
            )
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            category=self.groceries,
            date=date(2026, 6, 20),
            amount=Decimal('850.00'),
            type='expense',
        )
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            category=self.groceries,
            date=date(2026, 7, 5),
            amount=Decimal('300.00'),
            type='expense',
        )

    def test_history_returns_periods_oldest_first_with_totals(self):
        data = self.get(f'/api/reports/budget-history?budget_id={self.budget.id}', **self.auth_headers())
        self.assertStatus(200)

        self.assertEqual(data['budget']['name'], self.budget.name)
        self.assertEqual([p['name'] for p in data['periods']], ['June 2026', 'July 2026'])

        june, july = data['periods']
        self.assertEqual(june['totals']['PLN'], {'planned': '900.00', 'actual': '850.00'})
        self.assertEqual(july['totals']['PLN'], {'planned': '1000.00', 'actual': '300.00'})

    def test_history_respects_limit(self):
        data = self.get(f'/api/reports/budget-history?budget_id={self.budget.id}&limit=1', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual([p['name'] for p in data['periods']], ['July 2026'])

    def test_history_excludes_income_and_uncategorized(self):
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 6),
            amount=Decimal('99.00'),
            type='income',
        )
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 7),
            amount=Decimal('77.00'),
            type='expense',
        )
        data = self.get(f'/api/reports/budget-history?budget_id={self.budget.id}', **self.auth_headers())
        july = data['periods'][-1]
        self.assertEqual(july['totals']['PLN']['actual'], '300.00')

    def test_history_unknown_budget_404(self):
        self.get('/api/reports/budget-history?budget_id=999999', **self.auth_headers())
        self.assertStatus(404)

    def test_history_counts_account_less_actuals_by_own_currency(self):
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        _covered_transaction(
            account=None,
            currency=usd,
            workspace=self.workspace,
            date=date(2026, 7, 9),
            category=self.groceries,
            amount=Decimal('40.00'),
            type='expense',
        )

        data = self.get(f'/api/reports/budget-history?budget_id={self.budget.id}', **self.auth_headers())
        self.assertStatus(200)
        july = data['periods'][-1]
        self.assertEqual(july['totals']['USD'], {'planned': '0.00', 'actual': '40.00'})
        self.assertEqual(july['totals']['PLN']['actual'], '300.00')

    def test_history_actuals_sum_item_effective_totals_not_amounts(self):
        # Legacy under-summed row (no remainder): item sums diverge from the
        # stored amount and the difference is accepted (legacy tolerance).
        legacy = TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 20),
            category=self.groceries,
            amount=Decimal('400.00'),
            type='expense',
        )
        TransactionItemFactory(transaction=legacy, position=0, name='Apples', line_total=Decimal('150.00'))
        TransactionItemFactory(
            transaction=legacy,
            position=1,
            name='Bus ticket',
            line_total=Decimal('100.00'),
            category=self.transport,
        )

        data = self.get(f'/api/reports/budget-history?budget_id={self.budget.id}', **self.auth_headers())
        self.assertStatus(200)
        july = data['periods'][-1]
        # setUp's fully covered 300.00 + this row's item sum 250.00; the 400.00
        # transaction amount itself is never read.
        self.assertEqual(july['totals']['PLN']['actual'], '550.00')


class TestCashFlow(ReportsTestCase):
    """The cash-flow report: monthly income/spending/net per currency.

    Dates are clock-RELATIVE - every fixture date derives from the real
    timezone.now() - so the report's window always ends with the true
    current month no matter when the suite runs.
    """

    def setUp(self):
        super().setUp()
        self.today = timezone.now().date()
        self.this_month = self.today.replace(day=1)

    def _first_of(self, months_back: int) -> date:
        """The first day of the month `months_back` before the current one."""
        month = self.this_month
        for _ in range(months_back):
            month = (month - timedelta(days=1)).replace(day=1)
        return month

    def test_cash_flow_monthly_series_oldest_first_with_net(self):
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(1).replace(day=10),
            amount=Decimal('300.00'),
            type='income',
        )
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(1).replace(day=12),
            amount=Decimal('120.00'),
            type='expense',
        )
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=5),
            amount=Decimal('80.00'),
            type='expense',
        )

        data = self.get('/api/reports/cash-flow?months=6', **self.auth_headers())
        self.assertStatus(200)

        self.assertEqual(len(data['months']), 6)
        months = [m['month'] for m in data['months']]
        self.assertEqual(months, sorted(months))  # oldest first
        self.assertEqual(data['months'][-2]['month'], self._first_of(1).isoformat())
        self.assertEqual(data['months'][-1]['month'], self._first_of(0).isoformat())

        previous = data['months'][-2]
        self.assertEqual(previous['currencies']['PLN'], {'income': '300.00', 'spending': '120.00', 'net': '180.00'})
        current = data['months'][-1]
        self.assertEqual(current['currencies']['PLN'], {'income': '0.00', 'spending': '80.00', 'net': '-80.00'})

    def test_cash_flow_defaults_to_six_months(self):
        data = self.get('/api/reports/cash-flow', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(len(data['months']), 6)

    def test_cash_flow_keeps_currencies_separate_never_converts(self):
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=3),
            amount=Decimal('100.00'),
            type='income',
        )
        TransactionFactory(
            account=None,
            currency=usd,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=4),
            amount=Decimal('50.00'),
            type='income',
        )

        data = self.get('/api/reports/cash-flow', **self.auth_headers())
        self.assertStatus(200)
        current = data['months'][-1]['currencies']
        self.assertEqual(current['PLN'], {'income': '100.00', 'spending': '0.00', 'net': '100.00'})
        self.assertEqual(current['USD'], {'income': '50.00', 'spending': '0.00', 'net': '50.00'})

    def test_cash_flow_empty_month_present_with_zeros(self):
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(2).replace(day=15),
            amount=Decimal('40.00'),
            type='expense',
        )
        TransactionFactory(
            account=self.dollars,
            currency=usd,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=15),
            amount=Decimal('10.00'),
            type='expense',
        )

        data = self.get('/api/reports/cash-flow?months=6', **self.auth_headers())
        self.assertStatus(200)
        by_month = {m['month']: m for m in data['months']}

        # The month between two recorded months holds zeros for BOTH window
        # currencies, so the gap is visible instead of missing. Currencies
        # track data, not enablement: each month keys exactly the currencies
        # seen anywhere in the window.
        gap = by_month[self._first_of(1).isoformat()]
        self.assertEqual(gap['currencies']['PLN'], {'income': '0.00', 'spending': '0.00', 'net': '0.00'})
        self.assertEqual(gap['currencies']['USD'], {'income': '0.00', 'spending': '0.00', 'net': '0.00'})
        filled = by_month[self._first_of(2).isoformat()]
        self.assertEqual(
            filled['currencies'],
            {
                'PLN': {'income': '0.00', 'spending': '40.00', 'net': '-40.00'},
                'USD': {'income': '0.00', 'spending': '0.00', 'net': '0.00'},
            },
        )

    def test_cash_flow_excludes_adjustments(self):
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=5),
            amount=Decimal('80.00'),
            type='expense',
        )
        TransactionFactory(
            account=self.dollars,
            currency=usd,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=6),
            amount=Decimal('-25.00'),
            type='adjustment',
        )

        data = self.get('/api/reports/cash-flow', **self.auth_headers())
        self.assertStatus(200)
        current = data['months'][-1]['currencies']
        # The adjustment moved nothing and introduced no currency of its own.
        self.assertEqual(list(current), ['PLN'])
        self.assertEqual(current['PLN'], {'income': '0.00', 'spending': '80.00', 'net': '-80.00'})

    def test_cash_flow_drops_exclude_from_totals_accounts_but_counts_account_less(self):
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        self.dollars.exclude_from_totals = True
        self.dollars.save()
        TransactionFactory(
            account=self.dollars,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=7),
            amount=Decimal('60.00'),
            type='expense',
        )
        TransactionFactory(
            account=None,
            currency=usd,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=8),
            amount=Decimal('20.00'),
            type='income',
        )

        data = self.get('/api/reports/cash-flow', **self.auth_headers())
        self.assertStatus(200)
        current = data['months'][-1]['currencies']
        # The flagged Dollars account's 60.00 expense is dropped; the
        # account-less USD income still counts; PLN never appears because
        # no in-window record carries it.
        self.assertEqual(current['USD'], {'income': '20.00', 'spending': '0.00', 'net': '20.00'})
        self.assertNotIn('PLN', current)

    def test_cash_flow_transfers_change_neither_income_nor_spending(self):
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=3),
            amount=Decimal('300.00'),
            type='income',
        )
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=4),
            amount=Decimal('120.00'),
            type='expense',
        )
        TransactionFactory(
            account=self.dollars,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=5),
            amount=Decimal('40.00'),
            type='expense',
        )
        TransferFactory(
            from_account=self.checking,
            to_account=self.dollars,
            from_amount=Decimal('40.00'),
            to_amount=Decimal('40.00'),
            date=self._first_of(0).replace(day=9),
            workspace=self.workspace,
        )

        data = self.get('/api/reports/cash-flow', **self.auth_headers())
        self.assertStatus(200)
        current = data['months'][-1]['currencies']
        # The transfer books nothing: the figures reflect only the
        # transactions beside it.
        self.assertEqual(current['PLN'], {'income': '300.00', 'spending': '120.00', 'net': '180.00'})
        self.assertEqual(current['USD'], {'income': '0.00', 'spending': '40.00', 'net': '-40.00'})

    def test_cash_flow_days_counted_only_on_current_month(self):
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(1).replace(day=15),
            amount=Decimal('10.00'),
            type='expense',
        )

        data = self.get('/api/reports/cash-flow?months=3', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(len(data['months']), 3)
        for month_row in data['months'][:-1]:
            self.assertIsNone(month_row['days_counted'])
        self.assertEqual(data['months'][-1]['days_counted'], self.today.day)

    def test_cash_flow_window_ends_with_current_month(self):
        future_month = self._first_of(0) + timedelta(days=32)
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=future_month.replace(day=10),
            amount=Decimal('500.00'),
            type='expense',
        )

        data = self.get('/api/reports/cash-flow', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(len(data['months']), 6)
        self.assertEqual(data['months'][-1]['month'], self._first_of(0).isoformat())
        # The future month's expense introduced nothing.
        self.assertEqual(data['months'][-1]['currencies'], {})

    def test_cash_flow_months_bounds(self):
        self.get('/api/reports/cash-flow?months=0', **self.auth_headers())
        self.assertStatus(422)
        self.get('/api/reports/cash-flow?months=25', **self.auth_headers())
        self.assertStatus(422)

        data = self.get('/api/reports/cash-flow?months=1', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual([m['month'] for m in data['months']], [self._first_of(0).isoformat()])

        data = self.get('/api/reports/cash-flow?months=24', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(len(data['months']), 24)
        self.assertEqual(data['months'][-1]['month'], self._first_of(0).isoformat())

    def test_cash_flow_query_count_constant_in_months(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=2),
            amount=Decimal('10.00'),
            type='expense',
        )

        with CaptureQueriesContext(connection) as one:
            data_one = self.get('/api/reports/cash-flow?months=1', **self.auth_headers())
        with CaptureQueriesContext(connection) as many:
            data_many = self.get('/api/reports/cash-flow?months=24', **self.auth_headers())

        self.assertStatus(200)
        self.assertEqual(len(data_one['months']), 1)
        self.assertEqual(len(data_many['months']), 24)
        # Fixed query budget (auth + one Trunc aggregate) however long the
        # window is.
        self.assertGreaterEqual(len(one.captured_queries), 3)
        self.assertEqual(len(one.captured_queries), len(many.captured_queries))

    def test_cash_flow_without_auth_fails(self):
        self.get('/api/reports/cash-flow')
        self.assertStatus(401)


class TestPeriodPace(ReportsTestCase):
    """The period-pace report: cumulative budget actuals per day, with an
    optional previous / year-earlier comparison series.

    Fixed 2026 dates like the summary/history suites: the endpoint takes
    explicit budget/period ids and July 2026 is permanently past, so
    min(today, end) is always the period end and every fixed-date series is
    complete - except the truncation test, which derives its period from
    the real timezone.now().
    """

    def test_pace_cumulative_accumulates_per_day_and_matches_summary(self):
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        CategoryBudget.objects.create(
            period=self.period,
            workspace_id=self.workspace.id,
            category=self.groceries,
            currency=self.pln,
            amount=Decimal('1000.00'),
            created_by=self.user,
        )
        CategoryBudget.objects.create(
            period=self.period,
            workspace_id=self.workspace.id,
            category=self.transport,
            currency=self.pln,
            amount=Decimal('300.00'),
            created_by=self.user,
        )
        CategoryBudget.objects.create(
            period=self.period,
            workspace_id=self.workspace.id,
            category=self.groceries,
            currency=usd,
            amount=Decimal('100.00'),
            created_by=self.user,
        )
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            category=self.groceries,
            date=date(2026, 7, 5),
            amount=Decimal('300.00'),
            type='expense',
        )
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            category=self.transport,
            date=date(2026, 7, 12),
            amount=Decimal('250.00'),
            type='expense',
        )
        _covered_transaction(
            account=self.dollars,
            workspace=self.workspace,
            category=self.groceries,
            date=date(2026, 7, 8),
            amount=Decimal('40.00'),
            type='expense',
        )
        # A legacy under-summed row counts by item sum, not amount.
        legacy = TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            category=self.groceries,
            date=date(2026, 7, 20),
            amount=Decimal('400.00'),
            type='expense',
        )
        TransactionItemFactory(transaction=legacy, position=0, name='Apples', line_total=Decimal('150.00'))
        TransactionItemFactory(transaction=legacy, position=1, name='Bus ticket', line_total=Decimal('100.00'))
        # Everything below must leave the series flat where it lands.
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 6),
            amount=Decimal('99.00'),
            type='income',
        )
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 9),
            amount=Decimal('-25.00'),
            type='adjustment',
        )
        other_category = CategoryFactory(
            budget=BudgetFactory(workspace=self.workspace), workspace=self.workspace, name='Other'
        )
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            category=other_category,
            date=date(2026, 7, 15),
            amount=Decimal('70.00'),
            type='expense',
        )
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            date=date(2026, 7, 25),
            amount=Decimal('30.00'),
            type='expense',
        )

        summary = self.get(
            f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id={self.period.id}',
            **self.auth_headers(),
        )
        self.assertStatus(200)
        data = self.get(
            f'/api/reports/period-pace?budget_id={self.budget.id}&period_id={self.period.id}',
            **self.auth_headers(),
        )
        self.assertStatus(200)

        self.assertEqual(data['budget']['id'], self.budget.id)
        self.assertEqual(data['period']['id'], self.period.id)
        self.assertEqual(data['compare'], 'previous')  # default: same day, previous period
        self.assertIsNone(data['comparison_period'])  # no June period in this test
        self.assertEqual(sorted(data['currencies']), ['PLN', 'USD'])

        pln = data['currencies']['PLN']
        self.assertEqual(pln['planned'], '1300.00')
        self.assertEqual(pln['days'], 31)
        self.assertEqual(len(pln['cumulative']), 31)
        self.assertIsNone(pln['compare_cumulative'])
        self.assertEqual(pln['cumulative'][4], '300.00')  # Jul 5
        self.assertEqual(pln['cumulative'][5], '300.00')  # Jul 6 income ignored
        self.assertEqual(pln['cumulative'][8], '300.00')  # Jul 9 adjustment ignored
        self.assertEqual(pln['cumulative'][11], '550.00')  # Jul 12
        self.assertEqual(pln['cumulative'][14], '550.00')  # Jul 15 other-budget category ignored
        self.assertEqual(pln['cumulative'][19], '800.00')  # Jul 20 item sums, not the 400 amount
        self.assertEqual(pln['cumulative'][24], '800.00')  # Jul 25 uncategorized ignored
        # The last cumulative value equals the summary's
        # actual total for the same period and currency.
        self.assertEqual(pln['cumulative'][-1], summary['totals']['PLN']['actual'])

        usd_pace = data['currencies']['USD']
        self.assertEqual(usd_pace['planned'], '100.00')
        self.assertEqual(usd_pace['cumulative'][6], '0.00')
        self.assertEqual(usd_pace['cumulative'][7], '40.00')  # Jul 8
        self.assertEqual(usd_pace['cumulative'][-1], summary['totals']['USD']['actual'])

    def test_pace_missing_previous_period_returns_null(self):
        # May exists (with plan and actuals), June does not: the previous
        # lookup - the period ending June 30 - must miss, not fall back to
        # May. A fallback bug would surface as a non-null series here.
        may = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 5, 15))
        CategoryBudget.objects.create(
            period=may,
            workspace_id=self.workspace.id,
            category=self.groceries,
            currency=self.pln,
            amount=Decimal('500.00'),
            created_by=self.user,
        )
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            category=self.groceries,
            date=date(2026, 5, 20),
            amount=Decimal('120.00'),
            type='expense',
        )
        CategoryBudget.objects.create(
            period=self.period,
            workspace_id=self.workspace.id,
            category=self.groceries,
            currency=self.pln,
            amount=Decimal('1000.00'),
            created_by=self.user,
        )

        data = self.get(
            f'/api/reports/period-pace?budget_id={self.budget.id}&period_id={self.period.id}',
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['compare'], 'previous')
        self.assertIsNone(data['comparison_period'])
        for pace in data['currencies'].values():
            self.assertIsNone(pace['compare_cumulative'])

    def test_pace_previous_period_series_by_day_index(self):
        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            category=self.groceries,
            date=date(2026, 6, 5),
            amount=Decimal('200.00'),
            type='expense',
        )
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            category=self.groceries,
            date=date(2026, 6, 25),
            amount=Decimal('50.00'),
            type='expense',
        )
        _covered_transaction(
            account=self.dollars,
            workspace=self.workspace,
            category=self.groceries,
            date=date(2026, 7, 8),
            amount=Decimal('40.00'),
            type='expense',
        )
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            category=self.groceries,
            date=date(2026, 7, 5),
            amount=Decimal('300.00'),
            type='expense',
        )

        data = self.get(
            f'/api/reports/period-pace?budget_id={self.budget.id}&period_id={self.period.id}',
            **self.auth_headers(),
        )
        self.assertStatus(200)

        self.assertEqual(data['comparison_period']['id'], june.id)
        self.assertEqual(data['comparison_period']['name'], 'June 2026')
        self.assertEqual(data['comparison_period']['start_date'], '2026-06-01')
        self.assertEqual(data['comparison_period']['end_date'], '2026-06-30')

        pln = data['currencies']['PLN']
        self.assertEqual(len(pln['compare_cumulative']), 30)  # June's own length
        self.assertEqual(pln['compare_cumulative'][4], '200.00')  # Jun 5
        self.assertEqual(pln['compare_cumulative'][24], '250.00')  # Jun 25
        self.assertEqual(pln['compare_cumulative'][-1], '250.00')
        self.assertEqual(pln['cumulative'][4], '300.00')  # the current series is untouched

        # June has no USD records: the comparison series zero-fills per day
        # so the gap stays visible.
        usd_pace = data['currencies']['USD']
        self.assertEqual(usd_pace['compare_cumulative'], ['0.00'] * 30)
        self.assertEqual(usd_pace['cumulative'][7], '40.00')

    def test_pace_last_year_compares_same_dates_year_earlier(self):
        last_july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2025, 7, 15))
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            category=self.groceries,
            date=date(2025, 7, 10),
            amount=Decimal('220.00'),
            type='expense',
        )
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            category=self.groceries,
            date=date(2026, 7, 5),
            amount=Decimal('300.00'),
            type='expense',
        )

        data = self.get(
            f'/api/reports/period-pace?budget_id={self.budget.id}&period_id={self.period.id}&compare=last_year',
            **self.auth_headers(),
        )
        self.assertStatus(200)

        self.assertEqual(data['compare'], 'last_year')
        self.assertEqual(data['comparison_period']['id'], last_july.id)
        self.assertEqual(data['comparison_period']['start_date'], '2025-07-01')
        self.assertEqual(data['comparison_period']['end_date'], '2025-07-31')

        pln = data['currencies']['PLN']
        self.assertEqual(len(pln['compare_cumulative']), 31)
        self.assertEqual(pln['compare_cumulative'][9], '220.00')  # Jul 10 2025
        self.assertEqual(pln['compare_cumulative'][-1], '220.00')

    def test_pace_last_year_missing_returns_null(self):
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            category=self.groceries,
            date=date(2026, 7, 5),
            amount=Decimal('300.00'),
            type='expense',
        )

        data = self.get(
            f'/api/reports/period-pace?budget_id={self.budget.id}&period_id={self.period.id}&compare=last_year',
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertIsNone(data['comparison_period'])
        self.assertIsNone(data['currencies']['PLN']['compare_cumulative'])

    def test_pace_compare_none_skips_comparison(self):
        PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            category=self.groceries,
            date=date(2026, 7, 5),
            amount=Decimal('300.00'),
            type='expense',
        )

        data = self.get(
            f'/api/reports/period-pace?budget_id={self.budget.id}&period_id={self.period.id}&compare=none',
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['compare'], 'none')
        self.assertIsNone(data['comparison_period'])
        self.assertIsNone(data['currencies']['PLN']['compare_cumulative'])

    def test_pace_current_period_truncates_at_today(self):
        budget = BudgetFactory(workspace=self.workspace)
        pace_category = CategoryFactory(budget=budget, workspace=self.workspace, name='Pace')
        today = timezone.now().date()
        current = PeriodService.get_or_create_for_date(self.user, budget, today)
        previous = PeriodService.get_or_create_for_date(self.user, budget, current.start_date - timedelta(days=1))
        _covered_transaction(
            account=self.checking,
            workspace=self.workspace,
            category=pace_category,
            date=current.start_date,
            amount=Decimal('60.00'),
            type='expense',
        )
        if current.start_date < today:
            _covered_transaction(
                account=self.checking,
                workspace=self.workspace,
                category=pace_category,
                date=today,
                amount=Decimal('15.00'),
                type='expense',
            )

        data = self.get(
            f'/api/reports/period-pace?budget_id={budget.id}&period_id={current.id}',
            **self.auth_headers(),
        )
        self.assertStatus(200)

        pln = data['currencies']['PLN']
        self.assertEqual(pln['days'], (current.end_date - current.start_date).days + 1)
        # Series stops at today, not at the period end.
        self.assertEqual(len(pln['cumulative']), (today - current.start_date).days + 1)
        self.assertEqual(pln['cumulative'][-1], '75.00' if current.start_date < today else '60.00')
        # The comparison series is the full previous period by day index.
        self.assertEqual(data['comparison_period']['id'], previous.id)
        self.assertEqual(len(pln['compare_cumulative']), (previous.end_date - previous.start_date).days + 1)

    def test_pace_unknown_budget_or_period_404(self):
        self.get(
            f'/api/reports/period-pace?budget_id=999999&period_id={self.period.id}',
            **self.auth_headers(),
        )
        self.assertStatus(404)
        self.get(
            f'/api/reports/period-pace?budget_id={self.budget.id}&period_id=999999',
            **self.auth_headers(),
        )
        self.assertStatus(404)
        # A period of another budget is indistinguishable from a missing one.
        other_budget = BudgetFactory(workspace=self.workspace)
        other_period = PeriodService.get_or_create_for_date(self.user, other_budget, date(2026, 7, 15))
        self.get(
            f'/api/reports/period-pace?budget_id={self.budget.id}&period_id={other_period.id}',
            **self.auth_headers(),
        )
        self.assertStatus(404)

    def test_pace_invalid_compare_422(self):
        self.get(
            f'/api/reports/period-pace?budget_id={self.budget.id}&period_id={self.period.id}&compare=next',
            **self.auth_headers(),
        )
        self.assertStatus(422)

    def test_pace_without_auth_fails(self):
        self.get('/api/reports/period-pace?budget_id=1&period_id=1')
        self.assertStatus(401)


class TestBalanceHistory(ReportsTestCase):
    """The balance-history report: month-end balances worked back from
    today's balance.

    Dates are clock-RELATIVE like the cash-flow suite: every fixture date
    derives from the real timezone.now(), so the window always ends with
    the true current month no matter when the suite runs. Bucket
    membership is what matters - a record dated anywhere in a month
    folds into that month and every later month end.
    """

    def setUp(self):
        super().setUp()
        self.today = timezone.now().date()
        self.this_month = self.today.replace(day=1)

    def _first_of(self, months_back: int) -> date:
        """The first day of the month `months_back` before the current one."""
        month = self.this_month
        for _ in range(months_back):
            month = (month - timedelta(days=1)).replace(day=1)
        return month

    def _month_end(self, month: date) -> date:
        """The last day of the month holding `month`."""
        return (month + timedelta(days=32)).replace(day=1) - timedelta(days=1)

    def _get_history(self, query: str = '') -> dict:
        data = self.get(f'/api/reports/balance-history{query}', **self.auth_headers())
        self.assertStatus(200)
        return data

    def test_month_ends_oldest_first_ending_with_current_month(self):
        data = self._get_history('?months=6')

        self.assertEqual(len(data['months']), 6)
        dates = [date.fromisoformat(value) for value in data['months']]
        self.assertEqual(dates, sorted(dates))  # oldest first
        self.assertEqual(data['months'][0], self._month_end(self._first_of(5)).isoformat())
        self.assertEqual(data['months'][-2], self._month_end(self._first_of(1)).isoformat())
        # The window ends with the current month, at its own last day -
        # not today - so the series is ready for the month to finish.
        self.assertEqual(data['months'][-1], self._month_end(self.this_month).isoformat())

        # Every account row and totals list aligns with the months.
        self.assertEqual(len(data['accounts']), 2)
        for row in data['accounts']:
            self.assertEqual(len(row['balances']), 6)
        for series in data['totals'].values():
            self.assertEqual(len(series), 6)

    def test_walks_back_from_today_and_matches_balance(self):
        """Core month-end math: month-end balance = today's balance minus the
        net effect of records dated after that month end."""
        # Before the window (months=2 covers M-1 and current): still folds
        # into both month-end balances - a month end sums ALL history
        # through it, not just the window's records.
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(3).replace(day=5),
            amount=Decimal('100.00'),
            type='expense',
        )
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(1).replace(day=10),
            amount=Decimal('200.00'),
            type='income',
        )
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=15),
            amount=Decimal('50.00'),
            type='expense',
        )
        # Signed adjustment: negative amounts move the balance down.
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=17),
            amount=Decimal('-30.00'),
            type='adjustment',
        )
        # Dated after the current month end: outside every month-end
        # balance, so the invariant has something to hold.
        next_month = (self.this_month + timedelta(days=32)).replace(day=1)
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=next_month.replace(day=5),
            amount=Decimal('300.00'),
            type='income',
        )

        data = self._get_history('?months=2')

        by_name = {row['name']: row for row in data['accounts']}
        # M-1 end: 1000 - 100 + 200. Current end: minus 50 and the -30
        # adjustment; the next-month income is not in either.
        self.assertEqual(by_name['Checking']['balances'], ['1100.00', '1020.00'])

        # For every account: latest month-end balance plus the
        # records dated after it equals AccountService's computed balance.
        instances = {'Checking': self.checking, 'Dollars': self.dollars}
        after_window = {'Checking': Decimal('300.00'), 'Dollars': Decimal('0')}
        for name, row in by_name.items():
            self.assertEqual(
                Decimal(row['balances'][-1]) + after_window[name],
                AccountService.balance(instances[name]),
            )

    def test_transfers_move_both_accounts_in_their_own_month(self):
        savings = AccountFactory(workspace=self.workspace, name='Savings', opening_balance=Decimal('500.00'))
        TransferFactory(
            from_account=self.checking,
            to_account=savings,
            from_amount=Decimal('30.00'),
            to_amount=Decimal('30.00'),
            date=self._first_of(1).replace(day=12),
            workspace=self.workspace,
        )
        TransferFactory(
            from_account=self.checking,
            to_account=savings,
            from_amount=Decimal('120.00'),
            to_amount=Decimal('120.00'),
            date=self._first_of(0).replace(day=9),
            workspace=self.workspace,
        )

        data = self._get_history('?months=3')
        by_name = {row['name']: row for row in data['accounts']}
        # Each transfer lands from its own month on: 1000-30/500+30 at the
        # M-1 end, then a further -120/+120 at the current month end.
        self.assertEqual(by_name['Checking']['balances'], ['1000.00', '970.00', '850.00'])
        self.assertEqual(by_name['Savings']['balances'], ['500.00', '530.00', '650.00'])
        # A transfer between same-currency accounts nets out of the totals.
        self.assertEqual(data['totals']['PLN'], ['1500.00', '1500.00', '1500.00'])

    def test_totals_per_currency_stay_separate_never_converted(self):
        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=6),
            amount=Decimal('200.00'),
            type='income',
        )
        TransactionFactory(
            account=self.dollars,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=7),
            amount=Decimal('50.00'),
            type='income',
        )

        data = self._get_history('?months=2')
        # One key per currency, each summing its own accounts only.
        self.assertEqual(data['totals']['PLN'], ['1000.00', '1200.00'])
        self.assertEqual(data['totals']['USD'], ['0.00', '50.00'])

    def test_account_less_records_count_nowhere(self):
        """Account-less rows move no account and no total (structural)."""
        TransactionFactory(
            account=None,
            currency=self.pln,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=12),
            amount=Decimal('500.00'),
            type='income',
        )

        data = self._get_history('?months=2')
        self.assertEqual(data['totals']['PLN'], ['1000.00', '1000.00'])
        self.assertEqual([row['name'] for row in data['accounts']], ['Checking', 'Dollars'])
        by_name = {row['name']: row for row in data['accounts']}
        self.assertEqual(by_name['Checking']['balances'], ['1000.00', '1000.00'])
        self.assertEqual(by_name['Dollars']['balances'], ['0.00', '0.00'])

    def test_archived_and_excluded_accounts_left_out(self):
        """Accounts left out of totals are not counted at all."""
        savings = AccountFactory(workspace=self.workspace, name='Savings', opening_balance=Decimal('500.00'))
        savings.is_archived = True
        savings.save()
        # The flagged account drops out of the report entirely, but a
        # transfer it made is still a record on the receiving account.
        self.dollars.exclude_from_totals = True
        self.dollars.save()
        TransferFactory(
            from_account=self.dollars,
            to_account=self.checking,
            from_amount=Decimal('60.00'),
            to_amount=Decimal('60.00'),
            date=self._first_of(0).replace(day=8),
            workspace=self.workspace,
        )

        data = self._get_history('?months=2')
        self.assertEqual([row['name'] for row in data['accounts']], ['Checking'])
        self.assertEqual(list(data['totals']), ['PLN'])
        self.assertEqual(data['totals']['PLN'], ['1000.00', '1060.00'])

    def test_months_bounds(self):
        self.get('/api/reports/balance-history?months=0', **self.auth_headers())
        self.assertStatus(422)
        self.get('/api/reports/balance-history?months=37', **self.auth_headers())
        self.assertStatus(422)

        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=14),
            amount=Decimal('80.00'),
            type='expense',
        )

        data = self._get_history('?months=1')
        self.assertEqual(data['months'], [self._month_end(self.this_month).isoformat()])
        # One month-end entry still folds the account's whole history
        # through that date, so it equals today's computed balance.
        by_name = {row['name']: row for row in data['accounts']}
        self.assertEqual(Decimal(by_name['Checking']['balances'][0]), AccountService.balance(self.checking))

        data = self._get_history('?months=36')
        self.assertEqual(len(data['months']), 36)
        self.assertEqual(data['months'][0], self._month_end(self._first_of(35)).isoformat())

        # The default is the phase's 12 months.
        data = self._get_history()
        self.assertEqual(len(data['months']), 12)

    def test_no_accounts_yields_empty_series(self):
        """No chart renders without data: months survive, rows and totals are empty."""
        self.checking.is_archived = True
        self.checking.save()
        self.dollars.is_archived = True
        self.dollars.save()

        data = self._get_history()
        self.assertEqual(len(data['months']), 12)
        self.assertEqual(data['accounts'], [])
        self.assertEqual(data['totals'], {})

    def test_query_count_constant_in_accounts_and_months(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        TransactionFactory(
            account=self.checking,
            workspace=self.workspace,
            date=self._first_of(0).replace(day=2),
            amount=Decimal('10.00'),
            type='expense',
        )

        with CaptureQueriesContext(connection) as one:
            data_one = self._get_history('?months=1')

        for index in range(3):
            extra = AccountFactory(workspace=self.workspace, name=f'Extra {index}', opening_balance=Decimal('50.00'))
            TransactionFactory(
                account=extra,
                workspace=self.workspace,
                date=self._first_of(index % 2).replace(day=3),
                amount=Decimal('20.00'),
                type='expense',
            )

        with CaptureQueriesContext(connection) as many:
            data_many = self._get_history('?months=36')

        self.assertEqual(len(data_one['accounts']), 2)
        self.assertEqual(len(data_many['accounts']), 5)
        self.assertEqual(len(data_many['months']), 36)
        # Fixed query budget (auth + accounts + one aggregate per source)
        # however many accounts or months the window covers.
        self.assertGreaterEqual(len(one.captured_queries), 4)
        self.assertEqual(len(one.captured_queries), len(many.captured_queries))

    def test_balance_history_without_auth_fails(self):
        self.get('/api/reports/balance-history')
        self.assertStatus(401)


class TestHomeAttention(ReportsTestCase):
    """The home attention summary: counts only, no rows.

    Dates are clock-RELATIVE - every fixture date derives from the real
    timezone.now() - so the current-calendar-month window holds the right
    rows no matter when the suite runs.
    """

    def setUp(self):
        super().setUp()
        self.today = timezone.now().date()
        self.this_month = self.today.replace(day=1)
        self.next_month = (self.this_month + timedelta(days=32)).replace(day=1)

    def _expense(self, day, **kwargs):
        defaults = {
            'account': self.checking,
            'workspace': self.workspace,
            'date': day,
            'amount': Decimal('10.00'),
            'type': 'expense',
            'created_by': self.user,
        }
        defaults.update(kwargs)
        return TransactionFactory(**defaults)

    def _planned(self, **kwargs):
        defaults = {
            'account': self.checking,
            'workspace': self.workspace,
            'currency': self.pln,
            'planned_date': self.today - timedelta(days=1),
            'status': 'pending',
            'type': 'expense',
            'created_by': self.user,
        }
        defaults.update(kwargs)
        return PlannedTransactionFactory(**defaults)

    def _get(self):
        data = self.get('/api/reports/home-attention', **self.auth_headers())
        self.assertStatus(200)
        return data

    def test_empty_workspace_returns_zeros_and_null_date(self):
        """No transactions, plans or receipts: every count is 0 and the date null."""
        data = self._get()
        self.assertEqual(
            data,
            {
                'uncategorized_count': 0,
                'overdue_planned_count': 0,
                'last_transaction_date': None,
                'receipts_to_check': 0,
            },
        )

    def test_uncategorized_count_covers_only_current_month_expenses(self):
        self._expense(self.this_month.replace(day=3))  # counted
        self._expense(self.this_month - timedelta(days=1))  # last month: out of window
        self._expense(self.next_month)  # next month: out of window
        self._expense(self.this_month.replace(day=4), type='income')  # income never counts
        self._expense(self.this_month.replace(day=5), category=self.groceries)  # categorized

        data = self._get()
        self.assertEqual(data['uncategorized_count'], 1)

    def test_transaction_with_items_all_categorized_not_counted(self):
        """Item-level categories cover the row even with no
        transaction-level category, while an all-uncategorized sibling still counts."""
        covered = self._expense(self.this_month.replace(day=2))
        TransactionItemFactory(transaction=covered, position=0, category=self.groceries, line_total=covered.amount)
        uncategorized = self._expense(self.this_month.replace(day=3))
        TransactionItemFactory(transaction=uncategorized, position=0)  # category NULL: inherits nothing

        data = self._get()
        self.assertEqual(data['uncategorized_count'], 1)

    def test_mixed_transaction_counts_as_categorized(self):
        """One categorized item among uncategorized ones already makes the row
        categorized - narrower than the budget summary's item-side count."""
        mixed = self._expense(self.this_month.replace(day=2))
        TransactionItemFactory(transaction=mixed, position=0, category=self.groceries, line_total=Decimal('6.00'))
        TransactionItemFactory(transaction=mixed, position=1, line_total=Decimal('4.00'))

        data = self._get()
        self.assertEqual(data['uncategorized_count'], 0)

    def test_overdue_planned_counts_pending_before_today(self):
        self._planned()  # yesterday, pending: counted
        self._planned(planned_date=self.today)  # today itself is not overdue
        self._planned(planned_date=self.today + timedelta(days=1))  # future
        self._planned(planned_date=self.today - timedelta(days=2), status='done')
        self._planned(planned_date=self.today - timedelta(days=3), status='cancelled')

        data = self._get()
        self.assertEqual(data['overdue_planned_count'], 1)

    def test_last_transaction_date_is_newest_any_type(self):
        """Any type counts: income and an adjustment are the newest rows here."""
        self._expense(self.today - timedelta(days=10))
        self._expense(self.today - timedelta(days=2), type='income')
        self._expense(self.today, type='adjustment')

        data = self._get()
        self.assertEqual(data['last_transaction_date'], self.today.isoformat())

    def test_receipts_to_check_counts_ready_receipts_only(self):
        """Ready open receipts (the entry-point count), every other state excluded."""
        ReceiptCaptureFactory(workspace=self.workspace, state=ReceiptCapture.READY)
        ReceiptCaptureFactory(workspace=self.workspace, state=ReceiptCapture.READY)
        ReceiptCaptureFactory(workspace=self.workspace, state=ReceiptCapture.QUEUED)
        ReceiptCaptureFactory(workspace=self.workspace, state=ReceiptCapture.READING)
        ReceiptCaptureFactory(workspace=self.workspace, state=ReceiptCapture.FAILED)
        # Saved hands its file to the attachment: file_key='' (DB check constraint).
        ReceiptCaptureFactory(workspace=self.workspace, state=ReceiptCapture.SAVED, file_key='')

        data = self._get()
        self.assertEqual(data['receipts_to_check'], 2)

    def test_home_attention_without_auth_fails(self):
        self.get('/api/reports/home-attention')
        self.assertStatus(401)


class CalendarTestCase(ReportsTestCase):
    """Base for /reports/calendar tests: a today anchor plus row helpers.

    Fixed November 2026 dates are safe for anything not touching the
    overdue section or entry status (today is past the range and the
    forecast is a pure projection); overdue/status tests derive every
    date from the real timezone.now() instead, so they hold whenever the
    suite runs.
    """

    # The six weeks of a November 2026 month grid, Monday-start.
    GRID_START = date(2026, 10, 26)
    GRID_END = date(2026, 12, 6)

    def setUp(self):
        super().setUp()
        self.today = timezone.now().date()

    def _expense(self, day, **kwargs):
        defaults = {
            'account': self.checking,
            'workspace': self.workspace,
            'date': day,
            'description': 'Expense',
            'amount': Decimal('10.00'),
            'type': 'expense',
            'created_by': self.user,
        }
        defaults.update(kwargs)
        return TransactionFactory(**defaults)

    def _planned(self, day, **kwargs):
        defaults = {
            'account': self.checking,
            'workspace': self.workspace,
            'name': 'Planned',
            'amount': Decimal('50.00'),
            'type': 'expense',
            'status': 'pending',
            'planned_date': day,
            'created_by': self.user,
        }
        defaults.update(kwargs)
        return PlannedTransactionFactory(**defaults)

    def _transfer(self, day, **kwargs):
        defaults = {
            'from_account': self.checking,
            'to_account': self.dollars,
            'workspace': self.workspace,
            'from_amount': Decimal('40.00'),
            'to_amount': Decimal('10.00'),
            'date': day,
            'description': 'Top up',
            'created_by': self.user,
        }
        defaults.update(kwargs)
        return TransferFactory(**defaults)

    def _rule(self, **kwargs):
        defaults = {
            'account': self.checking,
            'workspace': self.workspace,
            'name': 'Rent',
            'amount': Decimal('900.00'),
            'type': 'expense',
            'interval_kind': 'monthly',
            'interval_count': 1,
            'start_date': date(2026, 11, 3),
            'created_by': self.user,
        }
        defaults.update(kwargs)
        return RecurringTransactionFactory(**defaults)

    def _get(self, query):
        data = self.get(f'/api/reports/calendar?{query}', **self.auth_headers())
        self.assertStatus(200)
        return data

    def _day(self, data, day):
        """The grid's day row for `day` (the grid holds every requested date)."""
        return next(day_row for day_row in data['days'] if day_row['date'] == day.isoformat())


class TestCalendarGrid(CalendarTestCase):
    """The day grid: every date of the range, the range cap, the shape."""

    def test_november_request_returns_every_day_of_the_six_week_grid(self):
        data = self._get(f'start_date={self.GRID_START.isoformat()}&end_date={self.GRID_END.isoformat()}')

        self.assertEqual(data['start_date'], self.GRID_START.isoformat())
        self.assertEqual(data['end_date'], self.GRID_END.isoformat())
        self.assertEqual(len(data['days']), 42)
        self.assertEqual(data['days'][0]['date'], self.GRID_START.isoformat())
        self.assertEqual(data['days'][-1]['date'], self.GRID_END.isoformat())
        for earlier, later in zip(data['days'], data['days'][1:]):
            self.assertEqual(
                date.fromisoformat(later['date']) - date.fromisoformat(earlier['date']),
                timedelta(days=1),
            )
        for day_row in data['days']:
            self.assertEqual(set(day_row), {'date', 'entries', 'more', 'totals'})

    def test_empty_day_has_no_entries_and_zero_more(self):
        data = self._get(f'start_date={self.GRID_START.isoformat()}&end_date={self.GRID_END.isoformat()}')
        day_row = self._day(data, date(2026, 11, 10))
        self.assertEqual(day_row['entries'], [])
        self.assertEqual(day_row['more'], 0)
        self.assertEqual(day_row['totals'], {})

    def test_range_longer_than_42_days_returns_400(self):
        self.get(
            f'/api/reports/calendar?start_date={self.GRID_START.isoformat()}&end_date=2026-12-07',
            **self.auth_headers(),
        )
        self.assertStatus(400)

    def test_exact_42_day_range_returns_200(self):
        self._get(f'start_date={self.GRID_START.isoformat()}&end_date={self.GRID_END.isoformat()}')

    def test_inverted_range_returns_an_empty_grid(self):
        data = self._get('start_date=2026-11-30&end_date=2026-11-01')
        self.assertEqual(data['days'], [])
        self.assertEqual(data['summary'], {})
        self.assertIsNone(data['overdue'])

    def test_calendar_without_auth_fails(self):
        self.get(f'/api/reports/calendar?start_date={self.GRID_START.isoformat()}&end_date={self.GRID_END.isoformat()}')
        self.assertStatus(401)


class TestCalendarEntries(CalendarTestCase):
    """Entry shape, the no-twice rule, per-layer status and ordering."""

    ENTRY_KEYS = {
        'kind',
        'id',
        'name',
        'amount',
        'currency_code',
        'start_date',
        'end_date',
        'status',
        'type',
        'category',
        'account_name',
        'planned_id',
        'rule_id',
    }

    def test_transaction_entry_shape(self):
        self._expense(date(2026, 11, 5), description='Groceries run', amount=Decimal('43.20'), category=self.groceries)

        data = self._get('start_date=2026-11-01&end_date=2026-11-30')
        entries = self._day(data, date(2026, 11, 5))['entries']
        self.assertEqual(len(entries), 1)
        entry = entries[0]
        self.assertEqual(set(entry), self.ENTRY_KEYS)
        self.assertEqual(entry['kind'], 'transaction')
        self.assertEqual(entry['name'], 'Groceries run')
        self.assertEqual(entry['amount'], '43.20')
        self.assertEqual(entry['currency_code'], 'PLN')
        self.assertEqual(entry['start_date'], '2026-11-05')
        self.assertEqual(entry['end_date'], '2026-11-05')
        self.assertEqual(entry['type'], 'expense')
        self.assertEqual(entry['category'], {'id': self.groceries.id, 'name': 'Groceries', 'color': None, 'icon': None})
        self.assertEqual(entry['account_name'], 'Checking')
        self.assertIsNone(entry['status'])
        self.assertIsNone(entry['planned_id'])
        self.assertIsNone(entry['rule_id'])

    def test_transaction_entry_carries_the_planning_link(self):
        paid = self._planned(date(2026, 11, 10), name='Car Insurance', status='done')
        transaction = self._expense(date(2026, 11, 12), description='Car Insurance', amount=Decimal('480.00'))
        paid.transaction = transaction
        paid.save(update_fields=['transaction'])

        data = self._get('start_date=2026-11-01&end_date=2026-11-30')
        entries = self._day(data, date(2026, 11, 12))['entries']
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]['kind'], 'transaction')
        self.assertEqual(entries[0]['planned_id'], paid.id)

    def test_paid_planned_item_appears_once_as_its_transaction(self):
        # The paid item itself (done, dated the 10th) never renders;
        # its transaction (booked late, the 12th) is the only trace.
        paid = self._planned(date(2026, 11, 10), name='Car Insurance', status='done')
        transaction = self._expense(date(2026, 11, 12), description='Car Insurance')
        paid.transaction = transaction
        paid.save(update_fields=['transaction'])

        data = self._get('start_date=2026-11-01&end_date=2026-11-30')
        rendered = [entry for day_row in data['days'] for entry in day_row['entries']]
        self.assertEqual(len(rendered), 1)
        self.assertEqual(rendered[0]['kind'], 'transaction')
        self.assertEqual(rendered[0]['id'], transaction.id)
        self.assertEqual(rendered[0]['start_date'], '2026-11-12')

    def test_skipped_item_never_appears(self):
        self._planned(date(2026, 11, 8), name='Skipped renewal', status='cancelled')

        data = self._get('start_date=2026-11-01&end_date=2026-11-30')
        rendered = [entry for day_row in data['days'] for entry in day_row['entries']]
        self.assertEqual(rendered, [])

    def test_pending_item_is_upcoming_or_overdue_by_today(self):
        # Clock-relative: inside the range, a pending item before today is
        # overdue, due-today and later are upcoming.
        self._planned(self.today - timedelta(days=2))
        self._planned(self.today)
        self._planned(self.today + timedelta(days=2))

        start = self.today - timedelta(days=7)
        end = self.today + timedelta(days=7)
        data = self._get(f'start_date={start.isoformat()}&end_date={end.isoformat()}')
        self.assertEqual(self._day(data, self.today - timedelta(days=2))['entries'][0]['status'], 'overdue')
        self.assertEqual(self._day(data, self.today)['entries'][0]['status'], 'upcoming')
        self.assertEqual(self._day(data, self.today + timedelta(days=2))['entries'][0]['status'], 'upcoming')

    def test_forecast_entry_carries_rule_id_and_category_appearance(self):
        category = CategoryFactory(
            budget=self.budget, workspace=self.workspace, name='Bills', color='red', icon='receipt'
        )
        rule = self._rule(category=category, start_date=date(2026, 11, 3))

        data = self._get('start_date=2026-11-01&end_date=2026-11-30')
        entries = self._day(data, date(2026, 11, 3))['entries']
        self.assertEqual(len(entries), 1)
        entry = entries[0]
        self.assertEqual(entry['kind'], 'forecast')
        self.assertEqual(entry['name'], 'Rent')
        self.assertEqual(entry['amount'], '900.00')
        self.assertEqual(entry['currency_code'], 'PLN')
        self.assertEqual(entry['type'], 'expense')
        self.assertEqual(entry['category']['color'], 'red')
        self.assertEqual(entry['category']['icon'], 'receipt')
        # A projected occurrence has no row of its own: id and rule_id
        # both carry the rule id (the actionable record to open).
        self.assertEqual(entry['rule_id'], rule.id)
        self.assertEqual(entry['id'], rule.id)
        self.assertIsNone(entry['status'])

    def test_forecast_skips_dates_a_materialized_row_occupies(self):
        rule = self._rule(start_date=date(2026, 11, 3))
        self._planned(date(2026, 11, 3), name='Rent', recurring=rule)

        data = self._get('start_date=2026-11-01&end_date=2026-11-30')
        entries = self._day(data, date(2026, 11, 3))['entries']
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]['kind'], 'planned')

    def test_transfer_entry_shape_and_position_after_transactions(self):
        self._expense(date(2026, 11, 6), amount=Decimal('25.00'))
        self._transfer(date(2026, 11, 6))

        data = self._get('start_date=2026-11-01&end_date=2026-11-30&layers=transactions&layers=transfers')
        entries = self._day(data, date(2026, 11, 6))['entries']
        self.assertEqual([entry['kind'] for entry in entries], ['transaction', 'transfer'])
        transfer_entry = entries[1]
        self.assertEqual(transfer_entry['name'], 'Top up')
        self.assertEqual(transfer_entry['amount'], '40.00')
        self.assertEqual(transfer_entry['currency_code'], 'PLN')
        self.assertEqual(transfer_entry['account_name'], 'Checking')
        self.assertIsNone(transfer_entry['type'])
        self.assertIsNone(transfer_entry['category'])

    def test_day_order_overdue_planned_upcoming_forecast_transaction_transfer(self):
        # One before-today day (all its plans overdue) and today itself
        # (plans upcoming): each day shows overdue/upcoming planned first,
        # then forecasts, then transactions by size, then transfers. All
        # four layers requested explicitly - the default set leaves
        # transfers out.
        before = self.today - timedelta(days=1)
        overdue_plan = self._planned(before, name='Overdue plan')
        transaction = self._expense(before, amount=Decimal('20.00'))
        transfer = self._transfer(before)

        upcoming_plan = self._planned(self.today, name='Upcoming plan')
        forecast_rule = self._rule(start_date=self.today)
        self._expense(self.today, amount=Decimal('10.00'))
        self._transfer(self.today)

        start = self.today - timedelta(days=7)
        end = self.today + timedelta(days=7)
        layers = 'layers=planned&layers=forecast&layers=transactions&layers=transfers'
        data = self._get(f'start_date={start.isoformat()}&end_date={end.isoformat()}&{layers}')

        before_entries = self._day(data, before)['entries']
        self.assertEqual([entry['kind'] for entry in before_entries], ['planned', 'transaction', 'transfer'])
        self.assertEqual(before_entries[0]['status'], 'overdue')
        self.assertEqual(before_entries[0]['id'], overdue_plan.id)
        self.assertEqual(before_entries[1]['id'], transaction.id)
        self.assertEqual(before_entries[2]['id'], transfer.id)

        today_entries = self._day(data, self.today)['entries']
        self.assertEqual([entry['kind'] for entry in today_entries], ['planned', 'forecast', 'transaction', 'transfer'])
        self.assertEqual(today_entries[0]['status'], 'upcoming')
        self.assertEqual(today_entries[0]['id'], upcoming_plan.id)
        self.assertEqual(today_entries[1]['rule_id'], forecast_rule.id)

    def test_transactions_order_by_size_within_a_day(self):
        for amount in (Decimal('10.00'), Decimal('30.00'), Decimal('20.00')):
            self._expense(date(2026, 11, 9), amount=amount)

        data = self._get('start_date=2026-11-01&end_date=2026-11-30')
        amounts = [entry['amount'] for entry in self._day(data, date(2026, 11, 9))['entries']]
        self.assertEqual(amounts, ['30.00', '20.00', '10.00'])


class TestCalendarTotals(CalendarTestCase):
    """Day totals, the transactions-totals parity and the range summary."""

    def test_day_spent_matches_the_transactions_totals_endpoint(self):
        self._expense(date(2026, 11, 5), amount=Decimal('100.00'))
        self._expense(date(2026, 11, 5), amount=Decimal('50.00'))
        self._expense(date(2026, 11, 5), account=self.dollars, amount=Decimal('20.00'))
        self._expense(date(2026, 11, 5), amount=Decimal('200.00'), type='income')
        self._expense(date(2026, 11, 5), amount=Decimal('30.00'), type='adjustment')

        data = self._get('start_date=2026-11-01&end_date=2026-11-30')
        totals = self._day(data, date(2026, 11, 5))['totals']
        self.assertEqual(totals['PLN']['spent'], '150.00')
        self.assertEqual(totals['PLN']['received'], '200.00')
        self.assertEqual(totals['USD']['spent'], '20.00')

        # Same-day parity with the transactions totals strip: the
        # expense rows must agree per currency; the adjustment counts in
        # neither.
        parity = self.get(
            '/api/transactions/totals?date_from=2026-11-05&date_to=2026-11-05&group_by=type',
            **self.auth_headers(),
        )
        self.assertStatus(200)
        expense_totals = {row['currency']: row['total'] for row in parity['totals'] if row['group'] == 'expense'}
        self.assertEqual(expense_totals, {'PLN': '150.00', 'USD': '20.00'})

    def test_to_pay_and_to_receive_come_from_pending_planned_items(self):
        self._planned(date(2026, 11, 8), amount=Decimal('75.00'))
        self._planned(date(2026, 11, 8), amount=Decimal('30.00'), type='income')
        paid = self._planned(date(2026, 11, 8), name='Paid plan', amount=Decimal('99.00'), status='done')
        transaction = self._expense(date(2026, 11, 8), description='Paid plan', amount=Decimal('99.00'))
        paid.transaction = transaction
        paid.save(update_fields=['transaction'])

        data = self._get('start_date=2026-11-01&end_date=2026-11-30')
        totals = self._day(data, date(2026, 11, 8))['totals']
        # The done item counts only through its transaction (spent), never
        # as to_pay.
        self.assertEqual(totals['PLN']['to_pay'], '75.00')
        self.assertEqual(totals['PLN']['to_receive'], '30.00')
        self.assertEqual(totals['PLN']['spent'], '99.00')

    def test_forecast_total_nets_income_and_expense_occurrences(self):
        self._rule(name='Rent', start_date=date(2026, 11, 3), amount=Decimal('900.00'))
        self._rule(
            name='Salary',
            type='income',
            start_date=date(2026, 11, 3),
            amount=Decimal('2000.00'),
        )

        data = self._get('start_date=2026-11-01&end_date=2026-11-30')
        totals = self._day(data, date(2026, 11, 3))['totals']
        self.assertEqual(totals['PLN']['forecast'], '1100.00')

    def test_transfers_count_in_no_total(self):
        self._transfer(date(2026, 11, 6))

        # The transfers layer explicitly on: entries render, totals stay
        # silent - a transfer moves money between the workspace's own
        # accounts, it is never income or expense.
        data = self._get('start_date=2026-11-01&end_date=2026-11-30&layers=transfers')
        self.assertEqual(self._day(data, date(2026, 11, 6))['totals'], {})
        self.assertEqual(data['summary'], {})

    def test_summary_folds_the_whole_range(self):
        self._expense(date(2026, 11, 5), amount=Decimal('100.00'))
        self._expense(date(2026, 11, 20), amount=Decimal('40.00'))
        self._planned(date(2026, 11, 21), amount=Decimal('75.00'))
        self._rule(start_date=date(2026, 11, 3), amount=Decimal('900.00'))

        data = self._get('start_date=2026-11-01&end_date=2026-11-30')
        self.assertEqual(
            data['summary']['PLN'],
            {'spent': '140.00', 'received': '0.00', 'to_pay': '75.00', 'to_receive': '0.00', 'forecast': '-900.00'},
        )


class TestCalendarLayers(CalendarTestCase):
    """`layers` selects entries and the figures the totals fold."""

    def _seed_all_layers(self, day):
        self._expense(day, amount=Decimal('10.00'))
        self._transfer(day)
        self._planned(day)
        self._rule(start_date=day)

    def test_default_layers_exclude_transfers(self):
        day = date(2026, 11, 6)
        self._seed_all_layers(day)

        data = self._get('start_date=2026-11-01&end_date=2026-11-30')
        kinds = [entry['kind'] for entry in self._day(data, day)['entries']]
        self.assertEqual(kinds, ['planned', 'forecast', 'transaction'])

    def test_layers_select_entries(self):
        day = date(2026, 11, 6)
        self._seed_all_layers(day)

        data = self._get('start_date=2026-11-01&end_date=2026-11-30&layers=forecast')
        kinds = [entry['kind'] for entry in self._day(data, day)['entries']]
        self.assertEqual(kinds, ['forecast'])

        data = self._get('start_date=2026-11-01&end_date=2026-11-30&layers=transactions&layers=planned')
        kinds = [entry['kind'] for entry in self._day(data, day)['entries']]
        self.assertEqual(kinds, ['planned', 'transaction'])

    def test_unknown_layer_names_are_ignored(self):
        day = date(2026, 11, 6)
        self._seed_all_layers(day)

        data = self._get('start_date=2026-11-01&end_date=2026-11-30&layers=transactions&layers=bogus')
        kinds = [entry['kind'] for entry in self._day(data, day)['entries']]
        self.assertEqual(kinds, ['transaction'])

    def test_hidden_layer_drops_its_totals(self):
        day = date(2026, 11, 6)
        self._seed_all_layers(day)

        data = self._get('start_date=2026-11-01&end_date=2026-11-30&layers=transactions')
        self.assertEqual(
            self._day(data, day)['totals'],
            {'PLN': {'spent': '10.00', 'received': '0.00', 'to_pay': '0.00', 'to_receive': '0.00', 'forecast': '0.00'}},
        )

        data = self._get('start_date=2026-11-01&end_date=2026-11-30')
        self.assertEqual(
            self._day(data, day)['totals']['PLN'],
            {'spent': '10.00', 'received': '0.00', 'to_pay': '50.00', 'to_receive': '0.00', 'forecast': '-900.00'},
        )


class TestCalendarPerDay(CalendarTestCase):
    """The per_day cap and the `more` count."""

    def _seed_six_transactions(self):
        amounts = (
            Decimal('10.00'),
            Decimal('60.00'),
            Decimal('30.00'),
            Decimal('20.00'),
            Decimal('50.00'),
            Decimal('40.00'),
        )
        for amount in amounts:
            self._expense(date(2026, 11, 9), amount=amount)

    def test_per_day_caps_entries_and_more_counts_the_rest(self):
        self._seed_six_transactions()

        data = self._get('start_date=2026-11-01&end_date=2026-11-30&per_day=2')
        entries = self._day(data, date(2026, 11, 9))['entries']
        self.assertEqual([entry['amount'] for entry in entries], ['60.00', '50.00'])
        self.assertEqual(self._day(data, date(2026, 11, 9))['more'], 4)

    def test_default_per_day_is_four(self):
        self._seed_six_transactions()

        data = self._get('start_date=2026-11-01&end_date=2026-11-30')
        self.assertEqual(len(self._day(data, date(2026, 11, 9))['entries']), 4)
        self.assertEqual(self._day(data, date(2026, 11, 9))['more'], 2)

    def test_per_day_upper_boundary_shows_everything(self):
        self._seed_six_transactions()

        data = self._get('start_date=2026-11-01&end_date=2026-11-30&per_day=50')
        self.assertEqual(len(self._day(data, date(2026, 11, 9))['entries']), 6)
        self.assertEqual(self._day(data, date(2026, 11, 9))['more'], 0)

    def test_per_day_bounds_return_422(self):
        self.get('/api/reports/calendar?start_date=2026-11-01&end_date=2026-11-30&per_day=0', **self.auth_headers())
        self.assertStatus(422)
        self.get('/api/reports/calendar?start_date=2026-11-01&end_date=2026-11-30&per_day=51', **self.auth_headers())
        self.assertStatus(422)


class TestCalendarOverdue(CalendarTestCase):
    """The overdue section: pending items dated before the range."""

    def test_overdue_section_lists_pending_items_before_the_range(self):
        # The pinned scenario, clock-relative: Car Insurance due
        # long before the grid, today inside it.
        car = self._planned(self.today - timedelta(days=30), name='Car Insurance', amount=Decimal('480.00'))
        inside = self._planned(self.today - timedelta(days=2), name='Inside the range')
        self._planned(self.today - timedelta(days=40), name='Paid already', status='done')
        self._planned(self.today - timedelta(days=50), name='Cancelled', status='cancelled')

        start = self.today - timedelta(days=7)
        end = self.today + timedelta(days=7)
        data = self._get(f'start_date={start.isoformat()}&end_date={end.isoformat()}')

        overdue = data['overdue']
        self.assertEqual(overdue['count'], 1)
        self.assertEqual(len(overdue['items']), 1)
        self.assertEqual(overdue['items'][0]['name'], 'Car Insurance')
        self.assertEqual(overdue['items'][0]['status'], 'overdue')
        self.assertEqual(overdue['items'][0]['id'], car.id)
        self.assertEqual(overdue['items'][0]['start_date'], (self.today - timedelta(days=30)).isoformat())
        # The inside-range item renders on its own day, never in the section.
        self.assertEqual(self._day(data, self.today - timedelta(days=2))['entries'][0]['id'], inside.id)

    def test_overdue_section_absent_when_the_range_excludes_today(self):
        self._planned(self.today - timedelta(days=30), name='Car Insurance')

        start = self.today + timedelta(days=10)
        end = self.today + timedelta(days=20)
        data = self._get(f'start_date={start.isoformat()}&end_date={end.isoformat()}')
        self.assertIsNone(data['overdue'])

    def test_overdue_applies_the_list_filters(self):
        self._planned(self.today - timedelta(days=30), name='PLN insurance')

        start = self.today - timedelta(days=7)
        end = self.today + timedelta(days=7)
        data = self._get(f'start_date={start.isoformat()}&end_date={end.isoformat()}&currency_code=USD')
        self.assertEqual(data['overdue']['count'], 0)

    def test_overdue_items_cap_at_ten(self):
        for idx in range(12):
            self._planned(self.today - timedelta(days=30 + idx), name=f'Overdue {idx}')

        start = self.today - timedelta(days=7)
        end = self.today + timedelta(days=7)
        data = self._get(f'start_date={start.isoformat()}&end_date={end.isoformat()}')
        self.assertEqual(data['overdue']['count'], 12)
        self.assertEqual(len(data['overdue']['items']), 10)

    def test_overdue_section_independent_of_layers(self):
        # overdue is a response section, not a layer: it survives a
        # layers selection that hides every entry layer.
        car = self._planned(self.today - timedelta(days=30), name='Car Insurance')

        start = self.today - timedelta(days=7)
        end = self.today + timedelta(days=7)
        data = self._get(f'start_date={start.isoformat()}&end_date={end.isoformat()}&layers=transactions')
        self.assertEqual(data['overdue']['count'], 1)
        self.assertEqual(data['overdue']['items'][0]['name'], 'Car Insurance')
        self.assertEqual(data['overdue']['items'][0]['id'], car.id)


class TestCalendarFilters(CalendarTestCase):
    """The account/category/currency filters mirror the list endpoints."""

    def test_currency_code_filter_scopes_the_day(self):
        self._expense(date(2026, 11, 5), amount=Decimal('100.00'))
        self._expense(date(2026, 11, 5), account=self.dollars, amount=Decimal('20.00'))

        data = self._get('start_date=2026-11-01&end_date=2026-11-30&currency_code=USD')
        totals = self._day(data, date(2026, 11, 5))['totals']
        self.assertEqual(
            totals,
            {'USD': {'spent': '20.00', 'received': '0.00', 'to_pay': '0.00', 'to_receive': '0.00', 'forecast': '0.00'}},
        )
        rendered = [entry for day_row in data['days'] for entry in day_row['entries']]
        self.assertEqual(len(rendered), 1)
        self.assertEqual(rendered[0]['currency_code'], 'USD')

    def test_account_id_filter_scopes_the_day(self):
        self._expense(date(2026, 11, 5), amount=Decimal('100.00'))
        self._expense(date(2026, 11, 5), account=self.dollars, amount=Decimal('20.00'))

        data = self._get(f'start_date=2026-11-01&end_date=2026-11-30&account_id={self.dollars.id}')
        rendered = [entry for day_row in data['days'] for entry in day_row['entries']]
        self.assertEqual(len(rendered), 1)
        self.assertEqual(rendered[0]['amount'], '20.00')

    def test_category_id_filter_matches_own_or_item_category(self):
        own = self._expense(date(2026, 11, 5), amount=Decimal('10.00'), category=self.groceries)
        item_categorized = self._expense(date(2026, 11, 5), amount=Decimal('20.00'))
        TransactionItemFactory(
            transaction=item_categorized, position=0, category=self.transport, line_total=Decimal('20.00')
        )

        data = self._get(f'start_date=2026-11-01&end_date=2026-11-30&category_id={self.transport.id}')
        rendered = [entry for day_row in data['days'] for entry in day_row['entries']]
        self.assertEqual([entry['id'] for entry in rendered], [item_categorized.id])
        self.assertNotIn(own.id, [entry['id'] for entry in rendered])

    def test_forecast_follows_the_currency_filter(self):
        self._rule(name='PLN rent', start_date=date(2026, 11, 3), amount=Decimal('900.00'))
        self._rule(
            name='USD salary',
            account=self.dollars,
            type='income',
            start_date=date(2026, 11, 3),
            amount=Decimal('500.00'),
        )

        data = self._get('start_date=2026-11-01&end_date=2026-11-30&currency_code=USD')
        rendered = [entry for day_row in data['days'] for entry in day_row['entries']]
        self.assertEqual([entry['name'] for entry in rendered], ['USD salary'])
        self.assertEqual(
            self._day(data, date(2026, 11, 3))['totals'],
            {
                'USD': {
                    'spent': '0.00',
                    'received': '0.00',
                    'to_pay': '0.00',
                    'to_receive': '0.00',
                    'forecast': '500.00',
                }
            },
        )
        self.assertEqual(
            data['summary'],
            {
                'USD': {
                    'spent': '0.00',
                    'received': '0.00',
                    'to_pay': '0.00',
                    'to_receive': '0.00',
                    'forecast': '500.00',
                }
            },
        )

    def test_forecast_follows_the_account_filter(self):
        self._rule(name='Checking rent', start_date=date(2026, 11, 3), amount=Decimal('900.00'))
        dollars_rent = self._rule(
            name='Dollars rent', account=self.dollars, start_date=date(2026, 11, 3), amount=Decimal('500.00')
        )

        data = self._get(f'start_date=2026-11-01&end_date=2026-11-30&account_id={self.dollars.id}')
        rendered = [entry for day_row in data['days'] for entry in day_row['entries']]
        self.assertEqual([entry['rule_id'] for entry in rendered], [dollars_rent.id])
        self.assertEqual(
            data['summary'],
            {
                'USD': {
                    'spent': '0.00',
                    'received': '0.00',
                    'to_pay': '0.00',
                    'to_receive': '0.00',
                    'forecast': '-500.00',
                }
            },
        )

    def test_forecast_follows_the_category_filter(self):
        categorized = self._rule(
            name='Categorized rent', category=self.groceries, start_date=date(2026, 11, 3), amount=Decimal('900.00')
        )
        self._rule(name='Uncategorized rent', start_date=date(2026, 11, 4), amount=Decimal('100.00'))

        # A rule with a NULL category never matches a set filter.
        data = self._get(f'start_date=2026-11-01&end_date=2026-11-30&category_id={self.transport.id}')
        rendered = [entry for day_row in data['days'] for entry in day_row['entries']]
        self.assertEqual(rendered, [])

        data = self._get(f'start_date=2026-11-01&end_date=2026-11-30&category_id={self.groceries.id}')
        rendered = [entry for day_row in data['days'] for entry in day_row['entries']]
        self.assertEqual([entry['rule_id'] for entry in rendered], [categorized.id])


class TestCalendarQueryCount(CalendarTestCase):
    """The query count is constant in the range length (the calendar grid)."""

    def test_query_count_same_for_7_day_and_42_day_range(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        # Clock-relative seeds so BOTH windows hit every layer AND both
        # contain today - the overdue section only runs for a range that
        # holds it, and a comparison must hold that condition constant.
        # All four layers requested so the transfers layer is in both.
        for offset in (-10, -5, 0, 5, 15):
            self._expense(self.today + timedelta(days=offset), amount=Decimal('10.00'))
        self._planned(self.today - timedelta(days=1))
        self._planned(self.today - timedelta(days=10))
        self._rule(start_date=self.today)
        self._transfer(self.today + timedelta(days=2))

        short_start = self.today - timedelta(days=3)
        short_end = self.today + timedelta(days=3)
        grid_start = self.today - timedelta(days=21)
        grid_end = self.today + timedelta(days=20)
        layers = 'layers=planned&layers=forecast&layers=transactions&layers=transfers'
        short_query = f'start_date={short_start.isoformat()}&end_date={short_end.isoformat()}&{layers}'
        grid_query = f'start_date={grid_start.isoformat()}&end_date={grid_end.isoformat()}&{layers}'
        with CaptureQueriesContext(connection) as short:
            data_short = self._get(short_query)
        with CaptureQueriesContext(connection) as grid:
            data_grid = self._get(grid_query)

        # Both windows actually render rows and an overdue section (the
        # comparison must not be vacuous): the 7-day window holds the
        # transaction, plan, forecast and transfer seeds; the 42-day grid
        # holds them all plus the second plan.
        self.assertTrue(any(day_row['entries'] for day_row in data_short['days']))
        self.assertTrue(any(day_row['entries'] for day_row in data_grid['days']))
        self.assertIsNotNone(data_short['overdue'])
        self.assertIsNotNone(data_grid['overdue'])
        self.assertGreaterEqual(len(short.captured_queries), 3)
        self.assertEqual(len(short.captured_queries), len(grid.captured_queries))
