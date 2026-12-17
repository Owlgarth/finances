"""Tests for budget-scoped persistent categories (endpoints live under /budgets)."""

import shutil
import unittest
from datetime import date, datetime, timedelta
from decimal import Decimal
from unittest import mock

from celery.schedules import crontab
from django.conf import settings
from django.core.management import call_command
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from accounts.factories import AccountFactory
from bookmarks.factories import BookmarkFactory
from budgeting.factories import BudgetFactory
from budgeting.models import CategoryBudget
from budgeting.services import PeriodService
from categories.factories import CategoryFactory, CategoryMergeFactory
from categories.models import MERGE_UNDO_WINDOW, Category, CategoryMerge
from categories.schemas import CategoryCreate
from categories.services import CategoryService
from categories.tasks import cleanup_category_merges
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from currencies.services import CurrencyCatalogService
from favorites.factories import TransactionFavoriteFactory
from favorites.models import TransactionFavorite
from planned_transactions.factories import PlannedTransactionFactory, RecurringTransactionFactory
from planned_transactions.models import PlannedTransaction, RecurringTransaction
from reports.services import ReportService
from transactions.factories import TransactionFactory, TransactionItemFactory
from transactions.models import Transaction, TransactionItem
from workspaces.factories import WorkspaceMemberFactory


class TestCategoriesAPI(AuthMixin, APIClientMixin, TestCase):
    """Category CRUD nested under a budget."""

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)

    def test_create_category(self):
        data = self.post(f'/api/budgets/{self.budget.id}/categories', {'name': 'Food'}, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['name'], 'Food')
        self.assertEqual(data['budget_id'], self.budget.id)
        self.assertFalse(data['is_archived'])

    def test_create_category_with_color_and_icon(self):
        data = self.post(
            f'/api/budgets/{self.budget.id}/categories',
            {'name': 'Food', 'color': 'blue', 'icon': 'utensils'},
            **self.auth_headers(),
        )
        self.assertStatus(201)
        self.assertEqual(data['name'], 'Food')
        self.assertEqual(data['color'], 'blue')
        self.assertEqual(data['icon'], 'utensils')
        self.assertEqual(data['display_order'], 0)

    def test_update_category_color_and_icon(self):
        category = CategoryFactory(budget=self.budget, name='Food', color='blue', icon='utensils')
        data = self.put(
            f'/api/budgets/{self.budget.id}/categories/{category.id}',
            {'color': 'violet', 'icon': 'shopping-bag'},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['name'], 'Food')
        self.assertEqual(data['color'], 'violet')
        self.assertEqual(data['icon'], 'shopping-bag')

    def test_update_category_omitted_appearance_keys_keep_values(self):
        """PUT with icon/color omitted keeps the stored keys; name renames."""
        category = CategoryFactory(budget=self.budget, name='Food', color='blue', icon='utensils')
        data = self.put(
            f'/api/budgets/{self.budget.id}/categories/{category.id}',
            {'name': 'Produce'},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['name'], 'Produce')
        self.assertEqual(data['color'], 'blue')
        self.assertEqual(data['icon'], 'utensils')

    def test_update_category_explicit_null_clears_color_and_icon(self):
        """An explicit null color/icon clears the category back to none."""
        category = CategoryFactory(budget=self.budget, name='Food', color='blue', icon='utensils')
        data = self.put(
            f'/api/budgets/{self.budget.id}/categories/{category.id}',
            {'name': 'Food', 'color': None, 'icon': None},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['name'], 'Food')
        self.assertIsNone(data['color'])
        self.assertIsNone(data['icon'])

        category.refresh_from_db()
        self.assertIsNone(category.color)
        self.assertIsNone(category.icon)

    def test_unknown_category_color_returns_422(self):
        self.post(
            f'/api/budgets/{self.budget.id}/categories',
            {'name': 'Food', 'color': 'neon'},
            **self.auth_headers(),
        )
        self.assertStatus(422)

    def test_display_order_defaults_to_zero_and_list_stays_alphabetical(self):
        self.post(f'/api/budgets/{self.budget.id}/categories', {'name': 'B'}, **self.auth_headers())
        self.post(f'/api/budgets/{self.budget.id}/categories', {'name': 'A'}, **self.auth_headers())
        names = [c['name'] for c in self.get(f'/api/budgets/{self.budget.id}/categories', **self.auth_headers())]
        self.assertEqual(names, ['A', 'B'])

    def test_create_duplicate_name_case_insensitive_returns_400(self):
        CategoryFactory(budget=self.budget, name='Food')
        data = self.post(f'/api/budgets/{self.budget.id}/categories', {'name': 'food'}, **self.auth_headers())
        self.assertStatus(400)
        # Locale-independent: the detail is translated per request, so the code is the contract.
        self.assertEqual(data['code'], 'duplicate_name')

    def test_same_name_across_budgets_ok(self):
        other_budget = BudgetFactory(workspace=self.workspace)
        CategoryFactory(budget=other_budget, name='Food')
        self.post(f'/api/budgets/{self.budget.id}/categories', {'name': 'Food'}, **self.auth_headers())
        self.assertStatus(201)

    def test_list_excludes_archived_by_default(self):
        CategoryFactory(budget=self.budget, name='Active')
        CategoryFactory(budget=self.budget, name='Retired', is_archived=True)

        names = [c['name'] for c in self.get(f'/api/budgets/{self.budget.id}/categories', **self.auth_headers())]
        self.assertEqual(names, ['Active'])

        names = [
            c['name']
            for c in self.get(f'/api/budgets/{self.budget.id}/categories?include_archived=true', **self.auth_headers())
        ]
        self.assertEqual(names, ['Active', 'Retired'])

    def test_rename_category(self):
        category = CategoryFactory(budget=self.budget, name='Old')
        data = self.put(
            f'/api/budgets/{self.budget.id}/categories/{category.id}', {'name': 'New'}, **self.auth_headers()
        )
        self.assertStatus(200)
        self.assertEqual(data['name'], 'New')

    def test_rename_to_ci_duplicate_returns_400(self):
        CategoryFactory(budget=self.budget, name='Food')
        category = CategoryFactory(budget=self.budget, name='Transport')
        data = self.put(
            f'/api/budgets/{self.budget.id}/categories/{category.id}', {'name': 'FOOD'}, **self.auth_headers()
        )
        self.assertStatus(400)
        # Locale-independent: the detail is translated per request, so the code is the contract.
        self.assertEqual(data['code'], 'duplicate_name')

    def test_rename_changing_only_case_ok(self):
        category = CategoryFactory(budget=self.budget, name='food')
        data = self.put(
            f'/api/budgets/{self.budget.id}/categories/{category.id}', {'name': 'Food'}, **self.auth_headers()
        )
        self.assertStatus(200)
        self.assertEqual(data['name'], 'Food')

    def test_archive_category(self):
        category = CategoryFactory(budget=self.budget, name='Food')
        data = self.patch(
            f'/api/budgets/{self.budget.id}/categories/{category.id}/archive',
            {'is_archived': True},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertTrue(data['is_archived'])

    def test_delete_category(self):
        category = CategoryFactory(budget=self.budget, name='Food')
        self.delete(f'/api/budgets/{self.budget.id}/categories/{category.id}', **self.auth_headers())
        self.assertStatus(204)
        self.assertFalse(Category.objects.filter(id=category.id).exists())

    def test_category_from_other_workspace_returns_404(self):
        other = CategoryFactory()
        self.put(f'/api/budgets/{other.budget_id}/categories/{other.id}', {'name': 'Hacked'}, **self.auth_headers())
        self.assertStatus(404)

    def test_category_persists_across_periods(self):
        category = CategoryFactory(budget=self.budget, name='Food')
        PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))

        self.assertEqual(Category.objects.filter(budget=self.budget).count(), 1)
        self.assertTrue(Category.objects.filter(id=category.id).exists())


