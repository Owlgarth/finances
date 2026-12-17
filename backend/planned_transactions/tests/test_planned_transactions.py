"""Tests for account-based planned transactions (B7 semantics)."""

import json
from datetime import date, datetime, timedelta
from decimal import Decimal
from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from accounts.factories import AccountFactory
from budgeting.factories import BudgetFactory
from categories.factories import CategoryFactory
from common.auth import create_access_token
from common.enums import TotalsLabel
from common.json_encoder import GDPREncoder
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from core.schemas import FullImportIn
from core.schemas.pagination import ALLOWED_PAGE_SIZES
from currencies.services import CurrencyCatalogService
from planned_transactions.factories import PlannedTransactionFactory, RecurringTransactionFactory
from planned_transactions.models import PlannedTransaction, PlannedTransactionIdempotencyKey, RecurringTransaction
from planned_transactions.schemas import PlannedTransactionCreate
from planned_transactions.services import PlannedTransactionService
from planned_transactions.tasks import execute_planned_transaction
from transactions.models import Transaction
from users.services import UserService
from workspaces.factories import WorkspaceFactory, WorkspaceMemberFactory
from workspaces.models import Workspace, WorkspaceMember


class PlannedTransactionTestCase(AuthMixin, APIClientMixin, TestCase):
    """Base: one active PLN account + one USD account + categories."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        self.account = AccountFactory(workspace=self.workspace, name='Main')
        self.usd_account = AccountFactory(workspace=self.workspace, name='Dollars', currency=usd)

        self.budget = BudgetFactory(workspace=self.workspace)
        self.groceries = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Groceries')
        self.rent = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Rent')

        self.planned1 = PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Monthly Rent',
            amount=Decimal('1200.00'),
            category=self.rent,
            planned_date=date(2025, 1, 5),
            status='pending',
            created_by=self.user,
            updated_by=self.user,
        )
        self.planned2 = PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Grocery Shopping',
            amount=Decimal('150.00'),
            category=self.groceries,
            planned_date=date(2025, 1, 15),
            status='pending',
            created_by=self.user,
            updated_by=self.user,
        )
        self.planned3 = PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.usd_account,
            name='US Subscription',
            amount=Decimal('30.00'),
            planned_date=date(2025, 2, 5),
            status='pending',
            created_by=self.user,
            updated_by=self.user,
        )

    def _payload(self, **overrides):
        payload = {
            'name': 'New Planned',
            'amount': '100.00',
            'account_id': self.account.id,
            'planned_date': '2025-01-20',
        }
        payload.update(overrides)
        return payload


class TestListPlannedTransactions(PlannedTransactionTestCase):
    def test_list_returns_all_planned_in_workspace(self):
        data = self.get('/api/planned-transactions', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(len(data['items']), 3)

    def test_list_filtered_by_account(self):
        data = self.get(f'/api/planned-transactions?account_id={self.account.id}', **self.auth_headers())
        self.assertEqual(len(data['items']), 2)

        data = self.get(f'/api/planned-transactions?account_id={self.usd_account.id}', **self.auth_headers())
        self.assertEqual(len(data['items']), 1)
        self.assertEqual(data['items'][0]['currency_code'], 'USD')

    def test_list_filtered_by_status(self):
        self.planned1.status = 'done'
        self.planned1.save()

        data = self.get('/api/planned-transactions?status=pending', **self.auth_headers())
        self.assertEqual(len(data['items']), 2)

        data = self.get('/api/planned-transactions?status=done', **self.auth_headers())
        self.assertEqual(len(data['items']), 1)

    def test_list_filtered_by_type(self):
        self.planned1.type = 'income'
        self.planned1.save()

        data = self.get('/api/planned-transactions?type=income', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual([item['name'] for item in data['items']], ['Monthly Rent'])

        data = self.get('/api/planned-transactions?type=expense', **self.auth_headers())
        self.assertEqual(len(data['items']), 2)
        self.assertEqual({item['name'] for item in data['items']}, {'Grocery Shopping', 'US Subscription'})

    def test_list_filtered_by_multiple_types(self):
        self.planned1.type = 'income'
        self.planned1.save()

        data = self.get('/api/planned-transactions?type=income&type=expense', **self.auth_headers())
        self.assertEqual(len(data['items']), 3)

    def test_list_type_filter_unknown_value_matches_nothing(self):
        # Filters are not resource lookups: an unknown value matches nothing
        # (200 with an empty list), it never 422s or 404s.
        data = self.get('/api/planned-transactions?type=adjustment', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['items'], [])

    def test_list_filtered_by_date_range(self):
        data = self.get('/api/planned-transactions?start_date=2025-01-01&end_date=2025-01-31', **self.auth_headers())
        self.assertEqual(len(data['items']), 2)

    def test_list_ordering_by_amount(self):
        data = self.get('/api/planned-transactions?ordering=-amount', **self.auth_headers())
        amounts = [item['amount'] for item in data['items']]
        self.assertEqual(amounts, ['1200.00', '150.00', '30.00'])

    def test_list_ordering_by_type(self):
        # Date order is planned1 < planned2 < planned3; type order differs,
        # so the assertion proves the rows really sorted by type ('expense'
        # < 'income'), same-type rows falling back to the -id tiebreaker.
        self.planned2.type = 'income'
        self.planned2.save()

        data = self.get('/api/planned-transactions?ordering=type', **self.auth_headers())
        self.assertEqual(
            [item['name'] for item in data['items']], ['US Subscription', 'Monthly Rent', 'Grocery Shopping']
        )

        data = self.get('/api/planned-transactions?ordering=-type', **self.auth_headers())
        self.assertEqual(
            [item['name'] for item in data['items']], ['Grocery Shopping', 'US Subscription', 'Monthly Rent']
        )

    def test_list_includes_account_and_category_fields(self):
        data = self.get(f'/api/planned-transactions?account_id={self.account.id}', **self.auth_headers())
        rent = next(item for item in data['items'] if item['name'] == 'Monthly Rent')
        self.assertEqual(rent['account_name'], 'Main')
        self.assertEqual(rent['currency_code'], 'PLN')
        self.assertEqual(rent['category']['name'], 'Rent')

    def test_list_filtered_by_search(self):
        data = self.get('/api/planned-transactions?search=RENT', **self.auth_headers())
        self.assertEqual(len(data['items']), 1)
        self.assertEqual(data['items'][0]['name'], 'Monthly Rent')

    def test_list_filtered_by_category(self):
        data = self.get(f'/api/planned-transactions?category_id={self.groceries.id}', **self.auth_headers())
        self.assertEqual(len(data['items']), 1)
        self.assertEqual(data['items'][0]['name'], 'Grocery Shopping')

        data = self.get(
            f'/api/planned-transactions?category_id={self.groceries.id}&category_id={self.rent.id}',
            **self.auth_headers(),
        )
        self.assertEqual(len(data['items']), 2)

    def test_list_filtered_by_budget(self):
        # planned3 has no category, so it falls outside any budget filter.
        data = self.get(f'/api/planned-transactions?budget_id={self.budget.id}', **self.auth_headers())
        self.assertEqual(len(data['items']), 2)

        other_budget = BudgetFactory(workspace=self.workspace)
        data = self.get(f'/api/planned-transactions?budget_id={other_budget.id}', **self.auth_headers())
        self.assertEqual(len(data['items']), 0)

    def test_list_filtered_by_multiple_accounts(self):
        data = self.get(
            f'/api/planned-transactions?account_id={self.account.id}&account_id={self.usd_account.id}',
            **self.auth_headers(),
        )
        self.assertEqual(len(data['items']), 3)

    def test_list_filtered_by_account_currency(self):
        data = self.get('/api/planned-transactions?currency_code=USD', **self.auth_headers())
        self.assertEqual(len(data['items']), 1)
        self.assertEqual(data['items'][0]['currency_code'], 'USD')

    def test_list_includes_accountless_rows(self):
        pln = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')
        PlannedTransactionFactory(
            workspace=self.workspace,
            account=None,
            currency=pln,
            name='Cash tips',
            amount=Decimal('20.00'),
            planned_date=date(2025, 1, 25),
        )

        data = self.get('/api/planned-transactions?search=Cash', **self.auth_headers())
        self.assertEqual(len(data['items']), 1)
        self.assertIsNone(data['items'][0]['account_id'])
        self.assertIsNone(data['items'][0]['account_name'])
        self.assertEqual(data['items'][0]['currency_code'], 'PLN')

    def test_list_currency_filter_matches_accountless_rows(self):
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        PlannedTransactionFactory(
            workspace=self.workspace,
            account=None,
            currency=eur,
            name='Euro cash',
            amount=Decimal('10.00'),
            planned_date=date(2025, 3, 5),
        )

        data = self.get('/api/planned-transactions?currency_code=EUR', **self.auth_headers())
        self.assertEqual(len(data['items']), 1)
        self.assertEqual(data['items'][0]['currency_code'], 'EUR')

    def test_list_filtered_by_multiple_account_currencies(self):
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        eur_account = AccountFactory(workspace=self.workspace, name='Euros', currency=eur)
        PlannedTransactionFactory(
            workspace=self.workspace,
            account=eur_account,
            name='Euro hosting',
            amount=Decimal('10.00'),
            planned_date=date(2025, 3, 5),
            status='pending',
            created_by=self.user,
            updated_by=self.user,
        )

        data = self.get('/api/planned-transactions?currency_code=EUR&currency_code=USD', **self.auth_headers())
        # The two PLN-account rows stay excluded.
        self.assertEqual(len(data['items']), 2)
        self.assertEqual({item['currency_code'] for item in data['items']}, {'EUR', 'USD'})

    def test_list_currency_filter_unknown_code_returns_empty(self):
        data = self.get('/api/planned-transactions?currency_code=XXX', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(len(data['items']), 0)

    def test_list_filtered_by_amount_range(self):
        data = self.get('/api/planned-transactions?amount_gte=100&amount_lte=200', **self.auth_headers())
        self.assertEqual(len(data['items']), 1)
        self.assertEqual(data['items'][0]['name'], 'Grocery Shopping')

    def test_workspace_scoping(self):
        foreign = PlannedTransactionFactory()
        data = self.get('/api/planned-transactions', **self.auth_headers())
        self.assertNotIn(foreign.id, [item['id'] for item in data['items']])

    def test_list_without_auth_returns_401(self):
        self.get('/api/planned-transactions')
        self.assertStatus(401)


class TestPlannedTransactionTotals(PlannedTransactionTestCase):
    def test_totals_grouped_by_currency(self):
        data = self.get('/api/planned-transactions/totals', **self.auth_headers())
        self.assertStatus(200)
        as_map = {t['currency']: t['total'] for t in data['totals']}
        self.assertEqual(as_map['PLN'], '1350.00')  # 1200 + 150
        self.assertEqual(as_map['USD'], '30.00')

    def test_totals_include_accountless_rows(self):
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        PlannedTransactionFactory(
            workspace=self.workspace,
            account=None,
            currency=eur,
            name='Euro cash',
            amount=Decimal('10.00'),
            planned_date=date(2025, 3, 5),
        )

        data = self.get('/api/planned-transactions/totals', **self.auth_headers())
        as_map = {t['currency']: t['total'] for t in data['totals']}
        self.assertEqual(as_map['EUR'], '10.00')

    def test_totals_grouped_by_category(self):
        data = self.get('/api/planned-transactions/totals?group_by=category', **self.auth_headers())
        groups = {t['group']: t['total'] for t in data['totals']}
        self.assertEqual(groups['Rent'], '1200.00')
        self.assertEqual(groups['Groceries'], '150.00')
        self.assertEqual(groups[str(TotalsLabel.UNCATEGORIZED)], '30.00')

    def test_totals_filtered_by_status_and_account(self):
        self.planned1.status = 'cancelled'
        self.planned1.save()

        data = self.get(
            f'/api/planned-transactions/totals?status=pending&account_id={self.account.id}',
            **self.auth_headers(),
        )
        self.assertEqual(len(data['totals']), 1)
        self.assertEqual(data['totals'][0]['total'], '150.00')

    def test_totals_filtered_by_budget(self):
        # The uncategorized USD subscription falls outside any budget filter.
        data = self.get(f'/api/planned-transactions/totals?budget_id={self.budget.id}', **self.auth_headers())
        as_map = {t['currency']: t['total'] for t in data['totals']}
        self.assertEqual(as_map, {'PLN': '1350.00'})

    def test_totals_filtered_by_currency(self):
        # Unfiltered totals span both currencies (unchanged by the filter's arrival).
        data = self.get('/api/planned-transactions/totals', **self.auth_headers())
        as_map = {t['currency']: t['total'] for t in data['totals']}
        self.assertEqual(as_map, {'PLN': '1350.00', 'USD': '30.00'})

        # Filtered totals return only the filtered currency's sums...
        data = self.get('/api/planned-transactions/totals?currency_code=USD', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['totals'], [{'group': 'USD', 'currency': 'USD', 'total': '30.00'}])

        # ...and agree with the currency-filtered list (aggregation parity).
        listing = self.get('/api/planned-transactions?currency_code=USD', **self.auth_headers())
        listed_sum = sum(Decimal(item['amount']) for item in listing['items'])
        self.assertEqual(listed_sum, Decimal('30.00'))

        # Group totals respect the filter too, not just the currency strip.
        data = self.get('/api/planned-transactions/totals?group_by=category&currency_code=USD', **self.auth_headers())
        groups = {t['group']: t['total'] for t in data['totals']}
        self.assertEqual(groups, {str(TotalsLabel.UNCATEGORIZED): '30.00'})

    def test_totals_filtered_by_type_matches_the_filtered_list(self):
        self.planned1.type = 'income'
        self.planned1.save()

        # The default currency strip respects the type filter...
        data = self.get('/api/planned-transactions/totals?type=income', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['totals'], [{'group': 'PLN', 'currency': 'PLN', 'total': '1200.00'}])

        # ...and agrees with the type-filtered list's own sum (aggregation
        # parity, as the currency filter pins above).
        listing = self.get('/api/planned-transactions?type=income', **self.auth_headers())
        listed_sum = sum(Decimal(item['amount']) for item in listing['items'])
        self.assertEqual(listed_sum, Decimal('1200.00'))

        # The per-type strip respects the filter too.
        data = self.get('/api/planned-transactions/totals?type=income&group_by=type', **self.auth_headers())
        self.assertEqual(data['totals'], [{'group': 'income', 'currency': 'PLN', 'total': '1200.00'}])

    def test_totals_filtered_by_search_and_amount(self):
        data = self.get('/api/planned-transactions/totals?search=rent&amount_gte=1000', **self.auth_headers())
        self.assertEqual(len(data['totals']), 1)
        self.assertEqual(data['totals'][0]['total'], '1200.00')

    def test_totals_filtered_by_multiple_accounts(self):
        data = self.get(
            f'/api/planned-transactions/totals?account_id={self.account.id}&account_id={self.usd_account.id}',
            **self.auth_headers(),
        )
        as_map = {t['currency']: t['total'] for t in data['totals']}
        self.assertEqual(as_map, {'PLN': '1350.00', 'USD': '30.00'})

    def test_totals_grouped_by_type(self):
        """The type strip mirrors the transactions totals - one row per
        (type, currency), `group` carrying income/expense, ordered by type
        then currency."""
        PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Salary',
            amount=Decimal('5000.00'),
            planned_date=date(2025, 1, 1),
            status='pending',
            type='income',
        )

        data = self.get('/api/planned-transactions/totals?group_by=type', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(
            data['totals'],
            [
                {'group': 'expense', 'currency': 'PLN', 'total': '1350.00'},
                {'group': 'expense', 'currency': 'USD', 'total': '30.00'},
                {'group': 'income', 'currency': 'PLN', 'total': '5000.00'},
            ],
        )

    def test_totals_unknown_group_by_returns_422(self):
        # The pattern allowlist widened to accept 'type'; unknown values stay rejected.
        self.get('/api/planned-transactions/totals?group_by=bogus', **self.auth_headers())
        self.assertStatus(422)

    def test_totals_cross_workspace_isolation(self):
        PlannedTransactionFactory(amount=Decimal('9999.00'))
        data = self.get('/api/planned-transactions/totals', **self.auth_headers())
        totals = [t['total'] for t in data['totals']]
        self.assertNotIn('9999.00', totals)


class TestCreatePlannedTransaction(PlannedTransactionTestCase):
    def test_create_with_explicit_account(self):
        data = self.post('/api/planned-transactions', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['account_id'], self.account.id)
        self.assertEqual(data['currency_code'], 'PLN')
        self.assertEqual(data['status'], 'pending')

    def test_create_accountless_with_currency(self):
        payload = self._payload()
        payload.pop('account_id')
        data = self.post('/api/planned-transactions', {**payload, 'currency_code': 'PLN'}, **self.auth_headers())
        self.assertStatus(201)
        self.assertIsNone(data['account_id'])
        self.assertIsNone(data['account_name'])
        self.assertEqual(data['currency_code'], 'PLN')

    def test_create_accountless_without_currency_returns_400(self):
        payload = self._payload()
        payload.pop('account_id')
        data = self.post('/api/planned-transactions', payload, **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(data['code'], 'currency_required')

    def test_create_accountless_currency_not_enabled_returns_404(self):
        payload = self._payload()
        payload.pop('account_id')
        data = self.post('/api/planned-transactions', {**payload, 'currency_code': 'GBP'}, **self.auth_headers())
        self.assertStatus(404)
        self.assertEqual(data['code'], 'currency_not_enabled')

    def test_create_with_account_and_matching_currency(self):
        data = self.post('/api/planned-transactions', self._payload(currency_code='PLN'), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['currency_code'], 'PLN')

    def test_create_with_mismatched_currency_returns_400(self):
        data = self.post('/api/planned-transactions', self._payload(currency_code='USD'), **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(data['code'], 'currency_mismatch')

    def test_create_on_archived_account_returns_400(self):
        self.account.is_archived = True
        self.account.save()
        self.post('/api/planned-transactions', self._payload(), **self.auth_headers())
        self.assertStatus(400)

    def test_create_on_foreign_account_returns_404(self):
        foreign = AccountFactory()
        self.post('/api/planned-transactions', self._payload(account_id=foreign.id), **self.auth_headers())
        self.assertStatus(404)

    def test_create_with_archived_category_returns_400(self):
        archived = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Old', is_archived=True)
        self.post('/api/planned-transactions', self._payload(category_id=archived.id), **self.auth_headers())
        self.assertStatus(400)

    def test_create_income_planned(self):
        data = self.post('/api/planned-transactions', self._payload(type='income'), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['type'], 'income')
        self.assertEqual(PlannedTransaction.objects.get(id=data['id']).type, 'income')

    def test_create_omitted_type_defaults_to_expense(self):
        """A payload without type (a client predating the type field) stores the model default."""
        data = self.post('/api/planned-transactions', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['type'], 'expense')

    def test_create_invalid_type_returns_422(self):
        # 'adjustment' is a valid Transaction type but never a planned one.
        self.post('/api/planned-transactions', self._payload(type='adjustment'), **self.auth_headers())
        self.assertStatus(422)

    def test_create_with_status_done_creates_transaction(self):
        initial_count = Transaction.objects.count()

        with self.captureOnCommitCallbacks(execute=False) as callbacks:
            data = self.post(
                '/api/planned-transactions',
                self._payload(name='Paid Bill', amount='200.00', status='done'),
                **self.auth_headers(),
            )
        self.assertStatus(201)
        self.assertEqual(data['status'], 'done')
        self.assertEqual(data['payment_date'], '2025-01-20')
        # Booked in-request (phase 31 retired the deferred dispatch): the
        # response itself carries transaction_id and nothing was registered
        # on on_commit - the booking works with the Celery worker stopped.
        self.assertIsNotNone(data['transaction_id'])
        self.assertEqual(len(callbacks), 0)
        planned = PlannedTransaction.objects.get(id=data['id'])
        self.assertEqual(planned.transaction_id, data['transaction_id'])
        self.assertEqual(Transaction.objects.count(), initial_count + 1)

        created = Transaction.objects.get(id=planned.transaction_id)
        self.assertEqual(created.account_id, self.account.id)

    def test_viewer_cannot_create(self):
        WorkspaceMember.objects.filter(user=self.user).update(role='viewer')
        self.post('/api/planned-transactions', self._payload(), **self.auth_headers())
        self.assertStatus(403)


class TestUpdatePlannedTransaction(PlannedTransactionTestCase):
    def test_update_planned(self):
        data = self.put(
            f'/api/planned-transactions/{self.planned1.id}',
            self._payload(name='Updated Rent', amount='1300.00'),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['name'], 'Updated Rent')
        self.assertEqual(data['amount'], '1300.00')

    def test_update_moves_between_accounts(self):
        data = self.put(
            f'/api/planned-transactions/{self.planned1.id}',
            self._payload(account_id=self.usd_account.id),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['account_id'], self.usd_account.id)
        self.assertEqual(data['currency_code'], 'USD')

    def test_update_clears_account_keeps_currency(self):
        data = self.put(
            f'/api/planned-transactions/{self.planned1.id}',
            self._payload(account_id=None, currency_code='PLN'),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertIsNone(data['account_id'])
        self.assertEqual(data['currency_code'], 'PLN')

    def test_update_accountless_without_currency_returns_400(self):
        self.put(
            f'/api/planned-transactions/{self.planned1.id}',
            self._payload(account_id=None),
            **self.auth_headers(),
        )
        self.assertStatus(400)

    def test_update_to_account_with_mismatched_currency_returns_400(self):
        self.put(
            f'/api/planned-transactions/{self.planned1.id}',
            self._payload(account_id=self.usd_account.id, currency_code='PLN'),
            **self.auth_headers(),
        )
        self.assertStatus(400)

    def test_update_status_to_done_creates_transaction(self):
        initial_count = Transaction.objects.count()

        data = self.put(
            f'/api/planned-transactions/{self.planned1.id}',
            self._payload(name='Monthly Rent', amount='1200.00', planned_date='2025-01-05', status='done'),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['status'], 'done')
        self.assertIsNotNone(data['transaction_id'])
        self.assertEqual(Transaction.objects.count(), initial_count + 1)
        # Booked in-request - the created transaction carries the
        # payment date (the past planned date, unchanged by the today-clamp).
        created = Transaction.objects.get(id=data['transaction_id'])
        self.assertEqual(created.date, date(2025, 1, 5))

    def test_update_to_done_future_planned_date_books_today(self):
        """The server-side default date is today when the planned date
        is still ahead - a done item never books a future-dated transaction."""
        future = timezone.now().date() + timedelta(days=7)
        planned = PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Future bill',
            amount=Decimal('60.00'),
            planned_date=future,
            status='pending',
            created_by=self.user,
            updated_by=self.user,
        )
        data = self.put(
            f'/api/planned-transactions/{planned.id}',
            {
                'name': 'Future bill',
                'amount': '60.00',
                'account_id': self.account.id,
                'planned_date': future.isoformat(),
                'status': 'done',
            },
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['payment_date'], timezone.now().date().isoformat())
        created = Transaction.objects.get(id=data['transaction_id'])
        self.assertEqual(created.date, timezone.now().date())
        # The plan's own planned_date is untouched; only the payment is today.
        self.assertEqual(data['planned_date'], future.isoformat())

    def test_update_cancelled_planned_allowed(self):
        self.planned1.status = 'cancelled'
        self.planned1.save()

        data = self.put(
            f'/api/planned-transactions/{self.planned1.id}',
            self._payload(name='Renamed', status='cancelled', category_id=self.groceries.id),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['status'], 'cancelled')
        self.assertEqual(data['name'], 'Renamed')

    def test_update_pending_to_cancelled_persists(self):
        """The Skip flow: a PUT flipping a pending item to cancelled
        persists the flip and books nothing. This exact transition went
        silent once (reviewer-verified: 200 with the row still pending)."""
        initial_count = Transaction.objects.count()

        data = self.put(
            f'/api/planned-transactions/{self.planned1.id}',
            self._payload(status='cancelled'),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['status'], 'cancelled')
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.status, 'cancelled')
        self.assertEqual(Transaction.objects.count(), initial_count)

    def test_update_cancelled_to_pending_persists(self):
        """The symmetric flip: a PUT bringing a cancelled item back to
        pending persists it and books nothing."""
        self.planned1.status = 'cancelled'
        self.planned1.save()
        initial_count = Transaction.objects.count()

        data = self.put(
            f'/api/planned-transactions/{self.planned1.id}',
            self._payload(status='pending'),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['status'], 'pending')
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.status, 'pending')
        self.assertEqual(Transaction.objects.count(), initial_count)

    def test_update_pending_type_stored(self):
        data = self.put(
            f'/api/planned-transactions/{self.planned1.id}',
            self._payload(type='income'),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['type'], 'income')
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.type, 'income')

    def test_update_omitted_type_replaces_income_with_expense(self):
        """Full-replace PUT without type stores the schema default: an income
        item comes back expense - the update-side twin of
        test_create_omitted_type_defaults_to_expense."""
        self.planned1.type = 'income'
        self.planned1.save()

        data = self.put(
            f'/api/planned-transactions/{self.planned1.id}',
            self._payload(),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['type'], 'expense')
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.type, 'expense')

    def test_update_cannot_revert_from_done(self):
        self.planned1.status = 'done'
        self.planned1.save()

        self.put(
            f'/api/planned-transactions/{self.planned1.id}',
            self._payload(status='pending'),
            **self.auth_headers(),
        )
        self.assertStatus(400)

    def test_update_foreign_planned_returns_404(self):
        foreign = PlannedTransactionFactory()
        self.put(f'/api/planned-transactions/{foreign.id}', self._payload(), **self.auth_headers())
        self.assertStatus(404)


class TestDeletePlannedTransaction(PlannedTransactionTestCase):
    def test_delete(self):
        self.delete(f'/api/planned-transactions/{self.planned1.id}', **self.auth_headers())
        self.assertStatus(204)
        self.assertFalse(PlannedTransaction.objects.filter(id=self.planned1.id).exists())

    def test_delete_locks_the_row_before_deleting(self):
        """The delete reads its row under select_for_update - the same locked
        read every other mutation path (update, execute, unpay, restore)
        takes - so a concurrent unpay/execute cannot slip between the read
        and the delete (phase 31 closed the last unlocked mutation path).
        Two connections cannot race inside TestCase, so the lock is pinned
        structurally: exactly one planned_transactions read, it must carry
        FOR UPDATE, and the DELETE must follow it."""
        with CaptureQueriesContext(connection) as ctx:
            PlannedTransactionService.delete(self.workspace.id, self.planned1.id)

        queries = [q['sql'] for q in ctx.captured_queries]
        read_indexes = [
            i for i, sql in enumerate(queries) if '"planned_transactions"' in sql and not sql.startswith('DELETE')
        ]
        delete_indexes = [i for i, sql in enumerate(queries) if sql.startswith('DELETE FROM "planned_transactions"')]

        self.assertEqual(len(read_indexes), 1)
        self.assertIn('FOR UPDATE', queries[read_indexes[0]])
        self.assertEqual(len(delete_indexes), 1)
        self.assertLess(read_indexes[0], delete_indexes[0])
        self.assertFalse(PlannedTransaction.objects.filter(id=self.planned1.id).exists())

    def test_viewer_cannot_delete(self):
        WorkspaceMember.objects.filter(user=self.user).update(role='viewer')
        self.delete(f'/api/planned-transactions/{self.planned1.id}', **self.auth_headers())
        self.assertStatus(403)


class TestExecutePlannedTransaction(PlannedTransactionTestCase):
    def test_execute_planned_success(self):
        initial_count = Transaction.objects.count()

        data = self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'payment_date': '2025-01-05'},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['status'], 'done')
        self.assertEqual(data['payment_date'], '2025-01-05')
        self.assertIsNone(data['payment_amount'])
        self.assertIsNotNone(data['transaction_id'])

        self.assertEqual(Transaction.objects.count(), initial_count + 1)
        created = Transaction.objects.get(id=data['transaction_id'])
        self.assertEqual(created.account_id, self.planned1.account_id)
        self.assertEqual(created.amount, Decimal('1200.00'))
        self.assertEqual(created.type, 'expense')
        self.assertEqual(created.category_id, self.rent.id)

    def test_execute_income_item_creates_income_transaction(self):
        """An income plan books an income transaction (execution used to
        hard-code expense)."""
        salary = PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Salary',
            amount=Decimal('5000.00'),
            planned_date=date(2025, 1, 5),
            status='pending',
            type='income',
        )
        initial_count = Transaction.objects.count()

        data = self.post(f'/api/planned-transactions/{salary.id}/execute', {}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['status'], 'done')
        self.assertEqual(data['type'], 'income')

        self.assertEqual(Transaction.objects.count(), initial_count + 1)
        created = Transaction.objects.get(id=data['transaction_id'])
        self.assertEqual(created.type, 'income')
        self.assertEqual(created.amount, Decimal('5000.00'))

    def test_execute_planned_twice_fails(self):
        self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'payment_date': '2025-01-05'},
            **self.auth_headers(),
        )
        self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'payment_date': '2025-01-06'},
            **self.auth_headers(),
        )
        self.assertStatus(400)

    def test_execute_planned_not_found(self):
        self.post('/api/planned-transactions/99999/execute', {}, **self.auth_headers())
        self.assertStatus(404)

    def test_execute_as_viewer_fails(self):
        WorkspaceMember.objects.filter(user=self.user).update(role='viewer')
        self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'payment_date': '2025-01-05'},
            **self.auth_headers(),
        )
        self.assertStatus(403)

    def test_execute_omitted_date_defaults_to_planned_date(self):
        """The frontend bug's structural fix: an empty body executes as
        planned - the server supplies the date, the client sends nothing."""
        data = self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['payment_date'], '2025-01-05')
        self.assertIsNone(data['payment_amount'])
        created = Transaction.objects.get(id=data['transaction_id'])
        self.assertEqual(created.date, date(2025, 1, 5))
        self.assertEqual(created.amount, Decimal('1200.00'))

    def test_execute_adjusted_amount_records_actual(self):
        data = self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'amount': '1150.50'},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['payment_amount'], '1150.50')
        # The plan itself is never rewritten.
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.amount, Decimal('1200.00'))
        self.assertEqual(self.planned1.payment_amount, Decimal('1150.50'))
        created = Transaction.objects.get(id=data['transaction_id'])
        self.assertEqual(created.amount, Decimal('1150.50'))
        # Omitted date still defaults to planned_date.
        self.assertEqual(created.date, date(2025, 1, 5))

    def test_execute_adjusted_date_and_amount(self):
        data = self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'payment_date': '2025-01-07', 'amount': '999.99'},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['payment_date'], '2025-01-07')
        self.assertEqual(data['payment_amount'], '999.99')
        created = Transaction.objects.get(id=data['transaction_id'])
        self.assertEqual(created.date, date(2025, 1, 7))
        self.assertEqual(created.amount, Decimal('999.99'))

    def test_execute_rejects_non_positive_amount(self):
        initial_count = Transaction.objects.count()
        self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'amount': '0'},
            **self.auth_headers(),
        )
        self.assertStatus(422)
        self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'amount': '-5.00'},
            **self.auth_headers(),
        )
        self.assertStatus(422)
        # Rejected before any write: the plan is still pending, nothing booked.
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.status, 'pending')
        self.assertEqual(Transaction.objects.count(), initial_count)


class TestExecutePaymentDateDefault(PlannedTransactionTestCase):
    """With no payment_date, the date is the planned date, or today
    when the planned date is still ahead - paying early books today, never
    a future date."""

    def _future_planned(self, days_ahead: int) -> PlannedTransaction:
        return PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Future bill',
            amount=Decimal('60.00'),
            planned_date=timezone.now().date() + timedelta(days=days_ahead),
            status='pending',
            created_by=self.user,
            updated_by=self.user,
        )

    def test_execute_future_planned_date_books_today(self):
        planned = self._future_planned(days_ahead=7)
        data = self.post(f'/api/planned-transactions/{planned.id}/execute', {}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['payment_date'], timezone.now().date().isoformat())
        created = Transaction.objects.get(id=data['transaction_id'])
        self.assertEqual(created.date, timezone.now().date())
        # The plan's own planned_date is untouched.
        self.assertEqual(data['planned_date'], (timezone.now().date() + timedelta(days=7)).isoformat())

    def test_execute_explicit_future_date_is_honored(self):
        """An explicitly supplied payment_date is honored as given - the
        today-clamp governs only the server-side default."""
        planned = self._future_planned(days_ahead=7)
        explicit = (timezone.now().date() + timedelta(days=3)).isoformat()
        data = self.post(
            f'/api/planned-transactions/{planned.id}/execute',
            {'payment_date': explicit},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['payment_date'], explicit)
        created = Transaction.objects.get(id=data['transaction_id'])
        self.assertEqual(created.date, timezone.now().date() + timedelta(days=3))


class TestExecuteOverrides(PlannedTransactionTestCase):
    """Execute's account_id/category_id apply to the transaction only -
    the plan's own values stay unchanged."""

    def test_execute_override_account_and_category_books_there(self):
        data = self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'account_id': self.usd_account.id, 'category_id': self.groceries.id},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        created = Transaction.objects.get(id=data['transaction_id'])
        # The transaction books on the overridden account and category; the
        # currency is the override account's (derived like a transaction create).
        self.assertEqual(created.account_id, self.usd_account.id)
        self.assertEqual(created.currency.code, 'USD')
        self.assertEqual(created.category_id, self.groceries.id)
        self.assertEqual(created.amount, Decimal('1200.00'))
        # The plan's own values are untouched.
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.account_id, self.account.id)
        self.assertEqual(self.planned1.currency.code, 'PLN')
        self.assertEqual(self.planned1.category_id, self.rent.id)
        self.assertEqual(self.planned1.amount, Decimal('1200.00'))

    def test_execute_override_category_only(self):
        data = self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'category_id': self.groceries.id},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        created = Transaction.objects.get(id=data['transaction_id'])
        self.assertEqual(created.account_id, self.account.id)
        self.assertEqual(created.currency.code, 'PLN')
        self.assertEqual(created.category_id, self.groceries.id)
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.category_id, self.rent.id)

    def test_execute_override_archived_account_returns_400(self):
        archived = AccountFactory(workspace=self.workspace, is_archived=True)
        initial_count = Transaction.objects.count()
        self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'account_id': archived.id},
            **self.auth_headers(),
        )
        self.assertStatus(400)
        # Rejected before any write: nothing booked, plan still pending.
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.status, 'pending')
        self.assertIsNone(self.planned1.transaction_id)
        self.assertEqual(Transaction.objects.count(), initial_count)

    def test_execute_override_archived_category_returns_400(self):
        archived = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Archived', is_archived=True)
        initial_count = Transaction.objects.count()
        self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'category_id': archived.id},
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.status, 'pending')
        self.assertEqual(Transaction.objects.count(), initial_count)

    def test_execute_override_foreign_account_returns_404(self):
        foreign = AccountFactory()
        self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'account_id': foreign.id},
            **self.auth_headers(),
        )
        self.assertStatus(404)


