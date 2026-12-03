"""Tests for the accounts app (CRUD, balances, archive, workspace scoping)."""

import shutil
import unittest
from decimal import Decimal
from unittest.mock import patch

from django.core.management import call_command
from django.test import TestCase

from accounts.exceptions import AccountInUseError
from accounts.factories import AccountFactory
from accounts.models import Account, AccountType
from accounts.schemas import AccountUpdate
from accounts.services import AccountService
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from currencies.services import CurrencyCatalogService
from planned_transactions.factories import PlannedTransactionFactory, RecurringTransactionFactory
from transactions.factories import TransactionFactory
from transfers.factories import TransferFactory
from users.services import UserService
from workspaces.factories import WorkspaceFactory
from workspaces.models import Workspace
from workspaces.services import WorkspaceService

# English source message of the account delete guard, asserted verbatim on
# the no-Accept-Language fallback path.
IN_USE_MESSAGE = 'This account has transactions, transfers, planned items or recurring rules. Archive it instead.'


class TestAccountsAPI(AuthMixin, APIClientMixin, TestCase):
    """CRUD + balance endpoint tests as owner."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')

    def test_create_account(self):
        payload = {'name': 'Savings', 'type': 'bank', 'currency_code': 'PLN', 'opening_balance': '1500.00'}
        data = self.post('/api/accounts', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['name'], 'Savings')
        self.assertEqual(data['currency_code'], 'PLN')
        self.assertEqual(data['opening_balance'], '1500.00')
        self.assertFalse(data['is_archived'])

    def test_create_account_non_enabled_currency_returns_404(self):
        payload = {'name': 'Dollars', 'type': 'cash', 'currency_code': 'USD'}
        self.post('/api/accounts', payload, **self.auth_headers())
        self.assertStatus(404)

    def test_create_account_with_enabled_custom_currency(self):
        CurrencyCatalogService.create_custom(self.user, self.workspace.id, code='GOLD', name='Gold', symbol='g')
        payload = {'name': 'Vault', 'type': 'other', 'currency_code': 'GOLD'}
        data = self.post('/api/accounts', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['currency_code'], 'GOLD')

    def test_create_account_with_savings_type(self):
        data = self.post(
            '/api/accounts', {'name': 'Piggy', 'type': 'savings', 'currency_code': 'PLN'}, **self.auth_headers()
        )
        self.assertStatus(201)
        self.assertEqual(data['type'], 'savings')

    def test_create_account_with_card_type(self):
        data = self.post(
            '/api/accounts', {'name': 'Plastic', 'type': 'card', 'currency_code': 'PLN'}, **self.auth_headers()
        )
        self.assertStatus(201)
        self.assertEqual(data['type'], 'card')

    def test_update_account_to_savings_type(self):
        account = AccountFactory(workspace=self.workspace)
        data = self.put(f'/api/accounts/{account.id}', {'type': 'savings'}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['type'], 'savings')

    def test_create_account_unknown_type_returns_422(self):
        self.post('/api/accounts', {'name': 'X', 'type': 'crypto', 'currency_code': 'PLN'}, **self.auth_headers())
        self.assertStatus(422)

    def test_create_duplicate_name_returns_400(self):
        AccountFactory(workspace=self.workspace, name='Savings')
        payload = {'name': 'Savings', 'currency_code': 'PLN'}
        self.post('/api/accounts', payload, **self.auth_headers())
        self.assertStatus(400)

    def test_same_name_across_workspaces_ok(self):
        other_workspace = WorkspaceFactory()
        AccountFactory(workspace=other_workspace, name='Savings')
        payload = {'name': 'Savings', 'currency_code': 'PLN'}
        self.post('/api/accounts', payload, **self.auth_headers())
        self.assertStatus(201)

    def test_list_accounts(self):
        AccountFactory(workspace=self.workspace, name='One')
        AccountFactory(workspace=self.workspace, name='Two')
        data = self.get('/api/accounts', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual({a['name'] for a in data}, {'One', 'Two'})

    def test_get_account_from_other_workspace_returns_404(self):
        other = AccountFactory()
        self.get(f'/api/accounts/{other.id}', **self.auth_headers())
        self.assertStatus(404)

    def test_update_account(self):
        account = AccountFactory(workspace=self.workspace, name='Old Name')
        data = self.put(
            f'/api/accounts/{account.id}',
            {'name': 'New Name', 'type': 'cash', 'opening_balance': '25.50'},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['name'], 'New Name')
        self.assertEqual(data['type'], 'cash')
        self.assertEqual(data['opening_balance'], '25.50')

    def test_update_currency_change_returns_400(self):
        account = AccountFactory(workspace=self.workspace)  # PLN
        self.put(f'/api/accounts/{account.id}', {'currency_code': 'USD'}, **self.auth_headers())
        self.assertStatus(400)

    def test_update_with_same_currency_code_ok(self):
        account = AccountFactory(workspace=self.workspace)
        self.put(f'/api/accounts/{account.id}', {'currency_code': 'PLN', 'name': 'Kept'}, **self.auth_headers())
        self.assertStatus(200)

    def test_archive_and_list_toggle(self):
        account = AccountFactory(workspace=self.workspace, name='Old Account')
        data = self.patch(f'/api/accounts/{account.id}/archive', {'is_archived': True}, **self.auth_headers())
        self.assertStatus(200)
        self.assertTrue(data['is_archived'])

        names = [a['name'] for a in self.get('/api/accounts', **self.auth_headers())]
        self.assertNotIn('Old Account', names)

        names = [a['name'] for a in self.get('/api/accounts?include_archived=true', **self.auth_headers())]
        self.assertIn('Old Account', names)

    def test_delete_account_without_records(self):
        account = AccountFactory(workspace=self.workspace)
        self.delete(f'/api/accounts/{account.id}', **self.auth_headers())
        self.assertStatus(204)
        self.assertFalse(Account.objects.filter(id=account.id).exists())

    def test_delete_account_with_records_returns_400(self):
        account = AccountFactory(workspace=self.workspace)
        TransactionFactory(account=account)
        self.delete(f'/api/accounts/{account.id}', **self.auth_headers())
        self.assertStatus(400)
        # The global handler returns {'detail': ..., 'code': ...}; with no
        # Accept-Language header the detail is the English source message.
        body = self.response.json()
        self.assertEqual(body['code'], 'account_in_use')
        self.assertEqual(body['detail'], IN_USE_MESSAGE)
        self.assertTrue(Account.objects.filter(id=account.id).exists())

    def test_balance_endpoint_returns_opening_balance(self):
        account = AccountFactory(workspace=self.workspace, opening_balance=Decimal('123.45'))
        data = self.get(f'/api/accounts/{account.id}/balance', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['account_id'], account.id)
        self.assertEqual(data['currency_code'], 'PLN')
        self.assertEqual(data['balance'], '123.45')

    def test_create_account_as_default(self):
        payload = {'name': 'Main PLN', 'currency_code': 'PLN', 'is_default_for_currency': True}
        data = self.post('/api/accounts', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertTrue(data['is_default_for_currency'])

    def test_first_account_becomes_default_without_ask(self):
        """Automatic default (D57): the first PLN account defaults implicitly."""
        data = self.post('/api/accounts', {'name': 'Only', 'currency_code': 'PLN'}, **self.auth_headers())
        self.assertStatus(201)
        self.assertTrue(data['is_default_for_currency'])

    def test_second_account_without_ask_stays_non_default(self):
        self.post('/api/accounts', {'name': 'First', 'currency_code': 'PLN'}, **self.auth_headers())
        self.assertStatus(201)
        data = self.post('/api/accounts', {'name': 'Second', 'currency_code': 'PLN'}, **self.auth_headers())
        self.assertStatus(201)
        self.assertFalse(data['is_default_for_currency'])

        names = {a['name']: a for a in self.get('/api/accounts', **self.auth_headers())}
        self.assertTrue(names['First']['is_default_for_currency'])
        self.assertFalse(names['Second']['is_default_for_currency'])

    def test_explicit_ask_takes_over_and_clears_prior(self):
        self.post('/api/accounts', {'name': 'First', 'currency_code': 'PLN'}, **self.auth_headers())
        self.assertStatus(201)
        data = self.post(
            '/api/accounts',
            {'name': 'Second', 'currency_code': 'PLN', 'is_default_for_currency': True},
            **self.auth_headers(),
        )
        self.assertStatus(201)
        self.assertTrue(data['is_default_for_currency'])

        names = {a['name']: a for a in self.get('/api/accounts', **self.auth_headers())}
        self.assertFalse(names['First']['is_default_for_currency'])
        self.assertTrue(names['Second']['is_default_for_currency'])

    def test_auto_default_scoped_per_currency(self):
        """The implicit rule fires per currency: each currency's first account defaults."""
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        pln = self.post('/api/accounts', {'name': 'PLN First', 'currency_code': 'PLN'}, **self.auth_headers())
        self.assertStatus(201)
        usd = self.post('/api/accounts', {'name': 'USD First', 'currency_code': 'USD'}, **self.auth_headers())
        self.assertStatus(201)
        self.assertTrue(pln['is_default_for_currency'])
        self.assertTrue(usd['is_default_for_currency'])

    def test_setting_new_default_clears_prior(self):
        first = AccountFactory(workspace=self.workspace, name='First')
        second = AccountFactory(workspace=self.workspace, name='Second')

        self.put(f'/api/accounts/{first.id}', {'is_default_for_currency': True}, **self.auth_headers())
        self.assertStatus(200)
        self.put(f'/api/accounts/{second.id}', {'is_default_for_currency': True}, **self.auth_headers())
        self.assertStatus(200)

        by_name = {a['name']: a for a in self.get('/api/accounts', **self.auth_headers())}
        self.assertFalse(by_name['First']['is_default_for_currency'])
        self.assertTrue(by_name['Second']['is_default_for_currency'])

    def test_default_scoped_per_currency(self):
        # A PLN default and a USD default coexist (the rule is per-currency).
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        pln = CurrencyCatalogService.get_enabled(self.workspace.id, 'PLN')
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        pln_acct = AccountFactory(workspace=self.workspace, currency=pln, name='PLN Acct')
        usd_acct = AccountFactory(workspace=self.workspace, currency=usd, name='USD Acct')

        self.put(f'/api/accounts/{pln_acct.id}', {'is_default_for_currency': True}, **self.auth_headers())
        self.assertStatus(200)
        self.put(f'/api/accounts/{usd_acct.id}', {'is_default_for_currency': True}, **self.auth_headers())
        self.assertStatus(200)

        pln_acct.refresh_from_db()
        usd_acct.refresh_from_db()
        self.assertTrue(pln_acct.is_default_for_currency)
        self.assertTrue(usd_acct.is_default_for_currency)

    def test_archive_clears_default(self):
        account = AccountFactory(workspace=self.workspace, name='Soon Archived')
        self.put(f'/api/accounts/{account.id}', {'is_default_for_currency': True}, **self.auth_headers())
        self.assertStatus(200)

        data = self.patch(f'/api/accounts/{account.id}/archive', {'is_archived': True}, **self.auth_headers())
        self.assertStatus(200)
        self.assertFalse(data['is_default_for_currency'])

        # The slot is free: a fresh account can now become the default.
        other = AccountFactory(workspace=self.workspace, name='Replacement')
        self.put(f'/api/accounts/{other.id}', {'is_default_for_currency': True}, **self.auth_headers())
        self.assertStatus(200)
        other.refresh_from_db()
        self.assertTrue(other.is_default_for_currency)

    def test_archiving_default_hands_flag_to_first_active(self):
        """Handover target is the (display_order, name)-first remaining active account."""
        default_acct = AccountFactory(workspace=self.workspace, name='Archived One', display_order=5)
        AccountFactory(workspace=self.workspace, name='Alpha', display_order=1)
        zebra = AccountFactory(workspace=self.workspace, name='Zebra', display_order=0)
        self.put(f'/api/accounts/{default_acct.id}', {'is_default_for_currency': True}, **self.auth_headers())
        self.assertStatus(200)

        data = self.patch(f'/api/accounts/{default_acct.id}/archive', {'is_archived': True}, **self.auth_headers())
        self.assertStatus(200)
        self.assertFalse(data['is_default_for_currency'])
        # display_order 0 wins even though 'Zebra' sorts after 'Alpha' by name.
        self.assertEqual(data['new_default_account_id'], zebra.id)
        zebra.refresh_from_db()
        default_acct.refresh_from_db()
        self.assertTrue(zebra.is_default_for_currency)
        self.assertFalse(default_acct.is_default_for_currency)

    def test_handover_tiebreaks_by_name(self):
        default_acct = AccountFactory(workspace=self.workspace, name='Old Default', display_order=0)
        AccountFactory(workspace=self.workspace, name='Beta', display_order=0)
        alpha = AccountFactory(workspace=self.workspace, name='Alpha', display_order=0)
        self.put(f'/api/accounts/{default_acct.id}', {'is_default_for_currency': True}, **self.auth_headers())
        self.assertStatus(200)

        data = self.patch(f'/api/accounts/{default_acct.id}/archive', {'is_archived': True}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['new_default_account_id'], alpha.id)
        alpha.refresh_from_db()
        self.assertTrue(alpha.is_default_for_currency)

    def test_handover_skips_archived_accounts(self):
        """An archived account with a better display_order never receives the flag."""
        default_acct = AccountFactory(workspace=self.workspace, name='Old Default', display_order=1)
        AccountFactory(workspace=self.workspace, name='Archived', display_order=0, is_archived=True)
        active = AccountFactory(workspace=self.workspace, name='Active', display_order=2)
        self.put(f'/api/accounts/{default_acct.id}', {'is_default_for_currency': True}, **self.auth_headers())
        self.assertStatus(200)

        data = self.patch(f'/api/accounts/{default_acct.id}/archive', {'is_archived': True}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['new_default_account_id'], active.id)
        active.refresh_from_db()
        self.assertTrue(active.is_default_for_currency)

    def test_archiving_last_default_has_no_successor(self):
        account = AccountFactory(workspace=self.workspace, name='Lone')
        self.put(f'/api/accounts/{account.id}', {'is_default_for_currency': True}, **self.auth_headers())
        self.assertStatus(200)

        data = self.patch(f'/api/accounts/{account.id}/archive', {'is_archived': True}, **self.auth_headers())
        self.assertStatus(200)
        self.assertIsNone(data['new_default_account_id'])
        account.refresh_from_db()
        self.assertFalse(account.is_default_for_currency)

        # No default remains, so the next PLN account defaults implicitly.
        data = self.post('/api/accounts', {'name': 'Next', 'currency_code': 'PLN'}, **self.auth_headers())
        self.assertStatus(201)
        self.assertTrue(data['is_default_for_currency'])

    def test_archiving_non_default_returns_null_handover(self):
        self.post('/api/accounts', {'name': 'Default One', 'currency_code': 'PLN'}, **self.auth_headers())
        self.assertStatus(201)
        second = self.post('/api/accounts', {'name': 'Second', 'currency_code': 'PLN'}, **self.auth_headers())
        self.assertStatus(201)

        data = self.patch(f'/api/accounts/{second["id"]}/archive', {'is_archived': True}, **self.auth_headers())
        self.assertStatus(200)
        self.assertIsNone(data['new_default_account_id'])

        names = {a['name']: a for a in self.get('/api/accounts', **self.auth_headers())}
        self.assertTrue(names['Default One']['is_default_for_currency'])

    def test_unarchive_does_not_take_flag_back(self):
        """Unarchiving never promotes: the handover target keeps the default."""
        first = AccountFactory(workspace=self.workspace, name='First')
        second = AccountFactory(workspace=self.workspace, name='Second')
        self.put(f'/api/accounts/{first.id}', {'is_default_for_currency': True}, **self.auth_headers())
        self.assertStatus(200)

        data = self.patch(f'/api/accounts/{first.id}/archive', {'is_archived': True}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['new_default_account_id'], second.id)

        data = self.patch(f'/api/accounts/{first.id}/archive', {'is_archived': False}, **self.auth_headers())
        self.assertStatus(200)
        self.assertIsNone(data['new_default_account_id'])
        first.refresh_from_db()
        second.refresh_from_db()
        self.assertFalse(first.is_default_for_currency)
        self.assertTrue(second.is_default_for_currency)

    def test_list_and_get_include_default_flag(self):
        default_acct = AccountFactory(workspace=self.workspace, name='Default')
        AccountFactory(workspace=self.workspace, name='Other')
        self.put(f'/api/accounts/{default_acct.id}', {'is_default_for_currency': True}, **self.auth_headers())
        self.assertStatus(200)

        by_name = {a['name']: a for a in self.get('/api/accounts', **self.auth_headers())}
        self.assertTrue(by_name['Default']['is_default_for_currency'])
        self.assertFalse(by_name['Other']['is_default_for_currency'])

        single = self.get(f'/api/accounts/{default_acct.id}', **self.auth_headers())
        self.assertStatus(200)
        self.assertTrue(single['is_default_for_currency'])

    def test_create_account_with_appearance_fields(self):
        payload = {
            'name': 'Decorated',
            'currency_code': 'PLN',
            'color': 'positive',
            'icon': 'wallet',
            'note': 'Travel cash',
            'exclude_from_totals': True,
        }
        data = self.post('/api/accounts', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['color'], 'positive')
        self.assertEqual(data['icon'], 'wallet')
        self.assertEqual(data['note'], 'Travel cash')
        self.assertTrue(data['exclude_from_totals'])

        single = self.get(f'/api/accounts/{data["id"]}', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(single['color'], 'positive')
        self.assertEqual(single['icon'], 'wallet')
        self.assertEqual(single['note'], 'Travel cash')
        self.assertTrue(single['exclude_from_totals'])

        listed = next(a for a in self.get('/api/accounts', **self.auth_headers()) if a['name'] == 'Decorated')
        self.assertEqual(listed['color'], 'positive')
        self.assertEqual(listed['icon'], 'wallet')
        self.assertTrue(listed['exclude_from_totals'])

    def test_create_account_defaults_are_null_and_false(self):
        data = self.post('/api/accounts', {'name': 'Plain', 'currency_code': 'PLN'}, **self.auth_headers())
        self.assertStatus(201)
        self.assertIsNone(data['color'])
        self.assertIsNone(data['icon'])
        self.assertIsNone(data['note'])
        self.assertFalse(data['exclude_from_totals'])

    def test_patch_exclude_from_totals_alone_leaves_other_fields(self):
        # The detail endpoint is PUT-only; the update schema is partial
        # (exclude_unset), so a single-field payload leaves the rest alone.
        account = AccountFactory(
            workspace=self.workspace,
            name='Flagged',
            color='blue',
            icon='piggy-bank',
            note='Kept note',
        )
        data = self.put(f'/api/accounts/{account.id}', {'exclude_from_totals': True}, **self.auth_headers())
        self.assertStatus(200)
        self.assertTrue(data['exclude_from_totals'])
        self.assertEqual(data['color'], 'blue')
        self.assertEqual(data['icon'], 'piggy-bank')
        self.assertEqual(data['note'], 'Kept note')

    def test_unknown_color_returns_422(self):
        self.post('/api/accounts', {'name': 'X', 'currency_code': 'PLN', 'color': 'neon'}, **self.auth_headers())
        self.assertStatus(422)

    def test_unknown_icon_returns_422(self):
        self.post('/api/accounts', {'name': 'X', 'currency_code': 'PLN', 'icon': 'rocket'}, **self.auth_headers())
        self.assertStatus(422)

    def test_hex_color_is_no_longer_a_color(self):
        self.post('/api/accounts', {'name': 'X', 'currency_code': 'PLN', 'color': '#FF5733'}, **self.auth_headers())
        self.assertStatus(422)

    def test_note_null_clears_note(self):
        account = AccountFactory(workspace=self.workspace, name='Noted', note='Old note')
        data = self.put(f'/api/accounts/{account.id}', {'note': None}, **self.auth_headers())
        self.assertStatus(200)
        self.assertIsNone(data['note'])
        account.refresh_from_db()
        self.assertIsNone(account.note)

    def test_note_over_max_length_returns_422(self):
        self.post(
            '/api/accounts',
            {'name': 'X', 'currency_code': 'PLN', 'note': 'a' * 2001},
            **self.auth_headers(),
        )
        self.assertStatus(422)


class TestDeleteBlockedPerRecordType(AuthMixin, APIClientMixin, TestCase):
    """Each record type alone blocks the delete with 400 account_in_use."""

    def _assert_delete_blocked(self, account):
        self.delete(f'/api/accounts/{account.id}', **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(self.response.json()['code'], 'account_in_use')
        self.assertTrue(Account.objects.filter(id=account.id).exists())

    def test_transaction_blocks_delete(self):
        account = AccountFactory(workspace=self.workspace)
        TransactionFactory(account=account)
        self._assert_delete_blocked(account)

    def test_transfer_in_blocks_delete(self):
        account = AccountFactory(workspace=self.workspace)
        other = AccountFactory(workspace=self.workspace)
        TransferFactory(from_account=other, to_account=account)
        self._assert_delete_blocked(account)

    def test_transfer_out_blocks_delete(self):
        account = AccountFactory(workspace=self.workspace)
        other = AccountFactory(workspace=self.workspace)
        TransferFactory(from_account=account, to_account=other)
        self._assert_delete_blocked(account)

    def test_planned_transaction_blocks_delete(self):
        account = AccountFactory(workspace=self.workspace)
        PlannedTransactionFactory(account=account)
        self._assert_delete_blocked(account)

    def test_recurring_rule_blocks_delete(self):
        """A recurring rule alone is the case that used to escape as a 500."""
        account = AccountFactory(workspace=self.workspace)
        RecurringTransactionFactory(account=account)
        self._assert_delete_blocked(account)


class TestAccountUsage(AuthMixin, APIClientMixin, TestCase):
    """GET /{id}/usage: per-type counts, computed balance, can_delete."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')

    def test_usage_empty_account_can_delete(self):
        """All counts zero means can_delete, even with a non-zero balance (D60)."""
        account = AccountFactory(workspace=self.workspace, opening_balance=Decimal('50.00'))
        data = self.get(f'/api/accounts/{account.id}/usage', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['account_id'], account.id)
        self.assertEqual(data['transaction_count'], 0)
        self.assertEqual(data['transfer_in_count'], 0)
        self.assertEqual(data['transfer_out_count'], 0)
        self.assertEqual(data['planned_count'], 0)
        self.assertEqual(data['recurring_count'], 0)
        self.assertEqual(data['currency_code'], 'PLN')
        self.assertEqual(data['balance'], '50.00')
        self.assertTrue(data['can_delete'])

    def test_usage_counts_every_record_type(self):
        account = AccountFactory(workspace=self.workspace, opening_balance=Decimal('100.00'))
        other = AccountFactory(workspace=self.workspace, name='Other')
        TransactionFactory(account=account, amount=Decimal('30.00'), type='expense')
        TransactionFactory(account=account, amount=Decimal('10.00'), type='income')
        TransferFactory(
            from_account=other, to_account=account, from_amount=Decimal('25.00'), to_amount=Decimal('25.00')
        )
        TransferFactory(
            from_account=account, to_account=other, from_amount=Decimal('40.00'), to_amount=Decimal('40.00')
        )
        PlannedTransactionFactory(account=account)
        RecurringTransactionFactory(account=account)

        data = self.get(f'/api/accounts/{account.id}/usage', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['transaction_count'], 2)
        self.assertEqual(data['transfer_in_count'], 1)
        self.assertEqual(data['transfer_out_count'], 1)
        self.assertEqual(data['planned_count'], 1)
        self.assertEqual(data['recurring_count'], 1)
        self.assertFalse(data['can_delete'])
        # 100 opening - 30 expense + 10 income + 25 in - 40 out = 65.00.
        self.assertEqual(data['balance'], '65.00')

    def test_usage_foreign_workspace_returns_404(self):
        other = AccountFactory()
        self.get(f'/api/accounts/{other.id}/usage', **self.auth_headers())
        self.assertStatus(404)


class TestAccountReorder(AuthMixin, APIClientMixin, TestCase):
    """PATCH /api/accounts/order: full-list rewrite of display_order."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')

    def _order(self, ids):
        return self.patch('/api/accounts/order', {'account_ids': ids}, **self.auth_headers())

    def test_reorder_rewrites_display_order(self):
        one = AccountFactory(workspace=self.workspace, name='One', display_order=0)
        two = AccountFactory(workspace=self.workspace, name='Two', display_order=1)
        three = AccountFactory(workspace=self.workspace, name='Three', display_order=2)

        data = self._order([three.id, one.id, two.id])

        self.assertStatus(200)
        self.assertEqual([a['id'] for a in data], [three.id, one.id, two.id])
        self.assertEqual([a['display_order'] for a in data], [0, 1, 2])
        three.refresh_from_db()
        one.refresh_from_db()
        two.refresh_from_db()
        self.assertEqual((three.display_order, one.display_order, two.display_order), (0, 1, 2))

    def test_reorder_missing_id_returns_400_and_changes_nothing(self):
        one = AccountFactory(workspace=self.workspace, name='One', display_order=0)
        two = AccountFactory(workspace=self.workspace, name='Two', display_order=1)

        self._order([one.id])  # two is missing

        self.assertStatus(400)
        self.assertEqual(self.response.json()['code'], 'account_order_mismatch')
        two.refresh_from_db()
        self.assertEqual(two.display_order, 1)

    def test_reorder_foreign_id_returns_400(self):
        one = AccountFactory(workspace=self.workspace)
        foreign = AccountFactory()  # another workspace

        self._order([one.id, foreign.id])

        self.assertStatus(400)
        self.assertEqual(self.response.json()['code'], 'account_order_mismatch')

    def test_reorder_duplicate_id_returns_400(self):
        one = AccountFactory(workspace=self.workspace)

        self._order([one.id, one.id])

        self.assertStatus(400)
        self.assertEqual(self.response.json()['code'], 'account_order_mismatch')

    def test_reorder_archived_id_returns_400(self):
        """The list must be exactly the ACTIVE accounts - an archived id is extra."""
        active = AccountFactory(workspace=self.workspace)
        AccountFactory(workspace=self.workspace, name='Old', is_archived=True)

        self._order([active.id, Account.objects.get(name='Old').id])

        self.assertStatus(400)
        self.assertEqual(self.response.json()['code'], 'account_order_mismatch')

    def test_reorder_empty_list_returns_422(self):
        AccountFactory(workspace=self.workspace)

        self._order([])

        self.assertStatus(422)


@unittest.skipUnless(shutil.which('msgfmt'), 'gettext not installed')
class TestAccountInUseMessageLocalization(AuthMixin, APIClientMixin, TestCase):
    """Accept-Language selection for the account delete guard message.

    Requires compiled catalogs: setUpClass compiles them via
    ``manage.py compilemessages`` (msgfmt must be on PATH - the Docker image
    ships gettext and its entrypoint compiles). Without .mo files the
    translated assertions fail by design, hence the skip guard.
    """

    POLISH_DETAIL = 'Ten rachunek zawiera transakcje, transfery, zaplanowane pozycje lub reguły cykliczne. Zarchiwizuj go zamiast tego.'
    UKRAINIAN_DETAIL = 'Цей рахунок містить транзакції, перекази, заплановані операції або правила повторення. Заархівуйте його натомість.'

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        call_command('compilemessages', verbosity=0)

    def _delete_blocked_detail(self, accept_language: str) -> str:
        account = AccountFactory(workspace=self.workspace)
        RecurringTransactionFactory(account=account)
        kwargs = {'HTTP_ACCEPT_LANGUAGE': accept_language}
        self.delete(f'/api/accounts/{account.id}', **self.auth_headers(), **kwargs)
        self.assertStatus(400)
        return str(self.response.json()['detail'])

    def test_message_polish(self):
        """The guard message renders in Polish under Accept-Language: pl."""
        self.assertEqual(self._delete_blocked_detail('pl'), self.POLISH_DETAIL)

    def test_message_ukrainian(self):
        """The guard message renders in Ukrainian under Accept-Language: uk."""
        self.assertEqual(self._delete_blocked_detail('uk'), self.UKRAINIAN_DETAIL)


class TestAccountRolePermissions(AuthMixin, APIClientMixin, TestCase):
    """Members and viewers cannot write accounts."""

    user_role = 'member'

    def test_member_cannot_create(self):
        self.post('/api/accounts', {'name': 'X', 'currency_code': 'PLN'}, **self.auth_headers())
        self.assertStatus(403)

    def test_member_cannot_update(self):
        account = AccountFactory(workspace=self.workspace)
        self.put(f'/api/accounts/{account.id}', {'name': 'Y'}, **self.auth_headers())
        self.assertStatus(403)

    def test_member_cannot_delete(self):
        account = AccountFactory(workspace=self.workspace)
        self.delete(f'/api/accounts/{account.id}', **self.auth_headers())
        self.assertStatus(403)

    def test_member_cannot_archive(self):
        account = AccountFactory(workspace=self.workspace)
        self.patch(f'/api/accounts/{account.id}/archive', {'is_archived': True}, **self.auth_headers())
        self.assertStatus(403)

    def test_member_can_view(self):
        account = AccountFactory(workspace=self.workspace)
        self.get('/api/accounts', **self.auth_headers())
        self.assertStatus(200)
        self.get(f'/api/accounts/{account.id}/balance', **self.auth_headers())
        self.assertStatus(200)

    def test_member_can_view_usage(self):
        """Usage is a read: no role gate, like the other account reads."""
        account = AccountFactory(workspace=self.workspace)
        self.get(f'/api/accounts/{account.id}/usage', **self.auth_headers())
        self.assertStatus(200)

    def test_member_cannot_reorder(self):
        account = AccountFactory(workspace=self.workspace)
        self.patch('/api/accounts/order', {'account_ids': [account.id]}, **self.auth_headers())
        self.assertStatus(403)


class TestAccountService(TestCase):
    """Service-level behavior not covered through the API."""

    def setUp(self):
        self.workspace = WorkspaceFactory()

    def test_delete_with_records_raises(self):
        account = AccountFactory(workspace=self.workspace)
        TransactionFactory(account=account)
        with self.assertRaises(AccountInUseError) as ctx:
            AccountService.delete(self.workspace.id, account.id)
        # Locale-independent: the wire code is a class attribute, never translated.
        self.assertEqual(ctx.exception.code, 'account_in_use')
        self.assertTrue(Account.objects.filter(id=account.id).exists())

    def test_protect_relation_missed_by_count_maps_to_domain_error(self):
        """The ProtectedError net answers with the domain 400, not a server error."""
        account = AccountFactory(workspace=self.workspace)
        RecurringTransactionFactory(account=account)
        # Simulate a future PROTECT relation the count guard does not know
        # about: force the count to zero, so only the net around
        # account.delete() can catch the blocked delete.
        with patch.object(AccountService, '_record_count', return_value=0):
            with self.assertRaises(AccountInUseError):
                AccountService.delete(self.workspace.id, account.id)
        self.assertTrue(Account.objects.filter(id=account.id).exists())

    def test_balance_is_opening_balance_plus_deltas(self):
        account = AccountFactory(workspace=self.workspace, opening_balance=Decimal('100.00'))
        with (
            patch.object(AccountService, '_transactions_delta', return_value=Decimal('50.00')),
            patch.object(AccountService, '_transfers_delta', return_value=Decimal('-30.00')),
        ):
            self.assertEqual(AccountService.balance(account), Decimal('120.00'))

    def test_only_one_default_per_currency_enforced(self):
        user = UserFactory()
        first = AccountFactory(workspace=self.workspace, name='First')
        second = AccountFactory(workspace=self.workspace, name='Second')

        AccountService.update(user, self.workspace.id, first.id, AccountUpdate(is_default_for_currency=True))
        AccountService.update(user, self.workspace.id, second.id, AccountUpdate(is_default_for_currency=True))

        first.refresh_from_db()
        second.refresh_from_db()
        self.assertFalse(first.is_default_for_currency)
        self.assertTrue(second.is_default_for_currency)


class TestAccountKindRoundTrip(AuthMixin, TestCase):
    """savings/card round-trip through GDPR export/import.

    Additive kind values: no export_version bump and no users/services change -
    the export writes type verbatim and the importer .get()s it with the bank
    default, so pre-kind v3 files import unchanged.
    """

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')

    def _make_import_input(self, data):
        from core.schemas import FullImportIn

        return FullImportIn(data=data)

    def _imported_workspace(self):
        """The one workspace the import created besides AuthMixin's."""
        return Workspace.objects.filter(owner=self.user).exclude(id=self.workspace.id).get()

    def test_savings_and_card_survive_export_import_round_trip(self):
        AccountFactory(workspace=self.workspace, name='Piggy', type=AccountType.SAVINGS)
        AccountFactory(workspace=self.workspace, name='Plastic', type=AccountType.CARD)

        export_data = UserService.export_all_data(self.user)
        exported = {a['name']: a['type'] for a in export_data['workspaces'][0]['accounts']}
        self.assertEqual(exported['Piggy'], 'savings')
        self.assertEqual(exported['Plastic'], 'card')

        result = UserService.import_all_data(self.user, self._make_import_input(export_data))

        self.assertEqual(result['imported_accounts'], 2)
        self.assertEqual(result['skipped']['errors'], [])
        restored = {a.name: a.type for a in Account.objects.for_workspace(self._imported_workspace().id)}
        self.assertEqual(restored['Piggy'], 'savings')
        self.assertEqual(restored['Plastic'], 'card')

    def test_pre_kind_export_row_without_type_imports_bank(self):
        """A v3 export row predating the kind values (no type key) imports the default."""
        AccountFactory(workspace=self.workspace, name='Old Row', type=AccountType.BANK)

        export_data = UserService.export_all_data(self.user)
        for account_row in export_data['workspaces'][0]['accounts']:
            account_row.pop('type', None)

        result = UserService.import_all_data(self.user, self._make_import_input(export_data))

        self.assertEqual(result['skipped']['errors'], [])
        restored = Account.objects.for_workspace(self._imported_workspace().id).get()
        self.assertEqual(restored.type, AccountType.BANK)


class TestDefaultMainAccount(TestCase):
    """create_workspace provisions a Main account in the chosen currency."""

    def test_new_workspace_has_main_account(self):
        user = UserFactory()
        workspace = WorkspaceService.create_workspace(user=user, name='WS', currency_code='EUR')

        accounts = list(Account.objects.for_workspace(workspace.id))
        self.assertEqual(len(accounts), 1)
        self.assertEqual(accounts[0].name, 'Main')
        self.assertEqual(accounts[0].currency.code, 'EUR')
        self.assertIsNone(accounts[0].currency.workspace)
        self.assertFalse(accounts[0].is_archived)
        self.assertTrue(accounts[0].is_default_for_currency)


class TestCurrencyDisableBlockedByAccount(AuthMixin, APIClientMixin, TestCase):
    """A currency referenced by an account cannot be disabled."""

    def test_disable_currency_with_account_returns_400(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        AccountFactory(workspace=self.workspace, currency=usd)

        self.delete('/api/workspaces/enabled-currencies/USD', **self.auth_headers())
        self.assertStatus(400)
