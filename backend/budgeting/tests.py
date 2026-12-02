"""Tests for the budgeting app (budgets, cadence math, lazy periods, custom periods)."""

import importlib
from datetime import date
from decimal import Decimal
from unittest import mock

from django.test import TestCase

from budgeting.exceptions import NoPeriodForDateError, PeriodNotEditableError, PeriodOverlapError
from budgeting.factories import BudgetCurrencyFactory, BudgetFactory, PeriodFactory
from budgeting.models import Budget, BudgetCurrency, Cadence, Period
from budgeting.services import CategoryBudgetService, PeriodService
from categories.factories import CategoryFactory
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from currencies.services import CurrencyCatalogService
from workspaces.factories import WorkspaceFactory
from workspaces.services import WorkspaceService


class TestBudgetsAPI(AuthMixin, APIClientMixin, TestCase):
    """Budget CRUD + scoping as owner."""

    def test_create_budget(self):
        payload = {'name': 'Household', 'color': 'blue', 'icon': 'home'}
        data = self.post('/api/budgets', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['name'], 'Household')
        self.assertEqual(data['color'], 'blue')
        self.assertEqual(data['icon'], 'home')
        self.assertEqual(data['cadence'], 'monthly')
        self.assertIsNone(data['cadence_weeks'])

    def test_create_budget_weeks_cadence(self):
        payload = {'name': 'Fortnight', 'cadence': 'weeks', 'cadence_weeks': 2, 'cadence_anchor': '2026-01-05'}
        data = self.post('/api/budgets', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['cadence'], 'weeks')
        self.assertEqual(data['cadence_weeks'], 2)
        self.assertEqual(data['cadence_anchor'], '2026-01-05')

    def test_create_weeks_cadence_without_config_returns_400(self):
        self.post('/api/budgets', {'name': 'Broken', 'cadence': 'weeks'}, **self.auth_headers())
        self.assertStatus(400)

    def test_create_monthly_with_weeks_config_normalizes_to_null(self):
        payload = {'name': 'Normalized', 'cadence': 'monthly', 'cadence_weeks': 3, 'cadence_anchor': '2026-01-05'}
        data = self.post('/api/budgets', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertIsNone(data['cadence_weeks'])
        self.assertIsNone(data['cadence_anchor'])

    def test_duplicate_name_returns_400(self):
        BudgetFactory(workspace=self.workspace, name='Household')
        self.post('/api/budgets', {'name': 'Household'}, **self.auth_headers())
        self.assertStatus(400)

    def test_get_budget_from_other_workspace_returns_404(self):
        other = BudgetFactory()
        self.get(f'/api/budgets/{other.id}', **self.auth_headers())
        self.assertStatus(404)

    def test_update_budget(self):
        budget = BudgetFactory(workspace=self.workspace, name='Old')
        data = self.put(f'/api/budgets/{budget.id}', {'name': 'New', 'color': 'teal'}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['name'], 'New')
        self.assertEqual(data['color'], 'teal')

    def test_retired_hex_color_returns_422(self):
        self.post('/api/budgets', {'name': 'Hex', 'color': '#10B981'}, **self.auth_headers())
        self.assertStatus(422)

    def test_unknown_icon_returns_422(self):
        self.post('/api/budgets', {'name': 'Rocket', 'icon': 'rocket'}, **self.auth_headers())
        self.assertStatus(422)

    def test_update_cadence_leaves_existing_periods_untouched(self):
        budget = BudgetFactory(workspace=self.workspace)
        period = PeriodService.get_or_create_for_date(self.user, budget, date(2026, 7, 15))
        rows_before = list(Period.objects.filter(budget=budget).values('id', 'start_date', 'end_date', 'name'))

        self.put(
            f'/api/budgets/{budget.id}',
            {'cadence': 'weeks', 'cadence_weeks': 2, 'cadence_anchor': '2026-01-05'},
            **self.auth_headers(),
        )
        self.assertStatus(200)

        rows_after = list(Period.objects.filter(budget=budget).values('id', 'start_date', 'end_date', 'name'))
        self.assertEqual(rows_before, rows_after)
        self.assertTrue(Period.objects.filter(id=period.id).exists())

    def test_archive_budget(self):
        budget = BudgetFactory(workspace=self.workspace, name='Archive Me')
        data = self.patch(f'/api/budgets/{budget.id}/archive', {'is_active': False}, **self.auth_headers())
        self.assertStatus(200)
        self.assertFalse(data['is_active'])

        names = [b['name'] for b in self.get('/api/budgets', **self.auth_headers())]
        self.assertNotIn('Archive Me', names)

        names = [b['name'] for b in self.get('/api/budgets?include_inactive=true', **self.auth_headers())]
        self.assertIn('Archive Me', names)

    def test_delete_budget_cascades_periods(self):
        budget = BudgetFactory(workspace=self.workspace)
        PeriodFactory(budget=budget)
        self.delete(f'/api/budgets/{budget.id}', **self.auth_headers())
        self.assertStatus(204)
        self.assertFalse(Budget.objects.filter(id=budget.id).exists())
        self.assertFalse(Period.objects.filter(budget_id=budget.id).exists())


class TestBudgetCurrenciesAPI(AuthMixin, APIClientMixin, TestCase):
    """Budget currency set: create/update contract, ordering, dedupe, validation."""

    def setUp(self):
        super().setUp()
        self.pln = CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        self.eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        self.usd = CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')

    def test_create_with_currency_codes_preserves_order(self):
        data = self.post('/api/budgets', {'name': 'Multi', 'currency_codes': ['EUR', 'PLN']}, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['currency_codes'], ['EUR', 'PLN'])

        budget = Budget.objects.get(workspace=self.workspace, name='Multi')
        positions = list(
            BudgetCurrency.objects.filter(budget=budget).order_by('position').values_list('currency__code', flat=True)
        )
        self.assertEqual(positions, ['EUR', 'PLN'])

    def test_create_without_currency_codes_defaults_to_empty(self):
        data = self.post('/api/budgets', {'name': 'Plain'}, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['currency_codes'], [])

    def test_create_with_empty_list_allowed(self):
        data = self.post('/api/budgets', {'name': 'Empty', 'currency_codes': []}, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['currency_codes'], [])

    def test_create_dedupes_codes_keeping_first_occurrence(self):
        data = self.post(
            '/api/budgets', {'name': 'Dedup', 'currency_codes': ['PLN', 'EUR', 'PLN']}, **self.auth_headers()
        )
        self.assertStatus(201)
        self.assertEqual(data['currency_codes'], ['PLN', 'EUR'])

    def test_create_with_not_enabled_code_returns_404(self):
        # GBP exists in the catalog but is not enabled for this workspace.
        self.post('/api/budgets', {'name': 'Bad', 'currency_codes': ['GBP']}, **self.auth_headers())
        self.assertStatus(404)

    def test_create_with_invalid_code_pattern_returns_422(self):
        self.post('/api/budgets', {'name': 'Bad', 'currency_codes': ['usd']}, **self.auth_headers())
        self.assertStatus(422)

    def test_create_with_more_than_10_currency_codes_returns_422(self):
        # 11 pattern-valid codes: max_length fires at schema validation,
        # before any enablement check - so the codes need not be enabled.
        codes = ['USD', 'EUR', 'PLN', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD', 'SEK', 'NOK', 'DKK']
        self.post('/api/budgets', {'name': 'Big', 'currency_codes': codes}, **self.auth_headers())
        self.assertStatus(422)

    def test_update_replaces_currency_set(self):
        budget = BudgetFactory(workspace=self.workspace)
        BudgetCurrencyFactory(budget=budget, currency=self.pln, position=0)
        BudgetCurrencyFactory(budget=budget, currency=self.eur, position=1)

        data = self.put(f'/api/budgets/{budget.id}', {'currency_codes': ['USD', 'PLN']}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['currency_codes'], ['USD', 'PLN'])
        codes = sorted(BudgetCurrency.objects.filter(budget=budget).values_list('currency__code', flat=True))
        self.assertEqual(codes, ['PLN', 'USD'])

    def test_update_without_currency_codes_leaves_set_untouched(self):
        budget = BudgetFactory(workspace=self.workspace)
        BudgetCurrencyFactory(budget=budget, currency=self.pln, position=0)

        data = self.put(f'/api/budgets/{budget.id}', {'name': 'Renamed'}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['currency_codes'], ['PLN'])
        self.assertEqual(BudgetCurrency.objects.filter(budget=budget).count(), 1)

    def test_update_with_empty_list_clears_set(self):
        budget = BudgetFactory(workspace=self.workspace)
        BudgetCurrencyFactory(budget=budget, currency=self.pln, position=0)

        data = self.put(f'/api/budgets/{budget.id}', {'currency_codes': []}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['currency_codes'], [])
        self.assertEqual(BudgetCurrency.objects.filter(budget=budget).count(), 0)

    def test_update_with_not_enabled_code_returns_404(self):
        budget = BudgetFactory(workspace=self.workspace)
        self.put(f'/api/budgets/{budget.id}', {'currency_codes': ['GBP']}, **self.auth_headers())
        self.assertStatus(404)

    def test_get_and_list_return_codes_in_position_order(self):
        budget = BudgetFactory(workspace=self.workspace)
        BudgetCurrencyFactory(budget=budget, currency=self.eur, position=1)
        BudgetCurrencyFactory(budget=budget, currency=self.pln, position=0)

        data = self.get(f'/api/budgets/{budget.id}', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['currency_codes'], ['PLN', 'EUR'])

        listing = self.get('/api/budgets', **self.auth_headers())
        entry = next(b for b in listing if b['id'] == budget.id)
        self.assertEqual(entry['currency_codes'], ['PLN', 'EUR'])


class TestBudgetRolePermissions(AuthMixin, APIClientMixin, TestCase):
    """Members cannot write budgets."""

    user_role = 'member'

    def test_member_cannot_create(self):
        self.post('/api/budgets', {'name': 'X'}, **self.auth_headers())
        self.assertStatus(403)

    def test_member_cannot_update(self):
        budget = BudgetFactory(workspace=self.workspace)
        self.put(f'/api/budgets/{budget.id}', {'name': 'Y'}, **self.auth_headers())
        self.assertStatus(403)

    def test_member_cannot_delete(self):
        budget = BudgetFactory(workspace=self.workspace)
        self.delete(f'/api/budgets/{budget.id}', **self.auth_headers())
        self.assertStatus(403)

    def test_member_can_view(self):
        BudgetFactory(workspace=self.workspace)
        self.get('/api/budgets', **self.auth_headers())
        self.assertStatus(200)


class TestComputeRangeMonthly(TestCase):
    """compute_range for MONTHLY cadence."""

    def setUp(self):
        self.budget = BudgetFactory(cadence=Cadence.MONTHLY)

    def test_mid_month(self):
        start, end, name = PeriodService.compute_range(self.budget, date(2026, 7, 15))
        self.assertEqual((start, end, name), (date(2026, 7, 1), date(2026, 7, 31), 'July 2026'))

    def test_last_day_of_january(self):
        start, end, _ = PeriodService.compute_range(self.budget, date(2026, 1, 31))
        self.assertEqual((start, end), (date(2026, 1, 1), date(2026, 1, 31)))

    def test_february_non_leap(self):
        start, end, _ = PeriodService.compute_range(self.budget, date(2026, 2, 10))
        self.assertEqual((start, end), (date(2026, 2, 1), date(2026, 2, 28)))

    def test_february_leap(self):
        start, end, _ = PeriodService.compute_range(self.budget, date(2028, 2, 10))
        self.assertEqual((start, end), (date(2028, 2, 1), date(2028, 2, 29)))

    def test_december_name(self):
        _, _, name = PeriodService.compute_range(self.budget, date(2026, 12, 25))
        self.assertEqual(name, 'December 2026')


class TestComputeRangeWeeks(TestCase):
    """compute_range for every-N-weeks cadence, anchored Monday 2026-01-05, weeks=4."""

    def setUp(self):
        self.budget = BudgetFactory(cadence=Cadence.WEEKS, cadence_weeks=4, cadence_anchor=date(2026, 1, 5))

    def test_date_in_first_window(self):
        start, end, _ = PeriodService.compute_range(self.budget, date(2026, 1, 20))
        self.assertEqual((start, end), (date(2026, 1, 5), date(2026, 2, 1)))

    def test_anchor_date_itself(self):
        start, end, _ = PeriodService.compute_range(self.budget, date(2026, 1, 5))
        self.assertEqual((start, end), (date(2026, 1, 5), date(2026, 2, 1)))

    def test_date_in_third_window(self):
        start, end, _ = PeriodService.compute_range(self.budget, date(2026, 3, 10))
        self.assertEqual((start, end), (date(2026, 3, 2), date(2026, 3, 29)))

    def test_date_before_anchor(self):
        start, end, _ = PeriodService.compute_range(self.budget, date(2026, 1, 4))
        self.assertEqual((start, end), (date(2025, 12, 8), date(2026, 1, 4)))

    def test_windows_are_contiguous_and_non_overlapping(self):
        boundaries = [
            date(2025, 12, 8),
            date(2026, 1, 4),
            date(2026, 1, 5),
            date(2026, 2, 1),
            date(2026, 2, 2),
            date(2026, 3, 1),
        ]
        windows = [PeriodService.compute_range(self.budget, d)[:2] for d in boundaries]
        self.assertEqual(windows[0], windows[1])  # both in the pre-anchor window
        self.assertEqual(windows[2], windows[3])  # first anchored window
        self.assertEqual(windows[4], windows[5])  # second window
        self.assertEqual(windows[1][1] + (windows[2][0] - windows[1][1]), windows[2][0])
        self.assertEqual((windows[2][0] - windows[1][1]).days, 1)  # contiguous
        self.assertEqual((windows[4][0] - windows[3][1]).days, 1)  # contiguous

    def test_custom_cadence_raises(self):
        budget = BudgetFactory(cadence=Cadence.CUSTOM)
        with self.assertRaises(NoPeriodForDateError):
            PeriodService.compute_range(budget, date(2026, 7, 15))


class TestGetOrCreateForDate(TestCase):
    """Lazy period materialization."""

    def setUp(self):
        self.user = UserFactory()
        self.budget = BudgetFactory(cadence=Cadence.MONTHLY)

    def test_creates_once_and_reuses(self):
        first = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        second = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 31))

        self.assertEqual(first.pk, second.pk)
        self.assertEqual(Period.objects.filter(budget=self.budget).count(), 1)
        self.assertEqual(first.name, 'July 2026')
        self.assertFalse(first.is_custom)

    def test_race_returns_existing_row(self):
        # Pre-insert the row another request would have created.
        existing = PeriodFactory(
            budget=self.budget,
            name='July 2026',
            start_date=date(2026, 7, 1),
            end_date=date(2026, 7, 31),
            is_custom=False,
        )
        period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        self.assertEqual(period.pk, existing.pk)
        self.assertEqual(Period.objects.filter(budget=self.budget).count(), 1)

    def test_covering_period_from_old_cadence_wins(self):
        """After a cadence change, dates inside a leftover period resolve to it — never a new overlap."""
        leftover = PeriodFactory(
            budget=self.budget,
            name='22 Jun – 5 Jul',
            start_date=date(2026, 6, 22),
            end_date=date(2026, 7, 5),
            is_custom=False,
        )

        period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 3))

        self.assertEqual(period.pk, leftover.pk)
        self.assertEqual(Period.objects.filter(budget=self.budget).count(), 1)

    def test_new_period_clamped_after_leftover_from_old_cadence(self):
        """A freshly derived range starts after the latest leftover period it would overlap."""
        PeriodFactory(
            budget=self.budget,
            name='22 Jun – 5 Jul',
            start_date=date(2026, 6, 22),
            end_date=date(2026, 7, 5),
            is_custom=False,
        )

        period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))

        self.assertEqual(period.start_date, date(2026, 7, 6))
        self.assertEqual(period.end_date, date(2026, 7, 31))

    def test_new_period_clamped_before_future_leftover(self):
        """A freshly derived range ends before the next leftover period it would overlap."""
        PeriodFactory(
            budget=self.budget,
            name='20 Jul – 2 Aug',
            start_date=date(2026, 7, 20),
            end_date=date(2026, 8, 2),
            is_custom=False,
        )

        period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 10))

        self.assertEqual(period.start_date, date(2026, 7, 1))
        self.assertEqual(period.end_date, date(2026, 7, 19))

    def test_custom_cadence_returns_covering_period(self):
        budget = BudgetFactory(cadence=Cadence.CUSTOM)
        period = PeriodFactory(
            budget=budget,
            name='Trip',
            start_date=date(2026, 7, 10),
            end_date=date(2026, 7, 20),
            is_custom=True,
        )

        found = PeriodService.get_or_create_for_date(self.user, budget, date(2026, 7, 15))
        self.assertEqual(found.pk, period.pk)

        with self.assertRaises(NoPeriodForDateError):
            PeriodService.get_or_create_for_date(self.user, budget, date(2026, 8, 1))

    def test_gap_months_created_with_plan_and_copy_links(self):
        """D42: resolving November after August first creates September and October,
        each copying August's plan (archived categories skipped) and linked to its predecessor."""
        CurrencyCatalogService.enable(self.user, self.budget.workspace_id, 'PLN')
        august = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 8, 15))
        kept = CategoryFactory(budget=self.budget, workspace=self.budget.workspace, name='Groceries')
        archived = CategoryFactory(budget=self.budget, workspace=self.budget.workspace, name='Gifts', is_archived=True)
        for category in (kept, archived):
            CategoryBudgetService.set_amount(
                self.user, self.budget.workspace_id, self.budget.id, august.id, category.id, 'PLN', Decimal('150.00')
            )
        self.assertIsNone(august.plan_copied_from_id)  # first period: no copy source

        november = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 11, 15))

        september = self.budget.periods.get(start_date=date(2026, 9, 1))
        october = self.budget.periods.get(start_date=date(2026, 10, 1))
        self.assertEqual((september.end_date, september.name), (date(2026, 9, 30), 'September 2026'))
        self.assertEqual((october.end_date, october.name), (date(2026, 10, 31), 'October 2026'))
        self.assertEqual((november.start_date, november.end_date), (date(2026, 11, 1), date(2026, 11, 30)))
        self.assertEqual(self.budget.periods.count(), 4)

        for period in (september, october, november):
            amounts = {(cb.category_id, cb.amount) for cb in period.category_budgets.all()}
            self.assertEqual(amounts, {(kept.id, Decimal('150.00'))})  # archived category skipped
            # Copied forward, never edited: link set, no edit stamp.
            self.assertIsNotNone(period.plan_copied_from_id)
            self.assertIsNone(period.plan_edited_at)
        self.assertEqual(september.plan_copied_from_id, august.id)
        self.assertEqual(october.plan_copied_from_id, september.id)
        self.assertEqual(november.plan_copied_from_id, october.id)

    def test_target_before_first_period_never_backfills(self):
        """A target predating the budget's first period creates only its own month - never the gap before it."""
        PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 8, 15))

        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))

        self.assertEqual((june.start_date, june.end_date), (date(2026, 6, 1), date(2026, 6, 30)))
        self.assertEqual(self.budget.periods.count(), 2)  # no July backfilled between them
        self.assertIsNone(june.plan_copied_from_id)  # no predecessor existed at creation time


