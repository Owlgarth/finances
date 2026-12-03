"""Tests for the uncategorized list/totals filter (D47).

The filter matches transactions with no category of their own and NO item
carrying one - every item's effective category is NULL, the same rule the
budget summary's outside figures aggregate at item granularity. Partially
categorized transactions do not match; the filter is type-agnostic, so
clients scope to expenses by combining transaction_type.
"""

from datetime import date
from decimal import Decimal

from django.test import TestCase

from accounts.factories import AccountFactory
from budgeting.factories import BudgetFactory
from categories.factories import CategoryFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from currencies.services import CurrencyCatalogService
from transactions.factories import TransactionFactory, TransactionItemFactory


class UncategorizedFilterTestCase(AuthMixin, APIClientMixin, TestCase):
    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        self.account = AccountFactory(workspace=self.workspace, name='Main', opening_balance=Decimal('1000.00'))
        self.budget = BudgetFactory(workspace=self.workspace)
        self.groceries = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Groceries')

    def _uncategorized_expense(self, **overrides):
        """Expense transaction with no category and a single inheriting item."""
        defaults = dict(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            description='Uncategorized expense',
            amount=Decimal('40.00'),
            type='expense',
        )
        defaults.update(overrides)
        tx = TransactionFactory(**defaults)
        TransactionItemFactory(
            transaction=tx,
            position=0,
            name='',
            is_remainder=True,
            quantity=Decimal('1'),
            unit_price=None,
            line_total=tx.amount,
        )
        return tx

    def _categorized_expense(self, **overrides):
        """Expense transaction on groceries with a single inheriting item."""
        defaults = dict(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 6),
            description='Categorized expense',
            category=self.groceries,
            amount=Decimal('100.00'),
            type='expense',
        )
        defaults.update(overrides)
        tx = TransactionFactory(**defaults)
        TransactionItemFactory(
            transaction=tx,
            position=0,
            name='',
            is_remainder=True,
            quantity=Decimal('1'),
            unit_price=None,
            line_total=tx.amount,
        )
        return tx


class TestUncategorizedListFilter(UncategorizedFilterTestCase):
    def test_filter_matches_only_fully_uncategorized(self):
        self._uncategorized_expense()
        self._categorized_expense()

        data = self.get('/api/transactions?uncategorized=true', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['total'], 1)
        self.assertEqual([i['description'] for i in data['items']], ['Uncategorized expense'])

    def test_filter_excludes_partially_categorized_transaction(self):
        # Read-side fixture only: the write paths reject an item category on
        # a category-less transaction; the filter must still require that NO
        # item carries one.
        mixed = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 7),
            description='Mixed expense',
            amount=Decimal('100.00'),
            type='expense',
        )
        TransactionItemFactory(
            transaction=mixed, position=0, name='Priced', line_total=Decimal('60.00'), category=self.groceries
        )
        TransactionItemFactory(transaction=mixed, position=1, name='Loose', line_total=Decimal('40.00'))

        self._uncategorized_expense()
        self._categorized_expense()

        data = self.get('/api/transactions?uncategorized=true', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['total'], 1)
        self.assertEqual([i['description'] for i in data['items']], ['Uncategorized expense'])

    def test_filter_is_type_agnostic(self):
        # No category filter means income too; clients scope to expenses by
        # combining transaction_type.
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 8),
            description='Uncategorized income',
            amount=Decimal('500.00'),
            type='income',
        )
        self._uncategorized_expense()

        data = self.get('/api/transactions?uncategorized=true', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['total'], 2)
        self.assertEqual({i['description'] for i in data['items']}, {'Uncategorized expense', 'Uncategorized income'})

    def test_filter_combines_with_type_and_date(self):
        self._uncategorized_expense(date=date(2026, 7, 5))
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 8),
            description='Uncategorized income',
            amount=Decimal('500.00'),
            type='income',
        )

        data = self.get('/api/transactions?uncategorized=true&transaction_type=expense', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['total'], 1)
        self.assertEqual(data['items'][0]['description'], 'Uncategorized expense')

        data = self.get(
            '/api/transactions?uncategorized=true&transaction_type=expense&date_from=2026-07-06',
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['total'], 0)

    def test_filter_counts_multi_item_transactions_once(self):
        # The items join can duplicate a multi-item transaction; the page
        # total must stay one row per transaction (the .distinct() contract).
        multi = self._uncategorized_expense(amount=Decimal('42.00'), description='Multi-item expense')
        TransactionItemFactory(transaction=multi, position=1, name='Second', line_total=Decimal('0.00'))

        data = self.get('/api/transactions?uncategorized=true', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['total'], 1)
        self.assertEqual(len(data['items']), 1)

    def test_filter_defaults_off_returns_everything(self):
        self._uncategorized_expense()
        self._categorized_expense()

        data = self.get('/api/transactions', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['total'], 2)


class TestUncategorizedTotalsFilter(UncategorizedFilterTestCase):
    def test_totals_match_the_filtered_list(self):
        # 30.00 + 10.00 items on the uncategorized transaction.
        multi = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            description='Multi-item expense',
            amount=Decimal('40.00'),
            type='expense',
        )
        TransactionItemFactory(transaction=multi, position=0, name='First', line_total=Decimal('30.00'))
        TransactionItemFactory(transaction=multi, position=1, name='Second', line_total=Decimal('10.00'))
        self._categorized_expense()
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 8),
            description='Uncategorized income',
            amount=Decimal('500.00'),
            type='income',
        )

        data = self.get('/api/transactions/totals?uncategorized=true&group_by=type', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(
            {(row['group'], row['currency']): row['total'] for row in data['totals']},
            {('expense', 'PLN'): '40.00', ('income', 'PLN'): '500.00'},
        )

        data = self.get('/api/transactions/totals?uncategorized=true&group_by=category', **self.auth_headers())
        self.assertStatus(200)
        # The category branch is item-level: only the uncategorized items of
        # the matched transactions group under Uncategorized.
        self.assertEqual(
            data['totals'],
            [{'group': 'Uncategorized', 'currency': 'PLN', 'total': '40.00'}],
        )

    def test_totals_without_the_filter_keep_everything(self):
        self._uncategorized_expense()
        self._categorized_expense()

        data = self.get('/api/transactions/totals?group_by=type', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(
            {(row['group'], row['currency']): row['total'] for row in data['totals']},
            {('expense', 'PLN'): '140.00'},
        )
