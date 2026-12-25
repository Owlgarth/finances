"""Tests for account-based transactions (B5 semantics)."""

import importlib
import json
from datetime import date, timedelta
from decimal import Decimal
from unittest import mock

import requests
from django.apps import apps
from django.conf import settings
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import SimpleTestCase, TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from accounts.factories import AccountFactory
from accounts.services import AccountService
from budgeting.factories import BudgetFactory
from budgeting.models import Cadence, Period
from budgeting.services import PeriodService
from categories.factories import CategoryFactory
from common.auth import create_access_token
from common.enums import TotalsLabel
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from config.urls import api
from core.schemas.pagination import ALLOWED_PAGE_SIZES
from currencies.models import Currency
from currencies.services import CurrencyCatalogService
from planned_transactions.factories import PlannedTransactionFactory
from planned_transactions.models import PlannedTransaction
from transactions.factories import TransactionFactory, TransactionItemFactory
from transactions.models import (
    Transaction,
    TransactionAttachment,
    TransactionIdempotencyKey,
    TransactionItem,
)
from transactions.parser_client import ParserServiceError, ParserUnavailableError, parse_receipt
from transactions.schemas import TransactionCreate
from transactions.services import TransactionService
from transactions.tasks import extract_attachment
from workspaces.factories import WorkspaceFactory, WorkspaceMemberFactory


class TransactionAPITestCase(AuthMixin, APIClientMixin, TestCase):
    """Base: one active PLN account + a budget with categories.

    Named to stay distinct from django.test.TransactionTestCase: subclasses
    run inside TestCase's wrapped transaction, so on_commit callbacks do not
    fire; use captureOnCommitCallbacks where a test needs them.
    """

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


class TestCreateTransaction(TransactionAPITestCase):
    def test_create_with_explicit_account(self):
        data = self.post('/api/transactions', self._payload(account_id=self.account.id), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['account_id'], self.account.id)
        self.assertEqual(data['account_name'], 'Main')
        self.assertEqual(data['currency_code'], 'PLN')
        self.assertEqual(data['amount'], '50.00')

    def test_create_account_less_with_currency(self):
        """The pocket-cash / traveling-cash path: no account, explicit currency."""
        data = self.post(
            '/api/transactions', self._payload(account_id=None, currency_code='PLN'), **self.auth_headers()
        )
        self.assertStatus(201)
        self.assertIsNone(data['account_id'])
        self.assertIsNone(data['account_name'])
        self.assertEqual(data['currency_code'], 'PLN')

    def test_create_account_less_without_currency_returns_400(self):
        self.post('/api/transactions', self._payload(account_id=None), **self.auth_headers())
        self.assertStatus(400)

    def test_create_on_archived_account_returns_400(self):
        archived = AccountFactory(workspace=self.workspace, name='Old', is_archived=True)
        self.post('/api/transactions', self._payload(account_id=archived.id), **self.auth_headers())
        self.assertStatus(400)

    def test_create_on_foreign_account_returns_404(self):
        foreign = AccountFactory()
        self.post('/api/transactions', self._payload(account_id=foreign.id), **self.auth_headers())
        self.assertStatus(404)

    def test_create_with_zero_amount_returns_400(self):
        self.post('/api/transactions', self._payload(amount='0.00'), **self.auth_headers())
        self.assertStatus(400)

    def test_create_with_negative_expense_returns_400(self):
        self.post('/api/transactions', self._payload(amount='-5.00'), **self.auth_headers())
        self.assertStatus(400)


class TestTransactionOwnCurrency(TransactionAPITestCase):
    """The own-currency contract: derive from account / match / require / enabled-domain."""

    def test_currency_derived_from_account_when_omitted(self):
        data = self.post('/api/transactions', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['currency_code'], 'PLN')

    def test_currency_matching_account_currency_ok(self):
        data = self.post('/api/transactions', self._payload(currency_code='PLN'), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['currency_code'], 'PLN')

    def test_currency_mismatching_account_returns_400(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        self.post('/api/transactions', self._payload(currency_code='USD'), **self.auth_headers())
        self.assertStatus(400)

    def test_account_less_currency_not_enabled_returns_404(self):
        # get_enabled maps to CurrencyNotEnabledError -> NotFoundError -> 404
        self.post('/api/transactions', self._payload(account_id=None, currency_code='EUR'), **self.auth_headers())
        self.assertStatus(404)

    def test_adjustment_without_account_returns_400(self):
        self.post(
            '/api/transactions',
            self._payload(type='adjustment', amount='-20.00', account_id=None, currency_code='PLN'),
            **self.auth_headers(),
        )
        self.assertStatus(400)

    def test_adjustment_with_account_ok(self):
        data = self.post('/api/transactions', self._payload(type='adjustment', amount='-20.00'), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['account_id'], self.account.id)
        self.assertEqual(data['currency_code'], 'PLN')


class TestCreateTransactionWithItems(TransactionAPITestCase):
    """Inline items on POST /transactions (Q1=A: optional, atomic, backward-compatible)."""

    def test_create_with_items_persists_them_in_order(self):
        items = [
            {'name': 'Bread', 'quantity': '1', 'unit_price': '4.99', 'line_total': '4.99'},
            {'name': 'Milk', 'quantity': '2', 'unit_price': '3.99', 'line_total': '7.98'},
            {'name': 'Cheese', 'quantity': '1', 'unit_price': '11.00', 'line_total': '11.00'},
        ]
        data = self.post('/api/transactions', self._payload(items=items), **self.auth_headers())
        self.assertStatus(201)
        items_data = self.get(f'/api/transactions/{data["id"]}/items', **self.auth_headers())
        self.assertStatus(200)
        # 23.97 of user rows + a 26.03 remainder that sits last and covers the amount.
        self.assertEqual([i['name'] for i in items_data['items']], ['Bread', 'Milk', 'Cheese', ''])
        self.assertEqual([i['position'] for i in items_data['items']], [0, 1, 2, 3])
        self.assertEqual([i['is_remainder'] for i in items_data['items']], [False, False, False, True])
        self.assertEqual(items_data['items_total'], '50.00')

    def test_create_without_items_creates_amount_sized_remainder(self):
        """Regression for planned_transactions/tasks.py: it constructs TransactionCreate
        without items= - the transaction still gets full coverage via a remainder row."""
        data = self.post('/api/transactions', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        items_data = self.get(f'/api/transactions/{data["id"]}/items', **self.auth_headers())
        self.assertEqual(len(items_data['items']), 1)
        remainder = items_data['items'][0]
        self.assertTrue(remainder['is_remainder'])
        self.assertEqual(remainder['line_total'], '50.00')
        self.assertEqual(remainder['name'], '')
        self.assertEqual(remainder['position'], 0)
        self.assertIsNone(remainder['category_id'])
        self.assertEqual(items_data['items_total'], '50.00')

    def test_create_with_empty_items_list_covers_amount(self):
        data = self.post('/api/transactions', self._payload(items=[]), **self.auth_headers())
        self.assertStatus(201)
        items_data = self.get(f'/api/transactions/{data["id"]}/items', **self.auth_headers())
        self.assertEqual(len(items_data['items']), 1)  # the remainder alone
        self.assertTrue(items_data['items'][0]['is_remainder'])

    def test_create_items_exceeding_max_length_rejected(self):
        too_many = [{'name': f'Item {i}', 'line_total': '1.00'} for i in range(201)]
        self.post('/api/transactions', self._payload(items=too_many), **self.auth_headers())
        self.assertStatus(422)  # Pydantic max_length=200

    def test_create_with_items_does_not_change_amount_or_balance(self):
        """Over-sum items are rejected with 400; amount and balance are the hard gate."""
        balance_before = AccountService.balance(self.account)
        data = self.post(
            '/api/transactions',
            self._payload(amount='50.00', items=[{'name': 'X', 'line_total': '999.99'}]),
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.assertEqual(data['code'], 'items_over_sum')
        self.assertFalse(Transaction.objects.filter(id=data.get('id')).exists())
        self.assertEqual(AccountService.balance(self.account), balance_before)


class TestIdempotencyKey(TransactionAPITestCase):
    """Idempotency-Key header on POST /transactions - Stripe-style dedup."""

    def test_create_with_key_returns_same_transaction_on_replay(self):
        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'abc-123'}
        first = self.post('/api/transactions', self._payload(), **headers)
        self.assertStatus(201)

        second = self.post('/api/transactions', self._payload(), **headers)
        self.assertStatus(201)
        self.assertEqual(second['id'], first['id'])
        self.assertEqual(Transaction.objects.count(), 1)
        self.assertEqual(TransactionIdempotencyKey.objects.count(), 1)

    def test_create_with_key_different_payload_still_returns_original(self):
        """Stripe semantics: same key = same result, regardless of payload.

        The user replayed the request - they don't want a second transaction.
        The new payload is ignored; the original transaction is returned.
        """
        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'abc-123'}
        first = self.post('/api/transactions', self._payload(amount='50.00'), **headers)
        self.assertStatus(201)

        second = self.post(
            '/api/transactions',
            self._payload(description='Different description', amount='99.99'),
            **headers,
        )
        self.assertStatus(201)
        self.assertEqual(second['id'], first['id'])
        self.assertEqual(second['amount'], '50.00')
        self.assertEqual(second['description'], 'Test expense')
        self.assertEqual(Transaction.objects.count(), 1)

    def test_create_without_key_bypasses_dedup(self):
        """No header → no dedup → two POSTs create two transactions (backward compat)."""
        first = self.post('/api/transactions', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        second = self.post('/api/transactions', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        self.assertNotEqual(second['id'], first['id'])
        self.assertEqual(Transaction.objects.count(), 2)
        self.assertEqual(TransactionIdempotencyKey.objects.count(), 0)

    def test_blank_key_bypasses_dedup(self):
        """An empty Idempotency-Key header is treated as absent."""
        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': ''}
        first = self.post('/api/transactions', self._payload(), **headers)
        self.assertStatus(201)
        second = self.post('/api/transactions', self._payload(), **headers)
        self.assertStatus(201)
        self.assertNotEqual(second['id'], first['id'])

    def test_same_key_different_user_is_independent(self):
        """Unique constraint is (key, user) - no cross-user collision.

        AuthMixin mints a JWT only for `self.user`. To authenticate a second
        user via the HTTP layer we mint a token directly via the public
        `common.auth.create_access_token` helper and add the user as a
        workspace member so WorkspaceJWTAuth accepts them.
        """
        other = UserFactory(email='other@example.com', current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=other, role='member')
        other_headers = {'HTTP_AUTHORIZATION': f'Bearer {create_access_token(other)}'}

        first = self.post(
            '/api/transactions',
            self._payload(),
            **{**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'shared-key'},
        )
        self.assertStatus(201)

        second = self.post(
            '/api/transactions',
            self._payload(),
            **{**other_headers, 'HTTP_IDEMPOTENCY_KEY': 'shared-key'},
        )
        self.assertStatus(201)

        self.assertNotEqual(second['id'], first['id'])
        self.assertEqual(Transaction.objects.count(), 2)
        self.assertEqual(TransactionIdempotencyKey.objects.count(), 2)
        # Same key, distinct users - both rows live side by side.
        keys = list(TransactionIdempotencyKey.objects.values_list('user_id', flat=True))
        self.assertEqual(sorted(keys), sorted([self.user.id, other.id]))

    def test_same_key_different_workspace_is_independent(self):
        """Unique constraint is (key, user, workspace) - no cross-workspace collision.

        Same user, same key, two workspaces → two transactions, two dedup
        records. AuthMixin mints a JWT scoped to self.workspace, so the second
        workspace's create goes through TransactionService directly (mirroring
        the race test) rather than the HTTP layer.
        """
        other_workspace = WorkspaceFactory(name='Other Workspace')
        WorkspaceMemberFactory(workspace=other_workspace, user=self.user, role='member')
        CurrencyCatalogService.enable(self.user, other_workspace.id, 'PLN')
        other_account = AccountFactory(workspace=other_workspace, name='Other Main')

        first = self.post(
            '/api/transactions',
            self._payload(),
            **{**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'shared-key'},
        )
        self.assertStatus(201)

        second = TransactionService.create(
            self.user,
            other_workspace.id,
            TransactionCreate(**self._payload(account_id=other_account.id)),
            idempotency_key='shared-key',
        )

        self.assertNotEqual(second.id, first['id'])
        self.assertEqual(Transaction.objects.count(), 2)
        self.assertEqual(TransactionIdempotencyKey.objects.count(), 2)
        # Same key + user, distinct workspaces - both rows live side by side.
        ws_ids = list(
            TransactionIdempotencyKey.objects.filter(key='shared-key', user=self.user).values_list(
                'workspace_id', flat=True
            )
        )
        self.assertEqual(sorted(ws_ids), sorted([self.workspace.id, other_workspace.id]))
        # Each transaction landed in its own workspace.
        first_tx = Transaction.objects.get(id=first['id'])
        self.assertEqual(first_tx.workspace_id, self.workspace.id)
        self.assertEqual(second.workspace_id, other_workspace.id)

    def test_replay_does_not_leak_across_workspaces(self):
        """A replay of key K under workspace B must NOT return workspace A's transaction.

        Regression for the cross-workspace leak: before the lookup was
        workspace-scoped, a replay under B returned the transaction created
        under A (even after the user's membership in A was revoked). Now the
        scoped lookup + per-workspace constraint keep the two isolated - the
        replay creates a fresh transaction in B and A's transaction id is
        never returned.
        """
        other_workspace = WorkspaceFactory(name='Other Workspace')
        WorkspaceMemberFactory(workspace=other_workspace, user=self.user, role='member')
        CurrencyCatalogService.enable(self.user, other_workspace.id, 'PLN')
        other_account = AccountFactory(workspace=other_workspace, name='Other Main')

        # Create with the key in workspace A (self.workspace).
        first = self.post(
            '/api/transactions',
            self._payload(),
            **{**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'leak-key'},
        )
        self.assertStatus(201)
        first_id = first['id']

        # Replay the SAME key against workspace B - must be a fresh create, not
        # a return of A's transaction.
        replay = TransactionService.create(
            self.user,
            other_workspace.id,
            TransactionCreate(**self._payload(account_id=other_account.id)),
            idempotency_key='leak-key',
        )

        self.assertNotEqual(replay.id, first_id)
        self.assertEqual(replay.workspace_id, other_workspace.id)
        self.assertEqual(Transaction.objects.count(), 2)
        self.assertEqual(TransactionIdempotencyKey.objects.count(), 2)

    def test_key_after_24h_treated_as_new(self):
        """After the 24h TTL, the same key creates a new transaction.

        The unique constraint is unconditional on (key, user), so the service
        sweeps expired records before inserting - the old dedup row is
        replaced (not left as cruft). What matters is that the second request
        produces a NEW transaction; the dedup record count stays at 1.
        """
        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'abc-123'}
        first = self.post('/api/transactions', self._payload(), **headers)
        self.assertStatus(201)

        # Mock timezone.now forward 25h for BOTH the lookup cutoff and the new
        # record's auto_now_add. The codebase does NOT use freezegun; patch
        # django.utils.timezone.now directly. Apply the patch around the whole
        # second request because the lookup AND the create both consult now().
        original_now = timezone.now()
        future = original_now + timedelta(hours=25)
        with mock.patch('django.utils.timezone.now', return_value=future):
            second = self.post('/api/transactions', self._payload(), **headers)
        self.assertStatus(201)
        self.assertNotEqual(second['id'], first['id'])
        self.assertEqual(Transaction.objects.count(), 2)
        # Exactly one dedup record - the expired one was swept before insert.
        self.assertEqual(TransactionIdempotencyKey.objects.count(), 1)

    def test_user_delete_cascades_to_idempotency_key(self):
        """CASCADE on user FK - UserService.delete_account() needs no code change."""
        from users.models import User

        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'abc-123'}
        self.post('/api/transactions', self._payload(), **headers)
        self.assertStatus(201)
        self.assertEqual(TransactionIdempotencyKey.objects.count(), 1)

        # Direct delete - exercises the FK on_delete behavior at the DB level.
        # (UserService.delete_account also CASCADEs through owned_workspaces,
        # but a direct user.delete() is the minimal verification.)
        user_id = self.user.id
        User.objects.filter(id=user_id).delete()

        self.assertEqual(TransactionIdempotencyKey.objects.filter(user_id=user_id).count(), 0)

    def test_workspace_delete_cascades_to_idempotency_key(self):
        """CASCADE on workspace FK.

        Direct `workspace.delete()` would fail with ProtectedError because
        accounts are PROTECT-referenced by transactions - production code
        (`UserService.delete_account`, `WorkspaceService.delete_workspace`)
        always calls `delete_workspace_financial_records` first. Mirror that
        here.
        """
        from common.services.base import delete_workspace_financial_records
        from workspaces.models import Workspace

        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'abc-123'}
        self.post('/api/transactions', self._payload(), **headers)
        self.assertStatus(201)
        ws_id = self.workspace.id

        # Match production: drop PROTECT-referenced financial records first,
        # then delete the workspace (which CASCADEs the dedup record).
        delete_workspace_financial_records(ws_id)
        Workspace.objects.filter(id=ws_id).delete()
        self.assertEqual(TransactionIdempotencyKey.objects.filter(workspace_id=ws_id).count(), 0)

    def test_transaction_delete_sets_null_not_cascade(self):
        """SET_NULL on transaction FK - record survives a transaction delete."""
        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'abc-123'}
        self.post('/api/transactions', self._payload(), **headers)
        self.assertStatus(201)
        record = TransactionIdempotencyKey.objects.get()
        tx_id = record.transaction_id
        self.assertIsNotNone(tx_id)

        Transaction.objects.filter(id=tx_id).delete()

        record.refresh_from_db()
        self.assertIsNone(record.transaction_id)
        self.assertEqual(TransactionIdempotencyKey.objects.count(), 1)

        # And a replay after the delete should create a fresh transaction
        # (the stale-record branch in TransactionService.create kicks in).
        replay = self.post('/api/transactions', self._payload(), **headers)
        self.assertStatus(201)
        self.assertNotEqual(replay['id'], tx_id)

    def test_viewer_cannot_use_idempotency_key(self):
        """require_role runs before the header is read - viewer gets 403.

        AuthMixin mints a JWT only for `self.user`, so we add a viewer member
        and mint their token via the public `create_access_token` helper.
        """
        viewer = UserFactory(email='viewer@example.com', current_workspace=self.workspace)
        WorkspaceMemberFactory(workspace=self.workspace, user=viewer, role='viewer')
        viewer_headers = {'HTTP_AUTHORIZATION': f'Bearer {create_access_token(viewer)}'}

        # Even with an oversized key (which would normally trigger 400),
        # require_role denies first → 403, no record written, no transaction.
        long_key = 'k' * 101
        self.post(
            '/api/transactions',
            self._payload(),
            **{**viewer_headers, 'HTTP_IDEMPOTENCY_KEY': long_key},
        )
        self.assertStatus(403)
        self.assertEqual(Transaction.objects.count(), 0)
        self.assertEqual(TransactionIdempotencyKey.objects.count(), 0)

    def test_oversized_key_returns_400(self):
        """Keys longer than 100 chars are rejected with 400 (not truncated)."""
        long_key = 'k' * 101
        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': long_key}
        data = self.post('/api/transactions', self._payload(), **headers)
        self.assertStatus(400)
        self.assertIn('100 characters', data['detail'])
        self.assertEqual(Transaction.objects.count(), 0)
        self.assertEqual(TransactionIdempotencyKey.objects.count(), 0)

    def test_race_condition_two_concurrent_inserts_returns_one_transaction(self):
        """Force the IntegrityError branch by pre-inserting a winner's record.

        A true concurrent-request race is hard to test deterministically. To
        exercise the `except IntegrityError` branch in `TransactionService.create`,
        we (1) commit a winner's record directly (it lives in the test's outer
        transaction, so the wrapper's savepoint rollback won't undo it), (2)
        mock the FIRST lookup to return None so the wrapper proceeds to insert
        (and hits the unique constraint), and (3) let the SECOND lookup run for
        real so the wrapper finds the winner and returns their transaction.
        """
        # Pre-commit the winner: a different transaction + dedup record for
        # the same (key, user). This is what the concurrent request would have
        # committed in a real race.
        winner_tx = TransactionFactory(account=self.account, workspace=self.workspace)
        TransactionIdempotencyKey.objects.create(
            key='race-key',
            user=self.user,
            workspace_id=self.workspace.id,
            transaction=winner_tx,
        )

        # Mock the lookup: first call (before insert) returns None, simulating
        # "no record yet" - the wrapper then tries to insert and collides with
        # the pre-committed winner above. The second call (after IntegrityError,
        # inside the except branch) delegates to the real lookup, which finds
        # the winner.
        real_lookup = TransactionService._lookup_idempotency_key
        call_count = [0]

        def fake_lookup(user, workspace_id, key):
            call_count[0] += 1
            if call_count[0] == 1:
                return None
            return real_lookup(user, workspace_id, key)

        with mock.patch.object(TransactionService, '_lookup_idempotency_key', side_effect=fake_lookup):
            result = TransactionService.create(
                self.user,
                self.workspace.id,
                TransactionCreate(**self._payload()),
                idempotency_key='race-key',
            )

        # The wrapper caught IntegrityError, re-read the winner, returned it.
        self.assertEqual(result.id, winner_tx.id)
        # Exactly one dedup record survives - the wrapper's own insert was
        # rolled back by the savepoint, leaving only the pre-committed winner.
        self.assertEqual(TransactionIdempotencyKey.objects.filter(key='race-key', user=self.user).count(), 1)