class TestCategoryMoveAPI(AuthMixin, APIClientMixin, TestCase):
    """Moving a category one slot up or down its budget's active ordering.

    The move swaps the category with its neighbor in the (display_order,
    name) ordering of the budget's ACTIVE categories and renumbers every
    active row densely; past either end it is a no-op returning the row.
    """

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)
        self.a = CategoryFactory(budget=self.budget, name='A')
        self.b = CategoryFactory(budget=self.budget, name='B')
        self.c = CategoryFactory(budget=self.budget, name='C')

    def _move(self, category_id, direction):
        return self.post(
            f'/api/budgets/{self.budget.id}/categories/{category_id}/move',
            {'direction': direction},
            **self.auth_headers(),
        )

    def _list_rows(self):
        return self.get(f'/api/budgets/{self.budget.id}/categories', **self.auth_headers())

    def test_move_up_swaps_with_previous_and_renumbers(self):
        data = self._move(self.c.id, 'up')
        self.assertStatus(200)
        self.assertEqual(data['id'], self.c.id)

        rows = self._list_rows()
        self.assertEqual([row['name'] for row in rows], ['A', 'C', 'B'])
        self.assertEqual([row['display_order'] for row in rows], [0, 1, 2])

    def test_move_down_swaps_with_next(self):
        self._move(self.a.id, 'down')
        self.assertStatus(200)
        rows = self._list_rows()
        self.assertEqual([row['name'] for row in rows], ['B', 'A', 'C'])
        self.assertEqual([row['display_order'] for row in rows], [0, 1, 2])

    def test_move_up_at_first_boundary_is_noop(self):
        data = self._move(self.a.id, 'up')
        self.assertStatus(200)
        self.assertEqual(data['id'], self.a.id)
        self.assertEqual([row['name'] for row in self._list_rows()], ['A', 'B', 'C'])

    def test_move_down_at_last_boundary_is_noop(self):
        data = self._move(self.c.id, 'down')
        self.assertStatus(200)
        self.assertEqual(data['id'], self.c.id)
        self.assertEqual([row['name'] for row in self._list_rows()], ['A', 'B', 'C'])

    def test_category_created_after_move_appends_last(self):
        self._move(self.c.id, 'up')  # the active rows are dense 0..2 from here on
        data = self.post(f'/api/budgets/{self.budget.id}/categories', {'name': 'D'}, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['display_order'], 3)
        self.assertEqual([row['name'] for row in self._list_rows()], ['A', 'C', 'B', 'D'])

    def test_move_skips_archived_neighbor_and_keeps_its_order(self):
        self.b.is_archived = True
        self.b.save()

        self._move(self.c.id, 'up')
        self.assertStatus(200)
        # C's neighbor search runs over the active rows only: it swaps with A,
        # skipping the archived B sitting between them.
        self.assertEqual([row['name'] for row in self._list_rows()], ['C', 'A'])
        self.b.refresh_from_db()
        self.assertEqual(self.b.display_order, 0)

    def test_move_from_other_budget_returns_404(self):
        other_budget = BudgetFactory(workspace=self.workspace)
        foreign = CategoryFactory(budget=other_budget, name='Foreign')
        self._move(foreign.id, 'up')
        self.assertStatus(404)

    def test_move_does_not_change_name_color_or_icon(self):
        self.c.color = 'violet'
        self.c.icon = 'gift'
        self.c.save()

        data = self._move(self.c.id, 'up')
        self.assertStatus(200)
        self.assertEqual(data['name'], 'C')
        self.assertEqual(data['color'], 'violet')
        self.assertEqual(data['icon'], 'gift')

    def test_invalid_direction_returns_422(self):
        self._move(self.a.id, 'sideways')
        self.assertStatus(422)


class TestCategoryMoveAsMember(AuthMixin, APIClientMixin, TestCase):
    """Members are WRITE_ROLES for categories: a member can move."""

    user_role = 'member'

    def test_member_can_move(self):
        budget = BudgetFactory(workspace=self.workspace)
        category = CategoryFactory(budget=budget, name='Food')
        data = self.post(
            f'/api/budgets/{budget.id}/categories/{category.id}/move',
            {'direction': 'up'},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['id'], category.id)


class TestCategoryMoveAsViewer(AuthMixin, APIClientMixin, TestCase):
    """Viewers sit outside WRITE_ROLES: moving returns 403."""

    user_role = 'viewer'

    def test_viewer_cannot_move(self):
        budget = BudgetFactory(workspace=self.workspace)
        category = CategoryFactory(budget=budget, name='Food')
        self.post(
            f'/api/budgets/{budget.id}/categories/{category.id}/move',
            {'direction': 'up'},
            **self.auth_headers(),
        )
        self.assertStatus(403)


class TestCategoryCreateLockOrder(AuthMixin, TestCase):
    """create locks the budget's active rows before reading the max display order.

    The lock must be move's exact scope - this budget's active rows in
    ascending id - so a create racing a move serializes on the same rows in
    the same order and appends after the renumbered list instead of landing
    mid-list. The race (and the deadlock-freedom the shared scope buys) is
    not pytest-pinnable; the pin is structural: exactly one FOR UPDATE read
    on the categories table, preceding the max-order aggregate.
    """

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)
        self.a = CategoryFactory(budget=self.budget, name='A')
        self.b = CategoryFactory(budget=self.budget, name='B', display_order=5)

    def test_create_locks_active_rows_before_reading_display_order(self):
        with CaptureQueriesContext(connection) as ctx:
            category = CategoryService.create(self.user, self.workspace.id, self.budget.id, CategoryCreate(name='C'))

        queries = [q['sql'] for q in ctx.captured_queries]
        locks = [i for i, sql in enumerate(queries) if '"categories"' in sql and 'FOR UPDATE' in sql]
        order_reads = [i for i, sql in enumerate(queries) if 'MAX("categories"."display_order")' in sql]

        self.assertEqual(len(locks), 1)
        # The lock covers move's scope: this budget's active rows, id-ordered.
        self.assertIn('"categories"."budget_id"', queries[locks[0]])
        self.assertIn('"categories"."is_archived"', queries[locks[0]])
        self.assertIn('ORDER BY', queries[locks[0]])
        # The order is read exactly once, only after the rows are locked.
        self.assertEqual(len(order_reads), 1)
        self.assertLess(locks[0], order_reads[0])
        # The append lands past the current maximum (5), not at the default 0.
        self.assertEqual(category.display_order, 6)

    def test_create_lock_scope_equals_move_lock_scope(self):
        with CaptureQueriesContext(connection) as ctx:
            CategoryService.move(self.user, self.workspace.id, self.budget.id, self.a.id, 'down')
        move_locks = [q['sql'] for q in ctx.captured_queries if '"categories"' in q['sql'] and 'FOR UPDATE' in q['sql']]
        self.assertEqual(len(move_locks), 1)

        with CaptureQueriesContext(connection) as ctx:
            CategoryService.create(self.user, self.workspace.id, self.budget.id, CategoryCreate(name='C'))
        create_locks = [
            q['sql'] for q in ctx.captured_queries if '"categories"' in q['sql'] and 'FOR UPDATE' in q['sql']
        ]
        self.assertEqual(len(create_locks), 1)
        # Byte-identical lock read: same rows, same ascending-id order.
        self.assertEqual(create_locks[0], move_locks[0])


@unittest.skipUnless(shutil.which('msgfmt'), 'gettext not installed')
class TestCategoryDuplicateNameMessageLocalization(AuthMixin, APIClientMixin, TestCase):
    """Accept-Language selection for the duplicate category name message.

    Requires compiled catalogs: setUpClass compiles them via
    ``compilemessages`` (msgfmt must be on PATH - hence the class skip
    guard). Without .mo files the translated assertions fail by design.
    """

    UKRAINIAN_DETAIL = 'Категорія з назвою «food» вже існує у бюджеті General.'
    POLISH_DETAIL = 'Kategoria o nazwie „food” już istnieje w budżecie General.'

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        call_command('compilemessages', verbosity=0)

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace, name='General')
        CategoryFactory(budget=self.budget, name='Food')

    def _create_duplicate(self, accept_language: str | None) -> str:
        kwargs = {'HTTP_ACCEPT_LANGUAGE': accept_language} if accept_language else {}
        data = self.post(f'/api/budgets/{self.budget.id}/categories', {'name': 'food'}, **self.auth_headers(), **kwargs)
        self.assertStatus(400)
        self.assertEqual(data['code'], 'duplicate_name')
        return data['detail']

    def test_message_polish(self):
        """The detail renders in Polish under an Accept-Language: pl header."""
        self.assertEqual(self._create_duplicate('pl'), self.POLISH_DETAIL)

    def test_message_ukrainian(self):
        """The detail renders in Ukrainian under an Accept-Language: uk header."""
        self.assertEqual(self._create_duplicate('uk'), self.UKRAINIAN_DETAIL)

    def test_message_without_header_names_the_attempted_name(self):
        """Without an Accept-Language header the default catalog still renders the attempted name."""
        # Locale-independent: the no-header detail is gettext-translated; the
        # attempted name is the interpolated %(name)s value that survives in
        # every catalog, so pin it plus a present detail, not the English sentence.
        detail = self._create_duplicate(None)
        self.assertTrue(detail)
        self.assertIn('food', detail)

    def test_unknown_language_negotiates_like_no_header(self):
        """An unrecognized language code selects no catalog, landing where no header lands."""
        # Locale-independent: both requests negotiate to the same default,
        # asserted as a relation so it holds under any catalog.
        self.assertEqual(self._create_duplicate('xx'), self._create_duplicate(None))

    def test_rename_message_names_the_attempted_name(self):
        """The rename path reports the attempted name, here under a Polish header."""
        category = CategoryFactory(budget=self.budget, name='Transport')
        data = self.put(
            f'/api/budgets/{self.budget.id}/categories/{category.id}',
            {'name': 'FOOD'},
            **self.auth_headers(),
            HTTP_ACCEPT_LANGUAGE='pl',
        )
        self.assertStatus(400)
        self.assertEqual(data['code'], 'duplicate_name')
        self.assertEqual(data['detail'], 'Kategoria o nazwie „FOOD” już istnieje w budżecie General.')