class TestPeriodsAPI(AuthMixin, APIClientMixin, TestCase):
    """Period endpoints."""

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)

    def test_current_materializes_period(self):
        data = self.get(f'/api/budgets/{self.budget.id}/periods/current?date=2026-07-15', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['start_date'], '2026-07-01')
        self.assertEqual(data['end_date'], '2026-07-31')
        self.assertEqual(data['name'], 'July 2026')
        self.assertEqual(Period.objects.filter(budget=self.budget).count(), 1)

    def test_current_defaults_to_today(self):
        data = self.get(f'/api/budgets/{self.budget.id}/periods/current', **self.auth_headers())
        self.assertStatus(200)
        today = date.today()
        self.assertEqual(data['start_date'], today.replace(day=1).isoformat())

    def test_future_month_materializes_with_copied_plan_and_independent_edits(self):
        """Planning ahead: a future month materializes with the plan copied forward,
        and editing its amounts never touches the earlier period."""
        from currencies.services import CurrencyCatalogService

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        category = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Groceries')

        july = self.get(f'/api/budgets/{self.budget.id}/periods/current?date=2026-07-15', **self.auth_headers())
        self.put(
            f'/api/budgets/{self.budget.id}/periods/{july["id"]}/category-budgets',
            {'category_id': category.id, 'currency_code': 'PLN', 'amount': '1500.00'},
            **self.auth_headers(),
        )
        self.assertStatus(200)

        # Future month: lazily created, plan copied forward.
        august = self.get(f'/api/budgets/{self.budget.id}/periods/current?date=2026-08-15', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(august['start_date'], '2026-08-01')
        rows = self.get(f'/api/budgets/{self.budget.id}/periods/{august["id"]}/category-budgets', **self.auth_headers())
        self.assertEqual([(r['category_id'], r['amount']) for r in rows], [(category.id, '1500.00')])

        # Editing August never touches July.
        self.put(
            f'/api/budgets/{self.budget.id}/periods/{august["id"]}/category-budgets',
            {'category_id': category.id, 'currency_code': 'PLN', 'amount': '2000.00'},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        july_rows = self.get(
            f'/api/budgets/{self.budget.id}/periods/{july["id"]}/category-budgets', **self.auth_headers()
        )
        self.assertEqual(july_rows[0]['amount'], '1500.00')

    def test_current_custom_cadence_without_period_returns_400(self):
        budget = BudgetFactory(workspace=self.workspace, cadence=Cadence.CUSTOM)
        self.get(f'/api/budgets/{budget.id}/periods/current?date=2026-07-15', **self.auth_headers())
        self.assertStatus(400)

    def test_list_periods(self):
        PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 1))
        PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 1))
        data = self.get(f'/api/budgets/{self.budget.id}/periods', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual([p['name'] for p in data], ['July 2026', 'June 2026'])

    def test_create_custom_period(self):
        payload = {'name': 'Trip', 'start_date': '2026-07-10', 'end_date': '2026-07-20'}
        data = self.post(f'/api/budgets/{self.budget.id}/periods', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertTrue(data['is_custom'])

    def test_create_overlapping_custom_period_returns_400(self):
        PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        payload = {'name': 'Overlap', 'start_date': '2026-07-20', 'end_date': '2026-08-05'}
        self.post(f'/api/budgets/{self.budget.id}/periods', payload, **self.auth_headers())
        self.assertStatus(400)

    def test_edit_auto_created_period_returns_400(self):
        period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        self.put(f'/api/budgets/{self.budget.id}/periods/{period.id}', {'name': 'Renamed'}, **self.auth_headers())
        self.assertStatus(400)

    def test_delete_auto_created_period_returns_400(self):
        period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        with mock.patch('budgeting.services.date') as mock_date:
            mock_date.today.return_value = date(2026, 7, 20)  # the period has already started
            self.delete(f'/api/budgets/{self.budget.id}/periods/{period.id}', **self.auth_headers())
        self.assertStatus(400)

    def test_update_and_delete_custom_period(self):
        payload = {'name': 'Trip', 'start_date': '2026-07-10', 'end_date': '2026-07-20'}
        created = self.post(f'/api/budgets/{self.budget.id}/periods', payload, **self.auth_headers())

        data = self.put(
            f'/api/budgets/{self.budget.id}/periods/{created["id"]}',
            {'name': 'Long Trip', 'end_date': '2026-07-25'},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['name'], 'Long Trip')
        self.assertEqual(data['end_date'], '2026-07-25')

        self.delete(f'/api/budgets/{self.budget.id}/periods/{created["id"]}', **self.auth_headers())
        self.assertStatus(204)
        self.assertFalse(Period.objects.filter(id=created['id']).exists())

    def test_period_from_other_workspace_budget_returns_404(self):
        other_budget = BudgetFactory()
        self.get(f'/api/budgets/{other_budget.id}/periods', **self.auth_headers())
        self.assertStatus(404)


class TestPeriodPlanProvenanceAPI(AuthMixin, APIClientMixin, TestCase):
    """PeriodOut plan provenance (D43): copied-from link and edit stamp on the wire."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        self.budget = BudgetFactory(workspace=self.workspace)
        self.category = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Groceries')

    def _materialize(self, month_date):
        data = self.get(f'/api/budgets/{self.budget.id}/periods/current?date={month_date}', **self.auth_headers())
        self.assertStatus(200)
        return data

    def _set_amount(self, period_id: int, amount: str) -> None:
        self.put(
            f'/api/budgets/{self.budget.id}/periods/{period_id}/category-budgets',
            {'category_id': self.category.id, 'currency_code': 'PLN', 'amount': amount},
            **self.auth_headers(),
        )
        self.assertStatus(200)

    def _periods_by_start(self):
        listing = self.get(f'/api/budgets/{self.budget.id}/periods', **self.auth_headers())
        self.assertStatus(200)
        return {p['start_date']: p for p in listing}

    def test_copied_period_carries_link_until_first_edit(self):
        self._set_amount(self._materialize('2026-07-15')['id'], '1500.00')
        august = self._materialize('2026-08-15')

        periods = self._periods_by_start()
        self.assertEqual(periods['2026-08-01']['plan_copied_from_id'], periods['2026-07-01']['id'])
        self.assertEqual(periods['2026-08-01']['plan_copied_from_name'], 'July 2026')
        self.assertIsNone(periods['2026-08-01']['plan_edited_at'])  # copied, never edited
        self.assertIsNone(periods['2026-07-01']['plan_copied_from_id'])
        self.assertIsNotNone(periods['2026-07-01']['plan_edited_at'])  # July was edited

        # The first edit of August breaks the link and stamps the time.
        self._set_amount(august['id'], '2000.00')
        periods = self._periods_by_start()
        self.assertIsNone(periods['2026-08-01']['plan_copied_from_id'])
        self.assertIsNone(periods['2026-08-01']['plan_copied_from_name'])
        self.assertIsNotNone(periods['2026-08-01']['plan_edited_at'])


class TestNextPeriodAPI(AuthMixin, APIClientMixin, TestCase):
    """GET /api/budgets/{id}/periods/next: preview without creating."""

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)

    def test_previews_next_month_without_creating_it(self):
        PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 8, 15))
        data = self.get(f'/api/budgets/{self.budget.id}/periods/next', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(
            (data['start_date'], data['end_date'], data['name']),
            ('2026-09-01', '2026-09-30', 'September 2026'),
        )
        self.assertEqual(Period.objects.filter(budget=self.budget).count(), 1)

    def test_start_clamps_after_a_shortened_newest_period(self):
        PeriodFactory(
            budget=self.budget,
            name='Half August',
            start_date=date(2026, 8, 1),
            end_date=date(2026, 8, 15),
            is_custom=False,
        )
        data = self.get(f'/api/budgets/{self.budget.id}/periods/next', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual((data['start_date'], data['end_date']), ('2026-08-16', '2026-08-31'))

    def test_no_periods_returns_404(self):
        self.get(f'/api/budgets/{self.budget.id}/periods/next', **self.auth_headers())
        self.assertStatus(404)

    def test_custom_cadence_returns_400(self):
        custom = BudgetFactory(workspace=self.workspace, cadence=Cadence.CUSTOM)
        PeriodFactory(
            budget=custom, name='Trip', start_date=date(2026, 7, 10), end_date=date(2026, 7, 20), is_custom=True
        )
        self.get(f'/api/budgets/{custom.id}/periods/next', **self.auth_headers())
        self.assertStatus(400)

    def test_other_workspace_budget_returns_404(self):
        other = BudgetFactory()
        self.get(f'/api/budgets/{other.id}/periods/next', **self.auth_headers())
        self.assertStatus(404)


class TestNextPeriodRolePermissions(AuthMixin, APIClientMixin, TestCase):
    """Reads are any role, like current-period."""

    user_role = 'member'

    def test_member_can_view_next_period(self):
        budget = BudgetFactory(workspace=self.workspace)
        PeriodFactory(budget=budget, name='July 2026', start_date=date(2026, 7, 1), end_date=date(2026, 7, 31))
        data = self.get(f'/api/budgets/{budget.id}/periods/next', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['name'], 'August 2026')


class TestCustomPeriodServiceRules(TestCase):
    """Service-level custom period rules."""

    def setUp(self):
        self.user = UserFactory()
        self.workspace = WorkspaceFactory()
        self.budget = BudgetFactory(workspace=self.workspace)

    def test_update_custom_overlap_excluding_self(self):
        from budgeting.schemas import PeriodCreate, PeriodUpdate

        first = PeriodService.create_custom(
            self.user,
            self.workspace.id,
            self.budget.id,
            PeriodCreate(name='A', start_date=date(2026, 7, 1), end_date=date(2026, 7, 10)),
        )
        PeriodService.create_custom(
            self.user,
            self.workspace.id,
            self.budget.id,
            PeriodCreate(name='B', start_date=date(2026, 7, 11), end_date=date(2026, 7, 20)),
        )

        # Shrinking A within its own range is fine (overlap check excludes self)
        updated = PeriodService.update_custom(
            self.user,
            self.workspace.id,
            self.budget.id,
            first.id,
            PeriodUpdate(end_date=date(2026, 7, 5)),
        )
        self.assertEqual(updated.end_date, date(2026, 7, 5))

        # Extending A into B overlaps
        with self.assertRaises(PeriodOverlapError):
            PeriodService.update_custom(
                self.user,
                self.workspace.id,
                self.budget.id,
                first.id,
                PeriodUpdate(end_date=date(2026, 7, 15)),
            )

    def test_delete_non_custom_raises(self):
        """An automatic period that has already started cannot be deleted."""
        period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        with mock.patch('budgeting.services.date') as mock_date:
            mock_date.today.return_value = date(2026, 7, 2)  # the period started yesterday (July 1)
            with self.assertRaises(PeriodNotEditableError):
                PeriodService.delete(self.workspace.id, self.budget.id, period.id)
        self.assertTrue(Period.objects.filter(id=period.id).exists())

    def test_delete_future_auto_period_succeeds(self):
        """An automatic period that has not started yet can be deleted."""
        period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        with mock.patch('budgeting.services.date') as mock_date:
            mock_date.today.return_value = date(2026, 6, 30)  # the period starts tomorrow (July 1)
            PeriodService.delete(self.workspace.id, self.budget.id, period.id)
        self.assertFalse(Period.objects.filter(id=period.id).exists())


class TestDefaultGeneralBudget(TestCase):
    """create_workspace provisions the default General Budget."""

    def test_new_workspace_has_general_budget(self):
        user = UserFactory()
        workspace = WorkspaceService.create_workspace(user=user, name='WS')

        budgets = list(Budget.objects.for_workspace(workspace.id))
        self.assertEqual(len(budgets), 1)
        self.assertEqual(budgets[0].name, 'General')
        self.assertEqual(budgets[0].cadence, Cadence.MONTHLY)


class TestAppearanceMigrations(TestCase):
    """The 0004 data step nulls budget colors/icons outside the registries.

    The test database already sits at the latest migration, so the step is
    exercised by importing the migration module (its name starts with a
    digit) and calling its forwards function directly. The retired formats
    reach the database through objects.create, which bypasses schema
    validation - exactly the rows a pre-registry deployment can hold.
    """

    def test_data_step_nulls_non_member_values_and_is_idempotent(self):
        from django.apps import apps

        migration = importlib.import_module('budgeting.migrations.0004_alter_budget_color')
        workspace = WorkspaceFactory()
        kept = BudgetFactory(workspace=workspace, name='Kept', color='blue', icon='home')
        legacy = Budget.objects.create(
            workspace=workspace,
            name='Legacy',
            color='#10B981',  # retired HEX format
            icon='🏠',  # retired free-form string
        )

        migration.forwards(apps, None)
        migration.forwards(apps, None)  # a second pass changes nothing (idempotent)

        legacy.refresh_from_db()
        kept.refresh_from_db()
        self.assertIsNone(legacy.color)
        self.assertIsNone(legacy.icon)
        self.assertEqual(kept.color, 'blue')
        self.assertEqual(kept.icon, 'home')