class TestPaidReadOnlyUpdate(PlannedTransactionTestCase):
    """A paid (done) item is read-only - the transaction is the truth.

    Its amount, date, account, currency and category change only through
    the transaction (unpay, edit, pay again): a PUT that changes any of
    them is rejected with planned_paid_read_only. The name may still change
    and is copied onto the transaction; the type stays the plan's own and
    is not mirrored."""

    def _pay_planned1(self) -> int:
        """Pay planned1 via the execute endpoint; return the transaction id."""
        data = self.post(f'/api/planned-transactions/{self.planned1.id}/execute', {}, **self.auth_headers())
        self.assertStatus(200)
        self.planned1.refresh_from_db()
        return data['transaction_id']

    def _done_payload(self, **overrides):
        """Full-replace PUT payload echoing planned1's stored (paid) values."""
        self.planned1.refresh_from_db()
        payload = {
            'name': self.planned1.name,
            'amount': str(self.planned1.amount),
            'type': self.planned1.type,
            'account_id': self.planned1.account_id,
            'category_id': self.planned1.category_id,
            'planned_date': self.planned1.planned_date.isoformat(),
            'status': 'done',
        }
        payload.update(overrides)
        return payload

    def _put_done(self, **overrides):
        return self.put(
            f'/api/planned-transactions/{self.planned1.id}',
            self._done_payload(**overrides),
            **self.auth_headers(),
        )

    def test_update_done_amount_change_rejected(self):
        transaction_id = self._pay_planned1()
        self._put_done(amount='1250.00')
        self.assertStatus(400)
        self.assertEqual(self.response.json()['code'], 'planned_paid_read_only')
        # Nothing changed: the plan and its transaction keep the paid values.
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.amount, Decimal('1200.00'))
        mirror = Transaction.objects.get(id=transaction_id)
        self.assertEqual(mirror.amount, Decimal('1200.00'))

    def test_update_done_date_change_rejected(self):
        transaction_id = self._pay_planned1()
        self._put_done(planned_date='2025-02-01')
        self.assertStatus(400)
        self.assertEqual(self.response.json()['code'], 'planned_paid_read_only')
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.planned_date, date(2025, 1, 5))
        mirror = Transaction.objects.get(id=transaction_id)
        self.assertEqual(mirror.date, date(2025, 1, 5))

    def test_update_done_account_change_rejected(self):
        transaction_id = self._pay_planned1()
        self._put_done(account_id=self.usd_account.id)
        self.assertStatus(400)
        self.assertEqual(self.response.json()['code'], 'planned_paid_read_only')
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.account_id, self.account.id)
        mirror = Transaction.objects.get(id=transaction_id)
        self.assertEqual(mirror.account_id, self.account.id)

    def test_update_done_category_change_rejected(self):
        transaction_id = self._pay_planned1()
        self._put_done(category_id=self.groceries.id)
        self.assertStatus(400)
        self.assertEqual(self.response.json()['code'], 'planned_paid_read_only')
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.category_id, self.rent.id)
        mirror = Transaction.objects.get(id=transaction_id)
        self.assertEqual(mirror.category_id, self.rent.id)

    def test_update_done_accountless_currency_change_rejected(self):
        """A paid account-less plan's currency is read-only too (the account
        the truth pairs with is none; the currency is its own)."""
        pln = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')
        planned = PlannedTransactionFactory(
            workspace=self.workspace,
            account=None,
            currency=pln,
            name='Cash tips',
            amount=Decimal('40.00'),
            planned_date=date(2025, 1, 5),
            status='pending',
            created_by=self.user,
            updated_by=self.user,
        )
        data = self.post(f'/api/planned-transactions/{planned.id}/execute', {}, **self.auth_headers())
        self.assertStatus(200)
        transaction_id = data['transaction_id']
        mirror = Transaction.objects.get(id=transaction_id)
        self.assertIsNone(mirror.account_id)
        self.assertEqual(mirror.currency.code, 'PLN')

        payload = {
            'name': planned.name,
            'amount': '40.00',
            'type': 'expense',
            'account_id': None,
            'category_id': None,
            'planned_date': '2025-01-05',
            'currency_code': 'USD',
            'status': 'done',
        }
        self.put(f'/api/planned-transactions/{planned.id}', payload, **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(self.response.json()['code'], 'planned_paid_read_only')
        mirror.refresh_from_db()
        self.assertEqual(mirror.currency.code, 'PLN')

    def test_update_done_amount_change_rejected_keeps_recorded_actual(self):
        """Paying with an adjusted amount, then PUTting a new amount: rejected,
        and the recorded actual (payment_amount, transaction amount) survives."""
        data = self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'amount': '1100.00'},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        transaction_id = data['transaction_id']
        self._put_done(amount='1250.00')
        self.assertStatus(400)
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.amount, Decimal('1200.00'))
        self.assertEqual(self.planned1.payment_amount, Decimal('1100.00'))
        mirror = Transaction.objects.get(id=transaction_id)
        self.assertEqual(mirror.amount, Decimal('1100.00'))

    def test_update_done_name_change_allowed_and_copied_to_transaction(self):
        """The one edit a paid item still takes: the name - copied onto the
        transaction so the pair cannot disagree on it."""
        transaction_id = self._pay_planned1()
        data = self._put_done(name='Rent (corrected)')
        self.assertStatus(200)
        self.assertEqual(data['name'], 'Rent (corrected)')
        mirror = Transaction.objects.get(id=transaction_id)
        self.assertEqual(mirror.description, 'Rent (corrected)')
        # Everything else stays exactly as paid.
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.amount, Decimal('1200.00'))
        self.assertIsNone(self.planned1.payment_amount)
        self.assertEqual(mirror.amount, Decimal('1200.00'))

    def test_update_done_type_flip_allowed_without_mirroring(self):
        """Type is not in the read-only set and no longer mirrors (the
        transaction is the truth): the plan's type changes, the executed
        transaction keeps its own."""
        transaction_id = self._pay_planned1()
        data = self._put_done(type='income')
        self.assertStatus(200)
        self.assertEqual(data['type'], 'income')
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.type, 'income')
        mirror = Transaction.objects.get(id=transaction_id)
        self.assertEqual(mirror.type, 'expense')