class TestCategoryMergeAPI(AuthMixin, APIClientMixin, TestCase):
    """Merging a source category into a target moves all references, then deletes the source."""

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)
        self.target = CategoryFactory(budget=self.budget, name='Groceries')
        self.source = CategoryFactory(budget=self.budget, name='Groceries and Food')

    def _merge(self, target_id, source_id):
        return self.post(
            f'/api/budgets/{self.budget.id}/categories/{target_id}/merge',
            {'source_category_id': source_id},
            **self.auth_headers(),
        )

    def test_merge_moves_records_and_deletes_source(self):
        account = AccountFactory(workspace=self.workspace)
        moved_txn = TransactionFactory(account=account, workspace=self.workspace, category=self.source)
        kept_txn = TransactionFactory(account=account, workspace=self.workspace, category=self.target)
        moved_planned = PlannedTransactionFactory(account=account, workspace=self.workspace, category=self.source)

        data = self._merge(self.target.id, self.source.id)
        self.assertStatus(200)
        self.assertEqual(data['id'], self.target.id)

        moved_txn.refresh_from_db()
        kept_txn.refresh_from_db()
        moved_planned.refresh_from_db()
        self.assertEqual(moved_txn.category_id, self.target.id)
        self.assertEqual(kept_txn.category_id, self.target.id)
        self.assertEqual(moved_planned.category_id, self.target.id)
        self.assertFalse(Category.objects.filter(id=self.source.id).exists())

    def test_merge_moves_item_categories(self):
        account = AccountFactory(workspace=self.workspace)
        moved_txn = TransactionFactory(account=account, workspace=self.workspace, category=self.source)
        moved_item = TransactionItemFactory(transaction=moved_txn, category=self.source, line_total=Decimal('40.00'))
        moved_remainder = TransactionItemFactory(
            transaction=moved_txn, category=self.source, is_remainder=True, line_total=Decimal('30.00')
        )
        kept_item = TransactionItemFactory(transaction=moved_txn, category=self.target, line_total=Decimal('20.00'))
        inherited_item = TransactionItemFactory(transaction=moved_txn, category=None, line_total=Decimal('10.00'))

        data = self._merge(self.target.id, self.source.id)
        self.assertStatus(200)
        self.assertEqual(data['id'], self.target.id)

        moved_item.refresh_from_db()
        moved_remainder.refresh_from_db()
        kept_item.refresh_from_db()
        inherited_item.refresh_from_db()
        # Source-pointing items (user rows and remainder rows alike) follow the
        # merge; already-target and inherit (NULL) rows are untouched.
        self.assertEqual(moved_item.category_id, self.target.id)
        self.assertEqual(moved_remainder.category_id, self.target.id)
        self.assertEqual(kept_item.category_id, self.target.id)
        self.assertIsNone(inherited_item.category_id)
        self.assertFalse(Category.objects.filter(id=self.source.id).exists())

    def test_merge_moves_recurring_rules(self):
        """Recurring rules pointing at the source re-point at the target."""
        elsewhere = CategoryFactory(budget=self.budget, name='Transport')
        account = AccountFactory(workspace=self.workspace)
        moved_rule = RecurringTransactionFactory(account=account, workspace=self.workspace, category=self.source)
        kept_rule = RecurringTransactionFactory(account=account, workspace=self.workspace, category=elsewhere)

        self._merge(self.target.id, self.source.id)
        self.assertStatus(200)

        moved_rule.refresh_from_db()
        kept_rule.refresh_from_db()
        self.assertEqual(moved_rule.category_id, self.target.id)
        self.assertEqual(kept_rule.category_id, elsewhere.id)
        self.assertFalse(Category.objects.filter(id=self.source.id).exists())

    def test_merge_rewrites_bookmark_category_params(self):
        """Filter bookmarks follow the merge: the source id becomes the target id.

        Bookmark params carry no FK, so the rewrite is explicit: a shared CSV
        keeps its other ids and its other keys, a CSV holding both sides
        collapses to one target entry, every member's bookmarks are rewritten
        (the category is shared even though bookmarks are personal), and a
        budget bookmark (params is {}) is untouched.
        """
        elsewhere = CategoryFactory(budget=self.budget, name='Transport')
        other_member = UserFactory(full_name='Other Member')
        WorkspaceMemberFactory(workspace=self.workspace, user=other_member, role='member')
        shared_csv = BookmarkFactory(
            kind='transactions',
            budget=None,
            currency_code=None,
            workspace=self.workspace,
            user=self.user,
            params={'category': f'{self.source.id},{elsewhere.id}', 'account': '5'},
        )
        both_sides = BookmarkFactory(
            kind='planned',
            budget=None,
            currency_code=None,
            workspace=self.workspace,
            user=self.user,
            params={'category': f'{self.target.id},{self.source.id}'},
        )
        other_members = BookmarkFactory(
            kind='transactions',
            budget=None,
            currency_code=None,
            workspace=self.workspace,
            user=other_member,
            params={'category': str(self.source.id)},
        )
        budget_link = BookmarkFactory(budget=self.budget)

        self._merge(self.target.id, self.source.id)
        self.assertStatus(200)

        shared_csv.refresh_from_db()
        self.assertEqual(shared_csv.params['category'], f'{self.target.id},{elsewhere.id}')
        self.assertEqual(shared_csv.params['account'], '5')
        both_sides.refresh_from_db()
        self.assertEqual(both_sides.params['category'], str(self.target.id))
        other_members.refresh_from_db()
        self.assertEqual(other_members.params['category'], str(self.target.id))
        budget_link.refresh_from_db()
        self.assertEqual(budget_link.params, {})

    def test_merge_leaves_no_reference_to_the_source_anywhere(self):
        """After a merge no row anywhere refers to the source.

        One row per category-referencing table (transactions, items, planned
        transactions, recurring rules, category budgets, favorites, bookmark
        params), all pointing at the source pre-merge, plus kept rows on the
        target and on an unrelated category, which must not lose their
        category.
        """
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        currency = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')
        period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        CategoryBudget.objects.create(
            period=period,
            workspace_id=self.workspace.id,
            category=self.source,
            currency=currency,
            amount='40.00',
            created_by=self.user,
        )
        elsewhere = CategoryFactory(budget=self.budget, name='Transport')
        account = AccountFactory(workspace=self.workspace)
        moved_txn = TransactionFactory(account=account, workspace=self.workspace, category=self.source)
        moved_item = TransactionItemFactory(transaction=moved_txn, category=self.source, line_total=Decimal('40.00'))
        moved_planned = PlannedTransactionFactory(account=account, workspace=self.workspace, category=self.source)
        moved_rule = RecurringTransactionFactory(account=account, workspace=self.workspace, category=self.source)
        moved_favorite = TransactionFavoriteFactory(workspace=self.workspace, user=self.user, category=self.source)
        bookmark = BookmarkFactory(
            kind='transactions',
            budget=None,
            currency_code=None,
            workspace=self.workspace,
            user=self.user,
            params={'category': str(self.source.id)},
        )
        kept_txn = TransactionFactory(account=account, workspace=self.workspace, category=self.target)
        kept_elsewhere_txn = TransactionFactory(account=account, workspace=self.workspace, category=elsewhere)

        self._merge(self.target.id, self.source.id)
        self.assertStatus(200)

        # Query-side census: no row of any category-referencing table still
        # points at the deleted source.
        self.assertFalse(Category.objects.filter(id=self.source.id).exists())
        for model in (
            Transaction,
            TransactionItem,
            PlannedTransaction,
            RecurringTransaction,
            CategoryBudget,
            TransactionFavorite,
        ):
            self.assertFalse(model.objects.filter(category_id=self.source.id).exists())
        # And nothing that had a category lost it.
        moved_txn.refresh_from_db()
        moved_item.refresh_from_db()
        moved_planned.refresh_from_db()
        moved_rule.refresh_from_db()
        moved_favorite.refresh_from_db()
        bookmark.refresh_from_db()
        kept_txn.refresh_from_db()
        kept_elsewhere_txn.refresh_from_db()
        self.assertEqual(moved_txn.category_id, self.target.id)
        self.assertEqual(moved_item.category_id, self.target.id)
        self.assertEqual(moved_planned.category_id, self.target.id)
        self.assertEqual(moved_rule.category_id, self.target.id)
        self.assertEqual(moved_favorite.category_id, self.target.id)
        self.assertEqual(bookmark.params, {'category': str(self.target.id)})
        self.assertEqual(kept_txn.category_id, self.target.id)
        self.assertEqual(kept_elsewhere_txn.category_id, elsewhere.id)

    def test_merge_sums_planned_amounts_and_moves_unconflicted_ones(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        currency = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')
        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))

        # June: both categories plan PLN - amounts must be summed on the target.
        # July: only the source plans - the row must move to the target as-is.
        for period, category, amount in (
            (june, self.target, '100.00'),
            (june, self.source, '40.00'),
            (july, self.source, '75.00'),
        ):
            CategoryBudget.objects.create(
                period=period,
                workspace_id=self.workspace.id,
                category=category,
                currency=currency,
                amount=amount,
                created_by=self.user,
            )

        self._merge(self.target.id, self.source.id)
        self.assertStatus(200)

        june_cb = CategoryBudget.objects.get(period=june, category=self.target, currency=currency)
        july_cb = CategoryBudget.objects.get(period=july, category=self.target, currency=currency)
        self.assertEqual(june_cb.amount, Decimal('140.00'))
        self.assertEqual(july_cb.amount, Decimal('75.00'))
        self.assertFalse(CategoryBudget.objects.filter(category_id=self.source.id).exists())

    def test_merge_records_everything_the_undo_needs(self):
        """The undo record covers every moved table, the plan split, and the source state."""
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        currency = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')
        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        CategoryBudget.objects.create(
            period=june,
            workspace_id=self.workspace.id,
            category=self.target,
            currency=currency,
            amount='100.00',
            created_by=self.user,
        )
        CategoryBudget.objects.create(
            period=june,
            workspace_id=self.workspace.id,
            category=self.source,
            currency=currency,
            amount='40.00',
            created_by=self.user,
        )
        july_source_cb = CategoryBudget.objects.create(
            period=july,
            workspace_id=self.workspace.id,
            category=self.source,
            currency=currency,
            amount='75.00',
            created_by=self.user,
        )
        account = AccountFactory(workspace=self.workspace)
        moved_txn = TransactionFactory(account=account, workspace=self.workspace, category=self.source)
        moved_item = TransactionItemFactory(transaction=moved_txn, category=self.source, line_total=Decimal('40.00'))
        moved_planned = PlannedTransactionFactory(account=account, workspace=self.workspace, category=self.source)
        moved_rule = RecurringTransactionFactory(account=account, workspace=self.workspace, category=self.source)
        moved_favorite = TransactionFavoriteFactory(workspace=self.workspace, user=self.user, category=self.source)
        bookmark = BookmarkFactory(
            kind='transactions',
            budget=None,
            currency_code=None,
            workspace=self.workspace,
            user=self.user,
            params={'category': f'{self.source.id},77', 'account': '5'},
        )
        collapsed_bookmark = BookmarkFactory(
            kind='planned',
            budget=None,
            currency_code=None,
            workspace=self.workspace,
            user=self.user,
            params={'category': f'{self.target.id},{self.source.id}'},
        )

        data = self._merge(self.target.id, self.source.id)
        self.assertStatus(200)

        record = CategoryMerge.objects.get(id=data['merge_id'])
        self.assertEqual(record.source_name, 'Groceries and Food')
        self.assertFalse(record.source_archived)
        self.assertEqual(record.target_id, self.target.id)
        self.assertEqual(record.merged_by_id, self.user.id)
        self.assertEqual(record.moved_ids['transactions'], [moved_txn.id])
        self.assertEqual(record.moved_ids['items'], [moved_item.id])
        self.assertEqual(record.moved_ids['planned_transactions'], [moved_planned.id])
        self.assertEqual(record.moved_ids['recurring_rules'], [moved_rule.id])
        self.assertEqual(record.moved_ids['favorites'], [moved_favorite.id])
        # The bookmark entries carry the pre-merge params values: the CSV
        # holding both sides collapsed on the target, and only the recorded
        # value can restore it byte-exactly.
        self.assertEqual(
            sorted(record.moved_ids['bookmarks'], key=lambda entry: entry['id']),
            sorted(
                [
                    {'id': bookmark.id, 'category': f'{self.source.id},77'},
                    {'id': collapsed_bookmark.id, 'category': f'{self.target.id},{self.source.id}'},
                ],
                key=lambda entry: entry['id'],
            ),
        )
        self.assertEqual(
            record.summed_plans,
            [
                {
                    'period_id': june.id,
                    'currency_id': currency.id,
                    'source_amount': '40.00',
                    'target_amount_before': '100.00',
                }
            ],
        )
        self.assertEqual(record.moved_plan_ids, [july_source_cb.id])

    def test_merge_into_itself_returns_400(self):
        self._merge(self.target.id, self.target.id)
        self.assertStatus(400)
        self.assertTrue(Category.objects.filter(id=self.target.id).exists())

    def test_merge_source_from_other_budget_returns_404(self):
        other_budget = BudgetFactory(workspace=self.workspace)
        foreign = CategoryFactory(budget=other_budget, name='Foreign')
        self._merge(self.target.id, foreign.id)
        self.assertStatus(404)
        self.assertTrue(Category.objects.filter(id=foreign.id).exists())

    def test_merge_source_from_other_workspace_returns_404(self):
        foreign = CategoryFactory()
        self._merge(self.target.id, foreign.id)
        self.assertStatus(404)
        self.assertTrue(Category.objects.filter(id=foreign.id).exists())

    def test_merge_nonexistent_source_returns_404(self):
        self._merge(self.target.id, 999999)
        self.assertStatus(404)


