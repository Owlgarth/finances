"""Paying across currencies, archived accounts and categories, pausing rules."""

from datetime import timedelta
from decimal import Decimal
from unittest import mock

from django.utils import timezone

from accounts.models import Account
from planned_transactions.models import RecurringTransaction
from planned_transactions.services import RecurringTransactionService
from planned_transactions.tests.test_planned_transactions import PlannedTransactionTestCase
from transactions.models import Transaction


class LogicTestCase(PlannedTransactionTestCase):
    def setUp(self):
        super().setUp()
        self.today = timezone.localdate()

    def _create(self, **overrides):
        payload = self._payload(planned_date=self.today.isoformat(), category_id=self.rent.id, **overrides)
        return self.post('/api/planned-transactions', payload, **self.auth_headers())

    def _pay(self, planned_id, **body):
        return self.post(f'/api/planned-transactions/{planned_id}/execute', body, **self.auth_headers())

    def _scheduled(self):
        period = self.get(f'/api/budgets/{self.budget.id}/periods/current', **self.auth_headers())
        summary = self.get(
            f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id={period["id"]}', **self.auth_headers()
        )
        return {(row['category_name'], row['currency_code']): row['scheduled'] for row in summary['items']}

    def _archive(self, path):
        self.patch(path, {'is_archived': True}, **self.auth_headers())
        self.assertStatus(200)

    def _archive_account(self, archived=True):
        self.patch(f'/api/accounts/{self.account.id}/archive', {'is_archived': archived}, **self.auth_headers())
        self.assertStatus(200)


class TestPayingInAnotherCurrency(LogicTestCase):
    def test_the_amount_is_required(self):
        planned = self._create()
        data = self._pay(planned['id'], account_id=self.usd_account.id)
        self.assertStatus(400)
        self.assertEqual(data['code'], 'pay_amount_required')
        self.assertFalse(Transaction.objects.exists())

    def test_the_paid_figure_never_joins_the_plans_currency(self):
        planned = self._create(amount='100.00')
        self._pay(planned['id'], account_id=self.usd_account.id, amount='27.00')
        self.assertStatus(200)
        booked = Transaction.objects.get()
        self.assertEqual((booked.amount, booked.currency.code), (Decimal('27.00'), 'USD'))
        self.assertEqual(self._scheduled()[('Rent', 'PLN')], '100.00')

    def test_same_currency_needs_no_amount(self):
        planned = self._create()
        self._pay(planned['id'], account_id=self.account.id)
        self.assertStatus(200)