class TestExecutePlannedTransactionTask(PlannedTransactionTestCase):
    """Direct task invocation tests."""

    def test_task_creates_transaction_on_planned_account(self):
        initial_count = Transaction.objects.count()

        self.planned3.status = 'done'
        self.planned3.payment_date = date(2025, 2, 5)
        self.planned3.save()

        execute_planned_transaction(self.planned3.id)

        self.assertEqual(Transaction.objects.count(), initial_count + 1)
        self.planned3.refresh_from_db()
        created = Transaction.objects.get(id=self.planned3.transaction_id)
        # Lands on the planned row's own account, even with multiple accounts
        self.assertEqual(created.account_id, self.usd_account.id)
        # The executed transaction's currency is the account's, which equals
        # the plan's stored currency by the match rule. Threading the stored
        # currency onto the transaction itself (and with it account-less
        # execution) lands with the transaction currency change.
        self.assertEqual(created.account.currency.code, 'USD')

    def test_task_idempotent_on_duplicate_call(self):
        self.planned1.status = 'done'
        self.planned1.payment_date = date(2025, 1, 5)
        self.planned1.save()

        execute_planned_transaction(self.planned1.id)
        count_after_first = Transaction.objects.count()

        execute_planned_transaction(self.planned1.id)
        self.assertEqual(Transaction.objects.count(), count_after_first)

    def test_task_handles_missing_planned_transaction_gracefully(self):
        initial_count = Transaction.objects.count()
        execute_planned_transaction(99999)
        self.assertEqual(Transaction.objects.count(), initial_count)

    def test_task_skips_without_payment_date(self):
        initial_count = Transaction.objects.count()
        execute_planned_transaction(self.planned1.id)  # payment_date is None
        self.assertEqual(Transaction.objects.count(), initial_count)
        self.planned1.refresh_from_db()
        self.assertIsNone(self.planned1.transaction_id)

    def test_task_uses_payment_amount_when_set(self):
        self.planned3.status = 'done'
        self.planned3.payment_date = date(2025, 2, 5)
        self.planned3.payment_amount = Decimal('28.00')
        self.planned3.save()

        execute_planned_transaction(self.planned3.id)

        self.planned3.refresh_from_db()
        created = Transaction.objects.get(id=self.planned3.transaction_id)
        self.assertEqual(created.amount, Decimal('28.00'))
        self.assertEqual(self.planned3.amount, Decimal('30.00'))

    def test_task_books_income_planned_as_income(self):
        """The task reads the plan's own type (the former hard-coded expense)."""
        self.planned3.status = 'done'
        self.planned3.payment_date = date(2025, 2, 5)
        self.planned3.type = 'income'
        self.planned3.save()

        execute_planned_transaction(self.planned3.id)

        self.planned3.refresh_from_db()
        created = Transaction.objects.get(id=self.planned3.transaction_id)
        self.assertEqual(created.type, 'income')

    def test_task_falls_back_to_planned_amount_when_payment_amount_null(self):
        self.planned1.status = 'done'
        self.planned1.payment_date = date(2025, 1, 5)
        self.planned1.save()

        execute_planned_transaction(self.planned1.id)

        self.planned1.refresh_from_db()
        created = Transaction.objects.get(id=self.planned1.transaction_id)
        self.assertEqual(created.amount, Decimal('1200.00'))