class TestCategoryMergeUndoAPI(AuthMixin, APIClientMixin, TestCase):
    """Undoing a merge restores every row and plan the merge moved."""

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)
        self.target = CategoryFactory(budget=self.budget, name='Groceries')
        self.source = CategoryFactory(budget=self.budget, name='Groceries and Food')

    def _merge(self, target_id, source_id):
        return self.post(
            f'/api/budgets/{self.budget.id}/categories/{target_id}/merge',
            {'source_category_id': source_id},
            **self.auth_headers(),
        )

    def _undo(self, merge_id):
        return self.post(
            f'/api/budgets/{self.budget.id}/categories/merges/{merge_id}/undo',
            {},
            **self.auth_headers(),
        )

    def _snapshot_moved_rows(self):
        """Full rows of every category-FK table, keyed by id (undo comparison).

        CategoryBudget rows are asserted field-by-field instead: the merge
        stamps the summed/moved plan rows' audit fields and undo recreates
        the summed source row under a new id.
        """
        return {
            model: {row['id']: row for row in model.objects.values()}
            for model in (Transaction, TransactionItem, PlannedTransaction, RecurringTransaction, TransactionFavorite)
        }

    def _assert_rows_restored(self, snapshot, old_source_id, new_source_id):
        """Every snapshotted row is back, byte-identical except the category FK.

        Ids that pointed at the deleted source must point at its recreation;
        every other field compares equal, since both the merge and the undo
        re-point rows with bare .update() calls that touch nothing else.
        """
        for model, before_rows in snapshot.items():
            for row_id, before in before_rows.items():
                after = model.objects.filter(id=row_id).values().first()
                self.assertIsNotNone(after, f'{model.__name__} {row_id} vanished since the snapshot')
                for field, value in before.items():
                    if field == 'category_id' and value == old_source_id:
                        self.assertEqual(after[field], new_source_id, f'{model.__name__} {row_id}.{field}')
                    else:
                        self.assertEqual(after[field], value, f'{model.__name__} {row_id}.{field}')

    def test_merge_then_undo_restores_every_row_and_plan(self):
        """Undo returns every row and plan to its pre-merge state.

        One row per category-referencing table (transactions, items, planned
        transactions, recurring rules, favorites) plus a rewritten bookmark
        CSV, a summed plan pair, and a moved plan row; the snapshot taken
        before the merge compares equal after the undo, except the source
        category's new id (and the recreated summed plan row's new id).
        """
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        currency = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')
        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        june_target_cb = CategoryBudget.objects.create(
            period=june,
            workspace_id=self.workspace.id,
            category=self.target,
            currency=currency,
            amount='100.00',
            created_by=self.user,
        )
        june_source_cb = CategoryBudget.objects.create(
            period=june,
            workspace_id=self.workspace.id,
            category=self.source,
            currency=currency,
            amount='40.00',
            created_by=self.user,
        )
        july_source_cb = CategoryBudget.objects.create(
            period=july,
            workspace_id=self.workspace.id,
            category=self.source,
            currency=currency,
            amount='75.00',
            created_by=self.user,
        )
        elsewhere = CategoryFactory(budget=self.budget, name='Transport')
        account = AccountFactory(workspace=self.workspace)
        moved_txn = TransactionFactory(account=account, workspace=self.workspace, category=self.source)
        TransactionItemFactory(transaction=moved_txn, category=self.source, line_total=Decimal('40.00'))
        PlannedTransactionFactory(account=account, workspace=self.workspace, category=self.source)
        RecurringTransactionFactory(account=account, workspace=self.workspace, category=self.source)
        TransactionFavoriteFactory(workspace=self.workspace, user=self.user, category=self.source)
        bookmark = BookmarkFactory(
            kind='transactions',
            budget=None,
            currency_code=None,
            workspace=self.workspace,
            user=self.user,
            params={'category': f'{self.source.id},{elsewhere.id}', 'account': '5'},
        )
        kept_txn = TransactionFactory(account=account, workspace=self.workspace, category=self.target)

        snapshot = self._snapshot_moved_rows()
        bookmark_params_before = dict(bookmark.params)

        data = self._merge(self.target.id, self.source.id)
        self.assertStatus(200)
        merge_id = data['merge_id']

        data = self._undo(merge_id)
        self.assertStatus(200)
        restored_id = data['id']

        self.assertNotEqual(restored_id, self.source.id)
        self.assertEqual(data['name'], 'Groceries and Food')
        self.assertFalse(data['is_archived'])
        self.assertEqual(data['budget_id'], self.budget.id)

        self._assert_rows_restored(snapshot, self.source.id, restored_id)
        moved_txn.refresh_from_db()
        self.assertEqual(moved_txn.category_id, restored_id)
        kept_txn.refresh_from_db()
        self.assertEqual(kept_txn.category_id, self.target.id)
        self.assertTrue(Category.objects.filter(id=restored_id, name='Groceries and Food').exists())

        bookmark.refresh_from_db()
        self.assertEqual(bookmark.params, bookmark_params_before)

        # Plans: the summed pair split back to the original amounts, the
        # moved row returned in place (same id, new category).
        june_target_cb.refresh_from_db()
        self.assertEqual(june_target_cb.amount, Decimal('100.00'))
        self.assertFalse(CategoryBudget.objects.filter(id=june_source_cb.id).exists())
        restored_plan = CategoryBudget.objects.get(period=june, category_id=restored_id, currency=currency)
        self.assertEqual(restored_plan.amount, Decimal('40.00'))
        july_source_cb.refresh_from_db()
        self.assertEqual(july_source_cb.category_id, restored_id)
        self.assertEqual(july_source_cb.amount, Decimal('75.00'))

        # The record is consumed by a successful undo.
        self.assertFalse(CategoryMerge.objects.exists())

    def test_undo_recreates_source_with_old_name_and_archived_flag(self):
        self.source.is_archived = True
        self.source.save(update_fields=['is_archived'])

        data = self._merge(self.target.id, self.source.id)
        self.assertStatus(200)
        merge_id = data['merge_id']

        data = self._undo(merge_id)
        self.assertStatus(200)
        self.assertNotEqual(data['id'], self.source.id)
        self.assertEqual(data['name'], 'Groceries and Food')
        self.assertTrue(data['is_archived'])

    def test_undo_after_24_hours_returns_400_and_is_not_consumed(self):
        account = AccountFactory(workspace=self.workspace)
        moved_txn = TransactionFactory(account=account, workspace=self.workspace, category=self.source)
        data = self._merge(self.target.id, self.source.id)
        self.assertStatus(200)
        merge_id = data['merge_id']

        record = CategoryMerge.objects.get(id=merge_id)
        with mock.patch('django.utils.timezone.now', return_value=record.undoable_until + timedelta(seconds=1)):
            data = self._undo(merge_id)
        self.assertStatus(400)
        self.assertEqual(data['code'], 'merge_undo_expired')
        # A refused undo leaves the record and the merged state untouched.
        self.assertTrue(CategoryMerge.objects.filter(id=merge_id).exists())
        moved_txn.refresh_from_db()
        self.assertEqual(moved_txn.category_id, self.target.id)

    def test_undo_at_the_24_hour_boundary_still_allowed(self):
        data = self._merge(self.target.id, self.source.id)
        self.assertStatus(200)
        merge_id = data['merge_id']
        record = CategoryMerge.objects.get(id=merge_id)
        with mock.patch('django.utils.timezone.now', return_value=record.undoable_until):
            data = self._undo(merge_id)
        self.assertStatus(200)

    def test_double_undo_of_the_same_record_second_returns_404(self):
        """Two overlapping undos of one record collapse to 404 for the loser.

        The record row is read under a lock, so a concurrent undo of the
        same record waits; after the winner commits (source recreated,
        record deleted), the loser's locked read re-evaluates to nothing
        and takes the clean merge-not-found path - no half-applied second
        undo (Task 7).
        """
        account = AccountFactory(workspace=self.workspace)
        moved_txn = TransactionFactory(account=account, workspace=self.workspace, category=self.source)
        data = self._merge(self.target.id, self.source.id)
        self.assertStatus(200)
        merge_id = data['merge_id']

        data = self._undo(merge_id)
        self.assertStatus(200)
        restored_id = data['id']

        data = self._undo(merge_id)
        self.assertStatus(404)
        self.assertEqual(data['code'], 'merge_not_found')

        # The winner's undo stands untouched; the loser changed nothing.
        moved_txn.refresh_from_db()
        self.assertEqual(moved_txn.category_id, restored_id)
        self.assertTrue(Category.objects.filter(id=restored_id, name='Groceries and Food').exists())
        self.assertFalse(CategoryMerge.objects.exists())

    def test_undo_with_source_name_taken_returns_400_duplicate_name(self):
        data = self._merge(self.target.id, self.source.id)
        self.assertStatus(200)
        merge_id = data['merge_id']
        CategoryFactory(budget=self.budget, name='groceries and food')  # case-insensitive clash

        data = self._undo(merge_id)
        self.assertStatus(400)
        # Locale-independent: the detail is translated per request, so the code is the contract.
        self.assertEqual(data['code'], 'duplicate_name')
        self.assertTrue(CategoryMerge.objects.filter(id=merge_id).exists())

    def test_undo_name_collision_past_the_check_savepoint_guard_returns_400(self):
        """A collision slipping past the duplicate check still 400s, never 500s.

        Two different records can carry one source_name (merge A->B, create
        a new A, merge the new A into C), and overlapping undos of those
        records serialize on different locks - the duplicate check cannot
        see the other undo's uncommitted recreation. The unique constraint
        is the real guard: the create runs under a savepoint and its
        violation is converted to the same duplicate-name 400, with the
        record and the moved rows untouched (Task 7). The check is patched
        out to reach the create with the conflicting name already live -
        the state the real race's winner produces under READ COMMITTED.
        """
        account = AccountFactory(workspace=self.workspace)
        moved_txn = TransactionFactory(account=account, workspace=self.workspace, category=self.source)
        data = self._merge(self.target.id, self.source.id)
        self.assertStatus(200)
        merge_id = data['merge_id']
        CategoryFactory(budget=self.budget, name='groceries and food')  # the other undo's recreation, live

        with mock.patch.object(CategoryService, '_check_ci_duplicate'):
            data = self._undo(merge_id)

        self.assertStatus(400)
        # Locale-independent: the detail is translated per request, so the code is the contract.
        self.assertEqual(data['code'], 'duplicate_name')

        # The guard's savepoint rollback left no partial state: the record
        # survives, the merged rows stay merged, and only the factory-made
        # clash carries the name.
        self.assertTrue(CategoryMerge.objects.filter(id=merge_id).exists())
        moved_txn.refresh_from_db()
        self.assertEqual(moved_txn.category_id, self.target.id)
        self.assertEqual(Category.objects.filter(budget=self.budget, name__iexact='Groceries and Food').count(), 1)

    def test_undo_skips_rows_deleted_since_and_keeps_edits_except_category(self):
        account = AccountFactory(workspace=self.workspace)
        deleted_txn = TransactionFactory(
            account=account, workspace=self.workspace, category=self.source, description='gone'
        )
        edited_txn = TransactionFactory(
            account=account, workspace=self.workspace, category=self.source, description='before'
        )
        moved_planned = PlannedTransactionFactory(account=account, workspace=self.workspace, category=self.source)

        data = self._merge(self.target.id, self.source.id)
        self.assertStatus(200)
        merge_id = data['merge_id']

        deleted_txn.delete()
        edited_txn.description = 'edited after the merge'
        edited_txn.save(update_fields=['description'])

        data = self._undo(merge_id)
        self.assertStatus(200)

        self.assertFalse(Transaction.objects.filter(id=deleted_txn.id).exists())
        edited_txn.refresh_from_db()
        self.assertEqual(edited_txn.description, 'edited after the merge')
        self.assertEqual(edited_txn.category_id, data['id'])
        moved_planned.refresh_from_db()
        self.assertEqual(moved_planned.category_id, data['id'])

    def test_undo_skips_deleted_summed_plan_target_row(self):
        """A summed plan's target row deleted since the merge stays deleted.

        The source side is still recreated (the merge deleted it, not the
        user); the target row the user removed is not brought back.
        """
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        currency = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')
        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        CategoryBudget.objects.create(
            period=june,
            workspace_id=self.workspace.id,
            category=self.target,
            currency=currency,
            amount='100.00',
            created_by=self.user,
        )
        CategoryBudget.objects.create(
            period=june,
            workspace_id=self.workspace.id,
            category=self.source,
            currency=currency,
            amount='40.00',
            created_by=self.user,
        )

        data = self._merge(self.target.id, self.source.id)
        self.assertStatus(200)
        merge_id = data['merge_id']
        CategoryBudget.objects.filter(period=june, category=self.target).delete()

        data = self._undo(merge_id)
        self.assertStatus(200)
        restored_id = data['id']
        self.assertTrue(CategoryBudget.objects.filter(period=june, category_id=restored_id).exists())
        self.assertFalse(CategoryBudget.objects.filter(period=june, category_id=self.target.id).exists())

    def test_undo_nonexistent_record_returns_404(self):
        self._undo(999999)
        self.assertStatus(404)

    def test_undo_record_from_other_budget_returns_404(self):
        other_budget = BudgetFactory(workspace=self.workspace)
        other_target = CategoryFactory(budget=other_budget, name='Hobbies')
        other_source = CategoryFactory(budget=other_budget, name='Crafts')
        data = self.post(
            f'/api/budgets/{other_budget.id}/categories/{other_target.id}/merge',
            {'source_category_id': other_source.id},
            **self.auth_headers(),
        )
        self.assertStatus(200)

        self._undo(data['merge_id'])
        self.assertStatus(404)
        self.assertTrue(CategoryMerge.objects.filter(id=data['merge_id']).exists())

    def test_undo_record_from_other_workspace_returns_404(self):
        foreign_record = CategoryMergeFactory()  # its own workspace via the budget chain

        self._undo(foreign_record.id)
        self.assertStatus(404)
        self.assertTrue(CategoryMerge.objects.filter(id=foreign_record.id).exists())