class TestAdjustments(TransactionAPITestCase):
    def test_negative_adjustment_ok(self):
        data = self.post(
            '/api/transactions',
            self._payload(type='adjustment', amount='-20.00', description='Reconcile'),
            **self.auth_headers(),
        )
        self.assertStatus(201)
        self.assertEqual(data['amount'], '-20.00')

    def test_zero_adjustment_returns_400(self):
        self.post('/api/transactions', self._payload(type='adjustment', amount='0.00'), **self.auth_headers())
        self.assertStatus(400)

    def test_adjustment_with_category_returns_400(self):
        self.post(
            '/api/transactions',
            self._payload(type='adjustment', amount='-20.00', category_id=self.groceries.id),
            **self.auth_headers(),
        )
        self.assertStatus(400)

    def test_adjustment_affects_balance_but_not_totals(self):
        self.post('/api/transactions', self._payload(type='income', amount='50.00'), **self.auth_headers())
        self.post('/api/transactions', self._payload(type='adjustment', amount='-20.00'), **self.auth_headers())

        balance = self.get(f'/api/accounts/{self.account.id}/balance', **self.auth_headers())
        self.assertEqual(balance['balance'], '130.00')  # 100 + 50 - 20

        totals = self.get('/api/transactions/totals?group_by=type', **self.auth_headers())
        groups = {t['group'] for t in totals['totals']}
        self.assertEqual(groups, {'income'})


class TestOriginalFacet(TransactionAPITestCase):
    def test_facet_happy_path(self):
        data = self.post(
            '/api/transactions',
            self._payload(original_amount='12.99', original_currency_code='USD'),
            **self.auth_headers(),
        )
        self.assertStatus(201)
        self.assertEqual(data['original_amount'], '12.99')
        self.assertEqual(data['original_currency_code'], 'USD')

    def test_facet_one_field_only_returns_422(self):
        self.post('/api/transactions', self._payload(original_amount='12.99'), **self.auth_headers())
        self.assertStatus(422)

    def test_facet_same_as_account_currency_returns_400(self):
        self.post(
            '/api/transactions',
            self._payload(original_amount='12.99', original_currency_code='PLN'),
            **self.auth_headers(),
        )
        self.assertStatus(400)

    def test_facet_unknown_code_returns_400(self):
        self.post(
            '/api/transactions',
            self._payload(original_amount='12.99', original_currency_code='XXX'),
            **self.auth_headers(),
        )
        self.assertStatus(400)

    def test_facet_same_as_own_currency_account_less_returns_400(self):
        self.post(
            '/api/transactions',
            self._payload(account_id=None, currency_code='PLN', original_amount='12.99', original_currency_code='PLN'),
            **self.auth_headers(),
        )
        self.assertStatus(400)

    def test_facet_differs_from_own_currency_account_less_ok(self):
        data = self.post(
            '/api/transactions',
            self._payload(account_id=None, currency_code='PLN', original_amount='12.99', original_currency_code='USD'),
            **self.auth_headers(),
        )
        self.assertStatus(201)
        self.assertEqual(data['currency_code'], 'PLN')
        self.assertEqual(data['original_currency_code'], 'USD')