class TestExecutePlannedTransactionService(PlannedTransactionTestCase):
    """Direct service invocation - books in-request (no worker)."""

    def test_execute_creates_transaction(self):
        initial_count = Transaction.objects.count()

        PlannedTransactionService.execute(
            user=self.user,
            workspace_id=self.workspace.id,
            planned_id=self.planned1.id,
            payment_date=date(2025, 1, 5),
        )

        self.assertEqual(Transaction.objects.count(), initial_count + 1)
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.status, 'done')
        self.assertEqual(self.planned1.payment_date, date(2025, 1, 5))
        self.assertIsNotNone(self.planned1.transaction_id)

    def test_execute_returns_planned_with_transaction_id(self):
        result = PlannedTransactionService.execute(
            user=self.user,
            workspace_id=self.workspace.id,
            planned_id=self.planned1.id,
            payment_date=date(2025, 1, 5),
        )
        self.assertEqual(result.status, 'done')
        self.assertIsNotNone(result.transaction_id)

    def test_execute_omitted_payment_date_uses_planned_date(self):
        result = PlannedTransactionService.execute(
            user=self.user,
            workspace_id=self.workspace.id,
            planned_id=self.planned1.id,
        )
        self.assertEqual(result.status, 'done')
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.payment_date, date(2025, 1, 5))
        self.assertIsNone(self.planned1.payment_amount)