class TestCategoryMergeUndoAsViewer(AuthMixin, APIClientMixin, TestCase):
    """Undo writes are WRITE_ROLES-gated; the listing is not gated."""

    user_role = 'viewer'

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)
        self.target = CategoryFactory(budget=self.budget, name='Groceries')

    def test_viewer_cannot_undo(self):
        record = CategoryMergeFactory(workspace=self.workspace, budget=self.budget, target=self.target)
        self.post(
            f'/api/budgets/{self.budget.id}/categories/merges/{record.id}/undo',
            {},
            **self.auth_headers(),
        )
        self.assertStatus(403)
        self.assertTrue(CategoryMerge.objects.filter(id=record.id).exists())

    def test_viewer_can_list(self):
        CategoryMergeFactory(workspace=self.workspace, budget=self.budget, target=self.target)
        self.get(f'/api/budgets/{self.budget.id}/categories/{self.target.id}/merges', **self.auth_headers())
        self.assertStatus(200)


class TestCategoryMergeListAPI(AuthMixin, APIClientMixin, TestCase):
    """GET merges lists the undoable merges into a category, newest first."""

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)
        self.target = CategoryFactory(budget=self.budget, name='Groceries')

    def _list(self, category_id):
        return self.get(f'/api/budgets/{self.budget.id}/categories/{category_id}/merges', **self.auth_headers())

    def test_lists_only_merges_into_the_category_with_window_fields(self):
        record = CategoryMergeFactory(workspace=self.workspace, budget=self.budget, target=self.target)
        other_target = CategoryFactory(budget=self.budget, name='Elsewhere')
        CategoryMergeFactory(workspace=self.workspace, budget=self.budget, target=other_target)

        data = self._list(self.target.id)
        self.assertStatus(200)
        self.assertEqual([item['id'] for item in data], [record.id])
        self.assertEqual(data[0]['source_name'], record.source_name)
        # Postgres rounds stored microseconds, so exact-timestamp equality
        # against the wire is flaky; the window math is the contract.
        wire_merged_at = datetime.fromisoformat(data[0]['merged_at'])
        wire_until = datetime.fromisoformat(data[0]['undoable_until'])
        self.assertEqual(wire_until - wire_merged_at, MERGE_UNDO_WINDOW)

    def test_lists_newest_first(self):
        older = CategoryMergeFactory(
            workspace=self.workspace,
            budget=self.budget,
            target=self.target,
            merged_at=timezone.now() - timedelta(hours=2),
        )
        newer = CategoryMergeFactory(workspace=self.workspace, budget=self.budget, target=self.target)

        data = self._list(self.target.id)
        self.assertStatus(200)
        self.assertEqual([item['id'] for item in data], [newer.id, older.id])

    def test_past_window_merges_are_not_listed(self):
        CategoryMergeFactory(
            workspace=self.workspace,
            budget=self.budget,
            target=self.target,
            merged_at=timezone.now() - timedelta(hours=25),
        )

        data = self._list(self.target.id)
        self.assertStatus(200)
        self.assertEqual(data, [])

    def test_category_from_other_budget_returns_404(self):
        other_budget = BudgetFactory(workspace=self.workspace)
        foreign = CategoryFactory(budget=other_budget, name='Foreign')
        self._list(foreign.id)
        self.assertStatus(404)

    def test_category_from_other_workspace_returns_404(self):
        foreign = CategoryFactory()
        self._list(foreign.id)
        self.assertStatus(404)

    def test_nonexistent_category_returns_404(self):
        self._list(999999)
        self.assertStatus(404)


