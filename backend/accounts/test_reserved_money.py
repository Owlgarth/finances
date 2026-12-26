"""Records dated after today: the balance stays, the money counts as reserved."""

from datetime import timedelta
from decimal import Decimal

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from accounts.factories import AccountFactory
from accounts.services import AccountService
from common.tests.mixins import APIClientMixin, AuthMixin
from notifications.rules import NotificationKind
from notifications.services import NotificationService
from transactions.factories import TransactionFactory
from transfers.factories import TransferFactory


class ReservedMoneyTests(AuthMixin, APIClientMixin, TestCase):
    def setUp(self):
        super().setUp()
        self.today = timezone.localdate()
        self.next_week = self.today + timedelta(days=7)
        self.main = AccountFactory(workspace=self.workspace, name='Main', opening_balance=Decimal('1000.00'))
        self.savings = AccountFactory(
            workspace=self.workspace, name='Savings', currency=self.main.currency, opening_balance=Decimal('0.00')
        )

    def _record(self, amount, type_='expense', on=None, account=None):
        account = account or self.main
        return TransactionFactory(
            workspace=self.workspace,
            account=account,
            currency=account.currency,
            type=type_,
            amount=Decimal(amount),
            date=on or self.next_week,
        )

    def _move(self, source, target, amount, on=None):
        return TransferFactory(
            workspace=self.workspace,
            from_account=source,
            to_account=target,
            from_amount=Decimal(amount),
            to_amount=Decimal(amount),
            date=on or self.next_week,
        )

    def _report(self):
        data = self.get('/api/reports/current-balances', **self.auth_headers())
        self.assertStatus(200)
        return data, {row['account_name']: row for row in data['accounts']}

    def test_future_spending_reserves_money(self):
        self._record('200.00')
        self._record('50.00', on=self.today)
        self._record('30.00', 'adjustment', on=self.today)
        data, rows = self._report()
        self.assertEqual(rows['Main']['balance'], '980.00')
        self.assertEqual(rows['Main']['reserved'], '200.00')
        self.assertEqual(rows['Main']['available'], '780.00')
        self.assertEqual(rows['Main']['incoming'], '0.00')
        code = self.main.currency.code
        self.assertEqual(data['totals'][code], '980.00')
        self.assertEqual(data['reserved_totals'], {code: '200.00'})

    def test_future_income_is_neither_held_nor_available(self):
        self._record('500.00', 'income')
        data, rows = self._report()
        self.assertEqual(rows['Main']['balance'], '1000.00')
        self.assertEqual(rows['Main']['available'], '1000.00')
        self.assertEqual(rows['Main']['incoming'], '500.00')
        self.assertEqual(data['reserved_totals'], {})

    def test_money_becomes_spent_on_its_day(self):
        record = self._record('200.00', on=self.today + timedelta(days=1))
        self.assertEqual(AccountService.balance(self.main), Decimal('1000.00'))
        record.date = self.today
        record.save()
        self.assertEqual(AccountService.balance(self.main), Decimal('800.00'))

    def test_future_transfer_between_counted_accounts_leaves_the_total_free(self):
        self._move(self.main, self.savings, '300.00')
        data, rows = self._report()
        self.assertEqual(rows['Main']['reserved'], '300.00')
        self.assertEqual(rows['Savings']['balance'], '0.00')
        self.assertEqual(rows['Savings']['incoming'], '300.00')
        self.assertEqual(data['reserved_totals'], {})

        # Savings that are left out of the totals do take it from them.
        self.savings.exclude_from_totals = True
        self.savings.save()
        self.assertEqual(self._report()[0]['reserved_totals'], {self.main.currency.code: '300.00'})

    def test_same_number_of_queries_for_more_accounts(self):
        with CaptureQueriesContext(connection) as one:
            AccountService.figures([self.main])
        with CaptureQueriesContext(connection) as more:
            AccountService.figures([self.main, self.savings])
        # The floor proves the capture saw real queries; equality is the contract.
        self.assertGreaterEqual(len(one.captured_queries), 3)
        self.assertEqual(len(one.captured_queries), len(more.captured_queries))

    def test_balance_history_ends_with_today(self):
        self._record('200.00', on=self.today + timedelta(days=1))
        data = self.get('/api/reports/balance-history?months=1', **self.auth_headers())
        self.assertEqual(data['totals'][self.main.currency.code], ['1000.00'])

    def test_low_balance_reminder_counts_reserved_money(self):
        def short():
            return [
                candidate.data['amount']
                for candidate in NotificationService._balance_candidates(self.workspace, 14, self.today)
                if candidate.kind == NotificationKind.LOW_BALANCE
            ]

        self._record('700.00')
        self.assertEqual(short(), [])
        self._record('400.00', on=self.next_week + timedelta(days=1))
        self.assertEqual(short(), ['100.00'])
        self._record('100.00', 'income', on=self.today + timedelta(days=2))
        self.assertEqual(short(), [])