class TestFacetAutoAdjustment(TransactionAPITestCase):
    """Facet + original_account_id books the original-currency leg as a linked adjustment."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        self.usd = usd
        self.usd_account = AccountFactory(workspace=self.workspace, name='Dollars', currency=usd)

    def _facet_payload(self, **overrides):
        payload = self._payload(
            original_amount='12.99',
            original_currency_code='USD',
            original_account_id=self.usd_account.id,
        )
        payload.update(overrides)
        return payload

    def test_expense_facet_creates_negative_adjustment(self):
        data = self.post('/api/transactions', self._facet_payload(), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['original_account_id'], self.usd_account.id)
        self.assertIsNone(data['source_transaction_id'])

        adj = Transaction.objects.get(type='adjustment', source_transaction_id=data['id'])
        self.assertEqual(adj.account_id, self.usd_account.id)
        self.assertEqual(adj.currency.code, 'USD')
        self.assertEqual(adj.amount, Decimal('-12.99'))
        self.assertEqual(adj.date, date(2026, 7, 15))
        self.assertIsNone(adj.category_id)
        self.assertEqual(adj.created_by, self.user)
        self.assertEqual(adj.updated_by, self.user)
        self.assertIn('Test expense', adj.description)

    def test_income_facet_creates_positive_adjustment(self):
        data = self.post('/api/transactions', self._facet_payload(type='income', amount='50.00'), **self.auth_headers())
        self.assertStatus(201)
        adj = Transaction.objects.get(type='adjustment', source_transaction_id=data['id'])
        self.assertEqual(adj.amount, Decimal('12.99'))

    def test_facet_without_account_is_informational_only(self):
        data = self.post(
            '/api/transactions',
            self._payload(original_amount='12.99', original_currency_code='USD'),
            **self.auth_headers(),
        )
        self.assertStatus(201)
        self.assertIsNone(data['original_account_id'])
        self.assertEqual(Transaction.objects.count(), 1)

    def test_unknown_facet_account_returns_400(self):
        self.post('/api/transactions', self._facet_payload(original_account_id=99999), **self.auth_headers())
        self.assertStatus(400)

    def test_foreign_workspace_facet_account_returns_400(self):
        foreign = AccountFactory()  # own workspace; factory mints its own
        self.post('/api/transactions', self._facet_payload(original_account_id=foreign.id), **self.auth_headers())
        self.assertStatus(400)

    def test_archived_facet_account_returns_400(self):
        archived = AccountFactory(workspace=self.workspace, name='Old Dollars', currency=self.usd, is_archived=True)
        self.post('/api/transactions', self._facet_payload(original_account_id=archived.id), **self.auth_headers())
        self.assertStatus(400)

    def test_facet_account_currency_mismatch_returns_400(self):
        # self.account holds PLN while the facet currency is USD
        self.post('/api/transactions', self._facet_payload(original_account_id=self.account.id), **self.auth_headers())
        self.assertStatus(400)

    def test_facet_on_adjustment_returns_422(self):
        self.post(
            '/api/transactions',
            self._facet_payload(type='adjustment', amount='-12.99'),
            **self.auth_headers(),
        )
        self.assertStatus(422)

    def test_original_account_id_without_facet_pair_returns_422(self):
        self.post(
            '/api/transactions',
            self._payload(original_account_id=self.usd_account.id),
            **self.auth_headers(),
        )
        self.assertStatus(422)

    def test_idempotent_replay_does_not_duplicate_adjustment(self):
        headers = {**self.auth_headers(), 'HTTP_IDEMPOTENCY_KEY': 'facet-key'}
        first = self.post('/api/transactions', self._facet_payload(), **headers)
        self.assertStatus(201)
        second = self.post('/api/transactions', self._facet_payload(), **headers)
        self.assertStatus(201)
        self.assertEqual(second['id'], first['id'])
        self.assertEqual(Transaction.objects.count(), 2)  # source + exactly one adjustment

    def test_facet_account_balance_reflects_adjustment(self):
        self.post('/api/transactions', self._facet_payload(), **self.auth_headers())
        self.assertStatus(201)
        balance = self.get(f'/api/accounts/{self.usd_account.id}/balance', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(balance['balance'], '-12.99')  # opening 0.00 + adjustment -12.99

    def test_adjustment_detail_links_its_source(self):
        data = self.post('/api/transactions', self._facet_payload(), **self.auth_headers())
        self.assertStatus(201)
        adj_id = Transaction.objects.get(type='adjustment', source_transaction_id=data['id']).id
        detail = self.get(f'/api/transactions/{adj_id}', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(detail['source_transaction_id'], data['id'])
        self.assertIsNone(detail['original_account_id'])


class TestAutoAdjustmentLifecycle(TransactionAPITestCase):
    """Task 2: the linked adjustment follows the source through edit/delete; managed rows are locked."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        self.cash_eur = AccountFactory(
            workspace=self.workspace,
            name='Cash EUR',
            currency=Currency.objects.get(code='EUR', workspace=None),
            opening_balance=Decimal('50.00'),
        )

    def _create_faceted(self):
        """POST a PLN expense with an EUR facet tied to the EUR account; returns the created source."""
        data = self.post(
            '/api/transactions',
            self._payload(original_amount='12.99', original_currency_code='EUR', original_account_id=self.cash_eur.id),
            **self.auth_headers(),
        )
        self.assertStatus(201)
        return data

    def _linked(self, source_id):
        return Transaction.objects.filter(source_transaction_id=source_id).first()

    def test_update_syncs_adjustment_amount_and_sign(self):
        created = self._create_faceted()
        adj = self._linked(created['id'])
        self.assertEqual(adj.amount, Decimal('-12.99'))  # expense -> -original_amount

        self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(
                type='income',
                amount='60.00',
                original_amount='10.00',
                original_currency_code='EUR',
                original_account_id=self.cash_eur.id,
            ),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        adj.refresh_from_db()
        self.assertEqual(adj.amount, Decimal('10.00'))  # NEW type income -> +original_amount
        self.assertEqual(adj.id, self._linked(created['id']).id)  # in-place update, not delete+create

    def test_update_moves_adjustment_account(self):
        created = self._create_faceted()
        eur_second = AccountFactory(workspace=self.workspace, name='Second EUR', currency=self.cash_eur.currency)
        self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(
                original_amount='12.99',
                original_currency_code='EUR',
                original_account_id=eur_second.id,
            ),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        adj = self._linked(created['id'])
        self.assertEqual(adj.account_id, eur_second.id)
        self.assertEqual(adj.currency.code, 'EUR')

    def test_update_date_follows_source(self):
        created = self._create_faceted()
        self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(
                date='2026-08-01',
                original_amount='12.99',
                original_currency_code='EUR',
                original_account_id=self.cash_eur.id,
            ),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(self._linked(created['id']).date.isoformat(), '2026-08-01')

    def test_update_regenerates_description_via_shared_helper(self):
        created = self._create_faceted()
        self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(
                description='Renamed',
                original_amount='12.99',
                original_currency_code='EUR',
                original_account_id=self.cash_eur.id,
            ),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        adj = self._linked(created['id'])
        source = Transaction.objects.get(id=created['id'])
        # Locale-independent: the stored description IS the helper's output - one
        # derivation path for create and update (backend-testing skill rule).
        self.assertEqual(adj.description, TransactionService._auto_adjustment_description(source))
        self.assertIn('Renamed', adj.description)

    def test_update_unchecking_facet_deletes_adjustment(self):
        created = self._create_faceted()
        self.assertIsNotNone(self._linked(created['id']))

        data = self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(original_amount=None, original_currency_code=None, original_account_id=None),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertIsNone(data['original_amount'])
        self.assertIsNone(self._linked(created['id']))

    def test_update_facet_without_account_becomes_informational(self):
        created = self._create_faceted()
        data = self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(original_amount='12.99', original_currency_code='EUR', original_account_id=None),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['original_currency_code'], 'EUR')  # facet kept...
        self.assertIsNone(self._linked(created['id']))  # ...but adjustment deleted

    def test_re_put_same_payload_leaves_exactly_one_adjustment(self):
        created = self._create_faceted()
        payload = self._payload(
            original_amount='12.99',
            original_currency_code='EUR',
            original_account_id=self.cash_eur.id,
        )
        self.put(f'/api/transactions/{created["id"]}', payload, **self.auth_headers())
        self.assertStatus(200)
        self.put(f'/api/transactions/{created["id"]}', payload, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(
            Transaction.objects.filter(source_transaction_id=created['id']).count(),
            1,
        )

    def test_update_facet_recheck_after_clear_recreates_adjustment(self):
        created = self._create_faceted()
        self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(original_amount=None, original_currency_code=None, original_account_id=None),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertIsNone(self._linked(created['id']))

        self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(
                original_amount='15.00',
                original_currency_code='EUR',
                original_account_id=self.cash_eur.id,
            ),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        adj = self._linked(created['id'])
        self.assertIsNotNone(adj)
        self.assertEqual(adj.amount, Decimal('-15.00'))

    def test_update_legacy_facet_row_adding_account_creates_adjustment(self):
        """Pre-feature facet rows (informational) gain their adjustment on first edit - no backfill."""
        eur = Currency.objects.get(code='EUR', workspace=None)
        legacy = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            original_amount=Decimal('12.99'),
            original_currency=eur,
        )
        self.assertIsNone(self._linked(legacy.id))

        self.put(
            f'/api/transactions/{legacy.id}',
            self._payload(original_amount='12.99', original_currency_code='EUR', original_account_id=self.cash_eur.id),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        adj = self._linked(legacy.id)
        self.assertIsNotNone(adj)
        self.assertEqual(adj.amount, Decimal('-12.99'))

    def test_update_managed_row_returns_400(self):
        created = self._create_faceted()
        adj = self._linked(created['id'])
        data = self.put(f'/api/transactions/{adj.id}', self._payload(), **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(
            str(data['detail']),
            'This adjustment is managed by its transaction; edit the transaction instead',
        )

    def test_delete_managed_row_returns_400(self):
        created = self._create_faceted()
        adj = self._linked(created['id'])
        self.delete(f'/api/transactions/{adj.id}', **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(
            str(self.response.json()['detail']),
            'This adjustment is managed by its transaction; edit the transaction instead',
        )
        self.assertTrue(Transaction.objects.filter(id=adj.id).exists())  # nothing deleted
        self.assertTrue(Transaction.objects.filter(id=created['id']).exists())

    def test_delete_source_cascades_linked_adjustment(self):
        """CASCADE pin (data-deletion-gdpr skill): deleting the source removes exactly the linked adjustment."""
        created = self._create_faceted()
        other = TransactionFactory(account=self.account, workspace=self.workspace)
        adj = self._linked(created['id'])
        self.assertEqual(AccountService.balance(self.cash_eur), Decimal('50.00') - Decimal('12.99'))

        self.delete(f'/api/transactions/{created["id"]}', **self.auth_headers())
        self.assertStatus(204)
        self.assertFalse(Transaction.objects.filter(id=created['id']).exists())
        self.assertFalse(Transaction.objects.filter(id=adj.id).exists())
        self.assertTrue(Transaction.objects.filter(id=other.id).exists())  # nothing else removed
        self.assertEqual(AccountService.balance(self.cash_eur), Decimal('50.00'))  # balance restored

    def test_bulk_set_account_with_managed_row_returns_400(self):
        created = self._create_faceted()
        adj = self._linked(created['id'])
        eur_target = AccountFactory(
            workspace=self.workspace,
            name='EUR target',
            currency=self.cash_eur.currency,
        )  # EUR target isolates the managed guard from the currency guard

        self.post(
            '/api/transactions/bulk-account',
            {'transaction_ids': [adj.id], 'account_id': eur_target.id},
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.assertEqual(
            str(self.response.json()['detail']),
            'Selected transactions include auto-generated adjustments; move the source transaction instead',
        )
        adj.refresh_from_db()
        self.assertEqual(adj.account_id, self.cash_eur.id)  # all-or-nothing: nothing moved

    def test_update_same_archived_facet_account_allowed(self):
        created = self._create_faceted()
        self.cash_eur.is_archived = True
        self.cash_eur.save(update_fields=['is_archived'])

        self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(original_amount='12.99', original_currency_code='EUR', original_account_id=self.cash_eur.id),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(self._linked(created['id']).account_id, self.cash_eur.id)

    def test_update_retarget_to_other_archived_facet_account_returns_400(self):
        created = self._create_faceted()
        eur_archived = AccountFactory(
            workspace=self.workspace,
            name='Old EUR',
            currency=self.cash_eur.currency,
            is_archived=True,
        )
        self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(original_amount='12.99', original_currency_code='EUR', original_account_id=eur_archived.id),
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.assertEqual(self._linked(created['id']).account_id, self.cash_eur.id)  # untouched

    def test_copying_faceted_source_gets_own_adjustment(self):
        """Copy = a fresh POST through the create path -> its own adjustment (no special code)."""
        self._create_faceted()
        second = self._create_faceted()
        self.assertEqual(Transaction.objects.filter(source_transaction_id=second['id']).count(), 1)
        self.assertEqual(
            Transaction.objects.filter(source_transaction__isnull=False, workspace=self.workspace).count(),
            2,
        )

    def test_second_adjustment_for_same_source_violates_constraint(self):
        """At most one generated adjustment per source - original_account_id and the export read [0]."""
        from django.db import IntegrityError
        from django.db import transaction as db_transaction

        created = self._create_faceted()
        with self.assertRaises(IntegrityError), db_transaction.atomic():
            TransactionFactory(
                account=self.cash_eur,
                workspace=self.workspace,
                type='adjustment',
                amount=Decimal('-1.00'),
                source_transaction_id=created['id'],
            )

    def _attach_to(self, trans):
        return TransactionAttachment.objects.create(
            transaction=trans,
            file_key=f'attachments/{self.workspace.id}/{trans.id}/receipt.jpg',
            filename='receipt.jpg',
            content_type='image/jpeg',
            size=9,
        )

    @mock.patch('transactions.attachments.StorageService')
    def test_delete_source_cleans_linked_adjustment_storage(self, storage):
        """The CASCADE removes the adjustment's attachment rows; the sweep must cover their objects."""
        storage._is_enabled.return_value = True
        created = self._create_faceted()
        attachment = self._attach_to(self._linked(created['id']))

        self.delete(f'/api/transactions/{created["id"]}', **self.auth_headers())
        self.assertStatus(204)
        storage.delete_file.assert_called_once()
        self.assertEqual(storage.delete_file.call_args[0][1], attachment.file_key)

    @mock.patch('transactions.attachments.StorageService')
    def test_update_dropping_adjustment_cleans_its_storage(self, storage):
        storage._is_enabled.return_value = True
        created = self._create_faceted()
        attachment = self._attach_to(self._linked(created['id']))

        self.put(f'/api/transactions/{created["id"]}', self._payload(), **self.auth_headers())
        self.assertStatus(200)
        self.assertIsNone(self._linked(created['id']))
        storage.delete_file.assert_called_once()
        self.assertEqual(storage.delete_file.call_args[0][1], attachment.file_key)


class TestDerivedPeriods(TransactionAPITestCase):
    def test_create_with_category_materializes_period(self):
        self.assertEqual(Period.objects.filter(budget=self.budget).count(), 0)

        self.post('/api/transactions', self._payload(category_id=self.groceries.id), **self.auth_headers())
        self.assertStatus(201)

        periods = Period.objects.filter(budget=self.budget)
        self.assertEqual(periods.count(), 1)
        self.assertEqual(periods.first().start_date, date(2026, 7, 1))

    def test_date_change_materializes_next_period(self):
        created = self.post('/api/transactions', self._payload(category_id=self.groceries.id), **self.auth_headers())
        self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(category_id=self.groceries.id, date='2026-08-03'),
            **self.auth_headers(),
        )
        self.assertStatus(200)

        starts = set(Period.objects.filter(budget=self.budget).values_list('start_date', flat=True))
        self.assertEqual(starts, {date(2026, 7, 1), date(2026, 8, 1)})

    def test_no_category_no_period(self):
        self.post('/api/transactions', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(Period.objects.filter(workspace=self.workspace).count(), 0)

    def test_custom_cadence_without_covering_period_returns_400(self):
        custom_budget = BudgetFactory(workspace=self.workspace, cadence=Cadence.CUSTOM)
        category = CategoryFactory(budget=custom_budget, workspace=self.workspace, name='Trip Food')
        self.post('/api/transactions', self._payload(category_id=category.id), **self.auth_headers())
        self.assertStatus(400)

    def test_archived_category_returns_400(self):
        archived = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Old', is_archived=True)
        self.post('/api/transactions', self._payload(category_id=archived.id), **self.auth_headers())
        self.assertStatus(400)

    def test_foreign_workspace_category_returns_400(self):
        foreign = CategoryFactory()
        self.post('/api/transactions', self._payload(category_id=foreign.id), **self.auth_headers())
        self.assertStatus(400)


class TestFiltersAndTotals(TransactionAPITestCase):
    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        self.usd_account = AccountFactory(workspace=self.workspace, name='Dollars', currency=usd)

        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            description='Groceries run',
            category=self.groceries,
            amount=Decimal('40.00'),
            type='expense',
        )
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 10),
            description='Salary',
            amount=Decimal('500.00'),
            type='income',
        )
        TransactionFactory(
            account=self.usd_account,
            workspace=self.workspace,
            date=date(2026, 6, 10),
            description='US expense',
            amount=Decimal('30.00'),
            type='expense',
        )
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 12),
            description='Reconcile',
            amount=Decimal('-15.00'),
            type='adjustment',
        )

    def test_filter_by_date_range(self):
        data = self.get('/api/transactions?date_from=2026-07-01&date_to=2026-07-31', **self.auth_headers())
        self.assertEqual(data['total'], 3)

    def test_filter_by_account(self):
        data = self.get(f'/api/transactions?account_id={self.usd_account.id}', **self.auth_headers())
        self.assertEqual(data['total'], 1)
        self.assertEqual(data['items'][0]['currency_code'], 'USD')

    def test_filter_by_multiple_accounts(self):
        data = self.get(
            f'/api/transactions?account_id={self.account.id}&account_id={self.usd_account.id}',
            **self.auth_headers(),
        )
        self.assertEqual(data['total'], 4)

    def test_filter_by_own_currency(self):
        data = self.get('/api/transactions?currency_code=USD', **self.auth_headers())
        self.assertEqual(data['total'], 1)
        self.assertEqual(data['items'][0]['currency_code'], 'USD')

    def test_filter_by_multiple_currencies(self):
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        eur_account = AccountFactory(workspace=self.workspace, name='Euros', currency=eur)
        TransactionFactory(
            account=eur_account,
            workspace=self.workspace,
            date=date(2026, 7, 8),
            description='Euro expense',
            amount=Decimal('20.00'),
            type='expense',
        )

        data = self.get('/api/transactions?currency_code=USD&currency_code=EUR', **self.auth_headers())
        # The three PLN-account rows stay excluded.
        self.assertEqual(data['total'], 2)
        self.assertEqual({t['currency_code'] for t in data['items']}, {'USD', 'EUR'})

    def test_currency_filter_matches_account_less_by_own_currency(self):
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        TransactionFactory(
            account=None,
            currency=usd,
            workspace=self.workspace,
            date=date(2026, 7, 14),
            description='Cash expense',
            amount=Decimal('15.00'),
            type='expense',
        )

        data = self.get('/api/transactions?currency_code=USD', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['total'], 2)
        self.assertTrue(all(t['currency_code'] == 'USD' for t in data['items']))

    def test_currency_filter_never_matches_original_facet(self):
        # A THB original facet on a PLN-account transaction: the filter targets
        # the stored own currency, never the facet.
        thb = Currency.objects.get(workspace__isnull=True, code='THB')
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 9),
            description='Paid in baht, settled in PLN',
            amount=Decimal('50.00'),
            type='expense',
            original_amount=Decimal('400.00'),
            original_currency=thb,
        )

        data = self.get('/api/transactions?currency_code=THB', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['total'], 0)

        # The same row matches its ACCOUNT currency (3 setUp rows + the facet row).
        data = self.get('/api/transactions?currency_code=PLN', **self.auth_headers())
        self.assertEqual(data['total'], 4)

    def test_currency_filter_unknown_code_returns_empty(self):
        data = self.get('/api/transactions?currency_code=XXX', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['total'], 0)

    def test_filter_by_budget(self):
        data = self.get(f'/api/transactions?budget_id={self.budget.id}', **self.auth_headers())
        self.assertEqual(data['total'], 1)
        self.assertEqual(data['items'][0]['category_name'], 'Groceries')

    def test_response_includes_category_budget_id(self):
        data = self.get(f'/api/transactions?budget_id={self.budget.id}', **self.auth_headers())
        self.assertEqual(data['items'][0]['category_budget_id'], self.budget.id)

        uncategorized = self.get('/api/transactions?transaction_type=income', **self.auth_headers())
        self.assertIsNone(uncategorized['items'][0]['category_budget_id'])

    def test_filter_by_type(self):
        data = self.get('/api/transactions?transaction_type=income', **self.auth_headers())
        self.assertEqual(data['total'], 1)

    def test_totals_grouped_per_own_currency(self):
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        TransactionFactory(
            account=None,
            currency=eur,
            workspace=self.workspace,
            date=date(2026, 7, 14),
            description='Cash tip',
            amount=Decimal('25.00'),
            type='expense',
        )

        totals = self.get('/api/transactions/totals?group_by=type', **self.auth_headers())['totals']
        as_map = {(t['group'], t['currency']): t['total'] for t in totals}
        # Account-having rows keep grouping by their (stored) account currency.
        self.assertEqual(as_map[('expense', 'PLN')], '40.00')
        self.assertEqual(as_map[('expense', 'USD')], '30.00')
        self.assertEqual(as_map[('income', 'PLN')], '500.00')
        self.assertNotIn(('adjustment', 'PLN'), as_map)
        # The account-less row groups by its stored own currency.
        self.assertEqual(as_map[('expense', 'EUR')], '25.00')

    def test_totals_currency_filter_returns_only_matching_groups(self):
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        TransactionFactory(
            account=None,
            currency=eur,
            workspace=self.workspace,
            date=date(2026, 7, 14),
            description='Cash tip',
            amount=Decimal('25.00'),
            type='expense',
        )

        totals = self.get('/api/transactions/totals?currency_code=EUR', **self.auth_headers())['totals']
        as_map = {(t['group'], t['currency']): t['total'] for t in totals}
        # Whole-map equality: only the EUR group survives - the PLN and USD
        # setUp groups are absent, exactly like the list endpoint's filter.
        self.assertEqual(as_map, {('expense', 'EUR'): '25.00'})

        # Multi-value repetition widens the filter but still excludes PLN.
        totals = self.get('/api/transactions/totals?currency_code=EUR&currency_code=USD', **self.auth_headers())[
            'totals'
        ]
        as_map = {(t['group'], t['currency']): t['total'] for t in totals}
        self.assertEqual(as_map, {('expense', 'EUR'): '25.00', ('expense', 'USD'): '30.00'})

    def test_totals_category_branch_groups_account_less_by_own_currency(self):
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        pln_groceries = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            description='Groceries run',
            category=self.groceries,
            amount=Decimal('40.00'),
            type='expense',
        )
        TransactionItemFactory(
            transaction=pln_groceries,
            position=0,
            name='',
            quantity=Decimal('1'),
            unit_price=None,
            line_total=Decimal('40.00'),
            category=None,
            is_remainder=True,
        )
        account_less = TransactionFactory(
            account=None,
            currency=usd,
            workspace=self.workspace,
            date=date(2026, 7, 14),
            description='Cash groceries',
            category=self.groceries,
            amount=Decimal('12.00'),
            type='expense',
        )
        TransactionItemFactory(
            transaction=account_less,
            position=0,
            name='',
            quantity=Decimal('1'),
            unit_price=None,
            line_total=Decimal('12.00'),
            category=None,
            is_remainder=True,
        )

        totals = self.get('/api/transactions/totals?group_by=category', **self.auth_headers())['totals']
        as_map = {(t['group'], t['currency']): t['total'] for t in totals}
        self.assertEqual(as_map, {('Groceries', 'PLN'): '40.00', ('Groceries', 'USD'): '12.00'})

    def test_totals_filtered_by_multiple_accounts(self):
        totals = self.get(
            f'/api/transactions/totals?account_id={self.account.id}&account_id={self.usd_account.id}',
            **self.auth_headers(),
        )['totals']
        as_map = {(t['group'], t['currency']): t['total'] for t in totals}
        self.assertEqual(as_map[('expense', 'PLN')], '40.00')
        self.assertEqual(as_map[('expense', 'USD')], '30.00')
        self.assertEqual(as_map[('income', 'PLN')], '500.00')

    def test_totals_filtered_by_budget(self):
        # Only the categorized grocery expense belongs to the budget.
        totals = self.get(f'/api/transactions/totals?budget_id={self.budget.id}', **self.auth_headers())['totals']
        as_map = {(t['group'], t['currency']): t['total'] for t in totals}
        self.assertEqual(as_map, {('expense', 'PLN'): '40.00'})

    def test_totals_combined_excludes_adjustments(self):
        data = self.get('/api/transactions/totals?group_by=type,category', **self.auth_headers())
        by_type_groups = {t['group'] for t in data['by_type']}
        self.assertEqual(by_type_groups, {'income', 'expense'})

    def test_totals_combined_includes_account_less(self):
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        TransactionFactory(
            account=None,
            currency=eur,
            workspace=self.workspace,
            date=date(2026, 7, 14),
            description='Cash tip',
            amount=Decimal('25.00'),
            type='expense',
        )

        data = self.get('/api/transactions/totals?group_by=type,category', **self.auth_headers())
        by_type = {(t['group'], t['currency']): t['total'] for t in data['by_type']}
        self.assertEqual(by_type[('expense', 'EUR')], '25.00')
        self.assertEqual(by_type[('expense', 'PLN')], '40.00')

    def test_totals_combined_currency_filter(self):
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        cash_tip = TransactionFactory(
            account=None,
            currency=eur,
            workspace=self.workspace,
            date=date(2026, 7, 14),
            description='Cash tip',
            amount=Decimal('25.00'),
            type='expense',
        )
        TransactionItemFactory(
            transaction=cash_tip,
            position=0,
            name='',
            quantity=Decimal('1'),
            unit_price=None,
            line_total=Decimal('25.00'),
            category=None,
            is_remainder=True,
        )

        data = self.get('/api/transactions/totals?group_by=type,category&currency_code=EUR', **self.auth_headers())
        by_type = {(t['group'], t['currency']): t['total'] for t in data['by_type']}
        by_category = {(t['group'], t['currency']): t['total'] for t in data['by_category']}
        self.assertEqual(by_type, {('expense', 'EUR'): '25.00'})
        # Both combined views honor the filter - no PLN/USD groups anywhere.
        self.assertEqual(by_category, {('Uncategorized', 'EUR'): '25.00'})

    def test_workspace_scoping(self):
        foreign = TransactionFactory()
        data = self.get('/api/transactions', **self.auth_headers())
        self.assertNotIn(foreign.id, [t['id'] for t in data['items']])

    def test_list_page_size_cap(self):
        self.get('/api/transactions?page_size=1000', **self.auth_headers())
        self.assertStatus(422)

        self.get('/api/transactions?page_size=0', **self.auth_headers())
        self.assertStatus(422)

        # An in-range off-allowlist size is rejected too (it used to be
        # silently served as 25 rows), and the 422 message names the sizes.
        data = self.get('/api/transactions?page_size=5', **self.auth_headers())
        self.assertStatus(422)
        self.assertIn('page_size must be one of: 10, 25, 50, 100, 200', data['detail'][0]['msg'])

        # Every allowed size keeps working; 200 is the largest supported page
        # size (frontend PAGE_SIZE_OPTIONS / backend ALLOWED_PAGE_SIZES) - the
        # stored user preference must keep working under the cap.
        for size in ALLOWED_PAGE_SIZES:
            self.get(f'/api/transactions?page_size={size}', **self.auth_headers())
            self.assertStatus(200)

    def test_ordering_by_own_currency_allowed(self):
        self.get('/api/transactions?ordering=currency__code', **self.auth_headers())
        self.assertStatus(200)

    def test_ordering_by_account_currency_rejected(self):
        self.get('/api/transactions?ordering=account__currency__code', **self.auth_headers())
        self.assertStatus(422)