class TestCategoryMergeCleanup(TestCase):
    """The beat task deletes records past the undo window (direct call, time control)."""

    def test_deletes_records_past_the_window_and_keeps_fresh_ones(self):
        old = CategoryMergeFactory(merged_at=timezone.now() - timedelta(hours=25))
        fresh = CategoryMergeFactory()

        deleted = cleanup_category_merges()

        self.assertEqual(deleted, 1)
        self.assertFalse(CategoryMerge.objects.filter(id=old.id).exists())
        self.assertTrue(CategoryMerge.objects.filter(id=fresh.id).exists())

    def test_record_just_inside_the_window_survives(self):
        """The cleanup cutoff is strict, so a record inside the window stays.

        The margin is a minute, not an exact boundary value: Postgres rounds
        stored microseconds down, which would push an exact-value pin past
        the cutoff.
        """
        boundary = CategoryMergeFactory(merged_at=timezone.now() - MERGE_UNDO_WINDOW + timedelta(minutes=1))

        cleanup_category_merges()

        self.assertTrue(CategoryMerge.objects.filter(id=boundary.id).exists())

    def test_empty_sweep_returns_zero(self):
        self.assertEqual(cleanup_category_merges(), 0)


class TestCategoryMergeBeatConfig(TestCase):
    """Beat schedule and task registration for the cleanup task."""

    def test_beat_schedule_contains_cleanup_entry(self):
        self.assertIn('cleanup-category-merges', settings.CELERY_BEAT_SCHEDULE)
        entry = settings.CELERY_BEAT_SCHEDULE['cleanup-category-merges']
        self.assertEqual(entry['task'], 'categories.tasks.cleanup_category_merges')
        self.assertIsInstance(entry['schedule'], crontab)

    def test_beat_entry_runs_daily_at_00_30(self):
        schedule = settings.CELERY_BEAT_SCHEDULE['cleanup-category-merges']['schedule']
        self.assertEqual(schedule.minute, {30})  # celery crontab stores sets
        self.assertEqual(schedule.hour, {0})

    def test_task_name_matches_schedule_entry(self):
        self.assertEqual(cleanup_category_merges.name, 'categories.tasks.cleanup_category_merges')