class TestUnpayPlannedTransaction(PlannedTransactionTestCase):
    """POST /{id}/unpay deletes the linked transaction (attachment sweep
    included) and returns the item to pending with payment fields cleared -
    the pay notice's Undo action."""

    def _pay_planned1(self, body=None) -> int:
        data = self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            body or {},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        return data['transaction_id']

    def test_unpay_deletes_transaction_and_returns_to_pending(self):
        initial_count = Transaction.objects.count()
        transaction_id = self._pay_planned1()
        self.assertEqual(Transaction.objects.count(), initial_count + 1)

        data = self.post(f'/api/planned-transactions/{self.planned1.id}/unpay', {}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['status'], 'pending')
        self.assertIsNone(data['payment_date'])
        self.assertIsNone(data['payment_amount'])
        self.assertIsNone(data['transaction_id'])
        self.assertFalse(Transaction.objects.filter(id=transaction_id).exists())
        self.assertEqual(Transaction.objects.count(), initial_count)
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.status, 'pending')
        self.assertIsNone(self.planned1.payment_date)
        self.assertIsNone(self.planned1.payment_amount)
        self.assertIsNone(self.planned1.transaction_id)

    def test_unpay_clears_recorded_payment_amount(self):
        self._pay_planned1({'amount': '1150.50'})
        data = self.post(f'/api/planned-transactions/{self.planned1.id}/unpay', {}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['status'], 'pending')
        self.assertIsNone(data['payment_date'])
        self.assertIsNone(data['payment_amount'])
        self.planned1.refresh_from_db()
        self.assertIsNone(self.planned1.payment_amount)

    def test_unpay_done_item_without_transaction_becomes_pending(self):
        """A done item whose transaction row is gone (deleted on the
        transactions side, FK SET_NULL) just becomes pending."""
        self.planned1.status = 'done'
        self.planned1.payment_date = date(2025, 1, 5)
        self.planned1.save()
        initial_count = Transaction.objects.count()

        data = self.post(f'/api/planned-transactions/{self.planned1.id}/unpay', {}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['status'], 'pending')
        self.assertIsNone(data['transaction_id'])
        self.assertEqual(Transaction.objects.count(), initial_count)

    def test_unpay_pending_item_is_a_no_op(self):
        data = self.post(f'/api/planned-transactions/{self.planned1.id}/unpay', {}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['status'], 'pending')
        self.assertIsNone(data['transaction_id'])
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.status, 'pending')

    def test_unpay_as_viewer_fails(self):
        self._pay_planned1()
        WorkspaceMember.objects.filter(user=self.user).update(role='viewer')
        self.post(f'/api/planned-transactions/{self.planned1.id}/unpay', {}, **self.auth_headers())
        self.assertStatus(403)

    def test_unpay_foreign_planned_returns_404(self):
        foreign = PlannedTransactionFactory()
        self.post(f'/api/planned-transactions/{foreign.id}/unpay', {}, **self.auth_headers())
        self.assertStatus(404)


