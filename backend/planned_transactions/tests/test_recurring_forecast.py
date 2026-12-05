"""Forecast endpoint tests for recurring transaction rules (D101).

The forecast is a read-only projection: no planned rows are created and no
last_generated_date pointer moves. Factory-created rules carry ZERO
materialized rows (factories never sync-generate - that hook lives in the
service create/update paths), so next_occurrence_date is the first
occurrence on/after start_date. All date math uses FIXED 2026 dates, not
timezone.now(), so every assertion is runtime-date-proof.
"""

from datetime import date
from decimal import Decimal

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext

from accounts.factories import AccountFactory
from budgeting.factories import BudgetFactory
from categories.factories import CategoryFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from planned_transactions.factories import PlannedTransactionFactory, RecurringTransactionFactory
from planned_transactions.models import PlannedTransaction


class RecurringForecastTestCase(AuthMixin, APIClientMixin, TestCase):
    """Base: one PLN account + budget + category + one monthly rule."""

    def setUp(self):
        super().setUp()
        self.account = AccountFactory(workspace=self.workspace, name='Main')
        self.budget = BudgetFactory(workspace=self.workspace)
        self.rent = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Rent')
        self.rule = RecurringTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Monthly Rent',
            amount=Decimal('1200.00'),
            category=self.rent,
            interval_kind='monthly',
            interval_count=1,
            start_date=date(2026, 1, 31),
            is_active=True,
        )

    def _forecast(self, start: date, end: date):
        return self.get(
            f'/api/recurring-transactions/forecast?start_date={start.isoformat()}&end_date={end.isoformat()}',
            **self.auth_headers(),
        )

    def _forecast_dates(self, start: date, end: date) -> list:
        data = self._forecast(start, end)
        self.assertStatus(200)
        return [entry['date'] for entry in data]


class TestForecastMonthlyClamp(RecurringForecastTestCase):
    def test_monthly_rule_started_on_31jan_forecasts_28feb_and_31mar(self):
        # _step takes the day-of-month from start_date.day and clamps to the
        # target month's length: Jan 31 -> Feb 28 (2026 is not a leap year)
        # -> Mar 31 (the clamp never drags the day down permanently).
        self.assertEqual(
            self._forecast_dates(date(2026, 1, 31), date(2026, 3, 31)),
            ['2026-01-31', '2026-02-28', '2026-03-31'],
        )

    def test_monthly_rule_forecasts_29feb_in_a_leap_year(self):
        rule = RecurringTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Leap Rent',
            interval_kind='monthly',
            start_date=date(2024, 1, 31),
        )
        data = self._forecast(date(2024, 1, 31), date(2024, 3, 31))
        self.assertStatus(200)
        leap_entries = [entry for entry in data if entry['rule_id'] == rule.id]
        self.assertEqual([entry['date'] for entry in leap_entries], ['2024-01-31', '2024-02-29', '2024-03-31'])

    def test_window_start_later_than_next_occurrence_clips_earlier_dates(self):
        # The rule's next occurrence (2025-11-15) predates the window: the
        # walk seeds from the first occurrence on/after the window's start.
        rule = RecurringTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Started In The Past',
            interval_kind='monthly',
            start_date=date(2025, 11, 15),
        )
        data = self._forecast(date(2026, 2, 1), date(2026, 3, 31))
        self.assertStatus(200)
        entries = [entry for entry in data if entry['rule_id'] == rule.id]
        self.assertEqual([entry['date'] for entry in entries], ['2026-02-15', '2026-03-15'])

    def test_walk_stops_at_window_end(self):
        # Mar 31 is an occurrence but lies past the window's end.
        self.assertEqual(
            self._forecast_dates(date(2026, 1, 1), date(2026, 3, 3)),
            ['2026-01-31', '2026-02-28'],
        )