class TestCategoryMergePreviewAPI(AuthMixin, APIClientMixin, TestCase):
    """GET merge-preview reports exactly what POST merge then changes.

    The counts are the rows the merge re-points, the plan lines mirror its
    sum-or-move loop; validation matches the merge (same budget, never
    itself) and the query count stays constant whatever the plan size.
    """

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)
        self.target = CategoryFactory(budget=self.budget, name='Groceries')
        self.source = CategoryFactory(budget=self.budget, name='Groceries and Food')

    def _preview(self, source_id, into_id):
        return self.get(
            f'/api/budgets/{self.budget.id}/categories/{source_id}/merge-preview?into={into_id}',
            **self.auth_headers(),
        )

    def _merge(self, target_id, source_id):
        return self.post(
            f'/api/budgets/{self.budget.id}/categories/{target_id}/merge',
            {'source_category_id': source_id},
            **self.auth_headers(),
        )

    def _target_counts(self):
        """Rows pointing at the target, split the way the preview counts them."""
        return {
            'transactions': Transaction.objects.filter(category=self.target).count(),
            'items': TransactionItem.objects.filter(category=self.target).count(),
            'pending': PlannedTransaction.objects.filter(category=self.target, status='pending').count(),
            'done': PlannedTransaction.objects.filter(category=self.target, status='done').count(),
            'recurring': RecurringTransaction.objects.filter(category=self.target).count(),
        }

    def _create_periods(self, count, first_month=1):
        """Materialize `count` distinct periods of the budget.

        Created up front so copy-forward (a later period inherits the
        previous period's plan) runs while the plans are still empty and
        copies nothing - the query-count test then inserts its own plan
        rows without colliding on (period, category, currency).
        """
        return [
            PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, first_month + index, 15))
            for index in range(count)
        ]

    def _create_plan_rows(self, periods, currency):
        """One source + one target planned amount on each of the given periods."""
        for period in periods:
            for category in (self.source, self.target):
                CategoryBudget.objects.create(
                    period=period,
                    workspace_id=self.workspace.id,
                    category=category,
                    currency=currency,
                    amount='10.00',
                    created_by=self.user,
                )

    def test_preview_equals_what_the_merge_then_changes(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        currency = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')
        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        account = AccountFactory(workspace=self.workspace)

        # Source rows the preview must count and the merge must move:
        # three transactions, three items, two pending and one done plan,
        # one recurring rule.
        for _ in range(3):
            moved = TransactionFactory(account=account, workspace=self.workspace, category=self.source)
            TransactionItemFactory(transaction=moved, category=self.source, line_total=Decimal('10.00'))
        PlannedTransactionFactory(account=account, workspace=self.workspace, category=self.source)
        PlannedTransactionFactory(account=account, workspace=self.workspace, category=self.source)
        PlannedTransactionFactory(account=account, workspace=self.workspace, category=self.source, status='done')
        RecurringTransactionFactory(account=account, workspace=self.workspace, category=self.source)

        # Kept rows already on the target: never counted by the preview,
        # never moved by the merge - they make "counts equal moved rows"
        # observable rather than trivially true.
        kept_txn = TransactionFactory(account=account, workspace=self.workspace, category=self.target)
        TransactionItemFactory(transaction=kept_txn, category=self.target, line_total=Decimal('50.00'))
        PlannedTransactionFactory(account=account, workspace=self.workspace, category=self.target)
        RecurringTransactionFactory(account=account, workspace=self.workspace, category=self.target)

        # June: both categories plan PLN - the merge sums 40 + 100 = 140.
        # July: only the source plans - the merge moves the row (75).
        for period, category, amount in (
            (june, self.source, '40.00'),
            (june, self.target, '100.00'),
            (july, self.source, '75.00'),
        ):
            CategoryBudget.objects.create(
                period=period,
                workspace_id=self.workspace.id,
                category=category,
                currency=currency,
                amount=amount,
                created_by=self.user,
            )

        before = self._target_counts()
        data = self._preview(self.source.id, self.target.id)
        self.assertStatus(200)
        self.assertEqual(data['transactions_count'], 3)
        self.assertEqual(data['items_count'], 3)
        self.assertEqual(data['pending_planned_count'], 2)
        self.assertEqual(data['done_planned_count'], 1)
        self.assertEqual(data['recurring_count'], 1)
        self.assertEqual(
            data['plan_lines'],
            [
                {
                    'period_name': july.name,
                    'currency_code': 'PLN',
                    'source_amount': '75.00',
                    'target_amount': '0.00',
                    'total_amount': '75.00',
                },
                {
                    'period_name': june.name,
                    'currency_code': 'PLN',
                    'source_amount': '40.00',
                    'target_amount': '100.00',
                    'total_amount': '140.00',
                },
            ],
        )

        self._merge(self.target.id, self.source.id)
        self.assertStatus(200)
        self.assertFalse(Category.objects.filter(id=self.source.id).exists())

        # The preview's counts were the rows that moved onto the target:
        # each per-model total grew by exactly the previewed number, kept
        # rows included.
        after = self._target_counts()
        self.assertEqual(after['transactions'], before['transactions'] + data['transactions_count'])
        self.assertEqual(after['items'], before['items'] + data['items_count'])
        self.assertEqual(after['pending'], before['pending'] + data['pending_planned_count'])
        self.assertEqual(after['done'], before['done'] + data['done_planned_count'])
        self.assertEqual(after['recurring'], before['recurring'] + data['recurring_count'])
        # And every plan line's total equals the merged CategoryBudget amount.
        june_cb = CategoryBudget.objects.get(period=june, category=self.target, currency=currency)
        july_cb = CategoryBudget.objects.get(period=july, category=self.target, currency=currency)
        self.assertEqual(str(july_cb.amount), data['plan_lines'][0]['total_amount'])
        self.assertEqual(str(june_cb.amount), data['plan_lines'][1]['total_amount'])

    def test_preview_into_itself_returns_400(self):
        data = self._preview(self.target.id, self.target.id)
        self.assertStatus(400)
        # Locale-independent: the detail is translated per request, so the code is the contract.
        self.assertEqual(data['code'], 'merge_self')
        self.assertTrue(Category.objects.filter(id=self.target.id).exists())

    def test_preview_target_from_other_budget_returns_404(self):
        other_budget = BudgetFactory(workspace=self.workspace)
        foreign = CategoryFactory(budget=other_budget, name='Foreign')
        self._preview(self.source.id, foreign.id)
        self.assertStatus(404)

    def test_preview_target_from_other_workspace_returns_404(self):
        foreign = CategoryFactory()
        self._preview(self.source.id, foreign.id)
        self.assertStatus(404)

    def test_preview_source_from_other_workspace_returns_404(self):
        foreign = CategoryFactory()
        self._preview(foreign.id, self.target.id)
        self.assertStatus(404)

    def test_preview_nonexistent_target_returns_404(self):
        self._preview(self.source.id, 999999)
        self.assertStatus(404)

    def test_preview_query_count_is_constant_in_plan_size(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        currency = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')
        periods = self._create_periods(6)

        self._create_plan_rows(periods[:1], currency)
        with CaptureQueriesContext(connection) as small:
            self._preview(self.source.id, self.target.id)
        self.assertStatus(200)

        self._create_plan_rows(periods[1:], currency)  # plan lines 1 -> 6, plan rows 2 -> 12
        with CaptureQueriesContext(connection) as large:
            self._preview(self.source.id, self.target.id)
        self.assertStatus(200)

        # Fixed query budget (auth + five counts + one plan query): the
        # two-run comparison pins the invariance, not an absolute number -
        # auth and middleware queries change independently of this code.
        self.assertGreaterEqual(len(small.captured_queries), 6)
        self.assertEqual(len(small.captured_queries), len(large.captured_queries))


class TestCategoryUsageAPI(AuthMixin, APIClientMixin, TestCase):
    """GET usage feeds the delete sheet: the five counts plus planned amounts."""

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)
        self.category = CategoryFactory(budget=self.budget, name='Food')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        self.currency = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')

    def _usage(self, category_id):
        return self.get(f'/api/budgets/{self.budget.id}/categories/{category_id}/usage', **self.auth_headers())

    def _plan(self, period, category, amount):
        return CategoryBudget.objects.create(
            period=period,
            workspace_id=self.workspace.id,
            category=category,
            currency=self.currency,
            amount=amount,
            created_by=self.user,
        )

    def test_usage_counts_and_plans_for_the_delete_sheet(self):
        june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        account = AccountFactory(workspace=self.workspace)

        for _ in range(2):
            trans = TransactionFactory(account=account, workspace=self.workspace, category=self.category)
            TransactionItemFactory(transaction=trans, category=self.category, line_total=Decimal('10.00'))
        PlannedTransactionFactory(account=account, workspace=self.workspace, category=self.category)
        PlannedTransactionFactory(account=account, workspace=self.workspace, category=self.category, status='done')
        RecurringTransactionFactory(account=account, workspace=self.workspace, category=self.category)
        self._plan(june, self.category, '40.00')
        self._plan(july, self.category, '75.00')

        # An unrelated category's rows never enter the numbers.
        elsewhere = CategoryFactory(budget=self.budget, name='Transport')
        TransactionFactory(account=account, workspace=self.workspace, category=elsewhere)
        self._plan(june, elsewhere, '999.00')

        data = self._usage(self.category.id)
        self.assertStatus(200)
        self.assertEqual(data['transactions_count'], 2)
        self.assertEqual(data['items_count'], 2)
        self.assertEqual(data['pending_planned_count'], 1)
        self.assertEqual(data['done_planned_count'], 1)
        self.assertEqual(data['recurring_count'], 1)
        # Newest period first, then currency code.
        self.assertEqual(
            data['plans'],
            [
                {'period_name': july.name, 'currency_code': 'PLN', 'amount': '75.00'},
                {'period_name': june.name, 'currency_code': 'PLN', 'amount': '40.00'},
            ],
        )

    def test_usage_empty_category_has_zero_counts_and_no_plans(self):
        data = self._usage(self.category.id)
        self.assertStatus(200)
        self.assertEqual(data['transactions_count'], 0)
        self.assertEqual(data['items_count'], 0)
        self.assertEqual(data['pending_planned_count'], 0)
        self.assertEqual(data['done_planned_count'], 0)
        self.assertEqual(data['recurring_count'], 0)
        self.assertEqual(data['plans'], [])

    def test_usage_from_other_budget_returns_404(self):
        other_budget = BudgetFactory(workspace=self.workspace)
        foreign = CategoryFactory(budget=other_budget, name='Foreign')
        self._usage(foreign.id)
        self.assertStatus(404)

    def test_usage_from_other_workspace_returns_404(self):
        foreign = CategoryFactory()
        self._usage(foreign.id)
        self.assertStatus(404)

    def test_usage_nonexistent_category_returns_404(self):
        self._usage(999999)
        self.assertStatus(404)


class TestCategoryDeleteItemInheritance(AuthMixin, APIClientMixin, TestCase):
    """Deleting a category SET_NULLs item categories - NULL means inherit."""

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)
        self.food = CategoryFactory(budget=self.budget, name='Food')
        self.household = CategoryFactory(budget=self.budget, name='Household')
        self.period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))

    def test_deleted_category_items_fall_back_to_inherit(self):
        account = AccountFactory(workspace=self.workspace)
        trans = TransactionFactory(
            account=account,
            workspace=self.workspace,
            category=self.food,
            amount=Decimal('100.00'),
            date=date(2026, 6, 15),
        )
        # Explicit item category, same budget as the transaction's.
        item = TransactionItemFactory(transaction=trans, category=self.household, line_total=Decimal('100.00'))

        self.delete(f'/api/budgets/{self.budget.id}/categories/{self.household.id}', **self.auth_headers())
        self.assertStatus(204)

        # FK SET_NULL: the explicit item category is gone, so the item inherits
        # the transaction's category (NULL = inherit). The transaction
        # itself keeps its own category.
        item.refresh_from_db()
        trans.refresh_from_db()
        self.assertIsNone(item.category_id)
        self.assertEqual(trans.category_id, self.food.id)

        # Effective category = Coalesce(item.category, tx.category) -> Food, so
        # the item's total still attributes to Food in budget actuals. This is
        # deliberately implementation-agnostic: before Task 4 the summary sums
        # transaction rows via tx.category (Food, 100.00); after Task 4 it sums
        # items via the Coalesce (same result, because the item carries the
        # full transaction amount).
        summary = ReportService.get_budget_summary(self.workspace.id, self.budget.id, self.period.id)
        food_rows = [row for row in summary['items'] if row['category_id'] == self.food.id]
        self.assertEqual(len(food_rows), 1)
        self.assertEqual(food_rows[0]['actual'], Decimal('100.00'))