class TestRestorePlannedTransaction(PlannedTransactionTestCase):
    """POST /{id}/restore turns cancelled into pending - the new
    contract for the cancel-undo action (the full-replace PUT no longer
    reverts; a done item PUT to another status still raises)."""

    def test_restore_cancelled_to_pending(self):
        self.planned1.status = 'cancelled'
        self.planned1.save()

        data = self.post(f'/api/planned-transactions/{self.planned1.id}/restore', {}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['status'], 'pending')
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.status, 'pending')

    def test_restore_rejects_pending_item(self):
        self.post(f'/api/planned-transactions/{self.planned1.id}/restore', {}, **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(self.response.json()['code'], 'restore_not_allowed')
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.status, 'pending')

    def test_restore_rejects_done_item(self):
        self.post(f'/api/planned-transactions/{self.planned1.id}/execute', {}, **self.auth_headers())
        self.assertStatus(200)
        self.post(f'/api/planned-transactions/{self.planned1.id}/restore', {}, **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(self.response.json()['code'], 'restore_not_allowed')
        self.planned1.refresh_from_db()
        self.assertEqual(self.planned1.status, 'done')

    def test_restore_as_viewer_fails(self):
        self.planned1.status = 'cancelled'
        self.planned1.save()
        WorkspaceMember.objects.filter(user=self.user).update(role='viewer')
        self.post(f'/api/planned-transactions/{self.planned1.id}/restore', {}, **self.auth_headers())
        self.assertStatus(403)

    def test_restore_foreign_planned_returns_404(self):
        foreign = PlannedTransactionFactory()
        self.post(f'/api/planned-transactions/{foreign.id}/restore', {}, **self.auth_headers())
        self.assertStatus(404)


class TestExecutePlannedTransactionConfig(TestCase):
    """Task retry configuration stays unchanged."""

    def test_retry_config(self):
        self.assertEqual(execute_planned_transaction.max_retries, 3)
        self.assertEqual(execute_planned_transaction.autoretry_for, (Exception,))
        self.assertTrue(execute_planned_transaction.retry_backoff)


class TestExportImportPlanned(PlannedTransactionTestCase):
    def test_export_includes_account_and_currency(self):
        response = self.client.get('/api/planned-transactions/export/', **self.auth_headers())
        self.assertEqual(response.status_code, 200)
        rows = json.loads(response.content)
        self.assertEqual(len(rows), 3)
        rent = next(r for r in rows if r['name'] == 'Monthly Rent')
        self.assertEqual(rent['account_name'], 'Main')
        self.assertEqual(rent['currency_code'], 'PLN')
        self.assertEqual(rent['category_name'], 'Rent')

    def test_export_with_status_filter(self):
        self.planned1.status = 'done'
        self.planned1.save()
        response = self.client.get('/api/planned-transactions/export/?status=pending', **self.auth_headers())
        rows = json.loads(response.content)
        self.assertEqual(len(rows), 2)

    def test_import_lands_rows_in_given_account(self):
        rows = [
            {'name': 'Imported A', 'amount': '10.00', 'planned_date': '2025-03-01'},
            {'name': 'Imported B', 'amount': '20.00', 'planned_date': '2025-03-02', 'category_name': 'Groceries'},
        ]
        upload = SimpleUploadedFile('rows.json', json.dumps(rows).encode(), content_type='application/json')
        response = self.client.post(
            '/api/planned-transactions/import',
            {'account_id': self.account.id, 'budget_id': self.budget.id, 'file': upload},
            **self.auth_headers(),
        )
        self.assertEqual(response.status_code, 201)

        imported = PlannedTransaction.objects.filter(account=self.account, name__startswith='Imported')
        self.assertEqual(imported.count(), 2)
        self.assertEqual(imported.get(name='Imported B').category_id, self.groceries.id)
        self.assertTrue(all(pt.status == 'pending' for pt in imported))

    def test_import_invalid_json_returns_400(self):
        upload = SimpleUploadedFile('rows.json', b'not json', content_type='application/json')
        response = self.client.post(
            '/api/planned-transactions/import',
            {'account_id': self.account.id, 'file': upload},
            **self.auth_headers(),
        )
        self.assertEqual(response.status_code, 400)

    def test_income_type_round_trips_through_export_and_import(self):
        """The per-app endpoints carry type like the GDPR export does -
        an income item exports with type income and imports back as income,
        and an expense item round-trips verbatim too."""
        PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Salary',
            amount=Decimal('5000.00'),
            planned_date=date(2025, 3, 10),
            status='pending',
            type='income',
        )

        response = self.client.get('/api/planned-transactions/export/', **self.auth_headers())
        self.assertEqual(response.status_code, 200)
        rows = json.loads(response.content)
        self.assertEqual(next(r for r in rows if r['name'] == 'Salary')['type'], 'income')
        self.assertEqual(next(r for r in rows if r['name'] == 'Grocery Shopping')['type'], 'expense')

        # Import into a wiped state so the surviving rows are unambiguously
        # the imported ones: the per-app import targets an existing account,
        # not a fresh workspace like the GDPR importer.
        PlannedTransaction.objects.all().delete()
        upload = SimpleUploadedFile('rows.json', json.dumps(rows).encode(), content_type='application/json')
        response = self.client.post(
            '/api/planned-transactions/import',
            {'account_id': self.account.id, 'budget_id': self.budget.id, 'file': upload},
            **self.auth_headers(),
        )
        self.assertEqual(response.status_code, 201)

        self.assertEqual(PlannedTransaction.objects.count(), 4)
        self.assertEqual(PlannedTransaction.objects.get(name='Salary').type, 'income')
        self.assertEqual(PlannedTransaction.objects.get(name='Grocery Shopping').type, 'expense')

    def test_import_without_type_defaults_to_expense(self):
        """An old file predating the type key imports every row as expense
        (the model default) - the schema default, same as the GDPR importer."""
        rows = [{'name': 'Legacy Row', 'amount': '10.00', 'planned_date': '2025-03-01'}]
        upload = SimpleUploadedFile('rows.json', json.dumps(rows).encode(), content_type='application/json')
        response = self.client.post(
            '/api/planned-transactions/import',
            {'account_id': self.account.id, 'file': upload},
            **self.auth_headers(),
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(PlannedTransaction.objects.get(name='Legacy Row').type, 'expense')

    def test_import_invalid_type_returns_400(self):
        """A type outside income|expense is rejected straight from the schema
        pattern - nothing lands (the import is all-or-nothing)."""
        rows = [{'name': 'Bad Type', 'amount': '10.00', 'planned_date': '2025-03-01', 'type': 'transfer'}]
        upload = SimpleUploadedFile('rows.json', json.dumps(rows).encode(), content_type='application/json')
        response = self.client.post(
            '/api/planned-transactions/import',
            {'account_id': self.account.id, 'file': upload},
            **self.auth_headers(),
        )
        self.assertEqual(response.status_code, 400)
        self.assertFalse(PlannedTransaction.objects.filter(name='Bad Type').exists())


class TestPlannedPagination(PlannedTransactionTestCase):
    def test_pagination(self):
        # Pin created_by/updated_by: left to the SubFactory defaults each row
        # mints two users (plus a workspace per user) - pure churn at 30 rows.
        for i in range(30):
            PlannedTransactionFactory(
                workspace=self.workspace,
                account=self.account,
                name=f'Bulk {i}',
                planned_date=date(2025, 3, 1),
                created_by=self.user,
                updated_by=self.user,
            )

        data = self.get('/api/planned-transactions?page_size=25', **self.auth_headers())
        self.assertEqual(len(data['items']), 25)
        self.assertEqual(data['total'], 33)
        self.assertEqual(data['total_pages'], 2)

        data = self.get('/api/planned-transactions?page=2&page_size=25', **self.auth_headers())
        self.assertEqual(len(data['items']), 8)

    def test_list_page_size_cap(self):
        self.get('/api/planned-transactions?page_size=1000', **self.auth_headers())
        self.assertStatus(422)

        self.get('/api/planned-transactions?page_size=0', **self.auth_headers())
        self.assertStatus(422)

        # An in-range off-allowlist size is rejected too (it used to be
        # silently served as 25 rows), and the 422 message names the sizes.
        data = self.get('/api/planned-transactions?page_size=5', **self.auth_headers())
        self.assertStatus(422)
        self.assertIn('page_size must be one of: 10, 25, 50, 100, 200', data['detail'][0]['msg'])

        # Every allowed size keeps working; 200 is the largest supported page
        # size (frontend PAGE_SIZE_OPTIONS / backend ALLOWED_PAGE_SIZES) - the
        # stored user preference must keep working under the cap.
        for size in ALLOWED_PAGE_SIZES:
            self.get(f'/api/planned-transactions?page_size={size}', **self.auth_headers())
            self.assertStatus(200)


class TestPlannedIdempotencyKey(PlannedTransactionTestCase):
    """Idempotency-Key header on POST /planned-transactions - Stripe-style dedup.

    Mirrors transactions.tests.TestIdempotencyKey (shared flow lives in
    common.idempotency); these pin the planned-specific wiring: model, lookup
    scoping, and the done-branch under a key.
    """

    def test_create_with_key_returns_same_planned_on_replay(self):
        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'abc-123'}
        first = self.post('/api/planned-transactions', self._payload(), **headers)
        self.assertStatus(201)

        second = self.post('/api/planned-transactions', self._payload(), **headers)
        self.assertStatus(201)
        self.assertEqual(second['id'], first['id'])
        self.assertEqual(PlannedTransaction.objects.count(), 4)  # 3 from setUp + 1
        self.assertEqual(PlannedTransactionIdempotencyKey.objects.count(), 1)

    def test_create_with_key_different_payload_still_returns_original(self):
        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'abc-123'}
        first = self.post('/api/planned-transactions', self._payload(amount='50.00'), **headers)
        self.assertStatus(201)

        second = self.post(
            '/api/planned-transactions',
            self._payload(name='Different name', amount='99.99'),
            **headers,
        )
        self.assertStatus(201)
        self.assertEqual(second['id'], first['id'])
        self.assertEqual(second['amount'], '50.00')
        self.assertEqual(second['name'], 'New Planned')
        self.assertEqual(PlannedTransaction.objects.count(), 4)

    def test_create_without_key_bypasses_dedup(self):
        first = self.post('/api/planned-transactions', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        second = self.post('/api/planned-transactions', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        self.assertNotEqual(second['id'], first['id'])
        self.assertEqual(PlannedTransaction.objects.count(), 5)
        self.assertEqual(PlannedTransactionIdempotencyKey.objects.count(), 0)

    def test_blank_key_bypasses_dedup(self):
        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': ''}
        first = self.post('/api/planned-transactions', self._payload(), **headers)
        self.assertStatus(201)
        second = self.post('/api/planned-transactions', self._payload(), **headers)
        self.assertStatus(201)
        self.assertNotEqual(second['id'], first['id'])

    def test_same_key_different_user_is_independent(self):
        """Unique constraint is (key, user, workspace) - no cross-user collision."""
        other = UserFactory(email='other@example.com', current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=other, role='member')
        other_headers = {'HTTP_AUTHORIZATION': f'Bearer {create_access_token(other)}'}

        first = self.post(
            '/api/planned-transactions',
            self._payload(),
            **{**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'shared-key'},
        )
        self.assertStatus(201)
        second = self.post(
            '/api/planned-transactions', self._payload(), **{**other_headers, 'HTTP_IDEMPOTENCY_KEY': 'shared-key'}
        )
        self.assertStatus(201)

        self.assertNotEqual(second['id'], first['id'])
        self.assertEqual(PlannedTransaction.objects.count(), 5)
        self.assertEqual(PlannedTransactionIdempotencyKey.objects.count(), 2)
        keys = list(PlannedTransactionIdempotencyKey.objects.values_list('user_id', flat=True))
        self.assertEqual(sorted(keys), sorted([self.user.id, other.id]))

    def test_same_key_different_workspace_is_independent(self):
        """Scoped lookup + per-workspace constraint keep workspaces isolated."""
        other_workspace = WorkspaceFactory(name='Other Workspace')
        WorkspaceMemberFactory(workspace=other_workspace, user=self.user, role='member')
        CurrencyCatalogService.enable(self.user, other_workspace.id, 'PLN')
        other_account = AccountFactory(workspace=other_workspace, name='Other Main')

        first = self.post(
            '/api/planned-transactions',
            self._payload(),
            **{**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'shared-key'},
        )
        self.assertStatus(201)

        second = PlannedTransactionService.create(
            self.user,
            other_workspace.id,
            PlannedTransactionCreate(**self._payload(account_id=other_account.id)),
            idempotency_key='shared-key',
        )

        self.assertNotEqual(second.id, first['id'])
        self.assertEqual(second.workspace_id, other_workspace.id)
        self.assertEqual(PlannedTransactionIdempotencyKey.objects.count(), 2)

    def test_key_after_24h_treated_as_new(self):
        """Expired keys don't block - swept before insert; count stays 1."""
        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'abc-123'}
        first = self.post('/api/planned-transactions', self._payload(), **headers)
        self.assertStatus(201)

        original_now = timezone.now()
        future = original_now + timedelta(hours=25)
        with mock.patch('django.utils.timezone.now', return_value=future):
            second = self.post('/api/planned-transactions', self._payload(), **headers)
        self.assertStatus(201)
        self.assertNotEqual(second['id'], first['id'])
        self.assertEqual(PlannedTransaction.objects.count(), 5)
        self.assertEqual(PlannedTransactionIdempotencyKey.objects.count(), 1)

    def test_oversized_key_returns_400(self):
        long_key = 'k' * 101
        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': long_key}
        data = self.post('/api/planned-transactions', self._payload(), **headers)
        self.assertStatus(400)
        self.assertIn('100 characters', data['detail'])
        self.assertEqual(PlannedTransaction.objects.count(), 3)
        self.assertEqual(PlannedTransactionIdempotencyKey.objects.count(), 0)

    def test_viewer_cannot_use_idempotency_key(self):
        """require_role runs before the header is read - viewer gets 403 first."""
        viewer = UserFactory(email='viewer@example.com', current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=viewer, role='viewer')
        viewer_headers = {'HTTP_AUTHORIZATION': f'Bearer {create_access_token(viewer)}'}

        self.post(
            '/api/planned-transactions',
            self._payload(),
            **{**viewer_headers, 'HTTP_IDEMPOTENCY_KEY': 'k' * 101},
        )
        self.assertStatus(403)
        self.assertEqual(PlannedTransaction.objects.count(), 3)
        self.assertEqual(PlannedTransactionIdempotencyKey.objects.count(), 0)

    def test_planned_delete_sets_null_and_replay_creates_fresh(self):
        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'abc-123'}
        self.post('/api/planned-transactions', self._payload(), **headers)
        self.assertStatus(201)
        record = PlannedTransactionIdempotencyKey.objects.get()
        planned_id = record.planned_transaction_id
        self.assertIsNotNone(planned_id)

        PlannedTransaction.objects.filter(id=planned_id).delete()

        record.refresh_from_db()
        self.assertIsNone(record.planned_transaction_id)
        self.assertEqual(PlannedTransactionIdempotencyKey.objects.count(), 1)

        replay = self.post('/api/planned-transactions', self._payload(), **headers)
        self.assertStatus(201)
        self.assertNotEqual(replay['id'], planned_id)

    def test_create_with_key_status_done_replay_returns_original(self):
        """Done-branch under a key: the first create books in-request inside
        the dedup SAVEPOINT (the response carries transaction_id, nothing
        deferred); the replay returns the original without duplicating the
        executed transaction."""
        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'abc-123'}
        with self.captureOnCommitCallbacks(execute=False) as callbacks:
            first = self.post(
                '/api/planned-transactions',
                self._payload(name='Paid Bill', amount='200.00', status='done'),
                **headers,
            )
        self.assertStatus(201)
        self.assertEqual(first['status'], 'done')
        self.assertIsNotNone(first['transaction_id'])
        self.assertEqual(len(callbacks), 0)
        tx_count = Transaction.objects.count()

        second = self.post(
            '/api/planned-transactions',
            self._payload(name='Paid Bill', amount='200.00', status='done'),
            **headers,
        )
        self.assertStatus(201)
        self.assertEqual(second['id'], first['id'])
        # The replay re-fetches the row fresh, so the executed twin is
        # visible without re-booking (the dedup early-return never reaches
        # the done branch again).
        self.assertEqual(second['transaction_id'], first['transaction_id'])
        self.assertEqual(Transaction.objects.count(), tx_count)

    def test_user_delete_cascades_to_idempotency_key(self):
        from users.models import User

        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'abc-123'}
        self.post('/api/planned-transactions', self._payload(), **headers)
        self.assertStatus(201)
        self.assertEqual(PlannedTransactionIdempotencyKey.objects.count(), 1)

        user_id = self.user.id
        User.objects.filter(id=user_id).delete()
        self.assertEqual(PlannedTransactionIdempotencyKey.objects.filter(user_id=user_id).count(), 0)

    def test_workspace_delete_cascades_to_idempotency_key(self):
        from common.services.base import delete_workspace_financial_records
        from workspaces.models import Workspace

        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'abc-123'}
        self.post('/api/planned-transactions', self._payload(), **headers)
        self.assertStatus(201)
        ws_id = self.workspace.id

        delete_workspace_financial_records(ws_id)
        Workspace.objects.filter(id=ws_id).delete()
        self.assertEqual(PlannedTransactionIdempotencyKey.objects.filter(workspace_id=ws_id).count(), 0)

    def test_race_condition_two_concurrent_inserts_returns_one_planned(self):
        """Force the IntegrityError branch: pre-commit a winner, mock the first
        lookup to None, let the second run for real (mirrors the transactions
        race test - see backend-testing skill §Testing Race-Loss Branches).
        """
        winner_planned = PlannedTransactionFactory(workspace=self.workspace, account=self.account)
        PlannedTransactionIdempotencyKey.objects.create(
            key='race-key',
            user=self.user,
            workspace_id=self.workspace.id,
            planned_transaction=winner_planned,
        )

        real_lookup = PlannedTransactionService._lookup_idempotency_key
        call_count = [0]

        def fake_lookup(user, workspace_id, key):
            call_count[0] += 1
            if call_count[0] == 1:
                return None
            return real_lookup(user, workspace_id, key)

        with mock.patch.object(PlannedTransactionService, '_lookup_idempotency_key', side_effect=fake_lookup):
            result = PlannedTransactionService.create(
                self.user,
                self.workspace.id,
                PlannedTransactionCreate(**self._payload()),
                idempotency_key='race-key',
            )

        self.assertEqual(result.id, winner_planned.id)
        self.assertEqual(PlannedTransactionIdempotencyKey.objects.filter(key='race-key', user=self.user).count(), 1)