class TestForecastSkipsTakenDates(RecurringForecastTestCase):
    def test_date_with_pending_planned_item_is_skipped(self):
        PlannedTransactionFactory(
            account=self.account,
            workspace=self.workspace,
            recurring=self.rule,
            planned_date=date(2026, 2, 28),
            status='pending',
        )
        # Feb 28 already has a planned item from this rule: the forecast
        # skips it but still returns the surrounding occurrences.
        self.assertEqual(
            self._forecast_dates(date(2026, 1, 31), date(2026, 3, 31)),
            ['2026-01-31', '2026-03-31'],
        )

    def test_date_with_done_planned_item_is_skipped(self):
        # "Any status" - a done item holds its date just like a pending one.
        PlannedTransactionFactory(
            account=self.account,
            workspace=self.workspace,
            recurring=self.rule,
            planned_date=date(2026, 2, 28),
            status='done',
            payment_date=date(2026, 2, 28),
        )
        self.assertEqual(
            self._forecast_dates(date(2026, 1, 31), date(2026, 3, 31)),
            ['2026-01-31', '2026-03-31'],
        )

    def test_planned_item_outside_range_does_not_shadow_its_date(self):
        # Only rows INSIDE the window are taken: a same-named row dated
        # outside the range never hides an in-range occurrence.
        PlannedTransactionFactory(
            account=self.account,
            workspace=self.workspace,
            recurring=self.rule,
            planned_date=date(2026, 4, 30),
            status='pending',
        )
        self.assertEqual(
            self._forecast_dates(date(2026, 1, 31), date(2026, 3, 31)),
            ['2026-01-31', '2026-02-28', '2026-03-31'],
        )


class TestForecastPausedAndEndedRules(RecurringForecastTestCase):
    def test_paused_rule_forecasts_nothing(self):
        RecurringTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Paused gym',
            interval_kind='monthly',
            start_date=date(2026, 2, 10),
            is_active=False,
        )
        data = self._forecast(date(2026, 1, 31), date(2026, 3, 31))
        self.assertStatus(200)
        # Only the active base rule contributes; the paused rule's
        # Feb 10 / Mar 10 occurrences are absent.
        self.assertEqual({entry['rule_id'] for entry in data}, {self.rule.id})

    def test_rule_stops_at_its_own_end_date(self):
        self.rule.end_date = date(2026, 2, 28)
        self.rule.save()
        # Feb 28 is the last occurrence the rule itself allows - no Mar 31.
        self.assertEqual(
            self._forecast_dates(date(2026, 1, 31), date(2026, 3, 31)),
            ['2026-01-31', '2026-02-28'],
        )

    def test_exhausted_rule_forecasts_nothing(self):
        # The generation pointer sits past the rule's end date: the next
        # candidate would lie beyond it, so next_occurrence_date is None.
        self.rule.end_date = date(2026, 2, 28)
        self.rule.last_generated_date = date(2026, 2, 28)
        self.rule.save()
        data = self._forecast(date(2026, 1, 31), date(2026, 3, 31))
        self.assertStatus(200)
        self.assertEqual(data, [])


class TestForecastResponseShape(RecurringForecastTestCase):
    def test_entry_carries_every_contract_field(self):
        data = self._forecast(date(2026, 1, 31), date(2026, 1, 31))
        self.assertStatus(200)
        self.assertEqual(len(data), 1)
        entry = data[0]
        self.assertEqual(entry['rule_id'], self.rule.id)
        self.assertEqual(entry['name'], 'Monthly Rent')
        self.assertEqual(entry['date'], '2026-01-31')
        self.assertEqual(Decimal(str(entry['amount'])), Decimal('1200.00'))
        self.assertEqual(entry['currency_code'], self.account.currency.code)
        self.assertEqual(entry['type'], 'expense')
        self.assertEqual(entry['account_name'], 'Main')
        self.assertEqual(entry['category_id'], self.rent.id)
        self.assertEqual(entry['category_name'], 'Rent')

    def test_uncategorized_rule_carries_null_category_fields(self):
        self.rule.category = None
        self.rule.save()
        data = self._forecast(date(2026, 1, 31), date(2026, 1, 31))
        self.assertStatus(200)
        self.assertIsNone(data[0]['category_id'])
        self.assertIsNone(data[0]['category_name'])

    def test_entries_ordered_by_date_with_rule_id_tiebreak(self):
        # early and late share the same schedule: their Jan 10 / Feb 10
        # occurrences tie on date and resolve by rule_id ascending (early
        # is created before late, so early.id < late.id).
        early = RecurringTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Early',
            interval_kind='monthly',
            start_date=date(2026, 1, 10),
        )
        late = RecurringTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Late',
            interval_kind='monthly',
            start_date=date(2026, 1, 10),
        )
        data = self._forecast(date(2026, 1, 1), date(2026, 2, 28))
        self.assertStatus(200)
        self.assertEqual(
            [(entry['date'], entry['rule_id'], entry['name']) for entry in data],
            [
                ('2026-01-10', early.id, 'Early'),
                ('2026-01-10', late.id, 'Late'),
                ('2026-01-31', self.rule.id, 'Monthly Rent'),
                ('2026-02-10', early.id, 'Early'),
                ('2026-02-10', late.id, 'Late'),
                ('2026-02-28', self.rule.id, 'Monthly Rent'),
            ],
        )