class TestCategoryDeleteBookmarkParams(AuthMixin, APIClientMixin, TestCase):
    """Deleting a category rewrites the filter bookmarks that pointed at it.

    Bookmark params hold the category as an id CSV rather than an FK, so
    delete cleans it up explicitly: a shared CSV keeps its other ids and
    keys, and a key left empty drops from params entirely (an empty CSV
    would narrow the restored page filter to nothing).
    """

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)
        self.category = CategoryFactory(budget=self.budget, name='Food')

    def _filter_bookmark(self, params):
        return BookmarkFactory(
            kind='transactions',
            budget=None,
            currency_code=None,
            workspace=self.workspace,
            user=self.user,
            params=params,
        )

    def test_delete_removes_id_from_shared_csv(self):
        elsewhere = CategoryFactory(budget=self.budget, name='Transport')
        bookmark = self._filter_bookmark({'category': f'{self.category.id},{elsewhere.id}', 'account': '5'})

        self.delete(f'/api/budgets/{self.budget.id}/categories/{self.category.id}', **self.auth_headers())
        self.assertStatus(204)

        bookmark.refresh_from_db()
        self.assertEqual(bookmark.params['category'], str(elsewhere.id))
        self.assertEqual(bookmark.params['account'], '5')

    def test_delete_drops_empty_category_key_entirely(self):
        bookmark = self._filter_bookmark({'category': str(self.category.id)})

        self.delete(f'/api/budgets/{self.budget.id}/categories/{self.category.id}', **self.auth_headers())
        self.assertStatus(204)

        bookmark.refresh_from_db()
        self.assertNotIn('category', bookmark.params)
        self.assertEqual(bookmark.params, {})


class TestWorkspaceCategoriesAPI(AuthMixin, APIClientMixin, TestCase):
    """Workspace-wide category listing at /budgets/categories (cross-budget filters)."""

    def setUp(self):
        super().setUp()
        self.budget_a = BudgetFactory(workspace=self.workspace)
        self.budget_b = BudgetFactory(workspace=self.workspace)

    def test_lists_categories_across_budgets(self):
        CategoryFactory(budget=self.budget_a, name='Food')
        CategoryFactory(budget=self.budget_b, name='Travel')

        data = self.get('/api/budgets/categories', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(
            {(c['name'], c['budget_id']) for c in data},
            {('Food', self.budget_a.id), ('Travel', self.budget_b.id)},
        )

    def test_workspace_list_follows_display_order_within_each_budget(self):
        CategoryFactory(budget=self.budget_a, name='Alpha')
        food = CategoryFactory(budget=self.budget_a, name='Food')
        # Move Food above Alpha within budget_a: name order would put Alpha
        # first, so the list proves it follows display_order.
        self.post(
            f'/api/budgets/{self.budget_a.id}/categories/{food.id}/move',
            {'direction': 'up'},
            **self.auth_headers(),
        )
        CategoryFactory(budget=self.budget_b, name='Travel')

        data = self.get('/api/budgets/categories', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(
            [(c['budget_id'], c['name']) for c in data],
            [
                (self.budget_a.id, 'Food'),
                (self.budget_a.id, 'Alpha'),
                (self.budget_b.id, 'Travel'),
            ],
        )
        self.assertEqual(
            [(c['name'], c['display_order']) for c in data if c['budget_id'] == self.budget_a.id],
            [('Food', 0), ('Alpha', 1)],
        )

    def test_excludes_archived_by_default(self):
        CategoryFactory(budget=self.budget_a, name='Active')
        CategoryFactory(budget=self.budget_a, name='Retired', is_archived=True)

        names = [c['name'] for c in self.get('/api/budgets/categories', **self.auth_headers())]
        self.assertEqual(names, ['Active'])

        names = [c['name'] for c in self.get('/api/budgets/categories?include_archived=true', **self.auth_headers())]
        self.assertEqual(sorted(names), ['Active', 'Retired'])

    def test_workspace_scoping(self):
        foreign = CategoryFactory()
        data = self.get('/api/budgets/categories', **self.auth_headers())
        self.assertNotIn(foreign.id, [c['id'] for c in data])


class TestCategoryRolePermissions(AuthMixin, APIClientMixin, TestCase):
    """Members can write categories (WRITE_ROLES); viewers cannot."""

    user_role = 'viewer'

    def setUp(self):
        super().setUp()
        self.budget = BudgetFactory(workspace=self.workspace)

    def test_viewer_cannot_create(self):
        self.post(f'/api/budgets/{self.budget.id}/categories', {'name': 'Food'}, **self.auth_headers())
        self.assertStatus(403)

    def test_viewer_cannot_merge(self):
        target = CategoryFactory(budget=self.budget, name='Groceries')
        source = CategoryFactory(budget=self.budget, name='Food')
        self.post(
            f'/api/budgets/{self.budget.id}/categories/{target.id}/merge',
            {'source_category_id': source.id},
            **self.auth_headers(),
        )
        self.assertStatus(403)

    def test_viewer_can_list(self):
        self.get(f'/api/budgets/{self.budget.id}/categories', **self.auth_headers())
        self.assertStatus(200)


class TestCategoryBudgetsAPI(AuthMixin, APIClientMixin, TestCase):
    """Planned amounts (CategoryBudget) upsert/list/delete."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        self.budget = BudgetFactory(workspace=self.workspace)
        self.category = CategoryFactory(budget=self.budget, name='Food')
        self.period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))

    def _put_amount(self, category_id, amount, currency='PLN'):
        return self.put(
            f'/api/budgets/{self.budget.id}/periods/{self.period.id}/category-budgets',
            {'category_id': category_id, 'currency_code': currency, 'amount': amount},
            **self.auth_headers(),
        )

    def test_upsert_creates_then_overwrites(self):
        data = self._put_amount(self.category.id, '100.00')
        self.assertStatus(200)
        self.assertEqual(data['amount'], '100.00')

        data = self._put_amount(self.category.id, '250.00')
        self.assertStatus(200)
        self.assertEqual(data['amount'], '250.00')
        self.assertEqual(CategoryBudget.objects.filter(period=self.period).count(), 1)

    def test_category_from_another_budget_returns_400(self):
        other_budget = BudgetFactory(workspace=self.workspace)
        foreign_category = CategoryFactory(budget=other_budget, name='Foreign')
        self._put_amount(foreign_category.id, '100.00')
        self.assertStatus(400)

    def test_disabled_currency_returns_404(self):
        self._put_amount(self.category.id, '100.00', currency='USD')
        self.assertStatus(404)

    def test_negative_amount_returns_422(self):
        self._put_amount(self.category.id, '-5.00')
        self.assertStatus(422)

    def test_list_category_budgets(self):
        self._put_amount(self.category.id, '100.00')
        data = self.get(
            f'/api/budgets/{self.budget.id}/periods/{self.period.id}/category-budgets', **self.auth_headers()
        )
        self.assertStatus(200)
        self.assertEqual(len(data), 1)
        self.assertEqual(data[0]['currency_code'], 'PLN')

    def test_delete_category_budget(self):
        created = self._put_amount(self.category.id, '100.00')
        self.delete(
            f'/api/budgets/{self.budget.id}/periods/{self.period.id}/category-budgets/{created["id"]}',
            **self.auth_headers(),
        )
        self.assertStatus(204)
        self.assertEqual(CategoryBudget.objects.filter(period=self.period).count(), 0)


class TestCopyForward(AuthMixin, APIClientMixin, TestCase):
    """Copy-forward pre-fills new periods from the most recent earlier period."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        self.budget = BudgetFactory(workspace=self.workspace)
        self.food = CategoryFactory(budget=self.budget, name='Food')
        self.transport = CategoryFactory(budget=self.budget, name='Transport')
        self.retired = CategoryFactory(budget=self.budget, name='Retired', is_archived=True)
        self.june = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 6, 15))
        self.currency = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')

        for category, amount in ((self.food, '100.00'), (self.transport, '50.00'), (self.retired, '10.00')):
            CategoryBudget.objects.create(
                period=self.june,
                workspace_id=self.workspace.id,
                category=category,
                currency=self.currency,
                amount=amount,
                created_by=self.user,
            )

    def test_copy_forward_skips_archived_categories(self):
        july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))

        copied = CategoryBudget.objects.filter(period=july)
        self.assertEqual(copied.count(), 2)
        self.assertEqual({cb.category_id for cb in copied}, {self.food.id, self.transport.id})

    def test_no_predecessor_no_copy(self):
        may = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 5, 15))
        self.assertEqual(CategoryBudget.objects.filter(period=may).count(), 0)

    def test_amounts_editable_independently_per_period(self):
        july = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))

        self.put(
            f'/api/budgets/{self.budget.id}/periods/{july.id}/category-budgets',
            {'category_id': self.food.id, 'currency_code': 'PLN', 'amount': '999.00'},
            **self.auth_headers(),
        )
        self.assertStatus(200)

        june_amount = CategoryBudget.objects.get(period=self.june, category=self.food).amount
        july_amount = CategoryBudget.objects.get(period=july, category=self.food).amount
        self.assertEqual(str(june_amount), '100.00')
        self.assertEqual(str(july_amount), '999.00')
