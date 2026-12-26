"""An account left out of totals: its records stay visible, no figure counts them."""

from datetime import UTC, datetime, time, timedelta
from decimal import Decimal

from django.test import TestCase
from django.utils import timezone

from accounts.factories import AccountFactory
from budgeting.factories import BudgetFactory, PeriodFactory
from budgeting.models import CategoryBudget
from categories.factories import CategoryFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from currencies.models import WorkspaceCurrency
from notifications.models import NotificationKind
from notifications.services import NotificationService
from planned_transactions.models import PlannedTransaction
from transactions.models import Transaction


class LeftOutOfTotalsTests(AuthMixin, APIClientMixin, TestCase):
    def setUp(self):
        super().setUp()
        self.today = timezone.localdate()
        self.main = AccountFactory(workspace=self.workspace, name='Main')
        self.card = AccountFactory(
            workspace=self.workspace, name='Company card', currency=self.main.currency, exclude_from_totals=True
        )
        self.budget = BudgetFactory(workspace=self.workspace)
        self.category = CategoryFactory(budget=self.budget, name='Food')
        self.period = PeriodFactory(
            budget=self.budget, start_date=self.today - timedelta(days=2), end_date=self.today + timedelta(days=20)
        )
        CategoryBudget.objects.create(
            workspace=self.workspace,
            period=self.period,
            category=self.category,
            currency=self.main.currency,
            amount=Decimal('100.00'),
        )
        self.code = self.main.currency.code
        WorkspaceCurrency.objects.get_or_create(workspace=self.workspace, currency=self.main.currency)

    def _spend(self, account, amount, type_='expense', category=True):
        body = {
            'date': str(self.today),
            'description': 'Lunch',
            'type': type_,
            'amount': amount,
            'account_id': account.id if account else None,
            'currency_code': self.code,
            'category_id': self.category.id if category else None,
        }
        self.post('/api/transactions', body, **self.auth_headers())
        self.assertStatus(201)

    def _plan(self, account, amount, days, type_='expense'):
        body = {
            'name': f'Plan on {account.name}',
            'type': type_,
            'amount': amount,
            'account_id': account.id,
            'category_id': self.category.id,
            'planned_date': str(self.today + timedelta(days=days)),
        }
        self.post('/api/planned-transactions', body, **self.auth_headers())
        self.assertStatus(201)

    def _get(self, path):
        data = self.get(path, **self.auth_headers())
        self.assertStatus(200)
        return data

    def _summary(self):
        return self._get(f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id={self.period.id}')

    def test_the_budget_ignores_it(self):
        self._spend(self.main, '20.00')
        self._spend(None, '5.00')
        self._spend(self.card, '50.00')
        self._spend(self.card, '7.00', category=False)
        self._spend(self.card, '900.00', 'income', category=False)
        data = self._summary()
        self.assertEqual(data['items'][0]['actual'], '25.00')
        self.assertEqual(data['totals'][self.code]['remaining'], '75.00')
        self.assertEqual(data['outside_budget'], {})

    def test_pace_and_history_agree_with_the_budget(self):
        self._spend(self.main, '20.00')
        self._spend(self.card, '50.00')
        pace = self._get(f'/api/reports/period-pace?budget_id={self.budget.id}&period_id={self.period.id}')
        self.assertEqual(pace['currencies'][self.code]['cumulative'][-1], '20.00')
        history = self._get(f'/api/reports/budget-history?budget_id={self.budget.id}')
        self.assertEqual(history['periods'][-1]['totals'][self.code]['actual'], '20.00')

    def test_scheduled_payments_ignore_it(self):
        self._plan(self.card, '40.00', 1)
        self._plan(self.main, '30.00', 3)
        row = self._summary()['items'][0]
        self.assertEqual((row['scheduled'], row['scheduled_pending_count']), ('30.00', 1))
        self.assertEqual(row['next_scheduled']['name'], 'Plan on Main')

    def test_transaction_totals_skip_it_and_say_how_many(self):
        self._spend(self.main, '20.00')
        self._spend(self.card, '50.00')
        for group_by in ('type', 'category'):
            data = self._get(f'/api/transactions/totals?group_by={group_by}')
            self.assertEqual([row['total'] for row in data['totals']], ['20.00'])
            self.assertEqual(data['left_out'], 1)
        both = self._get('/api/transactions/totals?group_by=type,category')
        self.assertEqual((both['by_type'][0]['total'], both['by_category'][0]['total']), ('20.00', '20.00'))
        self.assertEqual(self._get('/api/transactions')['total'], 2)

    def test_asking_for_the_account_counts_it(self):
        self._spend(self.card, '50.00')
        self._plan(self.card, '40.00', 1)
        data = self._get(f'/api/transactions/totals?account_id={self.card.id}')
        self.assertEqual((data['totals'][0]['total'], data['left_out']), ('50.00', 0))
        data = self._get(f'/api/planned-transactions/totals?account_id={self.card.id}')
        self.assertEqual((data['totals'][0]['total'], data['left_out']), ('40.00', 0))

    def test_planned_totals_skip_it(self):
        self._plan(self.card, '40.00', 1)
        self._plan(self.main, '30.00', 3)
        for group_by in ('type', 'currency', 'category'):
            data = self._get(f'/api/planned-transactions/totals?group_by={group_by}')
            self.assertEqual([row['total'] for row in data['totals']], ['30.00'])
            self.assertEqual(data['left_out'], 1)

    def test_the_calendar_shows_it_without_counting_it(self):
        self._spend(self.card, '50.00')
        self._plan(self.card, '40.00', 1)
        rule = {
            'name': 'Parking',
            'amount': '10.00',
            'account_id': self.card.id,
            'interval_kind': 'daily',
            'start_date': str(self.today + timedelta(days=2)),
        }
        self.post('/api/recurring-transactions', rule, **self.auth_headers())
        self.assertStatus(201)
        path = f'/api/reports/calendar?start_date={self.today}&end_date={self.today + timedelta(days=5)}'
        path += '&layers=transactions&layers=planned&layers=forecast'
        data = self._get(path)
        kinds = {entry['kind'] for day in data['days'] for entry in day['entries']}
        self.assertEqual(kinds, {'transaction', 'planned', 'forecast'})
        self.assertEqual(data['summary'], {})
        figures = self._get(f'{path}&account_id={self.card.id}')['summary'][self.code]
        self.assertEqual((figures['spent'], figures['to_pay']), ('50.00', '50.00'))
        self.assertLess(Decimal(figures['forecast']), 0)

    def test_no_budget_warning_from_it(self):
        self._spend(self.card, '95.00')
        noon = datetime.combine(self.today, time(12), tzinfo=UTC)
        NotificationService.check_user(self.user.id, noon)
        self.assertFalse(self.user.notifications.filter(kind=NotificationKind.BUDGET_LIMIT).exists())
        self._spend(self.main, '95.00')
        NotificationService.check_user(self.user.id, noon)
        self.assertTrue(self.user.notifications.filter(kind=NotificationKind.BUDGET_LIMIT).exists())

    def test_switching_the_option_changes_past_figures_at_once(self):
        self._spend(self.card, '50.00')
        self.assertEqual(self._summary()['items'][0]['actual'], '0.00')
        self.card.exclude_from_totals = False
        self.card.save()
        self.assertEqual(self._summary()['items'][0]['actual'], '50.00')
        self.assertEqual((Transaction.objects.count(), PlannedTransaction.objects.count()), (1, 0))
