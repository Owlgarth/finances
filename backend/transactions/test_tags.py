"""Tests for workspace-shared transaction tags (D27).

Covers the tag CRUD endpoints, the transaction tag wire (create/update/
full-replace clear), tag lifecycle (the through table cascades both ways),
the tag_id OR-filter, group_by=tag totals, and the D27 pin that budgets are
unaffected by tagged transactions.
"""

from datetime import date
from decimal import Decimal

from django.test import TestCase

from accounts.factories import AccountFactory
from budgeting.factories import BudgetFactory
from budgeting.services import PeriodService
from categories.factories import CategoryFactory
from common.auth import create_access_token
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from currencies.services import CurrencyCatalogService
from transactions.factories import TagFactory, TransactionFactory
from transactions.models import Tag, Transaction
from workspaces.factories import WorkspaceFactory, WorkspaceMemberFactory


class TagTestCase(AuthMixin, APIClientMixin, TestCase):
    """Base: one active PLN account + a budget with categories."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        self.account = AccountFactory(workspace=self.workspace, name='Main', opening_balance=Decimal('100.00'))
        self.budget = BudgetFactory(workspace=self.workspace)
        self.groceries = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Groceries')

    def _payload(self, **overrides):
        payload = {
            'date': '2026-07-15',
            'description': 'Test expense',
            'type': 'expense',
            'amount': '50.00',
            'account_id': self.account.id,
        }
        payload.update(overrides)
        return payload

    def _other_workspace_tag(self, name='Elsewhere'):
        """A tag in another workspace (its own SubFactory chain)."""
        return TagFactory(name=name)

    def _viewer_headers(self):
        viewer = UserFactory(email='viewer@test.com', full_name='Viewer', current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=viewer, role='viewer')
        token = create_access_token(viewer)
        return {'HTTP_AUTHORIZATION': f'Bearer {token}'}


class TestTagCrud(TagTestCase):
    def test_create_tag_returns_fields(self):
        data = self.post('/api/transactions/tags', {'name': 'Essential', 'color': 'blue'}, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['name'], 'Essential')
        self.assertEqual(data['color'], 'blue')
        self.assertIsInstance(data['id'], int)

    def test_create_duplicate_name_case_insensitive_returns_400(self):
        self.post('/api/transactions/tags', {'name': 'Essential'}, **self.auth_headers())
        data = self.post('/api/transactions/tags', {'name': 'essential'}, **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(data['code'], 'duplicate_name')

    def test_create_invalid_color_returns_422(self):
        self.post('/api/transactions/tags', {'name': 'Essential', 'color': 'neon'}, **self.auth_headers())
        self.assertStatus(422)

    def test_list_tags_in_name_order(self):
        TagFactory(workspace=self.workspace, name='Zeta')
        TagFactory(workspace=self.workspace, name='Alpha')
        TagFactory(workspace=self.workspace, name='Beta')

        data = self.get('/api/transactions/tags', **self.auth_headers())

        self.assertEqual([tag['name'] for tag in data], ['Alpha', 'Beta', 'Zeta'])

    def test_update_renames_and_recolors(self):
        tag = TagFactory(workspace=self.workspace, name='Old', color='blue')

        data = self.put(f'/api/transactions/tags/{tag.id}', {'name': 'New', 'color': 'violet'}, **self.auth_headers())

        self.assertStatus(200)
        self.assertEqual(data['name'], 'New')
        self.assertEqual(data['color'], 'violet')
        tag.refresh_from_db()
        self.assertEqual(tag.name, 'New')
        self.assertEqual(tag.color, 'violet')

    def test_update_to_duplicate_name_returns_400(self):
        TagFactory(workspace=self.workspace, name='Keeper')
        tag = TagFactory(workspace=self.workspace, name='Mover')

        data = self.put(f'/api/transactions/tags/{tag.id}', {'name': 'keeper'}, **self.auth_headers())

        self.assertStatus(400)
        self.assertEqual(data['code'], 'duplicate_name')

    def test_update_keeps_own_name_case_change(self):
        tag = TagFactory(workspace=self.workspace, name='Same')

        data = self.put(f'/api/transactions/tags/{tag.id}', {'name': 'same'}, **self.auth_headers())

        self.assertStatus(200)
        self.assertEqual(data['name'], 'same')

    def test_delete_tag_returns_204_and_removes_it(self):
        tag = TagFactory(workspace=self.workspace, name='Doomed')

        self.delete(f'/api/transactions/tags/{tag.id}', **self.auth_headers())
        self.assertStatus(204)
        self.assertFalse(Tag.objects.filter(id=tag.id).exists())

    def test_foreign_tag_is_404_by_id(self):
        foreign = self._other_workspace_tag()

        self.put(f'/api/transactions/tags/{foreign.id}', {'name': 'X'}, **self.auth_headers())
        self.assertStatus(404)
        self.delete(f'/api/transactions/tags/{foreign.id}', **self.auth_headers())
        self.assertStatus(404)
        # The foreign row is untouched.
        self.assertTrue(Tag.objects.filter(id=foreign.id).exists())

    def test_viewer_can_list_but_not_write(self):
        tag = TagFactory(workspace=self.workspace, name='Shared')
        headers = self._viewer_headers()

        data = self.get('/api/transactions/tags', **headers)
        self.assertEqual([t['name'] for t in data], ['Shared'])

        self.post('/api/transactions/tags', {'name': 'Nope'}, **headers)
        self.assertStatus(403)
        self.put(f'/api/transactions/tags/{tag.id}', {'name': 'Nope'}, **headers)
        self.assertStatus(403)
        self.delete(f'/api/transactions/tags/{tag.id}', **headers)
        self.assertStatus(403)
        self.assertTrue(Tag.objects.filter(id=tag.id, name='Shared').exists())

    def test_same_name_in_two_workspaces_is_fine(self):
        other = WorkspaceFactory()
        WorkspaceMemberFactory(workspace=other, user=self.user)
        TagFactory(workspace=other, name='Food')

        data = self.post('/api/transactions/tags', {'name': 'Food'}, **self.auth_headers())

        self.assertStatus(201)
        self.assertEqual(data['name'], 'Food')
        self.assertEqual(Tag.objects.filter(name__iexact='Food').count(), 2, 'one tag per workspace, same name')


class TestTransactionTagWire(TagTestCase):
    def setUp(self):
        super().setUp()
        self.tag_a = TagFactory(workspace=self.workspace, name='Alpha')
        self.tag_b = TagFactory(workspace=self.workspace, name='Beta')

    def test_create_with_tags_lists_both(self):
        data = self.post('/api/transactions', self._payload(tags=[self.tag_a.id, self.tag_b.id]), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(sorted(t['id'] for t in data['tags']), sorted([self.tag_a.id, self.tag_b.id]))
        self.assertEqual(set(t['name'] for t in data['tags']), {'Alpha', 'Beta'})

    def test_create_without_tags_lists_empty(self):
        data = self.post('/api/transactions', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['tags'], [])

    def test_update_narrows_tags(self):
        trans = TransactionFactory(account=self.account, workspace=self.workspace, date=date(2026, 7, 10))
        trans.tags.set([self.tag_a, self.tag_b])

        data = self.put(
            f'/api/transactions/{trans.id}',
            self._payload(tags=[self.tag_b.id]),
            **self.auth_headers(),
        )

        self.assertStatus(200)
        self.assertEqual([t['id'] for t in data['tags']], [self.tag_b.id])

    def test_update_with_absent_key_clears_tags(self):
        """Full-replace contract: an absent tags key resolves to [] and clears."""
        trans = TransactionFactory(account=self.account, workspace=self.workspace, date=date(2026, 7, 10))
        trans.tags.set([self.tag_a])

        data = self.put(f'/api/transactions/{trans.id}', self._payload(), **self.auth_headers())

        self.assertStatus(200)
        self.assertEqual(data['tags'], [])
        trans.refresh_from_db()
        self.assertEqual(list(trans.tags.all()), [])

    def test_unknown_tag_id_returns_400(self):
        data = self.post('/api/transactions', self._payload(tags=[999]), **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(data['code'], 'tag_not_found')

    def test_foreign_tag_id_returns_400(self):
        foreign = self._other_workspace_tag()

        data = self.post('/api/transactions', self._payload(tags=[foreign.id]), **self.auth_headers())

        self.assertStatus(400)
        self.assertEqual(data['code'], 'tag_not_found')

    def test_duplicate_tag_ids_store_once(self):
        data = self.post(
            '/api/transactions',
            self._payload(tags=[self.tag_a.id, self.tag_a.id, self.tag_b.id]),
            **self.auth_headers(),
        )
        self.assertStatus(201)
        self.assertEqual(sorted(t['id'] for t in data['tags']), sorted([self.tag_a.id, self.tag_b.id]))

    def test_list_endpoint_returns_tags_on_every_row(self):
        tagged = TransactionFactory(account=self.account, workspace=self.workspace, date=date(2026, 7, 10))
        tagged.tags.set([self.tag_a])
        TransactionFactory(account=self.account, workspace=self.workspace, date=date(2026, 7, 11))

        data = self.get('/api/transactions', **self.auth_headers())

        self.assertEqual(data['total'], 2)
        tags_by_description = {item['description']: item['tags'] for item in data['items']}
        self.assertEqual(len(tags_by_description[tagged.description]), 1)
        self.assertEqual(tags_by_description[tagged.description][0]['id'], self.tag_a.id)
        for description, tags in tags_by_description.items():
            if description != tagged.description:
                self.assertEqual(tags, [])


class TestTagLifecycle(TagTestCase):
    def test_deleting_tag_removes_links_and_transaction_survives(self):
        tag = TagFactory(workspace=self.workspace, name='Doomed')
        trans = TransactionFactory(account=self.account, workspace=self.workspace, date=date(2026, 7, 10))
        trans.tags.set([tag])

        self.delete(f'/api/transactions/tags/{tag.id}', **self.auth_headers())
        self.assertStatus(204)

        self.assertTrue(Transaction.objects.filter(id=trans.id).exists())
        trans.refresh_from_db()
        self.assertEqual(list(trans.tags.all()), [])

    def test_deleting_transaction_removes_through_rows_and_tag_survives(self):
        tag = TagFactory(workspace=self.workspace, name='Survivor')
        trans = TransactionFactory(account=self.account, workspace=self.workspace, date=date(2026, 7, 10))
        trans.tags.set([tag])

        self.delete(f'/api/transactions/{trans.id}', **self.auth_headers())
        self.assertStatus(204)

        self.assertEqual(Transaction.tags.through.objects.filter(tag_id=tag.id).count(), 0)
        self.assertTrue(Tag.objects.filter(id=tag.id).exists())


class TestTagFilter(TagTestCase):
    def setUp(self):
        super().setUp()
        self.tag_a = TagFactory(workspace=self.workspace, name='Alpha')
        self.tag_b = TagFactory(workspace=self.workspace, name='Beta')
        self.tx_a = TransactionFactory(
            account=self.account, workspace=self.workspace, date=date(2026, 7, 1), description='Only A'
        )
        self.tx_a.tags.set([self.tag_a])
        self.tx_b = TransactionFactory(
            account=self.account, workspace=self.workspace, date=date(2026, 7, 2), description='Only B'
        )
        self.tx_b.tags.set([self.tag_b])
        self.tx_ab = TransactionFactory(
            account=self.account, workspace=self.workspace, date=date(2026, 7, 3), description='Both'
        )
        self.tx_ab.tags.set([self.tag_a, self.tag_b])

    def test_two_tags_return_the_union(self):
        data = self.get(f'/api/transactions?tag_id={self.tag_a.id}&tag_id={self.tag_b.id}', **self.auth_headers())
        self.assertEqual(data['total'], 3)
        self.assertEqual({item['description'] for item in data['items']}, {'Only A', 'Only B', 'Both'})

    def test_single_tag_returns_its_rows(self):
        data = self.get(f'/api/transactions?tag_id={self.tag_a.id}', **self.auth_headers())
        self.assertEqual(data['total'], 2)
        self.assertEqual({item['description'] for item in data['items']}, {'Only A', 'Both'})

    def test_transaction_with_both_tags_appears_once(self):
        data = self.get(f'/api/transactions?tag_id={self.tag_a.id}&tag_id={self.tag_b.id}', **self.auth_headers())
        both = [item for item in data['items'] if item['description'] == 'Both']
        self.assertEqual(len(both), 1)

    def test_untagged_transactions_match_no_tag(self):
        plain = TransactionFactory(
            account=self.account, workspace=self.workspace, date=date(2026, 7, 4), description='Plain'
        )
        self.assertIsNotNone(plain)
        data = self.get(f'/api/transactions?tag_id={self.tag_a.id}', **self.auth_headers())
        self.assertNotIn('Plain', {item['description'] for item in data['items']})

    def test_unknown_tag_id_matches_nothing(self):
        data = self.get('/api/transactions?tag_id=999', **self.auth_headers())
        self.assertEqual(data['total'], 0)


class TestTagTotals(TagTestCase):
    def setUp(self):
        super().setUp()
        self.tag_a = TagFactory(workspace=self.workspace, name='Alpha')
        self.tag_b = TagFactory(workspace=self.workspace, name='Beta')

    def _expense(self, amount, description, tags):
        trans = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 10),
            description=description,
            amount=Decimal(amount),
            type='expense',
        )
        trans.tags.set(tags)
        return trans

    def test_group_by_tag_sums_whole_amounts_per_tag_and_currency(self):
        self._expense('40.00', 'Groceries', [self.tag_a])
        self._expense('30.00', 'Rent', [self.tag_b])
        self._expense('10.00', 'Both', [self.tag_a, self.tag_b])

        data = self.get('/api/transactions/totals?group_by=tag', **self.auth_headers())

        self.assertEqual(
            data['totals'],
            [
                {'group': 'Alpha', 'currency': 'PLN', 'total': '50.00'},
                {'group': 'Beta', 'currency': 'PLN', 'total': '40.00'},
            ],
        )

    def test_adjustment_with_a_tag_is_excluded(self):
        self._expense('40.00', 'Groceries', [self.tag_a])
        adjustment = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 11),
            description='Reconcile',
            amount=Decimal('-15.00'),
            type='adjustment',
        )
        adjustment.tags.set([self.tag_a])

        data = self.get('/api/transactions/totals?group_by=tag', **self.auth_headers())

        self.assertEqual(data['totals'], [{'group': 'Alpha', 'currency': 'PLN', 'total': '40.00'}])

    def test_group_by_tag_without_tagged_transactions_is_empty(self):
        TransactionFactory(account=self.account, workspace=self.workspace, date=date(2026, 7, 10), description='Plain')

        data = self.get('/api/transactions/totals?group_by=tag', **self.auth_headers())

        self.assertEqual(data['totals'], [])


class TestTagsLeaveBudgetsUnaffected(TagTestCase):
    def test_tagged_expense_summary_identical_without_tag(self):
        """D27: no budget aggregate reads tags - the budget summary of a
        tagged expense is identical to the same expense without the tag."""
        period = PeriodService.get_or_create_for_date(self.user, self.budget, date(2026, 7, 15))
        tag = TagFactory(workspace=self.workspace, name='Alpha')
        trans = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 10),
            description='Tagged expense',
            category=self.groceries,
            amount=Decimal('40.00'),
            type='expense',
        )
        trans.tags.set([tag])
        url = f'/api/reports/budget-summary?budget_id={self.budget.id}&period_id={period.id}'

        with_tag = self.get(url, **self.auth_headers())

        self.delete(f'/api/transactions/tags/{tag.id}', **self.auth_headers())
        without_tag = self.get(url, **self.auth_headers())

        self.assertEqual(with_tag['items'], without_tag['items'])
        self.assertEqual(with_tag['totals'], without_tag['totals'])
