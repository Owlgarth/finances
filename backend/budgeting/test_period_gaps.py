"""A date far from today never fills a budget with empty periods."""

from datetime import date, timedelta

from django.test import TestCase
from django.utils import timezone

from accounts.factories import AccountFactory
from budgeting.factories import BudgetFactory
from budgeting.services import MAX_GAP_PERIODS, PeriodService
from categories.factories import CategoryFactory
from common.tests.mixins import APIClientMixin, AuthMixin


class TestPeriodGaps(AuthMixin, APIClientMixin, TestCase):
    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)
        self.category = CategoryFactory(budget=self.budget, workspace=self.workspace)
        self.account = AccountFactory(workspace=self.workspace)

    def _record(self, day):
        return self.post(
            '/api/transactions',
            {
                'date': day,
                'description': 'x',
                'type': 'expense',
                'amount': '5.00',
                'account_id': self.account.id,
                'category_id': self.category.id,
            },
            **self.auth_headers(),
        )

    def test_a_mistyped_year_is_refused(self):
        for day in ('2206-12-24', '0026-12-24', '9999-12-31'):
            self._record(day)
            self.assertStatus(422)
        self.assertEqual(self.budget.periods.count(), 0)

    def test_a_future_transaction_creates_no_periods(self):
        PeriodService.get_or_create_for_date(self.user, self.budget, timezone.localdate())
        self._record((timezone.localdate() + timedelta(days=400)).isoformat())
        self.assertStatus(201)
        self.assertEqual(self.budget.periods.count(), 1)

    def test_a_long_gap_is_filled_only_near_the_target(self):
        PeriodService.get_or_create_for_date(self.user, self.budget, date(2000, 1, 15))
        PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 12, 15))
        starts = sorted(self.budget.periods.values_list('start_date', flat=True))
        self.assertEqual(len(starts), 1 + MAX_GAP_PERIODS + 1)
        self.assertEqual(starts[1], date(2023, 12, 1))

    def test_a_short_gap_is_filled_whole(self):
        PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 8, 15))
        PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 12, 15))
        self.assertEqual(self.budget.periods.count(), 5)