class TestItemCategoryTotalsAndFilters(TransactionAPITestCase):
    """Item-based category attribution (post coverage-invariant).

    Totals group by effective category over item rows; category_id/budget_id
    list filters OR-match item categories with distinct pagination.
    """

    def setUp(self):
        super().setUp()
        self.household = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Household')

    def _mixed_tx(self, **overrides):
        """Expense of 100.00 categorized Groceries (the default): 60.00
        explicit Household item + 40.00 remainder item inheriting the
        transaction's category. `category` may be overridden (e.g. None)
        for read-side states the write paths would reject."""
        overrides.setdefault('category', self.groceries)
        tx = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 16),
            description='Grocery run',
            amount=Decimal('100.00'),
            type='expense',
            **overrides,
        )
        TransactionItemFactory(
            transaction=tx,
            position=0,
            name='Detergent',
            quantity=Decimal('1'),
            unit_price=Decimal('60.00'),
            line_total=Decimal('60.00'),
            category=self.household,
        )
        TransactionItemFactory(
            transaction=tx,
            position=1,
            name='',
            quantity=Decimal('1'),
            unit_price=None,
            line_total=Decimal('40.00'),
            category=None,
            is_remainder=True,
        )
        return tx

    def test_totals_category_groups_by_effective_category(self):
        self._mixed_tx()

        totals = self.get('/api/transactions/totals?group_by=category', **self.auth_headers())['totals']
        as_map = {(t['group'], t['currency']): t['total'] for t in totals}
        self.assertEqual(as_map, {('Household', 'PLN'): '60.00', ('Groceries', 'PLN'): '40.00'})

    def test_totals_category_uncategorized_label_preserved(self):
        cash = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 17),
            description='Cash expense',
            category=None,
            amount=Decimal('50.00'),
            type='expense',
        )
        TransactionItemFactory(
            transaction=cash,
            position=0,
            name='',
            quantity=Decimal('1'),
            unit_price=None,
            line_total=Decimal('50.00'),
            category=None,
            is_remainder=True,
        )

        totals = self.get('/api/transactions/totals?group_by=category', **self.auth_headers())['totals']
        as_map = {(t['group'], t['currency']): t['total'] for t in totals}
        self.assertEqual(as_map, {(str(TotalsLabel.UNCATEGORIZED), 'PLN'): '50.00'})

    def test_totals_category_excludes_adjustments(self):
        self._mixed_tx()
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 18),
            description='Reconcile',
            amount=Decimal('-15.00'),
            type='adjustment',
        )

        totals = self.get('/api/transactions/totals?group_by=category', **self.auth_headers())['totals']
        as_map = {(t['group'], t['currency']): t['total'] for t in totals}
        self.assertEqual(as_map, {('Household', 'PLN'): '60.00', ('Groceries', 'PLN'): '40.00'})

    def test_totals_category_filter_selects_transactions_attributes_items(self):
        self._mixed_tx()

        totals = self.get(
            f'/api/transactions/totals?group_by=category&category_id={self.household.id}', **self.auth_headers()
        )['totals']
        as_map = {(t['group'], t['currency']): t['total'] for t in totals}
        # Selection is whole-transaction (the item arm matches the mixed tx);
        # attribution stays per item, so BOTH categories of that tx appear.
        self.assertEqual(as_map, {('Household', 'PLN'): '60.00', ('Groceries', 'PLN'): '40.00'})

    def test_totals_combined_type_from_amounts_category_from_items(self):
        self._mixed_tx()
        salary = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 19),
            description='Salary',
            category=None,
            amount=Decimal('500.00'),
            type='income',
        )
        TransactionItemFactory(
            transaction=salary,
            position=0,
            name='',
            quantity=Decimal('1'),
            unit_price=None,
            line_total=Decimal('500.00'),
            category=None,
            is_remainder=True,
        )

        data = self.get('/api/transactions/totals?group_by=type,category', **self.auth_headers())
        by_type = {(t['group'], t['currency']): t['total'] for t in data['by_type']}
        by_category = {(t['group'], t['currency']): t['total'] for t in data['by_category']}
        # Type grouping stays on whole transaction amounts...
        self.assertEqual(by_type, {('expense', 'PLN'): '100.00', ('income', 'PLN'): '500.00'})
        # ...category grouping moves to item effective totals.
        self.assertEqual(
            by_category,
            {('Household', 'PLN'): '60.00', ('Groceries', 'PLN'): '40.00', ('Uncategorized', 'PLN'): '500.00'},
        )

    def test_filter_by_category_matches_item_category(self):
        tx = self._mixed_tx()

        data = self.get(f'/api/transactions?category_id={self.household.id}', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['total'], 1)
        self.assertEqual([t['id'] for t in data['items']], [tx.id])

    def test_filter_by_category_distinct_no_duplicates_in_pagination(self):
        tx = self._mixed_tx()
        # Both arms match tx2 (category AND two explicit items) - three joined
        # rows collapse to one after distinct.
        tx2 = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 20),
            description='Bulk run',
            category=self.household,
            amount=Decimal('100.00'),
            type='expense',
            created_by=self.user,
            updated_by=self.user,
        )
        TransactionItemFactory(
            transaction=tx2,
            position=0,
            name='Soap',
            quantity=Decimal('1'),
            unit_price=Decimal('30.00'),
            line_total=Decimal('30.00'),
            category=self.household,
        )
        TransactionItemFactory(
            transaction=tx2,
            position=1,
            name='Sponges',
            quantity=Decimal('1'),
            unit_price=Decimal('20.00'),
            line_total=Decimal('20.00'),
            category=self.household,
        )
        TransactionItemFactory(
            transaction=tx2,
            position=2,
            name='',
            quantity=Decimal('1'),
            unit_price=None,
            line_total=Decimal('50.00'),
            category=None,
            is_remainder=True,
        )
        # Control: categorized transaction whose items all inherit - no match.
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 21),
            description='Plain groceries',
            category=self.groceries,
            amount=Decimal('70.00'),
            type='expense',
            created_by=self.user,
            updated_by=self.user,
        )

        data = self.get(f'/api/transactions?category_id={self.household.id}&page_size=10', **self.auth_headers())
        self.assertEqual(data['total'], 2)
        ids = [t['id'] for t in data['items']]
        self.assertEqual(sorted(ids), sorted([tx.id, tx2.id]))
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(data['total_pages'], 1)

        # Page-boundary count: one row per transaction even across pages.
        # (page_size=1 is not an ALLOWED_PAGE_SIZE - request validation
        # rejects it with a 422 - so the boundary is crossed at the
        # minimum allowed size, 10, with 9 more item-duplicated rows.)
        for i in range(9):
            extra = TransactionFactory(
                account=self.account,
                workspace=self.workspace,
                date=date(2026, 7, 23),
                description=f'Bulk run {i}',
                category=self.household,
                amount=Decimal('10.00'),
                type='expense',
                created_by=self.user,
                updated_by=self.user,
            )
            TransactionItemFactory(
                transaction=extra,
                position=0,
                name='Soap',
                quantity=Decimal('1'),
                unit_price=Decimal('10.00'),
                line_total=Decimal('10.00'),
                category=self.household,
            )

        page1 = self.get(f'/api/transactions?category_id={self.household.id}&page_size=10', **self.auth_headers())
        self.assertEqual(page1['total'], 11)
        self.assertEqual(page1['total_pages'], 2)
        self.assertEqual(len(page1['items']), 10)

        page2 = self.get(
            f'/api/transactions?category_id={self.household.id}&page_size=10&page=2', **self.auth_headers()
        )
        self.assertEqual(page2['total'], 11)
        across_pages = [t['id'] for t in page1['items']] + [t['id'] for t in page2['items']]
        self.assertEqual(len(across_pages), 11)
        self.assertEqual(len(across_pages), len(set(across_pages)))

    def test_filter_by_budget_matches_items_when_transaction_category_cleared(self):
        # The SET_NULL aftermath of a category delete: tx.category is NULL but
        # explicit item categories still attribute the transaction to the budget.
        tx = self._mixed_tx(category=None)
        Transaction.objects.filter(id=tx.id).update(category=None)

        data = self.get(f'/api/transactions?budget_id={self.budget.id}', **self.auth_headers())
        self.assertEqual(data['total'], 1)
        self.assertEqual([t['id'] for t in data['items']], [tx.id])

    def test_category_and_budget_filters_intersect(self):
        self._mixed_tx()
        other_budget = BudgetFactory(workspace=self.workspace)
        other_cat = CategoryFactory(budget=other_budget, workspace=self.workspace, name='Other')
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 22),
            description='Other budget expense',
            category=other_cat,
            amount=Decimal('10.00'),
            type='expense',
        )

        # A single OR-chain would union these filters and return the mixed tx;
        # correct semantics AND them: nothing matches both.
        data = self.get(
            f'/api/transactions?category_id={self.household.id}&budget_id={other_budget.id}', **self.auth_headers()
        )
        self.assertEqual(data['total'], 0)

        data = self.get(
            f'/api/transactions?category_id={self.household.id}&budget_id={self.budget.id}', **self.auth_headers()
        )
        self.assertEqual(data['total'], 1)

    def test_ordering_with_item_category_filter(self):
        # SELECT DISTINCT + ORDER BY a related column must compile, not 500.
        self._mixed_tx()
        self.get(f'/api/transactions?category_id={self.household.id}&ordering=category__name', **self.auth_headers())
        self.assertStatus(200)


class TestBulkSetAccount(TransactionAPITestCase):
    def setUp(self):
        super().setUp()
        self.second = AccountFactory(workspace=self.workspace, name='Second')
        self.trans1 = TransactionFactory(account=self.account, workspace=self.workspace)
        self.trans2 = TransactionFactory(account=self.account, workspace=self.workspace)

    def test_bulk_set_account(self):
        payload = {'transaction_ids': [self.trans1.id, self.trans2.id], 'account_id': self.second.id}
        data = self.post('/api/transactions/bulk-account', payload, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['updated'], 2)
        self.trans1.refresh_from_db()
        self.assertEqual(self.trans1.account_id, self.second.id)

    def test_bulk_with_foreign_transaction_applies_nothing(self):
        foreign = TransactionFactory()
        payload = {'transaction_ids': [self.trans1.id, foreign.id], 'account_id': self.second.id}
        self.post('/api/transactions/bulk-account', payload, **self.auth_headers())
        self.assertStatus(400)
        self.trans1.refresh_from_db()
        self.assertEqual(self.trans1.account_id, self.account.id)

    def test_bulk_to_other_currency_account_returns_400(self):
        """A cross-currency move would silently reinterpret amounts."""
        from currencies.models import Currency

        eur, _ = Currency.objects.get_or_create(
            code='EUR', workspace=None, defaults={'name': 'Euro', 'symbol': '€', 'decimals': 2}
        )
        eur_account = AccountFactory(workspace=self.workspace, name='Euro acct', currency=eur)

        payload = {'transaction_ids': [self.trans1.id, self.trans2.id], 'account_id': eur_account.id}
        self.post('/api/transactions/bulk-account', payload, **self.auth_headers())
        self.assertStatus(400)
        self.trans1.refresh_from_db()
        self.assertEqual(self.trans1.account_id, self.account.id)

    def test_bulk_assigns_account_less_row_with_matching_currency(self):
        """Pocket-cash path: an account-less PLN row can be assigned to a PLN account."""
        pln = Currency.objects.get(workspace__isnull=True, code='PLN')
        account_less = TransactionFactory(account=None, currency=pln, workspace=self.workspace)

        payload = {'transaction_ids': [account_less.id], 'account_id': self.second.id}
        data = self.post('/api/transactions/bulk-account', payload, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['updated'], 1)
        account_less.refresh_from_db()
        self.assertEqual(account_less.account_id, self.second.id)

    def test_bulk_account_less_row_with_other_currency_returns_400(self):
        usd, _ = Currency.objects.get_or_create(
            code='USD', workspace=None, defaults={'name': 'US Dollar', 'symbol': '$', 'decimals': 2}
        )
        account_less = TransactionFactory(account=None, currency=usd, workspace=self.workspace)

        payload = {'transaction_ids': [account_less.id], 'account_id': self.second.id}
        self.post('/api/transactions/bulk-account', payload, **self.auth_headers())
        self.assertStatus(400)
        account_less.refresh_from_db()
        self.assertIsNone(account_less.account_id)


class TestAccountBalanceWithTransactions(TransactionAPITestCase):
    def test_balance_formula(self):
        """opening 100 + income 50 − expense 30 + adjustment(−20) = 100."""
        TransactionFactory(account=self.account, workspace=self.workspace, amount=Decimal('50.00'), type='income')
        TransactionFactory(account=self.account, workspace=self.workspace, amount=Decimal('30.00'), type='expense')
        TransactionFactory(account=self.account, workspace=self.workspace, amount=Decimal('-20.00'), type='adjustment')

        self.assertEqual(AccountService.balance(self.account), Decimal('100.00'))

    def test_account_delete_blocked_with_transactions_archive_allowed(self):
        TransactionFactory(account=self.account, workspace=self.workspace)

        self.delete(f'/api/accounts/{self.account.id}', **self.auth_headers())
        self.assertStatus(400)

        self.patch(f'/api/accounts/{self.account.id}/archive', {'is_archived': True}, **self.auth_headers())
        self.assertStatus(200)


class TestUpdateDelete(TransactionAPITestCase):
    def test_update_on_archived_account_allowed(self):
        """Archiving keeps history editable - only retargeting to archived is blocked."""
        created = self.post('/api/transactions', self._payload(account_id=self.account.id), **self.auth_headers())
        self.account.is_archived = True
        self.account.save(update_fields=['is_archived'])

        data = self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(account_id=self.account.id, description='Fixed typo'),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['description'], 'Fixed typo')

    def test_update_retarget_to_archived_account_returns_400(self):
        archived = AccountFactory(workspace=self.workspace, name='Old', is_archived=True)
        created = self.post('/api/transactions', self._payload(account_id=self.account.id), **self.auth_headers())

        self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(account_id=archived.id),
            **self.auth_headers(),
        )
        self.assertStatus(400)

    def test_update_moves_between_accounts(self):
        second = AccountFactory(workspace=self.workspace, name='Second')
        created = self.post('/api/transactions', self._payload(account_id=self.account.id), **self.auth_headers())

        data = self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(account_id=second.id, description='Moved'),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['account_id'], second.id)

    def test_update_account_id_none_clears_the_account(self):
        """account_id is authoritative on update: None clears it (currency_code becomes required)."""
        created = self.post('/api/transactions', self._payload(account_id=self.account.id), **self.auth_headers())

        data = self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(account_id=None, currency_code='PLN', description='Cleared'),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertIsNone(data['account_id'])
        self.assertIsNone(data['account_name'])
        self.assertEqual(data['currency_code'], 'PLN')

    def test_update_account_less_without_currency_returns_400(self):
        created = self.post('/api/transactions', self._payload(account_id=self.account.id), **self.auth_headers())
        self.put(f'/api/transactions/{created["id"]}', self._payload(account_id=None), **self.auth_headers())
        self.assertStatus(400)

    def test_update_with_null_category(self):
        """Explicit category_id=null must update fine (modal sends null when budget changes)."""
        created = self.post(
            '/api/transactions',
            self._payload(account_id=self.account.id, category_id=self.groceries.id),
            **self.auth_headers(),
        )

        data = self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(
                account_id=self.account.id,
                category_id=None,
                original_amount=None,
                original_currency_code=None,
            ),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertIsNone(data['category_id'])
        self.assertIsNone(data['category_budget_id'])

    def test_delete(self):
        trans = TransactionFactory(account=self.account, workspace=self.workspace)
        self.delete(f'/api/transactions/{trans.id}', **self.auth_headers())
        self.assertStatus(204)
        self.assertFalse(Transaction.objects.filter(id=trans.id).exists())

    def test_viewer_cannot_write(self):
        trans = TransactionFactory(account=self.account, workspace=self.workspace)
        from workspaces.models import WorkspaceMember

        WorkspaceMember.objects.filter(user=self.user).update(role='viewer')
        self.post('/api/transactions', self._payload(), **self.auth_headers())
        self.assertStatus(403)
        self.delete(f'/api/transactions/{trans.id}', **self.auth_headers())
        self.assertStatus(403)