class TestForecastRangeCap(RecurringForecastTestCase):
    def test_range_of_exactly_62_days_is_accepted(self):
        # Inclusive day count: Jan 1 .. Mar 3 spans exactly 62 days.
        data = self._forecast(date(2026, 1, 1), date(2026, 3, 3))
        self.assertStatus(200)
        self.assertEqual([entry['date'] for entry in data], ['2026-01-31', '2026-02-28'])

    def test_range_longer_than_62_days_returns_400(self):
        # Jan 1 .. Mar 4 spans 63 days: one day past the cap.
        data = self._forecast(date(2026, 1, 1), date(2026, 3, 4))
        self.assertStatus(400)
        self.assertEqual(data['code'], 'calendar_range_too_long')


class TestForecastWorkspaceScopingAndReadonly(RecurringForecastTestCase):
    def test_forecast_without_auth_returns_401(self):
        self.get('/api/recurring-transactions/forecast?start_date=2026-01-01&end_date=2026-01-31')
        self.assertStatus(401)

    def test_foreign_rules_are_not_forecast(self):
        foreign = RecurringTransactionFactory(
            name='Foreign rule',
            interval_kind='monthly',
            start_date=date(2026, 2, 5),
        )
        data = self._forecast(date(2026, 1, 31), date(2026, 3, 31))
        self.assertStatus(200)
        self.assertNotIn(foreign.id, [entry['rule_id'] for entry in data])
        self.assertEqual({entry['rule_id'] for entry in data}, {self.rule.id})

    def test_forecast_creates_no_rows_and_moves_no_pointer(self):
        self.assertEqual(PlannedTransaction.objects.count(), 0)
        self._forecast(date(2026, 1, 31), date(2026, 3, 31))
        self.assertEqual(PlannedTransaction.objects.count(), 0)
        self.rule.refresh_from_db()
        self.assertIsNone(self.rule.last_generated_date)


class TestForecastQueryCount(RecurringForecastTestCase):
    def test_query_count_constant_in_rule_count(self):
        # Jan 1 .. Mar 1 spans 60 inclusive days - inside the 62-day cap.
        window = (date(2026, 1, 1), date(2026, 3, 1))

        with CaptureQueriesContext(connection) as one:
            data_one = self._forecast(*window)

        for idx in range(5):
            RecurringTransactionFactory(
                workspace=self.workspace,
                account=self.account,
                name=f'Extra rule {idx}',
                interval_kind='monthly',
                start_date=date(2026, 1, 10 + idx),
            )

        with CaptureQueriesContext(connection) as many:
            data_many = self._forecast(*window)

        self.assertEqual(len(data_one), 2)
        self.assertEqual(len(data_many), 12)
        # Fixed budget: auth + rules + taken dates - regardless of how many
        # rules carry occurrences (invariance is the contract, not a pinned N).
        self.assertGreaterEqual(len(one.captured_queries), 2)
        self.assertEqual(len(one.captured_queries), len(many.captured_queries))