class TestPaidFiguresFollowTheTransaction(LogicTestCase):
    def test_editing_the_transaction_changes_the_scheduled_total(self):
        planned = self._create(amount='100.00')
        paid = self._pay(planned['id'])
        self.put(
            f'/api/transactions/{paid["transaction_id"]}',
            {
                'date': self.today.isoformat(),
                'description': 'Rent',
                'type': 'expense',
                'amount': '250.00',
                'account_id': self.account.id,
                'category_id': self.rent.id,
            },
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(self._scheduled()[('Rent', 'PLN')], '250.00')

    def test_a_plan_created_as_paid_is_never_paid_in_the_future(self):
        ahead = (self.today + timedelta(days=20)).isoformat()
        data = self.post(
            '/api/planned-transactions', self._payload(planned_date=ahead, status='done'), **self.auth_headers()
        )
        self.assertEqual(data['payment_date'], self.today.isoformat())
        self.assertEqual(Transaction.objects.get().date, self.today)


class TestArchivedReferences(LogicTestCase):
    def test_a_plan_in_an_archived_category_can_be_edited_and_paid(self):
        planned = self._create()
        self._archive(f'/api/budgets/{self.budget.id}/categories/{self.rent.id}/archive')
        payload = self._payload(name='New name', planned_date=self.today.isoformat(), category_id=self.rent.id)
        self.put(f'/api/planned-transactions/{planned["id"]}', payload, **self.auth_headers())
        self.assertStatus(200)
        self._pay(planned['id'])
        self.assertStatus(200)
        self.assertEqual(Transaction.objects.get().category_id, self.rent.id)

    def test_an_archived_category_still_cannot_be_chosen(self):
        planned = self._create()
        self._archive(f'/api/budgets/{self.budget.id}/categories/{self.groceries.id}/archive')
        payload = self._payload(category_id=self.groceries.id)
        self.put(f'/api/planned-transactions/{planned["id"]}', payload, **self.auth_headers())
        self.assertStatus(400)
        self._pay(planned['id'], category_id=self.groceries.id)
        self.assertStatus(400)

    def test_a_transaction_in_an_archived_category_can_be_edited(self):
        body = {
            'date': self.today.isoformat(),
            'description': 'Tpyo',
            'type': 'expense',
            'amount': '10.00',
            'account_id': self.account.id,
            'category_id': self.rent.id,
        }
        trans = self.post('/api/transactions', body, **self.auth_headers())
        self._archive(f'/api/budgets/{self.budget.id}/categories/{self.rent.id}/archive')
        self.put(f'/api/transactions/{trans["id"]}', {**body, 'description': 'Typo'}, **self.auth_headers())
        self.assertStatus(200)
        self.put(
            f'/api/transactions/{trans["id"]}/items',
            {'items': [{'name': 'Part', 'quantity': '1', 'line_total': '4.00', 'category_id': self.rent.id}]},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.post('/api/transactions', body, **self.auth_headers())
        self.assertStatus(400)

    def test_a_plan_on_an_archived_account_can_be_edited_but_not_paid(self):
        planned = self._create()
        self._archive_account()
        payload = self._payload(name='New name', planned_date=self.today.isoformat(), category_id=self.rent.id)
        self.put(f'/api/planned-transactions/{planned["id"]}', payload, **self.auth_headers())
        self.assertStatus(200)
        self._pay(planned['id'])
        self.assertStatus(400)


class TestRulesWaitAndContinue(LogicTestCase):
    def setUp(self):
        super().setUp()
        self.body = {
            'name': 'Weekly',
            'amount': '5.00',
            'type': 'expense',
            'account_id': self.account.id,
            'interval_kind': 'weekly',
            'interval_count': 1,
            'start_date': self.today.isoformat(),
            'upfront_count': 1,
        }
        created = self.post('/api/recurring-transactions', self.body, **self.auth_headers())
        self.assertStatus(201)
        self.rule = RecurringTransaction.objects.get(id=created['id'])

    def _in_90_days(self):
        return mock.patch('django.utils.timezone.now', return_value=timezone.now() + timedelta(days=90))

    def _overdue(self):
        return self.rule.planned_transactions.filter(
            planned_date__gt=self.today + timedelta(days=7), planned_date__lt=self.today + timedelta(days=90)
        ).count()

    def test_a_resumed_rule_skips_the_pause(self):
        path = f'/api/recurring-transactions/{self.rule.id}'
        self.put(path, {**self.body, 'is_active': False}, **self.auth_headers())
        with self._in_90_days():
            data = self.put(path, {**self.body, 'is_active': True}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(self._overdue(), 0)
        self.assertGreaterEqual(data['last_generated_date'], (self.today + timedelta(days=90)).isoformat())

    def test_a_rule_that_was_only_not_run_still_catches_up(self):
        RecurringTransactionService.generate_due(self.today + timedelta(days=90))
        self.assertGreater(self._overdue(), 5)

    def test_an_archived_account_holds_its_rules(self):
        self._archive_account()
        self.assertEqual(RecurringTransactionService.generate_due(self.today + timedelta(days=90)), 0)
        listed = self.get('/api/recurring-transactions', **self.auth_headers())[0]
        self.assertTrue(listed['account_is_archived'])
        self.assertIsNone(listed['next_occurrence_date'])

    def test_a_rule_on_an_archived_account_can_be_paused(self):
        self._archive_account()
        self.put(
            f'/api/recurring-transactions/{self.rule.id}', {**self.body, 'is_active': False}, **self.auth_headers()
        )
        self.assertStatus(200)

    def test_an_unarchived_account_continues_from_today(self):
        self._archive_account()
        with self._in_90_days():
            self._archive_account(archived=False)
            RecurringTransactionService.generate_due()
        self.assertEqual(self._overdue(), 0)
        self.assertFalse(Account.objects.get(id=self.account.id).is_archived)