class TestTransactionNote(TransactionAPITestCase):
    """Optional free-text note on POST/PUT /transactions (item G backend half)."""

    def test_create_with_note_round_trips(self):
        data = self.post('/api/transactions', self._payload(note='Split with Ania'), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['note'], 'Split with Ania')

        detail = self.get(f'/api/transactions/{data["id"]}', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(detail['note'], 'Split with Ania')
        self.assertEqual(Transaction.objects.get(id=data['id']).note, 'Split with Ania')

    def test_create_without_note_is_none(self):
        data = self.post('/api/transactions', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        self.assertIsNone(data['note'])
        self.assertIsNone(Transaction.objects.get(id=data['id']).note)

    def test_update_replaces_and_clears_note(self):
        """Full-replace semantics: an absent note key on PUT stores None."""
        created = self.post('/api/transactions', self._payload(note='First note'), **self.auth_headers())
        self.assertStatus(201)

        data = self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(note='Second note'),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['note'], 'Second note')

        data = self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(),  # no note key -> cleared
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertIsNone(data['note'])
        self.assertIsNone(Transaction.objects.get(id=created['id']).note)

    def test_note_over_max_length_rejected(self):
        self.post('/api/transactions', self._payload(note='x' * 2001), **self.auth_headers())
        self.assertStatus(422)  # Pydantic max_length=2000

    def test_note_does_not_change_amount_or_balance(self):
        """The note is informational - the amount stays authoritative."""
        balance_before = AccountService.balance(self.account)
        data = self.post(
            '/api/transactions',
            self._payload(amount='50.00', note='x' * 2000),
            **self.auth_headers(),
        )
        self.assertStatus(201)
        trans = Transaction.objects.get(id=data['id'])
        self.assertEqual(trans.amount, Decimal('50.00'))
        # opening_balance 100.00 − expense 50.00
        self.assertEqual(AccountService.balance(self.account), balance_before - Decimal('50.00'))


class TestExportImport(TransactionAPITestCase):
    def test_export_includes_account_currency_original(self):
        usd = CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            description='Converted payment',
            amount=Decimal('51.20'),
            type='expense',
            original_amount=Decimal('12.99'),
            original_currency=usd,
        )

        response = self.client.get('/api/transactions/export/', **self.auth_headers())
        self.assertEqual(response.status_code, 200)
        rows = json.loads(response.content)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['account_name'], 'Main')
        self.assertEqual(rows[0]['currency_code'], 'PLN')
        self.assertEqual(rows[0]['original_amount'], '12.99')
        self.assertEqual(rows[0]['original_currency_code'], 'USD')

    def test_export_account_less_row_emits_null_account_name(self):
        usd = CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        TransactionFactory(
            account=None,
            currency=usd,
            workspace=self.workspace,
            date=date(2026, 7, 6),
            description='Cash tip',
            amount=Decimal('5.00'),
            type='expense',
        )

        response = self.client.get('/api/transactions/export/', **self.auth_headers())
        self.assertEqual(response.status_code, 200)
        rows = json.loads(response.content)
        self.assertEqual(len(rows), 1)
        self.assertIsNone(rows[0]['account_name'])
        self.assertEqual(rows[0]['currency_code'], 'USD')

    def test_export_includes_note(self):
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 7),
            description='Noted expense',
            note='Reimbursable',
            amount=Decimal('15.00'),
            type='expense',
        )

        response = self.client.get('/api/transactions/export/', **self.auth_headers())
        self.assertEqual(response.status_code, 200)
        rows = json.loads(response.content)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['note'], 'Reimbursable')

    def test_export_note_less_row_emits_null(self):
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 7),
            description='Plain expense',
            amount=Decimal('15.00'),
            type='expense',
        )

        response = self.client.get('/api/transactions/export/', **self.auth_headers())
        self.assertEqual(response.status_code, 200)
        rows = json.loads(response.content)
        self.assertEqual(len(rows), 1)
        self.assertIsNone(rows[0]['note'])

    def test_export_includes_auto_adjustment_as_plain_row(self):
        """In-app spreadsheet keeps auto-created adjustments: they are real
        balance movements on real accounts, so excluding them would break
        reconciliation against in-app balances. (The GDPR round-trip is the
        only consumer that must skip them - it does so in users/services.py.)"""
        usd = CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        cash_usd = AccountFactory(workspace=self.workspace, name='Cash USD', currency=usd)
        source = TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            description='Converted payment',
            amount=Decimal('51.20'),
            type='expense',
            original_amount=Decimal('200.00'),
            original_currency=usd,
        )
        TransactionFactory(
            account=cash_usd,
            workspace=self.workspace,
            date=date(2026, 7, 5),
            description='Auto adjustment',
            amount=Decimal('-200.00'),
            type='adjustment',
            source_transaction=source,
        )

        response = self.client.get('/api/transactions/export/', **self.auth_headers())
        self.assertEqual(response.status_code, 200)
        rows = json.loads(response.content)
        self.assertEqual(len(rows), 2)
        self.assertEqual({row['description'] for row in rows}, {'Converted payment', 'Auto adjustment'})


class TestFrequentDescriptions(TransactionAPITestCase):
    def test_frequent_descriptions(self):
        for _ in range(3):
            TransactionFactory(
                account=self.account, workspace=self.workspace, description='Biedronka', amount=Decimal('10.00')
            )
        TransactionFactory(account=self.account, workspace=self.workspace, description='Zabka', amount=Decimal('5.00'))

        data = self.get('/api/transactions/frequent-descriptions', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['items'][0]['description'], 'Biedronka')
        self.assertEqual(data['items'][0]['count'], 3)
        self.assertEqual(data['items'][0]['currency'], 'PLN')

    def test_frequent_descriptions_groups_account_less_by_own_currency(self):
        usd = CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        for _ in range(2):
            TransactionFactory(
                account=None,
                currency=usd,
                workspace=self.workspace,
                description='Biedronka',
                amount=Decimal('10.00'),
            )
        TransactionFactory(
            account=self.account, workspace=self.workspace, description='Biedronka', amount=Decimal('7.00')
        )

        data = self.get('/api/transactions/frequent-descriptions', **self.auth_headers())
        self.assertStatus(200)
        by_currency = {(i['description'], i['currency']): i['count'] for i in data['items']}
        self.assertEqual(by_currency[('Biedronka', 'USD')], 2)
        self.assertEqual(by_currency[('Biedronka', 'PLN')], 1)