class TestDoneCreateBooksInRequest(PlannedTransactionTestCase):
    """Phase 31: the create-with-done branch books in-request - the old
    R-087 deferral (a dispatch registered on on_commit) is gone, retiring
    the last deferred booking. The Celery worker can be down: the booking
    is part of the request's transaction. Pinned on both create paths -
    plain and under an idempotency key - since both route through
    _do_create's done branch."""

    def _create_done(self, **extra_headers):
        initial_count = Transaction.objects.count()
        with self.captureOnCommitCallbacks(execute=False) as callbacks:
            data = self.post(
                '/api/planned-transactions',
                self._payload(name='Booked Bill', amount='200.00', status='done'),
                **{**self.auth_headers(), **extra_headers},
            )
            self.assertStatus(201)
            # In-request booking: the executed transaction already exists
            # inside the open transaction (the old deferred dispatch would
            # not have run yet - execute=False keeps callbacks captured).
            self.assertEqual(Transaction.objects.count(), initial_count + 1)
            planned = PlannedTransaction.objects.get(id=data['id'])
            self.assertIsNotNone(planned.transaction_id)
        # Nothing was deferred: zero on_commit callbacks registered - the
        # transaction_id on the response came from the booking itself.
        self.assertEqual(len(callbacks), 0)
        self.assertEqual(data['transaction_id'], planned.transaction_id)
        return planned

    def test_done_create_without_key_books_in_request(self):
        planned = self._create_done()
        self.assertEqual(planned.status, 'done')
        self.assertEqual(planned.payment_date, date(2025, 1, 20))

    def test_done_create_with_key_books_in_request(self):
        """The idempotency path: the dedup SAVEPOINT wraps the booking too,
        and no dispatch is deferred there either."""
        self._create_done(**{'HTTP_IDEMPOTENCY_KEY': 'defer-key'})


class TestPaymentAmountGdprRoundTrip(PlannedTransactionTestCase):
    def test_payment_amount_round_trips_through_export_and_import(self):
        PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Paid differently',
            amount=Decimal('120.00'),
            planned_date=date(2025, 1, 5),
            payment_date=date(2025, 1, 6),
            payment_amount=Decimal('115.00'),
            status='done',
        )

        export_data = UserService.export_all_data(self.user)
        exported = next(
            p for p in export_data['workspaces'][0]['planned_transactions'] if p['name'] == 'Paid differently'
        )
        self.assertEqual(exported['payment_amount'], Decimal('115.00'))

        # The real wire shape: GDPREncoder writes Decimals as strings, so the
        # importer receives "115.00" exactly like a downloaded file. The
        # workspace is renamed in the payload to a fresh name (a real import
        # on a new instance carries no conflicting name), keeping the lookup
        # below deterministic - the default conflict_strategy would rename
        # 'Test Workspace (imported ...)' instead.
        payload = json.loads(json.dumps(export_data, cls=GDPREncoder))
        payload['workspaces'][0]['workspace_name'] = 'Imported Workspace'
        result = UserService.import_all_data(self.user, FullImportIn(data=payload))
        self.assertEqual(result['imported_planned_transactions'], 4)
        self.assertEqual(result['skipped']['errors'], [])

        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        restored = PlannedTransaction.objects.get(workspace=ws, name='Paid differently')
        self.assertEqual(restored.payment_amount, Decimal('115.00'))
        # As-planned rows round-trip with payment_amount NULL (old-export
        # tolerance is the same .get() path - the key is simply absent).
        rent_row = PlannedTransaction.objects.get(workspace=ws, name='Monthly Rent')
        self.assertIsNone(rent_row.payment_amount)

    def test_income_type_round_trips_through_export_and_import(self):
        """The type key rides the v3 export (additive, no version bump)
        and restores verbatim for planned rows and recurring rules alike."""
        PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Salary',
            amount=Decimal('5000.00'),
            planned_date=date(2025, 1, 1),
            status='pending',
            type='income',
        )
        RecurringTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Freelance rule',
            amount=Decimal('300.00'),
            interval_kind='monthly',
            start_date=date(2026, 1, 31),
            type='income',
        )

        export_data = UserService.export_all_data(self.user)
        exported_pt = next(p for p in export_data['workspaces'][0]['planned_transactions'] if p['name'] == 'Salary')
        self.assertEqual(exported_pt['type'], 'income')
        exported_rt = next(
            r for r in export_data['workspaces'][0]['recurring_transactions'] if r['name'] == 'Freelance rule'
        )
        self.assertEqual(exported_rt['type'], 'income')

        # The real wire shape (GDPREncoder writes Decimals as strings) plus a
        # fresh workspace name, mirroring the payment_amount round-trip above.
        payload = json.loads(json.dumps(export_data, cls=GDPREncoder))
        payload['workspaces'][0]['workspace_name'] = 'Imported Workspace'
        result = UserService.import_all_data(self.user, FullImportIn(data=payload))
        self.assertEqual(result['skipped']['errors'], [])

        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        self.assertEqual(PlannedTransaction.objects.get(workspace=ws, name='Salary').type, 'income')
        self.assertEqual(RecurringTransaction.objects.get(workspace=ws, name='Freelance rule').type, 'income')


