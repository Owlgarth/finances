"""Tests for the budgeting app (budgets, cadence math, lazy periods, custom periods)."""

import importlib
from datetime import date, timedelta
from decimal import Decimal
from unittest import mock

from django.apps import apps
from django.test import TestCase

from accounts.factories import AccountFactory
from bookmarks.factories import BookmarkFactory
from bookmarks.models import Bookmark
from budgeting.exceptions import NoPeriodForDateError, PeriodNotEditableError, PeriodOverlapError
from budgeting.factories import BudgetCurrencyFactory, BudgetFactory, PeriodFactory
from budgeting.models import Budget, BudgetCurrency, Cadence, CategoryBudget, Period
from budgeting.services import CategoryBudgetService, PeriodService
from categories.factories import CategoryFactory
from categories.models import Category
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from currencies.models import Currency
from currencies.services import CurrencyCatalogService
from planned_transactions.factories import PlannedTransactionFactory, RecurringTransactionFactory
from transactions.factories import TransactionFactory, TransactionItemFactory
from workspaces.factories import WorkspaceFactory, WorkspaceMemberFactory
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

    def test_create_monthly_default_start_day_is_1(self):
        data = self.post('/api/budgets', {'name': 'Plain'}, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['month_start_day'], 1)

    def test_create_monthly_with_start_day(self):
        data = self.post('/api/budgets', {'name': 'Anchored', 'month_start_day': 10}, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['month_start_day'], 10)

    def test_create_monthly_start_day_boundaries_accepted(self):
        """The bound is 1-28: both edges are valid start days."""
        data = self.post('/api/budgets', {'name': 'First', 'month_start_day': 1}, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['month_start_day'], 1)
        data = self.post('/api/budgets', {'name': 'Last', 'month_start_day': 28}, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['month_start_day'], 28)

    def test_create_monthly_out_of_range_start_day_returns_400(self):
        for bad in (0, 29):
            data = self.post('/api/budgets', {'name': f'Bad {bad}', 'month_start_day': bad}, **self.auth_headers())
            self.assertStatus(400)
            self.assertEqual(data['code'], 'budget_month_start_day')

    def test_create_weeks_cadence_ignores_start_day(self):
        """A non-monthly cadence normalizes month_start_day to the default (1)."""
        payload = {
            'name': 'Fortnight',
            'cadence': 'weeks',
            'cadence_weeks': 2,
            'cadence_anchor': '2026-01-05',
            'month_start_day': 15,
        }
        data = self.post('/api/budgets', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['month_start_day'], 1)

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

    def test_update_month_start_day_out_of_range_returns_400_and_leaves_field(self):
        budget = BudgetFactory(workspace=self.workspace)
        data = self.put(f'/api/budgets/{budget.id}', {'month_start_day': 0}, **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(data['code'], 'budget_month_start_day')
        budget.refresh_from_db()
        self.assertEqual(budget.month_start_day, 1)  # untouched

    def test_update_weeks_budget_start_day_normalizes_to_default(self):
        budget = BudgetFactory(
            workspace=self.workspace, cadence=Cadence.WEEKS, cadence_weeks=2, cadence_anchor=date(2026, 1, 5)
        )
        data = self.put(f'/api/budgets/{budget.id}', {'month_start_day': 20}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['month_start_day'], 1)  # weeks cadence ignores it

    def test_update_month_start_day_leaves_periods_and_applies_forward(self):
        """Changing the start day never changes an existing
        period; the next created period continues from the newest end under
        the new rule."""
        budget = BudgetFactory(workspace=self.workspace)
        period = PeriodService.get_or_create_for_date(self.user, budget, date(2026, 7, 15))
        rows_before = list(Period.objects.filter(budget=budget).values('id', 'start_date', 'end_date', 'name'))

        data = self.put(f'/api/budgets/{budget.id}', {'month_start_day': 10}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['month_start_day'], 10)
        budget.refresh_from_db()  # the PUT ran in the request's own instance

        rows_after = list(Period.objects.filter(budget=budget).values('id', 'start_date', 'end_date', 'name'))
        self.assertEqual(rows_before, rows_after)  # every existing period byte-identical
        self.assertTrue(Period.objects.filter(id=period.id).exists())

        # Resolving August 20 fills the gap with the Aug 1-9 tail of the
        # July-start window (named for the month it derives from),
        # then the anchored Aug 10 - Sep 9 window.
        anchored = PeriodService.get_or_create_for_date(self.user, budget, date(2026, 8, 20))
        self.assertEqual(
            (anchored.start_date, anchored.end_date, anchored.name),
            (date(2026, 8, 10), date(2026, 9, 9), 'August 2026'),
        )
        # The gap-filled tail starts the day after the newest period ends (Jul 31).
        tail = budget.periods.get(start_date=date(2026, 8, 1))
        self.assertEqual((tail.end_date, tail.name), (date(2026, 8, 9), 'July 2026'))

    def test_archive_budget(self):
        budget = BudgetFactory(workspace=self.workspace, name='Archive Me')
        data = self.patch(f'/api/budgets/{budget.id}/archive', {'is_active': False}, **self.auth_headers())
        self.assertStatus(200)
        self.assertFalse(data['is_active'])

        names = [b['name'] for b in self.get('/api/budgets', **self.auth_headers())]
        self.assertNotIn('Archive Me', names)

        names = [b['name'] for b in self.get('/api/budgets?include_inactive=true', **self.auth_headers())]
        self.assertIn('Archive Me', names)

    def test_archive_default_budget_clears_workspace_pointer(self):
        """Archiving the budget the workspace points at clears
        default_budget_id in the same request; unarchiving does not restore
        it (the workspace falls back to its first active budget)."""
        budget = BudgetFactory(workspace=self.workspace, name='Default')
        self.workspace.default_budget = budget
        self.workspace.save(update_fields=['default_budget'])

        self.patch(f'/api/budgets/{budget.id}/archive', {'is_active': False}, **self.auth_headers())
        self.assertStatus(200)
        self.workspace.refresh_from_db()
        self.assertIsNone(self.workspace.default_budget_id)

        self.patch(f'/api/budgets/{budget.id}/archive', {'is_active': True}, **self.auth_headers())
        self.assertStatus(200)
        self.workspace.refresh_from_db()
        self.assertIsNone(self.workspace.default_budget_id)  # not restored

    def test_archive_non_default_budget_keeps_workspace_pointer(self):
        """Archiving a budget the workspace does not point at leaves another
        budget's default pointer untouched."""
        default_budget = BudgetFactory(workspace=self.workspace, name='Main')
        other = BudgetFactory(workspace=self.workspace, name='Other')
        self.workspace.default_budget = default_budget
        self.workspace.save(update_fields=['default_budget'])

        self.patch(f'/api/budgets/{other.id}/archive', {'is_active': False}, **self.auth_headers())
        self.assertStatus(200)
        self.workspace.refresh_from_db()
        self.assertEqual(self.workspace.default_budget_id, default_budget.id)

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

    def test_create_without_currency_codes_defaults_to_main(self):
        """An omitted currency_codes fills the workspace's main currency
        (position 0 of the enabled list - PLN in this setUp's enable order)."""
        data = self.post('/api/budgets', {'name': 'Plain'}, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['currency_codes'], ['PLN'])

        budget = Budget.objects.get(workspace=self.workspace, name='Plain')
        positions = list(
            BudgetCurrency.objects.filter(budget=budget).order_by('position').values_list('currency__code', flat=True)
        )
        self.assertEqual(positions, ['PLN'])

    def test_create_with_empty_list_defaults_to_main(self):
        """An explicitly empty list behaves like an omitted one on
        create (it is only an error on update)."""
        data = self.post('/api/budgets', {'name': 'Empty', 'currency_codes': []}, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['currency_codes'], ['PLN'])

    def test_create_with_no_enabled_currencies_leaves_set_empty(self):
        """Degenerate guard: a workspace without enablements (only reachable
        from bare test fixtures) cannot resolve a main currency, so the
        create succeeds with an empty set instead of failing."""
        from budgeting.schemas import BudgetCreate
        from budgeting.services import BudgetService
        from workspaces.factories import WorkspaceFactory

        bare = WorkspaceFactory()
        budget = BudgetService.create(self.user, bare.id, BudgetCreate(name='Bare'))
        self.assertEqual(list(budget.currency_codes), [])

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

    def test_update_with_empty_list_rejected(self):
        """An explicitly empty list is a schema 422 - a budget
        always plans in at least one currency; the stored set is untouched."""
        budget = BudgetFactory(workspace=self.workspace)
        BudgetCurrencyFactory(budget=budget, currency=self.pln, position=0)

        self.put(f'/api/budgets/{budget.id}', {'currency_codes': []}, **self.auth_headers())
        self.assertStatus(422)
        self.assertEqual(BudgetCurrency.objects.filter(budget=budget).count(), 1)
        self.assertEqual(BudgetCurrency.objects.filter(budget=budget).get().currency_id, self.pln.id)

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


class TestBudgetCurrencySetMigration(TestCase):
    """0007 fills empty BudgetCurrency sets: direct-call against
    seeded rows - bypassing the migration recorder by design, proving the
    function's effect, not Django's migration-state machinery."""

    def setUp(self):
        self.user = UserFactory()
        self.workspace = WorkspaceFactory()
        self.pln = CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        self.eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        self.usd = CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        self.gbp = Currency.objects.get(workspace__isnull=True, code='GBP')

    @staticmethod
    def _fill():
        migration = importlib.import_module('budgeting.migrations.0007_fill_empty_budget_currency_sets')
        migration.fill_empty_currency_sets(apps, None)

    def _codes(self, budget):
        return list(
            BudgetCurrency.objects.filter(budget=budget)
            .order_by('position', 'id')
            .values_list('currency__code', flat=True)
        )

    def _period_for(self, budget):
        """One period per budget, created once - PeriodFactory defaults every
        row to the current month start, and a budget's periods are unique on
        (budget, start_date)."""
        if not hasattr(self, '_period_by_budget'):
            self._period_by_budget = {}
        if budget.id not in self._period_by_budget:
            self._period_by_budget[budget.id] = PeriodFactory(budget=budget)
        return self._period_by_budget[budget.id]

    def _plan(self, budget, currency):
        """One category + one plan row in the given currency (shared period)."""
        category = CategoryFactory(budget=budget, workspace=self.workspace)
        CategoryBudget.objects.create(
            period=self._period_for(budget),
            workspace_id=self.workspace.id,
            category=category,
            currency=currency,
            amount=Decimal('10.00'),
            created_by=self.user,
        )

    def test_fills_main_then_plans_in_workspace_order(self):
        budget = BudgetFactory(workspace=self.workspace)
        self._plan(budget, self.usd)
        self._plan(budget, self.eur)

        self._fill()

        # Main currency (position 0) first, then the planned currencies in
        # enabled-list order - EUR before USD despite the creation order.
        self.assertEqual(self._codes(budget), ['PLN', 'EUR', 'USD'])
        positions = list(BudgetCurrency.objects.filter(budget=budget).values_list('position', flat=True))
        self.assertEqual(positions, [0, 1, 2])

    def test_unenabled_plan_currency_appends_by_code(self):
        budget = BudgetFactory(workspace=self.workspace)
        self._plan(budget, self.gbp)
        self._plan(budget, self.eur)

        self._fill()

        # GBP has plans but no enablement row: it appends after the enabled
        # ones, alphabetically among the unenabled leftovers.
        self.assertEqual(self._codes(budget), ['PLN', 'EUR', 'GBP'])

    def test_budget_without_plans_gets_main_only(self):
        budget = BudgetFactory(workspace=self.workspace)

        self._fill()

        self.assertEqual(self._codes(budget), ['PLN'])
        positions = list(BudgetCurrency.objects.filter(budget=budget).values_list('position', flat=True))
        self.assertEqual(positions, [0])

    def test_non_empty_set_untouched(self):
        budget = BudgetFactory(workspace=self.workspace)
        BudgetCurrencyFactory(budget=budget, currency=self.eur, position=0)

        self._fill()

        self.assertEqual(self._codes(budget), ['EUR'])

    def test_second_run_is_a_noop(self):
        budget = BudgetFactory(workspace=self.workspace)
        self._plan(budget, self.eur)
        self._fill()
        snapshot = list(
            BudgetCurrency.objects.filter(budget=budget)
            .order_by('position', 'id')
            .values_list('budget_id', 'currency_id', 'position')
        )
        self.assertEqual(snapshot, [(budget.id, self.pln.id, 0), (budget.id, self.eur.id, 1)])

        self._fill()

        self.assertEqual(
            list(
                BudgetCurrency.objects.filter(budget=budget)
                .order_by('position', 'id')
                .values_list('budget_id', 'currency_id', 'position')
            ),
            snapshot,
        )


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


class TestBudgetUsage(AuthMixin, APIClientMixin, TestCase):
    """GET /budgets/{id}/usage: the numbers the delete confirmation shows."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        self.account = AccountFactory(workspace=self.workspace, name='Main')
        self.budget = BudgetFactory(workspace=self.workspace, name='Household')
        self.category_a = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Alpha')
        self.category_b = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Beta')

    def _set_amount(self, period, category, amount):
        CategoryBudgetService.set_amount(
            self.user, self.budget.workspace_id, self.budget.id, period.id, category.id, 'PLN', amount
        )

    def _period(self, name, start):
        return PeriodFactory(
            budget=self.budget,
            workspace=self.workspace,
            name=name,
            start_date=start,
            end_date=start + timedelta(days=30),
        )

    def test_empty_budget_counts_zero(self):
        """A budget with nothing attached answers the all-zero shape."""
        empty = BudgetFactory(workspace=self.workspace, name='Empty')
        data = self.get(f'/api/budgets/{empty.id}/usage', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(
            data,
            {
                'categories': 0,
                'periods': 0,
                'planned_amounts': 0,
                'transactions': 0,
                'items': 0,
                'planned_items': 0,
                'recurring_rules': 0,
                'bookmarks': 0,
            },
        )

    def test_usage_counts_match_what_delete_removes(self):
        """Every count names what the delete changes: delete afterwards and
        check the database against each claim."""
        june = self._period('June 2026', date(2026, 6, 1))
        july = self._period('July 2026', date(2026, 7, 1))
        self._set_amount(june, self.category_a, Decimal('10.00'))
        self._set_amount(june, self.category_b, Decimal('20.00'))
        self._set_amount(july, self.category_a, Decimal('30.00'))
        self._set_amount(july, self.category_b, Decimal('40.00'))

        tx_a = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 6, 5),
            description='Groceries',
            amount=Decimal('50.00'),
            category=self.category_a,
        )
        tx_b = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 6, 6),
            description='Split bill',
            amount=Decimal('80.00'),
            category=self.category_b,
        )
        item = TransactionItemFactory(transaction=tx_b, position=0, name='Drinks', category=self.category_a)
        planned = PlannedTransactionFactory(
            account=self.account, workspace=self.workspace, name='Internet', category=self.category_b
        )
        recurring = RecurringTransactionFactory(
            account=self.account, workspace=self.workspace, name='Rent', category=self.category_a
        )
        member = UserFactory(full_name='Member')
        WorkspaceMemberFactory(workspace=self.workspace, user=member, role='member')
        bookmark_own = BookmarkFactory(
            workspace=self.workspace, budget=self.budget, user=self.user, name='Own shortcut'
        )
        bookmark_member = BookmarkFactory(
            workspace=self.workspace, budget=self.budget, user=member, name='Member shortcut'
        )

        # Controls that must NOT count: another budget's category, an
        # uncategorized transaction carrying an inheriting (category-NULL)
        # item, a foreign workspace's categorized transaction, and a
        # bookmark of another budget.
        other_budget = BudgetFactory(workspace=self.workspace, name='Side project')
        other_category = CategoryFactory(budget=other_budget, workspace=self.workspace, name='Side cat')
        tx_other = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 6, 7),
            description='Other budget',
            category=other_category,
        )
        tx_plain = TransactionFactory(
            account=self.account, workspace=self.workspace, date=date(2026, 6, 8), description='No category'
        )
        TransactionItemFactory(transaction=tx_plain, position=0, name='Inherit line')
        foreign_workspace = WorkspaceFactory(name='Foreign')
        foreign_budget = BudgetFactory(workspace=foreign_workspace, name='Foreign budget')
        foreign_category = CategoryFactory(budget=foreign_budget, workspace=foreign_workspace, name='Foreign cat')
        foreign_account = AccountFactory(workspace=foreign_workspace, name='Foreign account')
        tx_foreign = TransactionFactory(
            account=foreign_account,
            workspace=foreign_workspace,
            date=date(2026, 6, 9),
            description='Foreign',
            category=foreign_category,
        )
        bookmark_other_budget = BookmarkFactory(
            workspace=self.workspace, budget=other_budget, user=self.user, name='Other shortcut'
        )

        data = self.get(f'/api/budgets/{self.budget.id}/usage', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(
            data,
            {
                'categories': 2,
                'periods': 2,
                'planned_amounts': 4,
                'transactions': 2,
                'items': 1,
                'planned_items': 1,
                'recurring_rules': 1,
                'bookmarks': 2,
            },
        )

        # Delete for real: every count's claim must hold in the database.
        self.delete(f'/api/budgets/{self.budget.id}', **self.auth_headers())
        self.assertStatus(204)

        self.assertFalse(Budget.objects.filter(id=self.budget.id).exists())
        self.assertFalse(Category.objects.filter(budget_id=self.budget.id).exists())
        self.assertFalse(Period.objects.filter(budget_id=self.budget.id).exists())
        self.assertEqual(CategoryBudget.objects.filter(period_id__in=[june.id, july.id]).count(), 0)

        tx_a.refresh_from_db()
        self.assertIsNone(tx_a.category_id)
        tx_b.refresh_from_db()
        self.assertIsNone(tx_b.category_id)
        item.refresh_from_db()
        self.assertIsNone(item.category_id)
        planned.refresh_from_db()
        self.assertIsNone(planned.category_id)
        recurring.refresh_from_db()
        self.assertIsNone(recurring.category_id)
        self.assertFalse(Bookmark.objects.filter(id__in=[bookmark_own.id, bookmark_member.id]).exists())

        # Controls untouched: the other budget, its category and bookmark
        # survive; the foreign workspace's link is not severed.
        self.assertTrue(Budget.objects.filter(id=other_budget.id).exists())
        self.assertTrue(Category.objects.filter(id=other_category.id).exists())
        tx_other.refresh_from_db()
        self.assertEqual(tx_other.category_id, other_category.id)
        self.assertTrue(Bookmark.objects.filter(id=bookmark_other_budget.id).exists())
        tx_foreign.refresh_from_db()
        self.assertEqual(tx_foreign.category_id, foreign_category.id)

    def test_usage_of_other_workspace_budget_returns_404(self):
        other = BudgetFactory()
        self.get(f'/api/budgets/{other.id}/usage', **self.auth_headers())
        self.assertStatus(404)


class TestBudgetUsageRolePermissions(AuthMixin, APIClientMixin, TestCase):
    """The usage preview is admin-gated: it feeds the delete confirmation."""

    user_role = 'member'

    def test_member_cannot_view_usage(self):
        budget = BudgetFactory(workspace=self.workspace)
        self.get(f'/api/budgets/{budget.id}/usage', **self.auth_headers())
        self.assertStatus(403)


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


class TestComputeRangeAnchoredMonthly(TestCase):
    """compute_range for MONTHLY cadence with a non-default month start day."""

    def setUp(self):
        self.budget = BudgetFactory(month_start_day=10)

    def test_probe_after_start_day(self):
        """Start day 10 probed mid-November gives 10 Nov to 9 Dec."""
        start, end, name = PeriodService.compute_range(self.budget, date(2026, 11, 20))
        self.assertEqual((start, end, name), (date(2026, 11, 10), date(2026, 12, 9), 'November 2026'))

    def test_probe_before_start_day_rolls_back_a_month(self):
        """A probe before the start day belongs to the window the previous month started."""
        start, end, name = PeriodService.compute_range(self.budget, date(2026, 11, 5))
        self.assertEqual((start, end, name), (date(2026, 10, 10), date(2026, 11, 9), 'October 2026'))

    def test_probe_on_start_day_itself(self):
        start, end, _ = PeriodService.compute_range(self.budget, date(2026, 11, 10))
        self.assertEqual((start, end), (date(2026, 11, 10), date(2026, 12, 9)))

    def test_february_window(self):
        """10 Feb 2026 (not a leap year) still runs to 9 Mar."""
        start, end, name = PeriodService.compute_range(self.budget, date(2026, 2, 10))
        self.assertEqual((start, end, name), (date(2026, 2, 10), date(2026, 3, 9), 'February 2026'))

    def test_february_window_leap_year(self):
        """A start day of 10 spans 10 Feb to 9 Mar in a leap year."""
        start, end, name = PeriodService.compute_range(self.budget, date(2028, 2, 10))
        self.assertEqual((start, end, name), (date(2028, 2, 10), date(2028, 3, 9), 'February 2028'))

    def test_rollback_window_into_leap_february_ends_feb_9(self):
        """The window a leap-year January started ends 9 Feb (29-day month)."""
        start, end, _ = PeriodService.compute_range(self.budget, date(2028, 2, 5))
        self.assertEqual((start, end), (date(2028, 1, 10), date(2028, 2, 9)))

    def test_december_window_rolls_into_next_year(self):
        start, end, name = PeriodService.compute_range(self.budget, date(2026, 12, 25))
        self.assertEqual((start, end, name), (date(2026, 12, 10), date(2027, 1, 9), 'December 2026'))

    def test_january_probe_before_start_day_rolls_back_a_year(self):
        start, end, name = PeriodService.compute_range(self.budget, date(2026, 1, 5))
        self.assertEqual((start, end, name), (date(2025, 12, 10), date(2026, 1, 9), 'December 2025'))

    def test_max_start_day_28(self):
        """The 1-28 bound exists so every month holds the start day - day 28 works in February."""
        budget = BudgetFactory(month_start_day=28)
        start, end, _ = PeriodService.compute_range(budget, date(2028, 2, 28))
        self.assertEqual((start, end), (date(2028, 2, 28), date(2028, 3, 27)))

    def test_default_start_day_1_matches_calendar_month(self):
        """Start day 1 is byte-identical to the old calendar-month behavior."""
        budget = BudgetFactory(month_start_day=1)
        start, end, name = PeriodService.compute_range(budget, date(2026, 7, 15))
        self.assertEqual((start, end, name), (date(2026, 7, 1), date(2026, 7, 31), 'July 2026'))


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
        """After a cadence change, dates inside a leftover period resolve to it - never a new overlap."""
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
        self.assertEqual(period.name, 'July 2026')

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
        self.assertEqual(period.name, 'July 2026')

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
        """Resolving November after August first creates September and October,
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


class TestDerivedWeeksPeriodNaming(TestCase):
    """Derived weeks periods are named after their clamped dates, so the stored
    name byte-matches the stored range (displayPeriodName localizes a name only
    when it reads as the template of the dates actually stored)."""

    def setUp(self):
        self.user = UserFactory()
        self.budget = BudgetFactory(cadence=Cadence.WEEKS, cadence_weeks=4, cadence_anchor=date(2026, 1, 5))

    def test_unclamped_window_named_from_its_range(self):
        period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 1, 20))

        self.assertEqual((period.start_date, period.end_date), (date(2026, 1, 5), date(2026, 2, 1)))
        self.assertEqual(period.name, '05 Jan – 01 Feb 2026')

    def test_clamped_window_named_from_clamped_range(self):
        """A leftover from an old cadence shrinks the derived window; the name follows the clamped dates."""
        PeriodFactory(
            budget=self.budget,
            name='22 Jun – 5 Jul',
            start_date=date(2026, 1, 5),
            end_date=date(2026, 2, 14),
            is_custom=False,
        )

        period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 2, 20))

        self.assertEqual((period.start_date, period.end_date), (date(2026, 2, 15), date(2026, 3, 1)))
        self.assertEqual(period.name, '15 Feb – 01 Mar 2026')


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
    """PeriodOut plan provenance: copied-from link and edit stamp on the wire."""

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

    def test_next_preview_respects_month_start_day(self):
        """The preview derives the next anchored window (Dec 10 - Jan 9) from the newest end."""
        budget = BudgetFactory(workspace=self.workspace, month_start_day=10)
        PeriodService.get_or_create_for_date(self.user, budget, date(2026, 11, 20))  # Nov 10 - Dec 9
        data = self.get(f'/api/budgets/{budget.id}/periods/next', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(
            (data['start_date'], data['end_date'], data['name']),
            ('2026-12-10', '2027-01-09', 'December 2026'),
        )
        self.assertEqual(Period.objects.filter(budget=budget).count(), 1)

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


class TestPlanOperationsAPI(AuthMixin, APIClientMixin, TestCase):
    """Plan operations: clear, copy from a same-budget period, apply forward."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        self.budget = BudgetFactory(workspace=self.workspace)
        self.category_a = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Alpha')
        self.category_b = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Beta')

    def _set_amount(self, period, category, amount):
        CategoryBudgetService.set_amount(
            self.user, self.budget.workspace_id, self.budget.id, period.id, category.id, 'PLN', amount
        )

    def _rows(self, period):
        return sorted(period.category_budgets.values_list('category_id', 'currency__code', 'amount'))

    def test_clear_sets_amounts_to_zero_and_keeps_rows(self):
        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        self._set_amount(june, self.category_a, Decimal('10.00'))
        july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        august = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 8, 15))
        july.refresh_from_db()
        copied_row_ids = set(july.category_budgets.values_list('id', flat=True))
        self.assertEqual(july.plan_copied_from_id, june.id)  # copied forward, never edited
        self.assertIsNone(july.plan_edited_at)

        data = self.post(f'/api/budgets/{self.budget.id}/periods/{july.id}/plan/clear', {}, **self.auth_headers())
        self.assertStatus(200)
        self.assertIsNotNone(data['plan_edited_at'])
        self.assertIsNone(data['plan_copied_from_id'])

        july.refresh_from_db()
        rows = list(july.category_budgets.values_list('id', 'category_id', 'amount'))
        self.assertEqual({row[0] for row in rows}, copied_row_ids)  # rows kept
        self.assertEqual({row[2] for row in rows}, {Decimal('0.00')})  # amounts zeroed
        self.assertIsNone(july.plan_copied_from_id)
        self.assertIsNotNone(july.plan_edited_at)
        # June is untouched.
        june.refresh_from_db()
        self.assertEqual(self._rows(june), [(self.category_a.id, 'PLN', Decimal('10.00'))])
        # August kept the plan it copied at materialization; clear only touched July.
        self.assertEqual(self._rows(august), [(self.category_a.id, 'PLN', Decimal('10.00'))])

    def test_copy_replaces_plan_from_same_budget_period(self):
        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        archived = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Old', is_archived=True)
        self._set_amount(june, self.category_a, Decimal('50.00'))
        self._set_amount(june, self.category_b, Decimal('75.00'))
        self._set_amount(june, archived, Decimal('5.00'))
        july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        self._set_amount(july, self.category_a, Decimal('100.00'))
        june.refresh_from_db()
        june_rows_before = self._rows(june)
        june_flags_before = (june.plan_copied_from_id, june.plan_edited_at)

        data = self.post(
            f'/api/budgets/{self.budget.id}/periods/{july.id}/plan/copy',
            {'from_period_id': june.id},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        # Replaced with June's amounts; the archived category is skipped.
        self.assertEqual(
            self._rows(july),
            sorted([(self.category_a.id, 'PLN', Decimal('50.00')), (self.category_b.id, 'PLN', Decimal('75.00'))]),
        )
        # The copy link points at the source; a copy is a plan mutation.
        self.assertEqual(data['plan_copied_from_id'], june.id)
        self.assertEqual(data['plan_copied_from_name'], 'June 2026')
        self.assertIsNotNone(data['plan_edited_at'])
        # The source period is untouched.
        june.refresh_from_db()
        self.assertEqual(self._rows(june), june_rows_before)
        self.assertEqual((june.plan_copied_from_id, june.plan_edited_at), june_flags_before)

    def test_copy_from_other_budget_period_returns_400(self):
        """A period of another budget (same workspace) or an unknown id is rejected."""
        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        self._set_amount(july, self.category_a, Decimal('100.00'))
        july_rows_before = self._rows(july)
        other_budget = BudgetFactory(workspace=self.workspace)
        other_period = PeriodService.get_or_create_for_date(self.user, other_budget, date(2026, 6, 15))

        data = self.post(
            f'/api/budgets/{self.budget.id}/periods/{july.id}/plan/copy',
            {'from_period_id': other_period.id},
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.assertEqual(data['code'], 'plan_copy_invalid_source')
        # Validated before any write: the target's plan is untouched.
        july.refresh_from_db()
        self.assertEqual(self._rows(july), july_rows_before)

        data = self.post(
            f'/api/budgets/{self.budget.id}/periods/{july.id}/plan/copy',
            {'from_period_id': 999999},
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.assertEqual(data['code'], 'plan_copy_invalid_source')
        # june's period was never a valid source either, but it stays untouched.
        june.refresh_from_db()
        self.assertEqual(june.category_budgets.count(), 0)

    def test_apply_forward_only_listed_categories_only_later_periods(self):
        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        self._set_amount(june, self.category_a, Decimal('10.00'))
        july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        august = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 8, 15))
        self._set_amount(july, self.category_a, Decimal('100.00'))
        self._set_amount(july, self.category_b, Decimal('200.00'))
        self._set_amount(august, self.category_b, Decimal('999.00'))
        june.refresh_from_db()
        july.refresh_from_db()
        august.refresh_from_db()
        june_rows_before = self._rows(june)
        july_rows_before = self._rows(july)
        june_flags_before = (june.plan_copied_from_id, june.plan_edited_at)
        july_flags_before = (july.plan_copied_from_id, july.plan_edited_at)
        august_stamp_before = august.plan_edited_at

        self.post(
            f'/api/budgets/{self.budget.id}/periods/{july.id}/plan/apply-forward',
            {'category_ids': [self.category_a.id]},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        # Only the listed category changed, and only in the later period.
        self.assertEqual(
            self._rows(august),
            sorted(
                [
                    (self.category_a.id, 'PLN', Decimal('100.00')),  # applied from July
                    (self.category_b.id, 'PLN', Decimal('999.00')),  # untouched
                ]
            ),
        )
        # The earlier period is byte-identical, rows and flags.
        june.refresh_from_db()
        self.assertEqual(self._rows(june), june_rows_before)
        self.assertEqual((june.plan_copied_from_id, june.plan_edited_at), june_flags_before)
        # The source period is byte-identical too.
        july.refresh_from_db()
        self.assertEqual(self._rows(july), july_rows_before)
        self.assertEqual((july.plan_copied_from_id, july.plan_edited_at), july_flags_before)
        # Only the target period was re-stamped.
        august.refresh_from_db()
        self.assertNotEqual(august.plan_edited_at, august_stamp_before)

    def test_apply_forward_clears_copy_link_and_stamps_only_targets(self):
        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        self._set_amount(june, self.category_a, Decimal('100.00'))
        july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        july.refresh_from_db()
        self.assertEqual(july.plan_copied_from_id, june.id)
        self.assertIsNone(july.plan_edited_at)
        june.refresh_from_db()
        june_flags_before = (june.plan_copied_from_id, june.plan_edited_at)

        self.post(
            f'/api/budgets/{self.budget.id}/periods/{june.id}/plan/apply-forward',
            {'category_ids': [self.category_a.id]},
            **self.auth_headers(),
        )
        self.assertStatus(200)

        july.refresh_from_db()
        self.assertIsNone(july.plan_copied_from_id)  # the target's link broke
        self.assertIsNotNone(july.plan_edited_at)  # the target was stamped
        self.assertEqual(list(self._rows(july)), [(self.category_a.id, 'PLN', Decimal('100.00'))])
        # The source period's own flags are unchanged: apply-forward did not edit its plan.
        june.refresh_from_db()
        self.assertEqual((june.plan_copied_from_id, june.plan_edited_at), june_flags_before)

    def test_apply_forward_invalid_category_returns_400(self):
        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        self._set_amount(june, self.category_a, Decimal('10.00'))
        july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        other_budget_category = CategoryFactory(name='Foreign')  # another budget, own workspace
        june.refresh_from_db()
        july.refresh_from_db()
        june_rows_before = self._rows(june)
        july_rows_before = self._rows(july)

        data = self.post(
            f'/api/budgets/{self.budget.id}/periods/{june.id}/plan/apply-forward',
            {'category_ids': [other_budget_category.id]},
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.assertEqual(data['code'], 'category_budget_invalid_category')
        # Validated before any write: nothing changed anywhere.
        june.refresh_from_db()
        july.refresh_from_db()
        self.assertEqual(self._rows(june), june_rows_before)
        self.assertEqual(self._rows(july), july_rows_before)

    def test_apply_forward_empty_list_is_a_noop(self):
        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        self._set_amount(june, self.category_a, Decimal('10.00'))
        july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        june.refresh_from_db()
        july.refresh_from_db()
        june_rows_before = self._rows(june)
        july_rows_before = self._rows(july)
        july_flags_before = (july.plan_copied_from_id, july.plan_edited_at)

        self.post(
            f'/api/budgets/{self.budget.id}/periods/{june.id}/plan/apply-forward',
            {'category_ids': []},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        july.refresh_from_db()
        self.assertEqual(self._rows(july), july_rows_before)  # nothing applied
        self.assertEqual((july.plan_copied_from_id, july.plan_edited_at), july_flags_before)
        june.refresh_from_db()
        self.assertEqual(self._rows(june), june_rows_before)

    def test_plan_operation_on_foreign_budget_returns_404(self):
        other = BudgetFactory()  # another workspace
        other_period = PeriodFactory(
            budget=other, name='Other June', start_date=date(2026, 6, 1), end_date=date(2026, 6, 30)
        )
        self.post(f'/api/budgets/{other.id}/periods/{other_period.id}/plan/clear', {}, **self.auth_headers())
        self.assertStatus(404)


class TestPlanOperationsRolePermissions(AuthMixin, APIClientMixin, TestCase):
    """Plan operations are admin-gated, like budget writes."""

    user_role = 'member'

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)
        self.period = PeriodFactory(
            budget=self.budget, name='July 2026', start_date=date(2026, 7, 1), end_date=date(2026, 7, 31)
        )

    def test_member_cannot_clear(self):
        self.post(f'/api/budgets/{self.budget.id}/periods/{self.period.id}/plan/clear', {}, **self.auth_headers())
        self.assertStatus(403)

    def test_member_cannot_copy(self):
        self.post(
            f'/api/budgets/{self.budget.id}/periods/{self.period.id}/plan/copy',
            {'from_period_id': self.period.id},
            **self.auth_headers(),
        )
        self.assertStatus(403)

    def test_member_cannot_apply_forward(self):
        self.post(
            f'/api/budgets/{self.budget.id}/periods/{self.period.id}/plan/apply-forward',
            {'category_ids': []},
            **self.auth_headers(),
        )
        self.assertStatus(403)


class TestBudgetCreateStartingPointAPI(AuthMixin, APIClientMixin, TestCase):
    """BudgetCreate starting points: category_names and copy_from_budget_id."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        self.source = BudgetFactory(workspace=self.workspace)
        self.source_category = CategoryFactory(budget=self.source, workspace=self.workspace, name='Groceries')
        self.source_archived = CategoryFactory(
            budget=self.source, workspace=self.workspace, name='Old', is_archived=True
        )
        source_june = PeriodService.get_or_create_for_date(self.user, self.source, date(2026, 6, 15))
        CategoryBudgetService.set_amount(
            self.user,
            self.source.workspace_id,
            self.source.id,
            source_june.id,
            self.source_category.id,
            'PLN',
            Decimal('100.00'),
        )
        CategoryBudgetService.set_amount(
            self.user,
            self.source.workspace_id,
            self.source.id,
            source_june.id,
            self.source_archived.id,
            'PLN',
            Decimal('50.00'),
        )

    def _create(self, payload):
        return self.post('/api/budgets', payload, **self.auth_headers())

    def test_create_with_copy_from_budget_copies_categories_and_plan(self):
        data = self._create({'name': 'Fresh', 'currency_codes': ['PLN'], 'copy_from_budget_id': self.source.id})
        self.assertStatus(201)
        budget = Budget.objects.get(id=data['id'])
        # Active categories copied; the archived one skipped.
        categories = {category.name: category for category in Category.objects.filter(budget=budget)}
        self.assertEqual(set(categories), {'Groceries'})
        self.assertFalse(categories['Groceries'].is_archived)
        # First period: cadence-derived at the source period's start.
        periods = list(budget.periods.all())
        self.assertEqual(len(periods), 1)
        period = periods[0]
        self.assertFalse(period.is_custom)
        self.assertEqual(
            (period.start_date, period.end_date, period.name), (date(2026, 6, 1), date(2026, 6, 30), 'June 2026')
        )
        self.assertIsNone(period.plan_copied_from_id)
        # The source's newest plan, archived rows skipped.
        self.assertEqual(
            list(period.category_budgets.values_list('category__name', 'currency__code', 'amount')),
            [('Groceries', 'PLN', Decimal('100.00'))],
        )

    def test_create_copy_from_maps_plan_onto_existing_starter_name(self):
        data = self._create({'name': 'Fresh', 'copy_from_budget_id': self.source.id, 'category_names': ['Groceries']})
        self.assertStatus(201)
        budget = Budget.objects.get(id=data['id'])
        groceries = Category.objects.filter(budget=budget, name__iexact='Groceries')
        self.assertEqual(groceries.count(), 1)  # the starter name, not a duplicated copy
        period = budget.periods.get()
        self.assertEqual(
            list(period.category_budgets.values_list('category_id', 'amount')),
            [(groceries.get().id, Decimal('100.00'))],
        )

    def test_create_copy_from_other_workspace_budget_returns_404(self):
        foreign = BudgetFactory()
        self._create({'name': 'Fresh', 'copy_from_budget_id': foreign.id})
        self.assertStatus(404)
        self.assertFalse(Budget.objects.filter(workspace=self.workspace, name='Fresh').exists())

    def test_create_without_copy_from_creates_no_period(self):
        data = self._create({'name': 'Plain'})
        self.assertStatus(201)
        budget = Budget.objects.get(id=data['id'])
        self.assertEqual(budget.periods.count(), 0)
        self.assertEqual(budget.categories.count(), 0)

    def test_create_with_category_names_creates_stripped_categories(self):
        data = self._create({'name': 'C', 'category_names': ['Food', '  Fun  ']})
        self.assertStatus(201)
        budget = Budget.objects.get(id=data['id'])
        self.assertEqual(sorted(Category.objects.filter(budget=budget).values_list('name', flat=True)), ['Food', 'Fun'])
        self.assertEqual(budget.periods.count(), 0)

    def test_create_with_duplicate_category_names_returns_400_and_rolls_back(self):
        self._create({'name': 'Dup', 'category_names': ['Food', 'food']})
        self.assertStatus(400)
        self.assertFalse(Budget.objects.filter(workspace=self.workspace, name='Dup').exists())

    def test_create_with_too_many_category_names_returns_422(self):
        names = [f'Cat {index:02d}' for index in range(31)]  # every item individually valid
        self._create({'name': 'Many', 'category_names': names})
        self.assertStatus(422)

    def test_create_with_overlong_category_name_returns_422(self):
        self._create({'name': 'Long', 'category_names': ['x' * 101]})
        self.assertStatus(422)

    def test_create_with_blank_category_name_returns_422(self):
        self._create({'name': 'Blank', 'category_names': ['   ']})
        self.assertStatus(422)

    def test_create_with_empty_category_names_list_allowed(self):
        data = self._create({'name': 'EmptyList', 'category_names': []})
        self.assertStatus(201)
        budget = Budget.objects.get(id=data['id'])
        self.assertEqual(budget.categories.count(), 0)

    def test_create_custom_cadence_with_copy_from_returns_400_and_rolls_back(self):
        """CUSTOM cadence cannot derive the first period's range; the whole create rolls back."""
        self._create({'name': 'CustomCopy', 'cadence': 'custom', 'copy_from_budget_id': self.source.id})
        self.assertStatus(400)
        self.assertFalse(Budget.objects.filter(workspace=self.workspace, name='CustomCopy').exists())