class TestFrequentDescriptionsLastValues(TransactionAPITestCase):
    """last_* fields: newest-per-group category/budget/account/amount.

    Newest = max(date), tiebreak max(id) - the service's window ordering.
    """

    def _get_first_item(self):
        data = self.get('/api/transactions/frequent-descriptions', **self.auth_headers())
        self.assertStatus(200)
        return data['items'][0]

    def test_last_values_from_most_recent_transaction(self):
        other_budget = BudgetFactory(workspace=self.workspace)
        dining = CategoryFactory(budget=other_budget, workspace=self.workspace, name='Dining')
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            description='Biedronka',
            date=date(2026, 1, 10),
            amount=Decimal('10.00'),
            category=self.groceries,
        )
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            description='Biedronka',
            date=date(2026, 2, 20),
            amount=Decimal('25.00'),
            category=dining,
        )

        item = self._get_first_item()
        self.assertEqual(item['count'], 2)
        self.assertEqual(item['last_category_id'], dining.id)
        self.assertEqual(item['last_budget_id'], other_budget.id)
        self.assertEqual(item['last_account_id'], self.account.id)
        self.assertEqual(Decimal(str(item['last_amount'])), Decimal('25.00'))

    def test_same_date_tiebreak_uses_newest_id(self):
        other_budget = BudgetFactory(workspace=self.workspace)
        dining = CategoryFactory(budget=other_budget, workspace=self.workspace, name='Dining')
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            description='Biedronka',
            date=date(2026, 3, 5),
            amount=Decimal('1.00'),
            category=self.groceries,
        )
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            description='Biedronka',
            date=date(2026, 3, 5),
            amount=Decimal('2.00'),
            category=dining,
        )

        item = self._get_first_item()
        self.assertEqual(item['last_category_id'], dining.id)
        self.assertEqual(Decimal(str(item['last_amount'])), Decimal('2.00'))

    def test_archived_category_nulls_category_and_budget(self):
        archived = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Old', is_archived=True)
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            description='Biedronka',
            date=date(2026, 1, 10),
            amount=Decimal('10.00'),
            category=self.groceries,
        )
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            description='Biedronka',
            date=date(2026, 2, 20),
            amount=Decimal('25.00'),
            category=archived,
        )

        item = self._get_first_item()
        self.assertIsNone(item['last_category_id'])
        self.assertIsNone(item['last_budget_id'])
        # Only the category pair is nulled; account and amount stay.
        self.assertEqual(item['last_account_id'], self.account.id)
        self.assertEqual(Decimal(str(item['last_amount'])), Decimal('25.00'))

    def test_archived_account_nulls_account_only(self):
        archived_account = AccountFactory(workspace=self.workspace, name='Old bank', is_archived=True)
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            description='Biedronka',
            date=date(2026, 1, 10),
            amount=Decimal('10.00'),
            category=self.groceries,
        )
        TransactionFactory(
            account=archived_account,
            workspace=self.workspace,
            description='Biedronka',
            date=date(2026, 2, 20),
            amount=Decimal('25.00'),
            category=self.groceries,
        )

        item = self._get_first_item()
        self.assertIsNone(item['last_account_id'])
        self.assertEqual(item['last_category_id'], self.groceries.id)
        self.assertEqual(item['last_budget_id'], self.budget.id)
        self.assertEqual(Decimal(str(item['last_amount'])), Decimal('25.00'))

    def test_inactive_budget_keeps_category_and_budget_ids(self):
        # Budget has no archived flag - is_active=False is the closest
        # state, and it must NOT null the ids (only the category's archive
        # state is ever consulted).
        retired_budget = BudgetFactory(workspace=self.workspace, is_active=False)
        retired = CategoryFactory(budget=retired_budget, workspace=self.workspace, name='Retired')
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            description='Biedronka',
            date=date(2026, 2, 20),
            amount=Decimal('25.00'),
            category=retired,
        )

        item = self._get_first_item()
        self.assertEqual(item['last_category_id'], retired.id)
        self.assertEqual(item['last_budget_id'], retired_budget.id)

    def test_last_transaction_without_category_and_account(self):
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            description='Biedronka',
            date=date(2026, 1, 10),
            amount=Decimal('10.00'),
            category=self.groceries,
        )
        TransactionFactory(
            account=None,
            currency=Currency.objects.get(code='PLN'),
            workspace=self.workspace,
            description='Biedronka',
            date=date(2026, 2, 20),
            amount=Decimal('12.00'),
        )

        item = self._get_first_item()
        self.assertIsNone(item['last_category_id'])
        self.assertIsNone(item['last_budget_id'])
        self.assertIsNone(item['last_account_id'])
        self.assertEqual(Decimal(str(item['last_amount'])), Decimal('12.00'))

    def test_other_workspace_transactions_never_leak(self):
        TransactionFactory(
            account=self.account,
            workspace=self.workspace,
            description='Biedronka',
            date=date(2026, 1, 10),
            amount=Decimal('10.00'),
            category=self.groceries,
        )
        other_workspace = WorkspaceFactory()
        other_account = AccountFactory(workspace=other_workspace)  # PLN by default: same group key
        other_budget = BudgetFactory(workspace=other_workspace)
        other_category = CategoryFactory(budget=other_budget, workspace=other_workspace, name='Foreign')
        TransactionFactory(
            account=other_account,
            workspace=other_workspace,
            description='Biedronka',
            date=date(2026, 9, 9),
            amount=Decimal('99.00'),
            category=other_category,
        )

        item = self._get_first_item()
        self.assertEqual(item['count'], 1)
        self.assertEqual(Decimal(str(item['last_amount'])), Decimal('10.00'))
        self.assertEqual(item['last_category_id'], self.groceries.id)
        self.assertNotEqual(item['last_category_id'], other_category.id)
        self.assertNotEqual(item['last_account_id'], other_account.id)

    def test_query_count_constant_in_number_of_items(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        for idx in range(6):
            TransactionFactory(
                account=self.account,
                workspace=self.workspace,
                description=f'Shop {idx}',
                date=date(2026, 1, 10 + idx),
                amount=Decimal('5.00'),
            )

        with CaptureQueriesContext(connection) as one:
            data_one = self.get('/api/transactions/frequent-descriptions?limit=1', **self.auth_headers())
        with CaptureQueriesContext(connection) as many:
            data_many = self.get('/api/transactions/frequent-descriptions?limit=6', **self.auth_headers())

        self.assertEqual(len(data_one['items']), 1)
        self.assertEqual(len(data_many['items']), 6)
        # Fixed query budget (auth + display map + grouped rows + one
        # window query) regardless of how many items return.
        self.assertGreaterEqual(len(one.captured_queries), 3)
        self.assertEqual(len(one.captured_queries), len(many.captured_queries))


class TestDerivedPeriodServiceLevel(TestCase):
    """get_or_create_for_date is invoked with the transaction's own date."""

    def test_period_touch_uses_transaction_date(self):
        from common.tests.factories import UserFactory

        user = UserFactory()
        workspace = WorkspaceFactory()
        budget = BudgetFactory(workspace=workspace)
        category = CategoryFactory(budget=budget, workspace=workspace, name='Food')

        TransactionService._touch_period(user, category, date(2026, 3, 14))
        period = PeriodService.get_or_create_for_date(user, budget, date(2026, 3, 1))
        self.assertEqual(Period.objects.filter(budget=budget).count(), 1)
        self.assertEqual(period.start_date, date(2026, 3, 1))


class TestTransactionItems(TransactionAPITestCase):
    """Line items: ordered, replace-all semantics; coverage normalization
    appends the system remainder so items always sum to the amount."""

    def setUp(self):
        super().setUp()
        self.trans = TransactionFactory(account=self.account, amount=Decimal('23.97'), description='Groceries run')

    def _items_url(self):
        return f'/api/transactions/{self.trans.id}/items'

    def test_empty_by_default(self):
        data = self.get(self._items_url(), **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['items'], [])
        self.assertEqual(data['items_total'], '0.00')

    def test_replace_creates_ordered_items(self):
        payload = {
            'items': [
                {'name': 'Bread', 'quantity': '1', 'unit_price': '4.99', 'line_total': '4.99'},
                {'name': 'Milk', 'quantity': '2', 'unit_price': '3.99', 'line_total': '7.98'},
                {'name': 'Cheese', 'quantity': '1', 'unit_price': '11.00', 'line_total': '11.00'},
            ]
        }
        data = self.put(self._items_url(), payload, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual([i['name'] for i in data['items']], ['Bread', 'Milk', 'Cheese'])
        self.assertEqual([i['position'] for i in data['items']], [0, 1, 2])
        self.assertEqual(data['items_total'], '23.97')

    def test_replace_reorders_and_deletes(self):
        self.put(
            self._items_url(),
            {'items': [{'name': 'A', 'line_total': '1.00'}, {'name': 'B', 'line_total': '2.00'}]},
            **self.auth_headers(),
        )
        data = self.put(
            self._items_url(),
            {'items': [{'name': 'B', 'line_total': '2.00'}]},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        # User rows + the auto-created remainder (23.97 - 2.00).
        self.assertEqual([i['name'] for i in data['items']], ['B', ''])
        self.assertEqual(
            list(TransactionItem.objects.filter(transaction=self.trans).values_list('is_remainder', flat=True)),
            [False, True],
        )
        remainder = TransactionItem.objects.get(transaction=self.trans, is_remainder=True)
        self.assertEqual(remainder.line_total, Decimal('21.97'))

    def test_items_total_falls_back_to_quantity_times_unit_price(self):
        data = self.put(
            self._items_url(),
            {'items': [{'name': 'Tomatoes', 'quantity': '0.782', 'unit_price': '9.99'}]},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        # 0.782 x 9.99 = 7.81 feeds the remainder: 23.97 - 7.81 = 16.16.
        self.assertEqual(data['items_total'], '23.97')
        remainder = next(i for i in data['items'] if i['is_remainder'])
        self.assertEqual(remainder['line_total'], '16.16')

    def test_items_do_not_change_amount_or_balance(self):
        """Over-sum replace is the hard 400 gate; amount/balance never follow items."""
        balance_before = AccountService.balance(self.account)
        data = self.put(self._items_url(), {'items': [{'name': 'X', 'line_total': '999.99'}]}, **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(data['code'], 'items_over_sum')
        self.trans.refresh_from_db()
        self.assertEqual(self.trans.amount, Decimal('23.97'))
        self.assertEqual(AccountService.balance(self.account), balance_before)

    def test_items_deleted_with_transaction(self):
        self.put(self._items_url(), {'items': [{'name': 'X', 'line_total': '1.00'}]}, **self.auth_headers())
        self.delete(f'/api/transactions/{self.trans.id}', **self.auth_headers())
        self.assertEqual(TransactionItem.objects.filter(transaction_id=self.trans.id).count(), 0)

    def test_other_workspace_transaction_404(self):
        other_trans = TransactionFactory()
        self.get(f'/api/transactions/{other_trans.id}/items', **self.auth_headers())
        self.assertStatus(404)

    def test_viewer_cannot_replace_items(self):
        from workspaces.models import WorkspaceMember

        WorkspaceMember.objects.filter(user=self.user).update(role='viewer')
        self.put(self._items_url(), {'items': []}, **self.auth_headers())
        self.assertStatus(403)

    def test_blank_name_rejected(self):
        self.put(self._items_url(), {'items': [{'name': '   ', 'line_total': '1.00'}]}, **self.auth_headers())
        self.assertStatus(422)


class TestTransactionAttachments(TransactionAPITestCase):
    """Attachment endpoints with StorageService mocked."""

    def setUp(self):
        super().setUp()
        self.trans = TransactionFactory(account=self.account, description='With receipt')
        # Pretend S3 is configured; individual operations are mocked per test.
        patcher = mock.patch('transactions.attachments.StorageService')
        self.storage = patcher.start()
        self.addCleanup(patcher.stop)
        self.storage._is_enabled.return_value = True
        self.storage.save_file.side_effect = lambda bucket, key, content, content_type: key
        self.storage.delete_file.return_value = True

    def _attachments_url(self):
        return f'/api/transactions/{self.trans.id}/attachments'

    def _upload(self, name='receipt.jpg', content_type='image/jpeg', content=b'fakebytes'):
        upload = SimpleUploadedFile(name, content, content_type=content_type)
        return self.client.post(
            self._attachments_url(),
            {'file': upload},
            **self.auth_headers(),
        )

    def test_upload_and_list(self):
        response = self._upload()
        self.assertEqual(response.status_code, 201)
        data = response.json()
        self.assertEqual(data['filename'], 'receipt.jpg')
        self.assertEqual(data['content_type'], 'image/jpeg')
        self.assertNotIn('download_url', data)

        listed = self.get(self._attachments_url(), **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(len(listed), 1)
        self.assertNotIn('download_url', listed[0])
        self.storage.save_file.assert_called_once()
        key = self.storage.save_file.call_args[0][1]
        self.assertTrue(key.startswith(f'attachments/{self.workspace.id}/{self.trans.id}/'))
        self.assertTrue(key.endswith('.jpg'))

    def test_upload_pdf_ok(self):
        response = self._upload(name='receipt.pdf', content_type='application/pdf')
        self.assertEqual(response.status_code, 201)

    def test_unsupported_type_rejected(self):
        response = self._upload(name='malware.exe', content_type='application/octet-stream')
        self.assertEqual(response.status_code, 400)
        self.storage.save_file.assert_not_called()

    def test_storage_disabled_returns_503(self):
        self.storage._is_enabled.return_value = False
        response = self._upload()
        self.assertEqual(response.status_code, 503)

    def test_delete_removes_row_and_storage_object(self):
        created = self._upload().json()
        self.delete(f'{self._attachments_url()}/{created["id"]}', **self.auth_headers())
        self.assertStatus(204)
        self.assertEqual(TransactionAttachment.objects.filter(transaction=self.trans).count(), 0)
        self.storage.delete_file.assert_called_once()

    def test_transaction_delete_cleans_storage(self):
        self._upload()
        self.delete(f'/api/transactions/{self.trans.id}', **self.auth_headers())
        self.assertStatus(204)
        self.storage.delete_file.assert_called_once()
        self.assertEqual(TransactionAttachment.objects.count(), 0)

    def test_workspace_deletion_cleans_storage(self):
        from common.services.base import delete_workspace_financial_records

        self._upload()
        # The sweep is registered with on_commit; the capture block's exit
        # (the commit) fires it. Nothing is deleted during the call.
        with self.captureOnCommitCallbacks(execute=True):
            delete_workspace_financial_records(self.workspace.id)
            self.storage.delete_file.assert_not_called()
        self.storage.delete_file.assert_called_once()
        self.assertEqual(TransactionAttachment.objects.count(), 0)

    def test_other_workspace_404(self):
        other_trans = TransactionFactory()
        self.get(f'/api/transactions/{other_trans.id}/attachments', **self.auth_headers())
        self.assertStatus(404)

    def test_viewer_cannot_upload(self):
        from workspaces.models import WorkspaceMember

        WorkspaceMember.objects.filter(user=self.user).update(role='viewer')
        response = self._upload()
        self.assertEqual(response.status_code, 403)

    def test_gdpr_export_import_round_trip(self):
        from transactions.attachments import AttachmentService

        self._upload(name='shop.jpg', content=b'originalbytes')
        # Export reads the stored bytes back as base64.
        self.storage.get_file.return_value = b'originalbytes'
        exported = AttachmentService.export_for_transaction(self.trans)
        self.assertEqual(len(exported), 1)
        self.assertEqual(exported[0]['filename'], 'shop.jpg')
        self.assertIsNotNone(exported[0]['content_b64'])

        # Import into a fresh transaction recreates the stored object + row.
        target = TransactionFactory(account=self.account, description='Restored')
        created = AttachmentService.import_for_transaction(self.user, target, exported)
        self.assertEqual(created, 1)
        self.assertEqual(target.attachments.count(), 1)
        self.assertEqual(target.attachments.first().filename, 'shop.jpg')

    def test_import_reports_non_string_content_b64_entry(self):
        """A truthy non-string content_b64 would TypeError on the length
        check inside the caller's atomic import - the importer skips the
        entry with a report line in the passed list and stores nothing."""
        from transactions.attachments import AttachmentService

        errors: list[str] = []
        entries = [
            {'filename': 'numeric.jpg', 'content_type': 'image/jpeg', 'content_b64': 12345},
            {'filename': 'kept.jpg', 'content_type': 'image/jpeg', 'content_b64': 'aGVsbG8='},
        ]

        created = AttachmentService.import_for_transaction(
            self.user, self.trans, entries, skipped_errors=errors, workspace_name='Imported Workspace'
        )

        self.assertEqual(created, 1)
        self.assertEqual(len(errors), 1)
        self.assertIn('attachment has invalid content_b64', errors[0])
        self.assertIn('Imported Workspace', errors[0])
        self.assertEqual(list(self.trans.attachments.values_list('filename', flat=True)), ['kept.jpg'])
        self.assertEqual(self.storage.save_file.call_count, 1)

    def test_import_reports_over_long_filename_entry(self):
        """A filename over the 255-character column width would DataError
        inside the caller's atomic import - the importer skips the entry
        with a report line before any storage write."""
        from transactions.attachments import AttachmentService

        errors: list[str] = []
        entries = [
            {'filename': 'x' * 300, 'content_type': 'image/jpeg', 'content_b64': 'aGVsbG8='},
            {'filename': 'kept.jpg', 'content_type': 'image/jpeg', 'content_b64': 'aGVsbG8='},
        ]

        created = AttachmentService.import_for_transaction(
            self.user, self.trans, entries, skipped_errors=errors, workspace_name='Imported Workspace'
        )

        self.assertEqual(created, 1)
        self.assertEqual(len(errors), 1)
        self.assertIn('attachment has invalid filename', errors[0])
        self.assertIn('Imported Workspace', errors[0])
        self.assertEqual(list(self.trans.attachments.values_list('filename', flat=True)), ['kept.jpg'])
        self.assertEqual(self.storage.save_file.call_count, 1)

    def test_import_without_report_channel_still_skips_malformed_entries(self):
        """The old 3-arg call shape keeps working: malformed entries skip
        silently when no report list is passed."""
        from transactions.attachments import AttachmentService

        entries = [
            {'filename': 'numeric.jpg', 'content_type': 'image/jpeg', 'content_b64': 12345},
            {'filename': 'x' * 300, 'content_type': 'image/jpeg', 'content_b64': 'aGVsbG8='},
        ]

        created = AttachmentService.import_for_transaction(self.user, self.trans, entries)

        self.assertEqual(created, 0)
        self.assertEqual(self.trans.attachments.count(), 0)
        self.storage.save_file.assert_not_called()


class TestAttachmentDownload(TransactionAPITestCase):
    """Authenticated file download endpoint (bytes streamed via the API)."""

    def setUp(self):
        super().setUp()
        self.trans = TransactionFactory(account=self.account, description='With receipt')
        patcher = mock.patch('transactions.attachments.StorageService')
        self.storage = patcher.start()
        self.addCleanup(patcher.stop)
        self.storage._is_enabled.return_value = True
        self.storage.get_file.return_value = b'storedbytes'
        self.attachment = self.trans.attachments.create(
            file_key='attachments/x.jpg', filename='r.jpg', content_type='image/jpeg', size=11, uploaded_by=self.user
        )

    def _download_url(self, attachment_id=None):
        return f'/api/transactions/{self.trans.id}/attachments/{attachment_id or self.attachment.id}/download'

    def test_download_streams_bytes_with_headers(self):
        response = self.client.get(self._download_url(), **self.auth_headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, b'storedbytes')
        self.assertEqual(response['Content-Type'], 'image/jpeg')
        disposition = response['Content-Disposition']
        self.assertIn('attachment', disposition)
        self.assertIn('filename="r.jpg"', disposition)
        self.assertIn("filename*=UTF-8''r.jpg", disposition)
        self.storage.get_file.assert_called_once()

    def test_unicode_filename_uses_ascii_fallback_and_rfc5987_param(self):
        self.attachment.filename = 'paragón.jpg'
        self.attachment.save()
        response = self.client.get(self._download_url(), **self.auth_headers())
        self.assertEqual(response.status_code, 200)
        disposition = response['Content-Disposition']
        self.assertIn('filename="parag_n.jpg"', disposition)
        self.assertIn("filename*=UTF-8''parag%C3%B3n.jpg", disposition)

    def test_other_workspace_transaction_404(self):
        other_trans = TransactionFactory()
        url = f'/api/transactions/{other_trans.id}/attachments/{self.attachment.id}/download'
        self.get(url, **self.auth_headers())
        self.assertStatus(404)
        self.storage.get_file.assert_not_called()

    def test_nonexistent_attachment_404(self):
        self.get(self._download_url(attachment_id=999999), **self.auth_headers())
        self.assertStatus(404)

    def test_storage_disabled_503(self):
        self.storage._is_enabled.return_value = False
        self.get(self._download_url(), **self.auth_headers())
        self.assertStatus(503)

    def test_missing_file_404_with_code(self):
        self.storage.get_file.return_value = None
        data = self.get(self._download_url(), **self.auth_headers())
        self.assertStatus(404)
        self.assertEqual(data['code'], 'file_missing')

    def test_viewer_can_download(self):
        from workspaces.models import WorkspaceMember

        WorkspaceMember.objects.filter(user=self.user).update(role='viewer')
        response = self.client.get(self._download_url(), **self.auth_headers())
        self.assertEqual(response.status_code, 200)


class TestTransactionAttachmentAdmin(TransactionAPITestCase):
    """Admin presigned download link - the live consumer of get_presigned_url."""

    def setUp(self):
        super().setUp()
        self.trans = TransactionFactory(account=self.account, description='With receipt')
        self.attachment = self.trans.attachments.create(
            file_key='attachments/x.jpg', filename='r.jpg', content_type='image/jpeg', size=10, uploaded_by=self.user
        )

    def _model_admin(self):
        from django.contrib import admin as django_admin

        from transactions.admin import TransactionAttachmentAdmin

        return TransactionAttachmentAdmin(TransactionAttachment, django_admin.site)

    def test_link_is_presigned_url_with_short_expiry(self):
        from transactions.attachments import DOWNLOAD_URL_EXPIRY_SECONDS

        with mock.patch('transactions.admin.StorageService') as storage:
            storage.get_presigned_url.return_value = 'http://signed.example/admin'
            rendered = self._model_admin().presigned_download_link(self.attachment)
        storage.get_presigned_url.assert_called_once()
        self.assertEqual(storage.get_presigned_url.call_args.kwargs['expiry'], DOWNLOAD_URL_EXPIRY_SECONDS)
        self.assertIn('http://signed.example/admin', rendered)

    def test_link_reports_storage_disabled(self):
        with mock.patch('transactions.admin.StorageService') as storage:
            storage.get_presigned_url.return_value = None
            rendered = self._model_admin().presigned_download_link(self.attachment)
        self.assertEqual(rendered, 'storage disabled')


CONTRACT_RESULT = {
    'schema_version': '1',
    'merchant': 'Lidl',
    'date': '2026-06-14',
    'currency': 'PLN',
    'total': '20.47',
    'items': [
        {'name': 'Bread', 'quantity': '1', 'unit_price': '4.49', 'line_total': '4.49', 'confidence': 0.98},
        {'name': 'Butter', 'quantity': '2', 'unit_price': '7.99', 'line_total': '15.98', 'confidence': 0.7},
    ],
    'confidence': {'merchant': 0.9, 'date': 0.95, 'currency': 0.99, 'total': 0.98, 'items': 0.8},
    'warnings': [],
}


class TestExtraction(TransactionAPITestCase):
    """Receipt extraction dispatch + polling. Celery runs eager in tests."""

    def setUp(self):
        super().setUp()
        self.trans = TransactionFactory(account=self.account, description='Receipt tx')
        storage_patcher = mock.patch('transactions.attachments.StorageService')
        self.storage = storage_patcher.start()
        self.addCleanup(storage_patcher.stop)
        self.storage._is_enabled.return_value = True
        self.storage.save_file.side_effect = lambda bucket, key, content, content_type: key
        self.storage.get_file.return_value = b'imagebytes'
        # Pretend a parser is configured.
        enabled_patcher = mock.patch('transactions.parser_client.is_enabled', return_value=True)
        enabled_patcher.start()
        self.addCleanup(enabled_patcher.stop)
        self.attachment = self.trans.attachments.create(
            file_key='attachments/x.jpg', filename='r.jpg', content_type='image/jpeg', size=10, uploaded_by=self.user
        )

    def _extract_url(self):
        return f'/api/transactions/{self.trans.id}/attachments/{self.attachment.id}/extract'

    def _state_url(self):
        return f'/api/transactions/{self.trans.id}/attachments/{self.attachment.id}/extraction'

    def test_config_reports_enabled_flag(self):
        with mock.patch('transactions.parser_client.is_enabled', return_value=False):
            data = self.get('/api/transactions/extraction/config', **self.auth_headers())
        self.assertStatus(200)
        self.assertFalse(data['enabled'])

    def test_extract_success_stores_result(self):
        with mock.patch('transactions.tasks.parse_receipt', return_value=CONTRACT_RESULT) as parse:
            self.post(self._extract_url(), {}, **self.auth_headers())
        self.assertStatus(202)
        parse.assert_called_once()
        state = self.get(self._state_url(), **self.auth_headers())
        self.assertEqual(state['status'], 'done')
        self.assertEqual(state['result']['total'], '20.47')

    def test_extract_failure_records_error(self):
        from transactions.parser_client import ParserServiceError

        with mock.patch('transactions.tasks.parse_receipt', side_effect=ParserServiceError('boom')):
            self.post(self._extract_url(), {}, **self.auth_headers())
        state = self.get(self._state_url(), **self.auth_headers())
        self.assertEqual(state['status'], 'failed')
        self.assertIn('boom', state['error'])
        self.assertIsNone(state['result'])

    def test_extract_disabled_returns_503(self):
        with mock.patch('transactions.parser_client.is_enabled', return_value=False):
            self.post(self._extract_url(), {}, **self.auth_headers())
        self.assertStatus(503)

    def test_missing_file_marks_failed(self):
        self.storage.get_file.return_value = None
        self.post(self._extract_url(), {}, **self.auth_headers())
        state = self.get(self._state_url(), **self.auth_headers())
        self.assertEqual(state['status'], 'failed')

    def test_viewer_cannot_extract(self):
        from workspaces.models import WorkspaceMember

        WorkspaceMember.objects.filter(user=self.user).update(role='viewer')
        self.post(self._extract_url(), {}, **self.auth_headers())
        self.assertStatus(403)

    def test_extraction_status_in_attachment_list(self):
        with mock.patch('transactions.tasks.parse_receipt', return_value=CONTRACT_RESULT):
            self.post(self._extract_url(), {}, **self.auth_headers())
        listed = self.get(f'/api/transactions/{self.trans.id}/attachments', **self.auth_headers())
        self.assertEqual(listed[0]['extraction_status'], 'done')


class TestParserReachability(TransactionAPITestCase):
    """Live reachability probing - the parser host is intermittently powered on."""

    def setUp(self):
        super().setUp()
        cache.clear()  # locmem cache persists across tests in a process
        self.addCleanup(cache.clear)

    def _config(self):
        return self.get('/api/transactions/extraction/config', **self.auth_headers())

    def test_config_reports_reachable_when_health_answers(self):
        with (
            mock.patch('transactions.parser_client.is_enabled', return_value=True),
            mock.patch('transactions.parser_client.requests.get') as get,
        ):
            get.return_value = mock.Mock(status_code=200)
            data = self._config()
        self.assertStatus(200)
        self.assertTrue(data['enabled'])
        self.assertTrue(data['reachable'])

    def test_config_reports_unreachable_when_host_is_down(self):
        with (
            mock.patch('transactions.parser_client.is_enabled', return_value=True),
            mock.patch(
                'transactions.parser_client.requests.get', side_effect=requests.ConnectionError('no route to host')
            ),
        ):
            data = self._config()
        # Configured but offline: the UI relabels the affordance instead of hiding it.
        self.assertTrue(data['enabled'])
        self.assertFalse(data['reachable'])

    def test_disabled_parser_is_never_probed(self):
        with (
            mock.patch('transactions.parser_client.is_enabled', return_value=False),
            mock.patch('transactions.parser_client.requests.get') as get,
        ):
            data = self._config()
        self.assertFalse(data['reachable'])
        get.assert_not_called()

    def test_probe_result_is_cached(self):
        """One probe per TTL - an offline host must not stall every config poll."""
        with (
            mock.patch('transactions.parser_client.is_enabled', return_value=True),
            mock.patch('transactions.parser_client.requests.get') as get,
        ):
            get.return_value = mock.Mock(status_code=200)
            self._config()
            self._config()
            self._config()
        get.assert_called_once()

    def test_health_probe_uses_short_timeout(self):
        with (
            mock.patch('transactions.parser_client.is_enabled', return_value=True),
            mock.patch('transactions.parser_client.requests.get') as get,
        ):
            get.return_value = mock.Mock(status_code=200)
            self._config()
        self.assertEqual(get.call_args.kwargs['timeout'], settings.PARSER_HEALTH_TIMEOUT_SECONDS)


class TestParserClientErrorClassification(TestCase):
    """Transient (retryable) vs permanent parser failures."""

    def _parse(self):
        return parse_receipt(b'bytes', 'r.jpg', 'image/jpeg')

    def test_connection_error_is_retryable(self):
        with (
            mock.patch('transactions.parser_client.is_enabled', return_value=True),
            mock.patch('transactions.parser_client.requests.post', side_effect=requests.ConnectionError('down')),
            self.assertRaises(ParserUnavailableError),
        ):
            self._parse()

    def test_model_unavailable_503_is_retryable(self):
        response = mock.Mock(status_code=503)
        response.json.return_value = {'error': {'message': 'The extraction model is unavailable.'}}
        with (
            mock.patch('transactions.parser_client.is_enabled', return_value=True),
            mock.patch('transactions.parser_client.requests.post', return_value=response),
            self.assertRaises(ParserUnavailableError),
        ):
            self._parse()

    def test_rejected_file_4xx_is_permanent(self):
        response = mock.Mock(status_code=422)
        response.json.return_value = {'error': {'message': 'The receipt is unreadable.'}}
        with (
            mock.patch('transactions.parser_client.is_enabled', return_value=True),
            mock.patch('transactions.parser_client.requests.post', return_value=response),
            self.assertRaises(ParserServiceError) as caught,
        ):
            self._parse()
        self.assertNotIsInstance(caught.exception, ParserUnavailableError)


class TestExtractionRetries(TransactionAPITestCase):
    """The extraction task must survive the parser host being off for hours."""

    def setUp(self):
        super().setUp()
        self.trans = TransactionFactory(account=self.account, description='Receipt tx')
        storage_patcher = mock.patch('transactions.attachments.StorageService')
        self.storage = storage_patcher.start()
        self.addCleanup(storage_patcher.stop)
        self.storage._is_enabled.return_value = True
        self.storage.get_file.return_value = b'imagebytes'
        self.attachment = self.trans.attachments.create(
            file_key='attachments/x.jpg', filename='r.jpg', content_type='image/jpeg', size=10, uploaded_by=self.user
        )

    def _status(self):
        self.attachment.refresh_from_db()
        return self.attachment.extraction_status

    def test_transient_failure_retries_and_succeeds_when_host_returns(self):
        """Home server off, then back: the receipt is extracted without user action."""
        with mock.patch(
            'transactions.tasks.parse_receipt', side_effect=[ParserUnavailableError('host down'), CONTRACT_RESULT]
        ) as parse:
            extract_attachment.apply(args=[self.attachment.id])
        self.assertEqual(parse.call_count, 2)
        self.assertEqual(self._status(), 'done')
        self.attachment.refresh_from_db()
        self.assertEqual(self.attachment.extraction_result['total'], '20.47')

    def test_exhausted_retries_mark_failed_with_offline_message(self):
        with (
            mock.patch.object(extract_attachment, 'max_retries', 1),
            mock.patch('transactions.tasks.parse_receipt', side_effect=ParserUnavailableError('host down')) as parse,
        ):
            extract_attachment.apply(args=[self.attachment.id])
        self.assertEqual(parse.call_count, 2)  # initial attempt + one retry
        self.assertEqual(self._status(), 'failed')
        self.attachment.refresh_from_db()
        self.assertIn('unavailable', self.attachment.extraction_error.lower())

    def test_rejected_file_fails_immediately_without_retrying(self):
        with mock.patch(
            'transactions.tasks.parse_receipt', side_effect=ParserServiceError('Parser returned 422: unreadable')
        ) as parse:
            extract_attachment.apply(args=[self.attachment.id])
        parse.assert_called_once()  # retrying sends identical bytes - pointless
        self.assertEqual(self._status(), 'failed')

    def test_missing_attachment_is_a_no_op(self):
        with mock.patch('transactions.tasks.parse_receipt') as parse:
            extract_attachment.apply(args=[self.attachment.id + 999])
        parse.assert_not_called()


class TestExtractionTaskConfig(TestCase):
    def test_retry_config_covers_hours_of_downtime(self):
        self.assertEqual(extract_attachment.autoretry_for, (ParserUnavailableError,))
        self.assertEqual(extract_attachment.max_retries, settings.PARSER_EXTRACT_MAX_RETRIES)
        self.assertEqual(extract_attachment.retry_backoff, settings.PARSER_EXTRACT_RETRY_BACKOFF)
        self.assertEqual(extract_attachment.retry_backoff_max, settings.PARSER_EXTRACT_RETRY_BACKOFF_MAX)
        self.assertTrue(extract_attachment.retry_jitter)


class TestAutoFillFromExtraction(TransactionAPITestCase):
    """auto_fill_from_extraction - server-side auto-fill from a parsed receipt.

    Covers: items created when zero, description filled from merchant, no-clobber
    guards, bad-decimal skipping, attachment-result regression, idempotency,
    and a missing transaction (deleted between queue and run).
    """

    def setUp(self):
        super().setUp()
        self.trans = TransactionFactory(account=self.account, description='Receipt')

    def _result(self, **overrides):
        """Return a fresh copy of CONTRACT_RESULT so tests can't mutate the shared constant."""
        result = {**CONTRACT_RESULT}
        if 'items' in overrides:
            result['items'] = [dict(i) for i in overrides.pop('items')]
        result.update(overrides)
        return result

    def test_creates_items_and_fills_description_when_blank(self):
        self.trans.description = ''
        self.trans.save(update_fields=['description'])

        created = TransactionService.auto_fill_from_extraction(self.trans, self._result())

        self.assertTrue(created)
        self.assertEqual(
            list(self.trans.items.values_list('name', flat=True)),
            ['Bread', 'Butter', ''],
        )
        self.trans.refresh_from_db()
        self.assertEqual(self.trans.description, 'Lidl')

    def test_fills_description_when_placeholder_receipt(self):
        # setUp already sets description = 'Receipt'.
        created = TransactionService.auto_fill_from_extraction(self.trans, self._result())

        self.assertTrue(created)
        self.trans.refresh_from_db()
        self.assertEqual(self.trans.description, 'Lidl')

    def test_does_not_touch_items_when_already_populated(self):
        TransactionItemFactory(transaction=self.trans, position=0, name='Existing row')

        created = TransactionService.auto_fill_from_extraction(self.trans, self._result())

        self.assertFalse(created)
        names = list(self.trans.items.values_list('name', flat=True))
        self.assertEqual(names, ['Existing row'])

    def test_does_not_overwrite_intentional_description(self):
        self.trans.description = 'Groceries'
        self.trans.save(update_fields=['description'])

        created = TransactionService.auto_fill_from_extraction(self.trans, self._result())

        # Items are still auto-created (no existing rows); only description is preserved.
        self.assertTrue(created)
        self.trans.refresh_from_db()
        self.assertEqual(self.trans.description, 'Groceries')

    def test_skips_rows_with_bad_decimals_keeps_good_ones(self):
        result = self._result(
            items=[
                {'name': 'Bread', 'quantity': '1', 'unit_price': '4.49', 'line_total': '4.49'},
                {'name': 'Bad', 'quantity': 'NaN', 'unit_price': 'oops', 'line_total': 'nope'},
                {'name': 'Butter', 'quantity': '2', 'unit_price': '7.99', 'line_total': '15.98'},
            ],
        )

        created = TransactionService.auto_fill_from_extraction(self.trans, result)

        self.assertTrue(created)
        self.assertEqual(
            list(self.trans.items.values_list('name', flat=True)),
            ['Bread', 'Butter', ''],
        )
        # Positions are dense across the surviving rows (Bad is dropped, Butter
        # is position 1; the remainder lands after the last user row).
        self.assertEqual(
            list(self.trans.items.values_list('position', flat=True)),
            [0, 1, 2],
        )

    def test_result_still_stored_on_attachment(self):
        """Regression: auto-fill must not interfere with the existing
        mark_extraction_done behavior that persists the result on the attachment."""
        attachment = self.trans.attachments.create(
            file_key='attachments/x.jpg',
            filename='r.jpg',
            content_type='image/jpeg',
            size=10,
            uploaded_by=self.user,
        )
        # Storage is disabled by default in tests; the task reads bytes via
        # AttachmentService.read_bytes → StorageService.get_file. Mock both so
        # the task runs end-to-end. Mirrors TestExtraction.setUp.
        with (
            mock.patch('transactions.attachments.StorageService') as storage,
            mock.patch('transactions.tasks.parse_receipt', return_value=CONTRACT_RESULT),
        ):
            storage._is_enabled.return_value = True
            storage.get_file.return_value = b'imagebytes'
            extract_attachment(attachment.id)

        attachment.refresh_from_db()
        self.assertEqual(attachment.extraction_status, 'done')
        self.assertEqual(attachment.extraction_result['total'], '20.47')
        # And the transaction was auto-filled as a side effect of the task.
        self.trans.refresh_from_db()
        self.assertEqual(self.trans.items.count(), 3)  # two parsed rows + the remainder
        self.assertEqual(self.trans.description, 'Lidl')

    def test_idempotent_second_call_is_noop_on_items(self):
        TransactionService.auto_fill_from_extraction(self.trans, self._result())
        self.assertEqual(self.trans.items.count(), 3)

        created = TransactionService.auto_fill_from_extraction(self.trans, self._result())

        self.assertFalse(created)
        self.assertEqual(self.trans.items.count(), 3)

    def test_missing_transaction_does_not_raise(self):
        self.trans.delete()
        # A deleted transaction should not blow up the task - the method just returns False.
        created = TransactionService.auto_fill_from_extraction(self.trans, self._result())
        self.assertFalse(created)

    def test_auto_fill_shrinks_remainder_to_uncovered_amount(self):
        created = TransactionService.auto_fill_from_extraction(self.trans, self._result())

        self.assertTrue(created)
        remainder = self.trans.items.get(is_remainder=True)
        self.assertEqual(remainder.line_total, Decimal('79.53'))  # 100.00 - 20.47

    def test_auto_fill_over_sum_keeps_parsed_rows_and_drops_remainder(self):
        """Parsed rows always survive; no 400 from the task context."""
        self.trans.amount = Decimal('10.00')
        self.trans.save(update_fields=['amount'])

        created = TransactionService.auto_fill_from_extraction(self.trans, self._result())

        self.assertTrue(created)
        self.assertEqual(
            list(self.trans.items.values_list('name', flat=True)),
            ['Bread', 'Butter'],
        )
        self.assertFalse(self.trans.items.filter(is_remainder=True).exists())


class TestItemCategoryValidation(TransactionAPITestCase):
    """Write-path gates: item categories are same-budget-only, NULL tx category forbids them."""

    def _items(self, **overrides):
        item = {'name': 'Bread', 'quantity': '1', 'unit_price': '4.99', 'line_total': '4.99'}
        item.update(overrides)
        return [item]

    def test_item_category_same_budget_round_trips(self):
        data = self.post(
            '/api/transactions',
            self._payload(category_id=self.groceries.id, items=self._items(category_id=self.groceries.id)),
            **self.auth_headers(),
        )
        self.assertStatus(201)
        items_data = self.get(f'/api/transactions/{data["id"]}/items', **self.auth_headers())
        self.assertEqual(items_data['items'][0]['category_id'], self.groceries.id)
        self.assertEqual(items_data['items'][0]['category_name'], 'Groceries')

    def test_item_category_without_tx_category_returns_400(self):
        data = self.post(
            '/api/transactions',
            self._payload(items=self._items(category_id=self.groceries.id)),
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.assertEqual(data['code'], 'item_category_without_transaction')

    def test_item_category_cross_budget_returns_400(self):
        other_budget = BudgetFactory(workspace=self.workspace)
        foreign = CategoryFactory(budget=other_budget, workspace=self.workspace, name='Foreign')
        data = self.post(
            '/api/transactions',
            self._payload(category_id=self.groceries.id, items=self._items(category_id=foreign.id)),
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.assertEqual(data['code'], 'item_category_budget_mismatch')

    def test_item_category_archived_returns_400(self):
        self.groceries.is_archived = True
        self.groceries.save(update_fields=['is_archived'])
        data = self.post(
            '/api/transactions',
            self._payload(category_id=self.groceries.id, items=self._items(category_id=self.groceries.id)),
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.assertEqual(data['code'], 'category_not_found')

    def test_update_tx_category_cross_budget_with_explicit_items_returns_400(self):
        """Moving the tx category across budgets is blocked while items carry
        explicit categories in the old budget."""
        other_budget = BudgetFactory(workspace=self.workspace)
        other_cat = CategoryFactory(budget=other_budget, workspace=self.workspace, name='Elsewhere')
        created = self.post(
            '/api/transactions',
            self._payload(category_id=self.groceries.id, items=self._items(category_id=self.groceries.id)),
            **self.auth_headers(),
        )
        self.assertStatus(201)

        data = self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(category_id=other_cat.id),
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.assertEqual(data['code'], 'item_category_budget_mismatch')

    def test_update_tx_category_cleared_with_explicit_items_returns_400(self):
        created = self.post(
            '/api/transactions',
            self._payload(category_id=self.groceries.id, items=self._items(category_id=self.groceries.id)),
            **self.auth_headers(),
        )
        self.assertStatus(201)

        data = self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(category_id=None),
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.assertEqual(data['code'], 'item_category_without_transaction')

    def test_update_tx_category_within_same_budget_keeps_item_categories(self):
        produce = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Produce')
        created = self.post(
            '/api/transactions',
            self._payload(category_id=self.groceries.id, items=self._items(category_id=self.groceries.id)),
            **self.auth_headers(),
        )
        self.assertStatus(201)

        data = self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(category_id=produce.id),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['category_id'], produce.id)
        # Explicit item category is untouched (only NULL items follow the tx).
        items_data = self.get(f'/api/transactions/{created["id"]}/items', **self.auth_headers())
        self.assertEqual(items_data['items'][0]['category_id'], self.groceries.id)


class TestSplitCategories(TransactionAPITestCase):
    """split_category_names and the remainder category on create."""

    def setUp(self):
        super().setUp()
        self.produce = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Produce')

    def _create(self, **overrides):
        return self.post(
            '/api/transactions', self._payload(category_id=self.groceries.id, **overrides), **self.auth_headers()
        )

    def test_unsplit_transaction_has_no_split_names(self):
        self.assertEqual(self._create()['split_category_names'], [])
        same = self._create(items=[{'name': 'Bread', 'line_total': '10.00'}])
        self.assertEqual(same['split_category_names'], [])

    def test_split_names_follow_item_order_and_repeat_on_every_read(self):
        items = [
            {'name': 'Apples', 'line_total': '10.00', 'category_id': self.produce.id},
            {'name': 'Pears', 'quantity': '2', 'unit_price': '5.00', 'category_id': self.produce.id},
        ]
        created = self._create(items=items)
        self.assertEqual(created['split_category_names'], ['Produce', 'Groceries'])
        detail = self.get(f'/api/transactions/{created["id"]}', **self.auth_headers())
        self.assertEqual(detail['split_category_names'], ['Produce', 'Groceries'])
        listed = self.get('/api/transactions', **self.auth_headers())
        self.assertEqual(listed['items'][0]['split_category_names'], ['Produce', 'Groceries'])

    def test_item_without_money_is_not_a_split(self):
        created = self._create(items=[{'name': 'Bag', 'category_id': self.produce.id}])
        self.assertEqual(created['split_category_names'], [])

    def test_update_reports_the_resized_split(self):
        """The update response must not serve items read before the resize."""
        created = self._create(items=[{'name': 'Apples', 'line_total': '50.00', 'category_id': self.produce.id}])
        self.assertEqual(created['split_category_names'], [])
        updated = self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(category_id=self.groceries.id, amount='60.00'),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(updated['split_category_names'], ['Produce', 'Groceries'])

    def test_list_does_not_query_per_transaction(self):
        items = [{'name': 'Apples', 'line_total': '10.00', 'category_id': self.produce.id}]
        self._create(items=items)
        with CaptureQueriesContext(connection) as one:
            self.get('/api/transactions', **self.auth_headers())
        for _ in range(3):
            self._create(items=items)
        with CaptureQueriesContext(connection) as four:
            self.get('/api/transactions', **self.auth_headers())
        self.assertEqual(len(one), len(four))

    def test_create_sets_the_remainder_category(self):
        created = self._create(items=[{'name': 'Bread', 'line_total': '10.00'}], remainder_category_id=self.produce.id)
        self.assertStatus(201)
        remainder = TransactionItem.objects.get(transaction_id=created['id'], is_remainder=True)
        self.assertEqual(remainder.category_id, self.produce.id)
        self.assertEqual(remainder.line_total, Decimal('40.00'))
        self.assertEqual(created['split_category_names'], ['Groceries', 'Produce'])

    def test_create_ignores_the_remainder_category_at_exact_cover(self):
        created = self._create(items=[{'name': 'Bread', 'line_total': '50.00'}], remainder_category_id=self.produce.id)
        self.assertStatus(201)
        self.assertFalse(TransactionItem.objects.filter(transaction_id=created['id'], is_remainder=True).exists())

    def test_create_rejects_a_foreign_budget_remainder_category(self):
        foreign = CategoryFactory(budget=BudgetFactory(workspace=self.workspace), workspace=self.workspace)
        self._create(items=[{'name': 'Bread', 'line_total': '10.00'}], remainder_category_id=foreign.id)
        self.assertStatus(400)
        self.assertFalse(Transaction.objects.exists())


class TestCoverageInvariant(TransactionAPITestCase):
    """The materialized remainder: items always sum to the transaction amount."""

    def test_update_amount_growth_resizes_remainder(self):
        created = self.post('/api/transactions', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        trans_id = created['id']
        self.assertEqual(TransactionItem.objects.get(transaction_id=trans_id).line_total, Decimal('50.00'))

        self.put(f'/api/transactions/{trans_id}', self._payload(amount='60.00'), **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(TransactionItem.objects.get(transaction_id=trans_id).line_total, Decimal('60.00'))

    def test_update_amount_shrink_resizes_remainder(self):
        created = self.post('/api/transactions', self._payload(), **self.auth_headers())
        trans_id = created['id']

        self.put(f'/api/transactions/{trans_id}', self._payload(amount='30.00'), **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(TransactionItem.objects.get(transaction_id=trans_id).line_total, Decimal('30.00'))

    def test_update_amount_below_user_items_returns_400(self):
        """On the update path: stored items over-sum the new amount."""
        created = self.post(
            '/api/transactions',
            self._payload(category_id=self.groceries.id, items=[{'name': 'Bread', 'line_total': '30.00'}]),
            **self.auth_headers(),
        )
        self.assertStatus(201)
        trans_id = created['id']
        # Remainder is 20.00 at this point (50.00 - 30.00).

        data = self.put(f'/api/transactions/{trans_id}', self._payload(amount='20.00'), **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(data['code'], 'items_over_sum')
        # Atomic: nothing moved.
        trans = Transaction.objects.get(id=trans_id)
        self.assertEqual(trans.amount, Decimal('50.00'))
        self.assertEqual(
            list(TransactionItem.objects.filter(transaction_id=trans_id).values_list('line_total', flat=True)),
            [Decimal('30.00'), Decimal('20.00')],
        )

    def test_update_amount_to_exact_cover_deletes_remainder(self):
        created = self.post(
            '/api/transactions',
            self._payload(items=[{'name': 'Bread', 'line_total': '30.00'}]),
            **self.auth_headers(),
        )
        trans_id = created['id']

        self.put(f'/api/transactions/{trans_id}', self._payload(amount='30.00'), **self.auth_headers())
        self.assertStatus(200)
        rows = TransactionItem.objects.filter(transaction_id=trans_id)
        self.assertEqual(rows.count(), 1)
        self.assertFalse(rows.first().is_remainder)

    def test_remainder_recategorization_via_replace(self):
        """remainder_category_id + remainder_name are the client-controlled remainder fields.

        The transaction carries a category: the same-budget rule limits remainder recategorization
        to the transaction category's budget, so the positive case needs one
        (an uncategorized tx is pinned to 400 by the sibling test below).
        """
        created = self.post('/api/transactions', self._payload(category_id=self.groceries.id), **self.auth_headers())
        produce = CategoryFactory(budget=self.budget, workspace=self.workspace, name='Produce')

        data = self.put(
            f'/api/transactions/{created["id"]}/items',
            {
                'items': [{'name': 'Bread', 'line_total': '10.00'}],
                'remainder_category_id': produce.id,
                'remainder_name': 'Household rest',
            },
            **self.auth_headers(),
        )
        self.assertStatus(200)
        remainder = next(i for i in data['items'] if i['is_remainder'])
        self.assertEqual(remainder['category_id'], produce.id)
        self.assertEqual(remainder['category_name'], 'Produce')
        self.assertEqual(remainder['name'], 'Household rest')
        self.assertEqual(remainder['line_total'], '40.00')

    def test_remainder_recategorization_cross_budget_returns_400(self):
        created = self.post('/api/transactions', self._payload(category_id=self.groceries.id), **self.auth_headers())
        other_budget = BudgetFactory(workspace=self.workspace)
        foreign = CategoryFactory(budget=other_budget, workspace=self.workspace, name='Foreign')

        data = self.put(
            f'/api/transactions/{created["id"]}/items',
            {'items': [], 'remainder_category_id': foreign.id},
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.assertEqual(data['code'], 'item_category_budget_mismatch')

    def test_remainder_recategorization_without_tx_category_returns_400(self):
        created = self.post('/api/transactions', self._payload(), **self.auth_headers())

        data = self.put(
            f'/api/transactions/{created["id"]}/items',
            {'items': [], 'remainder_category_id': self.groceries.id},
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.assertEqual(data['code'], 'item_category_without_transaction')

    def test_remainder_recategorization_ignored_at_exact_cover(self):
        created = self.post('/api/transactions', self._payload(), **self.auth_headers())

        data = self.put(
            f'/api/transactions/{created["id"]}/items',
            {'items': [{'name': 'Everything', 'line_total': '50.00'}], 'remainder_category_id': self.groceries.id},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(len(data['items']), 1)  # exact cover: no remainder row to recategorize
        self.assertFalse(data['items'][0]['is_remainder'])

    def test_adjustment_never_gets_a_remainder(self):
        data = self.post(
            '/api/transactions',
            self._payload(type='adjustment', amount='-20.00', items=[{'name': 'Note row', 'line_total': '5.00'}]),
            **self.auth_headers(),
        )
        self.assertStatus(201)
        items_data = self.get(f'/api/transactions/{data["id"]}/items', **self.auth_headers())
        self.assertEqual(len(items_data['items']), 1)  # the user row, informational, no remainder
        self.assertFalse(items_data['items'][0]['is_remainder'])

    def test_update_type_flip_to_adjustment_deletes_remainder(self):
        created = self.post('/api/transactions', self._payload(), **self.auth_headers())
        self.assertEqual(TransactionItem.objects.filter(transaction_id=created['id']).count(), 1)

        self.put(
            f'/api/transactions/{created["id"]}',
            self._payload(type='adjustment', amount='-20.00'),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(TransactionItem.objects.filter(transaction_id=created['id']).count(), 0)

    def test_auto_fill_guard_counts_user_rows_not_remainder(self):
        """A transaction with ONLY a remainder row still receives parsed rows."""
        created = self.post('/api/transactions', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        trans = Transaction.objects.get(id=created['id'])
        self.assertEqual(trans.items.count(), 1)  # remainder only

        result = {
            'merchant': 'Lidl',
            'items': [
                {'name': 'Bread', 'quantity': '1', 'unit_price': '4.49', 'line_total': '4.49'},
                {'name': 'Butter', 'quantity': '2', 'unit_price': '7.99', 'line_total': '15.98'},
            ],
        }
        created_items = TransactionService.auto_fill_from_extraction(trans, result)

        self.assertTrue(created_items)
        self.assertEqual(
            list(trans.items.values_list('name', flat=True)),
            ['Bread', 'Butter', ''],
        )
        self.assertEqual(trans.items.get(is_remainder=True).line_total, Decimal('29.53'))  # 50.00 - 20.47


class TestCoverageRepairMigration(TransactionAPITestCase):
    """Direct-call test for the 0012 coverage repair data pass (PR #142).

    The migration function only uses apps.get_model, so calling it with
    django.apps.apps and schema_editor=None exercises the real models
    while bypassing the migration recorder - the fresh-DB pytest run
    already exercises the migration graph itself on empty data.
    """

    repair = importlib.import_module('transactions.migrations.0012_transactionitem_coverage_repair')

    def _items_snapshot(self):
        return list(
            TransactionItem.objects.order_by('id').values_list(
                'id',
                'transaction_id',
                'position',
                'name',
                'quantity',
                'unit_price',
                'line_total',
                'is_remainder',
            )
        )

    def test_repairs_missing_stale_and_surplus_coverage(self):
        """Rows the one-time 0011 backfill never saw, plus a surplus remainder."""
        # (a) item-less expense: gains a full-amount remainder.
        itemless = TransactionFactory(
            account=self.account, workspace=self.workspace, amount=Decimal('80.00'), type='expense'
        )
        # (b) under-summed expense: gains amount - user_sum.
        under = TransactionFactory(
            account=self.account, workspace=self.workspace, amount=Decimal('50.00'), type='expense'
        )
        TransactionItemFactory(transaction=under, position=0, name='Bread', line_total=Decimal('10.00'))
        TransactionItemFactory(transaction=under, position=1, name='Butter', line_total=Decimal('20.00'))
        # (c) exact-cover expense: nothing to repair.
        exact = TransactionFactory(
            account=self.account, workspace=self.workspace, amount=Decimal('30.00'), type='expense'
        )
        TransactionItemFactory(transaction=exact, position=0, name='All', line_total=Decimal('30.00'))
        # (d) over-sum expense without a remainder: deliberately untouched.
        over = TransactionFactory(
            account=self.account, workspace=self.workspace, amount=Decimal('20.00'), type='expense'
        )
        over_row = TransactionItemFactory(transaction=over, position=0, name='Too much', line_total=Decimal('30.00'))
        # (e) adjustment: never carries coverage.
        adjustment = TransactionFactory(
            account=self.account, workspace=self.workspace, amount=Decimal('-20.00'), type='adjustment'
        )
        adj_row = TransactionItemFactory(transaction=adjustment, position=0, name='Note', line_total=Decimal('5.00'))
        # (f) stale-sized remainder (hand-edited line_total): resized, position kept.
        stale = TransactionFactory(
            account=self.account, workspace=self.workspace, amount=Decimal('60.00'), type='expense'
        )
        TransactionItemFactory(transaction=stale, position=0, name='Bread', line_total=Decimal('10.00'))
        stale_remainder = TransactionItemFactory(
            transaction=stale,
            position=1,
            name='',
            quantity=Decimal('1'),
            unit_price=None,
            line_total=Decimal('99.99'),
            is_remainder=True,
        )
        # (g) surplus remainder on an over-summed row: deleted.
        surplus = TransactionFactory(
            account=self.account, workspace=self.workspace, amount=Decimal('30.00'), type='expense'
        )
        TransactionItemFactory(transaction=surplus, position=0, name='Bread', line_total=Decimal('40.00'))
        TransactionItemFactory(
            transaction=surplus,
            position=1,
            name='',
            quantity=Decimal('1'),
            unit_price=None,
            line_total=Decimal('5.00'),
            is_remainder=True,
        )

        self.repair.repair_coverage_items(apps, None)

        # (a) one remainder covering the whole amount, in the 0011 row shape.
        row = TransactionItem.objects.get(transaction=itemless, is_remainder=True)
        self.assertEqual(row.line_total, Decimal('80.00'))
        self.assertEqual(row.name, '')
        self.assertEqual(row.quantity, Decimal('1'))
        self.assertIsNone(row.unit_price)
        self.assertIsNone(row.category)
        self.assertEqual(row.position, 0)

        # (b) remainder = 50.00 - 30.00, positioned after the user rows.
        row = TransactionItem.objects.get(transaction=under, is_remainder=True)
        self.assertEqual(row.line_total, Decimal('20.00'))
        self.assertEqual(row.position, 2)

        # (c) exact cover: no remainder appeared.
        self.assertEqual(TransactionItem.objects.filter(transaction=exact).count(), 1)
        self.assertFalse(TransactionItem.objects.get(transaction=exact).is_remainder)

        # (d) over-sum without a remainder: untouched.
        self.assertEqual(TransactionItem.objects.filter(transaction=over).count(), 1)
        over_row.refresh_from_db()
        self.assertEqual(over_row.line_total, Decimal('30.00'))
        self.assertFalse(over_row.is_remainder)

        # (e) adjustment: untouched.
        self.assertEqual(TransactionItem.objects.filter(transaction=adjustment).count(), 1)
        adj_row.refresh_from_db()
        self.assertEqual(adj_row.line_total, Decimal('5.00'))

        # (f) resized to 60.00 - 10.00 on the same row, position kept.
        stale_remainder.refresh_from_db()
        self.assertEqual(stale_remainder.line_total, Decimal('50.00'))
        self.assertEqual(stale_remainder.position, 1)
        self.assertEqual(TransactionItem.objects.filter(transaction=stale).count(), 2)

        # (g) surplus remainder deleted, user row intact.
        remaining = TransactionItem.objects.filter(transaction=surplus)
        self.assertEqual(remaining.count(), 1)
        self.assertEqual(remaining.get().name, 'Bread')

    def test_second_run_is_a_no_op(self):
        """Idempotence: a repaired database passes through unchanged."""
        itemless = TransactionFactory(
            account=self.account, workspace=self.workspace, amount=Decimal('40.00'), type='expense'
        )
        stale = TransactionFactory(
            account=self.account, workspace=self.workspace, amount=Decimal('60.00'), type='expense'
        )
        TransactionItemFactory(transaction=stale, position=0, name='Bread', line_total=Decimal('10.00'))
        TransactionItemFactory(
            transaction=stale,
            position=1,
            name='',
            quantity=Decimal('1'),
            unit_price=None,
            line_total=Decimal('1.00'),
            is_remainder=True,
        )

        self.repair.repair_coverage_items(apps, None)
        self.assertEqual(TransactionItem.objects.get(transaction=itemless).line_total, Decimal('40.00'))
        self.assertEqual(TransactionItem.objects.get(transaction=stale, is_remainder=True).line_total, Decimal('50.00'))
        before = self._items_snapshot()

        self.repair.repair_coverage_items(apps, None)

        self.assertEqual(TransactionItem.objects.count(), len(before))
        self.assertEqual(self._items_snapshot(), before)


class TestTransactionPlannedLink(TransactionAPITestCase):
    """Link back: a transaction carries planned_id/planned_name for
    the planned item it was booked from, and deleting it un-pays that plan
    (back to pending, payment fields cleared) in the same atomic block."""

    def _pay_plan(self, name='Gym', amount='95.50'):
        planned = PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name=name,
            amount=Decimal(amount),
            category=self.groceries,
            planned_date=date(2025, 1, 5),
            status='pending',
        )
        data = self.post(f'/api/planned-transactions/{planned.id}/execute', {}, **self.auth_headers())
        self.assertStatus(200)
        planned.refresh_from_db()
        return planned, data['transaction_id']

    def test_list_and_detail_carry_the_link_back(self):
        planned, transaction_id = self._pay_plan()
        unlinked = TransactionFactory(account=self.account, workspace=self.workspace)

        listing = self.get('/api/transactions', **self.auth_headers())
        self.assertStatus(200)
        rows = {item['id']: item for item in listing['items']}
        self.assertEqual(rows[transaction_id]['planned_id'], planned.id)
        self.assertEqual(rows[transaction_id]['planned_name'], 'Gym')
        self.assertIsNone(rows[unlinked.id]['planned_id'])
        self.assertIsNone(rows[unlinked.id]['planned_name'])

        detail = self.get(f'/api/transactions/{transaction_id}', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(detail['planned_id'], planned.id)
        self.assertEqual(detail['planned_name'], 'Gym')

    def test_delete_returns_the_linked_plan_to_pending(self):
        planned, transaction_id = self._pay_plan()
        self.assertEqual(planned.status, 'done')
        self.assertEqual(planned.payment_date, date(2025, 1, 5))

        self.delete(f'/api/transactions/{transaction_id}', **self.auth_headers())
        self.assertStatus(204)

        planned.refresh_from_db()
        self.assertEqual(planned.status, 'pending')
        self.assertIsNone(planned.payment_date)
        self.assertIsNone(planned.payment_amount)
        self.assertIsNone(planned.transaction_id)

    def test_delete_of_unlinked_transaction_touches_no_plan(self):
        PlannedTransactionFactory(
            workspace=self.workspace,
            account=self.account,
            name='Standing plan',
            planned_date=date(2025, 1, 5),
        )
        trans = TransactionFactory(account=self.account, workspace=self.workspace)

        self.delete(f'/api/transactions/{trans.id}', **self.auth_headers())
        self.assertStatus(204)

        plan = PlannedTransaction.objects.get(name='Standing plan')
        self.assertEqual(plan.status, 'pending')

    def test_delete_locks_the_plan_before_the_transaction(self):
        """Structural pin: the delete path FOR UPDATE-locks the linked
        planned row BEFORE it deletes the transaction - unpay's plan-first
        order - so the two paths can never take the pair in opposite orders
        (the pre-existing FK SET_NULL took the transaction-first order)."""
        planned, transaction_id = self._pay_plan()

        with CaptureQueriesContext(connection) as ctx:
            TransactionService.delete(self.workspace.id, transaction_id)

        queries = [q['sql'] for q in ctx.captured_queries]
        plan_locks = [i for i, sql in enumerate(queries) if 'planned_transactions' in sql and 'FOR UPDATE' in sql]
        delete_index = next(i for i, sql in enumerate(queries) if 'DELETE' in sql and '"transactions"' in sql)
        self.assertEqual(len(plan_locks), 1)
        self.assertLess(plan_locks[0], delete_index)
        self.assertFalse(PlannedTransaction.objects.filter(id=planned.id, status='done').exists())


class TestOpenAPIDeclares403(SimpleTestCase):
    """Schema-level pin: the generated OpenAPI document declares 403 for the
    role-gated operations the API contract names. These handlers call
    require_role, which raises PermissionDeniedError (403) for non-members and
    insufficient roles, so an undocumented 403 hides the real contract from
    clients. No DB: schema generation is pure introspection (SimpleTestCase).

    The full require_role handler census is 16 operations across
    transactions/api.py and planned_transactions/api.py; this test pins the six
    the contract names. The response= maps themselves must stay complete for
    all 16 - the census sweep is the enforcement, this test the tripwire.
    """

    ROLE_GATED_OPERATIONS = (
        'create_tag',
        'update_tag',
        'delete_tag',
        'create_transaction',
        'update_transaction',
        'delete_transaction',
    )

    def test_named_role_gated_operations_declare_403(self):
        schema = api.get_openapi_schema()
        for name in self.ROLE_GATED_OPERATIONS:
            matches = [
                (path, operation)
                for path, methods in schema['paths'].items()
                for operation in methods.values()
                if operation.get('operationId', '').endswith(f'_{name}')
            ]
            self.assertEqual(len(matches), 1, f'expected exactly one OpenAPI operation for {name}')
            path, operation = matches[0]
            declared = {str(code): entry for code, entry in operation['responses'].items()}
            self.assertIn('403', declared, f'{name} ({path}) does not declare 403 in the OpenAPI document')
            self.assertEqual(
                declared['403']['content']['application/json']['schema'],
                {'$ref': '#/components/schemas/DetailOut'},
                f'{name} ({path}) declares 403 with a schema other than the shared DetailOut',
            )