class TestPaidValuesReadFromTransaction(PlannedTransactionTestCase):
    """The paid_amount/paid_currency_code/paid_date/paid_account_name/paid_category
    fields are read from the linked transaction - the truth for a paid
    item - and are null when the item is unpaid or its transaction is gone."""

    def _pay_planned1(self, body=None) -> int:
        data = self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            body or {},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        return data['transaction_id']

    def test_paid_at_95_50_lists_paid_amount_and_totals(self):
        """A plan paid at 95.50 lists paid_amount 95.50 and
        totals 95.50 (plus pending planned2's 150.00 in the currency strip)."""
        self._pay_planned1({'amount': '95.50'})

        data = self.get('/api/planned-transactions?status=done', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(len(data['items']), 1)
        paid = data['items'][0]
        self.assertEqual(paid['paid_amount'], '95.50')
        self.assertEqual(paid['paid_currency_code'], 'PLN')
        self.assertEqual(paid['paid_date'], '2025-01-05')
        self.assertEqual(paid['paid_account_name'], 'Main')
        self.assertEqual(paid['paid_category']['id'], self.rent.id)
        self.assertEqual(paid['paid_category']['name'], 'Rent')

        totals = self.get('/api/planned-transactions/totals', **self.auth_headers())
        as_map = {t['currency']: t['total'] for t in totals['totals']}
        self.assertEqual(as_map['PLN'], '245.50')  # 95.50 paid (replaces 1200) + 150.00 pending

    def test_detail_returns_the_same_paid_values(self):
        transaction_id = self._pay_planned1({'amount': '95.50'})
        data = self.get(f'/api/planned-transactions/{self.planned1.id}', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['paid_amount'], '95.50')
        self.assertEqual(data['paid_currency_code'], 'PLN')
        self.assertEqual(data['paid_date'], '2025-01-05')
        self.assertEqual(data['paid_account_name'], 'Main')
        self.assertEqual(data['paid_category']['name'], 'Rent')
        self.assertEqual(data['transaction_id'], transaction_id)

    def test_unpaid_item_has_null_paid_values(self):
        data = self.get('/api/planned-transactions', **self.auth_headers())
        pending = next(item for item in data['items'] if item['id'] == self.planned2.id)
        self.assertIsNone(pending['paid_amount'])
        self.assertIsNone(pending['paid_currency_code'])
        self.assertIsNone(pending['paid_date'])
        self.assertIsNone(pending['paid_account_name'])
        self.assertIsNone(pending['paid_category'])

    def test_paid_values_null_when_transaction_gone(self):
        """The FK is SET_NULL when the transaction row is deleted directly:
        paid values read null even though the item stays done (payment_date
        survives - it is the plan's own record)."""
        transaction_id = self._pay_planned1()
        Transaction.objects.get(id=transaction_id).delete()

        data = self.get(f'/api/planned-transactions/{self.planned1.id}', **self.auth_headers())
        self.assertStatus(200)
        self.assertIsNone(data['paid_amount'])
        self.assertIsNone(data['paid_currency_code'])
        self.assertIsNone(data['paid_date'])
        self.assertIsNone(data['paid_account_name'])
        self.assertIsNone(data['paid_category'])
        self.assertIsNone(data['transaction_id'])

    def test_paid_values_come_from_the_transaction_overrides(self):
        """Overrides applied to the transaction only: the paid_* fields
        report where it actually booked, not the plan's own values."""
        self._pay_planned1({'account_id': self.usd_account.id, 'category_id': self.groceries.id})

        data = self.get(f'/api/planned-transactions/{self.planned1.id}', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['paid_account_name'], 'Dollars')
        self.assertEqual(data['paid_currency_code'], 'USD')
        self.assertEqual(data['paid_category']['name'], 'Groceries')
        # The plan's own values are untouched.
        self.assertEqual(data['account_name'], 'Main')
        self.assertEqual(data['currency_code'], 'PLN')
        self.assertEqual(data['category']['name'], 'Rent')

    def test_pln_plan_paid_from_a_eur_account_lists_paid_currency_code(self):
        """A plan in PLN paid from an account in another currency books the
        transaction in that account's currency: the list reports
        paid_currency_code EUR while the plan's own currency_code stays PLN
        ("paid differently" is visible on the wire)."""
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        eur_account = AccountFactory(workspace=self.workspace, name='Euros', currency=eur)
        plan = PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Cross Currency Rent',
            amount=Decimal('100.00'),
            planned_date=date(2025, 1, 20),
            created_by=self.user,
            updated_by=self.user,
        )
        self.post(
            f'/api/planned-transactions/{plan.id}/execute',
            {'account_id': eur_account.id},
            **self.auth_headers(),
        )
        self.assertStatus(200)

        data = self.get('/api/planned-transactions?status=done', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(len(data['items']), 1)
        paid = data['items'][0]
        self.assertEqual(paid['name'], 'Cross Currency Rent')
        self.assertEqual(paid['paid_amount'], '100.00')
        self.assertEqual(paid['paid_currency_code'], 'EUR')
        self.assertEqual(paid['currency_code'], 'PLN')

    def test_paid_rows_cost_the_same_queries_as_unpaid_rows(self):
        """The paid_* fields (paid_currency_code included) ride the joined
        row: listing the same three items before and after paying one of
        them costs the same query count, so serializing the paid values
        never fires per-row queries (invariance, not a fixed count - auth
        and middleware queries change independently)."""
        with CaptureQueriesContext(connection) as unpaid_ctx:
            unpaid_data = self.get('/api/planned-transactions', **self.auth_headers())
            self.assertStatus(200)
        self._pay_planned1()
        with CaptureQueriesContext(connection) as paid_ctx:
            paid_data = self.get('/api/planned-transactions', **self.auth_headers())
            self.assertStatus(200)

        self.assertEqual(len(unpaid_data['items']), 3)
        self.assertEqual(len(paid_data['items']), 3)
        self.assertEqual(len(paid_ctx.captured_queries), len(unpaid_ctx.captured_queries))


class TestIsOverdueFlag(PlannedTransactionTestCase):
    """is_overdue is a pending item whose planned_date is before today
    - done and cancelled items are never overdue, an item due today is not
    overdue yet. The clock is patched around the read; auth reads PyJWT's
    own clock, so the patch does not disturb it."""

    def _list_with_today(self, today):
        with mock.patch('django.utils.timezone.now', return_value=today):
            return self.get('/api/planned-transactions', **self.auth_headers())

    def test_pending_past_date_is_overdue(self):
        today = timezone.make_aware(datetime(2025, 1, 10, 12, 0))
        data = self._list_with_today(today)
        rows = {item['id']: item for item in data['items']}
        self.assertTrue(rows[self.planned1.id]['is_overdue'])  # planned 2025-01-05, before today
        self.assertFalse(rows[self.planned2.id]['is_overdue'])  # planned 2025-01-15, still ahead
        self.assertFalse(rows[self.planned3.id]['is_overdue'])  # planned 2025-02-05, still ahead

    def test_item_due_today_is_not_overdue(self):
        today = timezone.make_aware(datetime(2025, 1, 15, 12, 0))
        data = self._list_with_today(today)
        rows = {item['id']: item for item in data['items']}
        self.assertFalse(rows[self.planned2.id]['is_overdue'])  # due exactly today
        self.assertTrue(rows[self.planned1.id]['is_overdue'])

    def test_done_and_cancelled_items_are_never_overdue(self):
        self.planned1.status = 'done'
        self.planned1.save()
        self.planned2.status = 'cancelled'
        self.planned2.save()

        today = timezone.make_aware(datetime(2025, 3, 1, 12, 0))
        data = self._list_with_today(today)
        rows = {item['id']: item for item in data['items']}
        self.assertFalse(rows[self.planned1.id]['is_overdue'])  # done, past date
        self.assertFalse(rows[self.planned2.id]['is_overdue'])  # cancelled, past date
        self.assertTrue(rows[self.planned3.id]['is_overdue'])  # still pending, 2025-02-05 before today


class TestIncludeOverdue(PlannedTransactionTestCase):
    """include_overdue=true extends a start_date range back over every
    PENDING item dated before it; totals accepts the same flag (filter
    parity). Without the flag saved bookmarks behave as today."""

    def setUp(self):
        super().setUp()
        # Car Insurance: pending, dated before the November range - the
        # earliest pending item in the workspace, so it lands first.
        self.car_insurance = PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Car Insurance',
            amount=Decimal('350.00'),
            planned_date=date(2024, 11, 15),
            status='pending',
            created_by=self.user,
            updated_by=self.user,
        )
        self.november_rent = PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='November Rent',
            amount=Decimal('100.00'),
            planned_date=date(2025, 11, 10),
            status='pending',
            created_by=self.user,
            updated_by=self.user,
        )
        self.november_query = (
            f'/api/planned-transactions?start_date={date(2025, 11, 1).isoformat()}'
            f'&end_date={date(2025, 11, 30).isoformat()}'
        )

    def test_november_list_with_include_overdue_returns_car_insurance_first(self):
        """The November list with include_overdue opens with
        the overdue item; every pending item dated before the range joins,
        in planned_date order."""
        data = self.get(f'{self.november_query}&include_overdue=true', **self.auth_headers())
        self.assertStatus(200)
        names = [item['name'] for item in data['items']]
        self.assertEqual(
            names,
            [
                'Car Insurance',  # 2024-11-15
                'Monthly Rent',  # 2025-01-05
                'Grocery Shopping',  # 2025-01-15
                'US Subscription',  # 2025-02-05
                'November Rent',  # 2025-11-10 (in range)
            ],
        )

    def test_without_the_flag_only_the_range_is_listed(self):
        data = self.get(self.november_query, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual([item['name'] for item in data['items']], ['November Rent'])

    def test_only_pending_items_before_the_range_are_added(self):
        self.car_insurance.status = 'done'
        self.car_insurance.save()

        data = self.get(f'{self.november_query}&include_overdue=true', **self.auth_headers())
        self.assertNotIn('Car Insurance', [item['name'] for item in data['items']])
        self.assertEqual(len(data['items']), 4)

        self.car_insurance.status = 'cancelled'
        self.car_insurance.save()
        data = self.get(f'{self.november_query}&include_overdue=true', **self.auth_headers())
        self.assertNotIn('Car Insurance', [item['name'] for item in data['items']])
        self.assertEqual(len(data['items']), 4)

    def test_include_overdue_without_start_date_is_a_noop(self):
        plain = self.get('/api/planned-transactions', **self.auth_headers())
        flagged = self.get('/api/planned-transactions?include_overdue=true', **self.auth_headers())
        self.assertEqual([i['id'] for i in plain['items']], [i['id'] for i in flagged['items']])

    def test_totals_accept_include_overdue_in_filter_parity(self):
        """Totals with the flag agree with the flagged list: every pending
        item dated before start_date counts (shared sum seam - all pending here,
        so EFFECTIVE_AMOUNT falls back to amount)."""
        data = self.get(
            f'/api/planned-transactions/totals?start_date={date(2025, 11, 1).isoformat()}'
            f'&end_date={date(2025, 11, 30).isoformat()}&include_overdue=true',
            **self.auth_headers(),
        )
        self.assertStatus(200)
        as_map = {t['currency']: t['total'] for t in data['totals']}
        self.assertEqual(as_map['PLN'], '1800.00')  # 350 + 1200 + 150 + 100
        self.assertEqual(as_map['USD'], '30.00')

        # Parity with the flagged list's own sums.
        listing = self.get(f'{self.november_query}&include_overdue=true', **self.auth_headers())
        listed_pln = sum(Decimal(item['amount']) for item in listing['items'] if item['currency_code'] == 'PLN')
        self.assertEqual(listed_pln, Decimal('1800.00'))

        # Without the flag only the range counts, as today.
        data = self.get(
            f'/api/planned-transactions/totals?start_date={date(2025, 11, 1).isoformat()}'
            f'&end_date={date(2025, 11, 30).isoformat()}',
            **self.auth_headers(),
        )
        as_map = {t['currency']: t['total'] for t in data['totals']}
        self.assertEqual(as_map, {'PLN': '100.00'})


class TestTotalsSumPaidAmount(PlannedTransactionTestCase):
    """Done items sum EFFECTIVE_AMOUNT - what was paid when recorded,
    else the planned amount; pending and cancelled items always book
    their planned amount, even when a stale payment_amount rides along
    (the data import or a direct write can pair them)."""

    def test_paid_amount_wins_over_the_planned_amount(self):
        self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'amount': '95.50'},
            **self.auth_headers(),
        )
        data = self.get('/api/planned-transactions/totals', **self.auth_headers())
        as_map = {t['currency']: t['total'] for t in data['totals']}
        self.assertEqual(as_map['PLN'], '245.50')  # 95.50 paid (replaces 1200) + 150.00 pending

    def test_paid_amount_wins_in_the_type_branch_too(self):
        self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'amount': '95.50'},
            **self.auth_headers(),
        )
        data = self.get('/api/planned-transactions/totals?group_by=type', **self.auth_headers())
        self.assertEqual(
            data['totals'],
            [
                {'group': 'expense', 'currency': 'PLN', 'total': '245.50'},
                {'group': 'expense', 'currency': 'USD', 'total': '30.00'},
            ],
        )

    def test_paid_amount_wins_in_the_category_branch_too(self):
        self.post(
            f'/api/planned-transactions/{self.planned1.id}/execute',
            {'amount': '95.50'},
            **self.auth_headers(),
        )
        data = self.get('/api/planned-transactions/totals?group_by=category', **self.auth_headers())
        groups = {t['group']: t['total'] for t in data['totals']}
        self.assertEqual(groups, {'Rent': '95.50', 'Groceries': '150.00', str(TotalsLabel.UNCATEGORIZED): '30.00'})

    def test_done_as_planned_sums_the_planned_amount(self):
        """payment_amount NULL means as-planned: the done item keeps summing
        its planned amount (existing behavior, pinned against drift)."""
        self.post(f'/api/planned-transactions/{self.planned1.id}/execute', {}, **self.auth_headers())
        data = self.get('/api/planned-transactions/totals', **self.auth_headers())
        as_map = {t['currency']: t['total'] for t in data['totals']}
        self.assertEqual(as_map['PLN'], '1350.00')

    def test_pending_row_with_payment_amount_sums_the_planned_amount(self):
        """A pending row carrying a payment_amount books its PLANNED amount
        in every group branch - payment_amount resolves only for done rows,
        so the planned strip never reads an unpaid row as paid."""
        self.planned1.payment_amount = Decimal('999.99')
        self.planned1.save()

        data = self.get('/api/planned-transactions/totals', **self.auth_headers())
        as_map = {t['currency']: t['total'] for t in data['totals']}
        self.assertEqual(as_map['PLN'], '1350.00')  # 1200 planned (not 999.99 paid) + 150 pending

        data = self.get('/api/planned-transactions/totals?group_by=type', **self.auth_headers())
        self.assertEqual(
            data['totals'],
            [
                {'group': 'expense', 'currency': 'PLN', 'total': '1350.00'},
                {'group': 'expense', 'currency': 'USD', 'total': '30.00'},
            ],
        )

        data = self.get('/api/planned-transactions/totals?group_by=category', **self.auth_headers())
        groups = {t['group']: t['total'] for t in data['totals']}
        self.assertEqual(groups, {'Rent': '1200.00', 'Groceries': '150.00', str(TotalsLabel.UNCATEGORIZED): '30.00'})

    def test_cancelled_items_unchanged(self):
        """Unfiltered totals include cancelled rows (as they always have) at
        their PLANNED amount - no payment leak into the cancelled status; a
        pending-only strip excludes them."""
        self.planned1.status = 'cancelled'
        self.planned1.save()
        data = self.get('/api/planned-transactions/totals', **self.auth_headers())
        as_map = {t['currency']: t['total'] for t in data['totals']}
        self.assertEqual(as_map['PLN'], '1350.00')  # 1200 cancelled + 150 pending, unchanged

        data = self.get('/api/planned-transactions/totals?status=pending', **self.auth_headers())
        as_map = {t['currency']: t['total'] for t in data['totals']}
        self.assertEqual(as_map, {'PLN': '150.00', 'USD': '30.00'})  # cancelled excluded, pending kept
