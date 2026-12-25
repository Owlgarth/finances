"""Tests for transfers between accounts (B6)."""

from datetime import date
from decimal import Decimal

from django.db import IntegrityError
from django.test import TestCase

from accounts.factories import AccountFactory
from accounts.services import AccountService
from common.auth import create_access_token
from common.services.base import delete_workspace_financial_records
from common.tests.mixins import APIClientMixin, AuthMixin
from core.schemas.pagination import ALLOWED_PAGE_SIZES
from currencies.services import CurrencyCatalogService
from transactions.factories import TransactionFactory
from transfers.factories import TransferFactory
from transfers.models import Transfer
from workspaces.factories import WorkspaceFactory, WorkspaceMemberFactory
from workspaces.models import Role, WorkspaceMember


class TransferTestCase(AuthMixin, APIClientMixin, TestCase):
    """Base: two PLN accounts + one USD account."""

    def setUp(self):
        super().setUp()
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        usd = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        self.checking = AccountFactory(workspace=self.workspace, name='Checking', opening_balance=Decimal('100.00'))
        self.savings = AccountFactory(workspace=self.workspace, name='Savings')
        self.dollars = AccountFactory(workspace=self.workspace, name='Dollars', currency=usd)

    def _payload(self, **overrides):
        payload = {
            'from_account_id': self.checking.id,
            'to_account_id': self.savings.id,
            'from_amount': '40.00',
            'date': '2026-07-15',
        }
        payload.update(overrides)
        return payload


class TestSameCurrencyTransfers(TransferTestCase):
    def test_to_amount_defaults_to_from_amount(self):
        data = self.post('/api/transfers', self._payload(), **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['from_amount'], '40.00')
        self.assertEqual(data['to_amount'], '40.00')
        self.assertIsNone(data['rate'])

    def test_mismatched_to_amount_returns_400(self):
        self.post('/api/transfers', self._payload(to_amount='39.00'), **self.auth_headers())
        self.assertStatus(400)

    def test_equal_to_amount_accepted(self):
        self.post('/api/transfers', self._payload(to_amount='40.00'), **self.auth_headers())
        self.assertStatus(201)


class TestCrossCurrencyTransfers(TransferTestCase):
    def test_missing_to_amount_returns_400(self):
        self.post('/api/transfers', self._payload(to_account_id=self.dollars.id), **self.auth_headers())
        self.assertStatus(400)

    def test_happy_path_with_implied_rate(self):
        data = self.post(
            '/api/transfers',
            self._payload(to_account_id=self.dollars.id, from_amount='100.00', to_amount='25.00'),
            **self.auth_headers(),
        )
        self.assertStatus(201)
        self.assertEqual(data['from_currency_code'], 'PLN')
        self.assertEqual(data['to_currency_code'], 'USD')
        self.assertEqual(data['rate'], '0.250000')

    def test_cross_currency_moves_each_side_by_its_own_amount(self):
        self.post(
            '/api/transfers',
            self._payload(to_account_id=self.dollars.id, from_amount='100.00', to_amount='25.00'),
            **self.auth_headers(),
        )

        self.assertEqual(AccountService.balance(self.checking), Decimal('0.00'))  # 100 - 100
        self.assertEqual(AccountService.balance(self.dollars), Decimal('25.00'))


class TestTransferValidation(TransferTestCase):
    def test_same_account_returns_422(self):
        self.post('/api/transfers', self._payload(to_account_id=self.checking.id), **self.auth_headers())
        self.assertStatus(422)

    def test_db_constraint_rejects_same_account(self):
        with self.assertRaises(IntegrityError):
            Transfer.objects.create(
                workspace=self.workspace,
                from_account=self.checking,
                to_account=self.checking,
                from_amount=Decimal('10.00'),
                to_amount=Decimal('10.00'),
                date=date(2026, 7, 15),
            )

    def test_archived_account_on_create_returns_400(self):
        self.savings.is_archived = True
        self.savings.save()
        self.post('/api/transfers', self._payload(), **self.auth_headers())
        self.assertStatus(400)

    def test_foreign_account_returns_404(self):
        foreign = AccountFactory()
        self.post('/api/transfers', self._payload(to_account_id=foreign.id), **self.auth_headers())
        self.assertStatus(404)

    def test_negative_amount_returns_422(self):
        self.post('/api/transfers', self._payload(from_amount='-5.00'), **self.auth_headers())
        self.assertStatus(422)

    def test_edit_transfer_with_since_archived_accounts(self):
        created = self.post('/api/transfers', self._payload(), **self.auth_headers())
        self.savings.is_archived = True
        self.savings.save()

        data = self.put(
            f'/api/transfers/{created["id"]}',
            self._payload(from_amount='50.00', description='Edited'),
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['from_amount'], '50.00')

    def test_retargeting_to_archived_account_returns_400(self):
        created = self.post(
            '/api/transfers',
            self._payload(to_account_id=self.dollars.id, from_amount='100.00', to_amount='25.00'),
            **self.auth_headers(),
        )
        self.savings.is_archived = True
        self.savings.save()

        self.put(f'/api/transfers/{created["id"]}', self._payload(), **self.auth_headers())
        self.assertStatus(400)


class TestTransferBalances(TransferTestCase):
    def test_transfer_moves_both_balances(self):
        self.post('/api/transfers', self._payload(), **self.auth_headers())

        checking = self.get(f'/api/accounts/{self.checking.id}/balance', **self.auth_headers())
        savings = self.get(f'/api/accounts/{self.savings.id}/balance', **self.auth_headers())
        self.assertEqual(checking['balance'], '60.00')  # 100 - 40
        self.assertEqual(savings['balance'], '40.00')

    def test_delete_transfer_restores_balances(self):
        created = self.post('/api/transfers', self._payload(), **self.auth_headers())
        self.delete(f'/api/transfers/{created["id"]}', **self.auth_headers())
        self.assertStatus(204)

        self.assertEqual(AccountService.balance(self.checking), Decimal('100.00'))
        self.assertEqual(AccountService.balance(self.savings), Decimal('0.00'))

    def test_balance_combines_opening_transactions_and_transfers(self):
        """opening 100 + income 50 − expense 30 + adjustment(−20) − transfer 40 = 60."""
        TransactionFactory(account=self.checking, workspace=self.workspace, amount=Decimal('50.00'), type='income')
        TransactionFactory(account=self.checking, workspace=self.workspace, amount=Decimal('30.00'), type='expense')
        TransactionFactory(account=self.checking, workspace=self.workspace, amount=Decimal('-20.00'), type='adjustment')
        self.post('/api/transfers', self._payload(), **self.auth_headers())

        self.assertEqual(AccountService.balance(self.checking), Decimal('60.00'))
        self.assertEqual(AccountService.balance(self.savings), Decimal('40.00'))

    def test_account_with_transfer_cannot_be_deleted_but_can_archive(self):
        self.post('/api/transfers', self._payload(), **self.auth_headers())

        self.delete(f'/api/accounts/{self.savings.id}', **self.auth_headers())
        self.assertStatus(400)

        self.patch(f'/api/accounts/{self.savings.id}/archive', {'is_archived': True}, **self.auth_headers())
        self.assertStatus(200)


class TestTransferListing(TransferTestCase):
    def setUp(self):
        super().setUp()
        self.t1 = TransferFactory(
            from_account=self.checking,
            to_account=self.savings,
            workspace=self.workspace,
            date=date(2026, 7, 1),
        )
        self.t2 = TransferFactory(
            from_account=self.savings,
            to_account=self.dollars,
            workspace=self.workspace,
            from_amount=Decimal('100.00'),
            to_amount=Decimal('25.00'),
            date=date(2026, 6, 1),
        )

    def test_account_filter_matches_either_side(self):
        data = self.get(f'/api/transfers?account_id={self.savings.id}', **self.auth_headers())
        self.assertEqual(data['total'], 2)

        data = self.get(f'/api/transfers?account_id={self.checking.id}', **self.auth_headers())
        self.assertEqual(data['total'], 1)

    def test_date_range_filter(self):
        data = self.get('/api/transfers?date_from=2026-07-01', **self.auth_headers())
        self.assertEqual(data['total'], 1)
        self.assertEqual(data['items'][0]['id'], self.t1.id)

    def test_workspace_scoping(self):
        foreign = TransferFactory()
        data = self.get('/api/transfers', **self.auth_headers())
        self.assertNotIn(foreign.id, [t['id'] for t in data['items']])

    def test_get_foreign_transfer_returns_404(self):
        foreign = TransferFactory()
        self.get(f'/api/transfers/{foreign.id}', **self.auth_headers())
        self.assertStatus(404)

    def test_list_page_size_cap(self):
        self.get('/api/transfers?page_size=1000', **self.auth_headers())
        self.assertStatus(422)

        self.get('/api/transfers?page_size=0', **self.auth_headers())
        self.assertStatus(422)

        # An in-range off-allowlist size is rejected too (it used to be
        # silently served as 25 rows), and the 422 message names the sizes.
        data = self.get('/api/transfers?page_size=5', **self.auth_headers())
        self.assertStatus(422)
        self.assertIn('page_size must be one of: 10, 25, 50, 100, 200', data['detail'][0]['msg'])

        # Every allowed size keeps working; 200 is the largest supported page
        # size (frontend PAGE_SIZE_OPTIONS / backend ALLOWED_PAGE_SIZES) - the
        # stored user preference must keep working under the cap.
        for size in ALLOWED_PAGE_SIZES:
            self.get(f'/api/transfers?page_size={size}', **self.auth_headers())
            self.assertStatus(200)


class TestTransferRolePermissions(TransferTestCase):
    user_role = 'viewer'

    def test_viewer_cannot_create(self):
        self.post('/api/transfers', self._payload(), **self.auth_headers())
        self.assertStatus(403)

    def test_viewer_can_list(self):
        self.get('/api/transfers', **self.auth_headers())
        self.assertStatus(200)


class TestTransfersWithPeople(TransferTestCase):
    """Money sent to or received from someone whose account is not tracked."""

    def _sent(self, name='Mom', amount='40.00', **extra):
        return self.post(
            '/api/transfers',
            self._payload(to_account_id=None, counterparty=name, from_amount=amount, **extra),
            **self.auth_headers(),
        )

    def _received(self, name='Mom', amount='15.00', **extra):
        return self.post(
            '/api/transfers',
            self._payload(
                **{'from_account_id': None, 'to_account_id': self.checking.id, **extra},
                counterparty=name,
                from_amount=amount,
            ),
            **self.auth_headers(),
        )

    def test_sent_money_leaves_the_account(self):
        data = self._sent()

        self.assertStatus(201)
        self.assertEqual((data['from_account_name'], data['to_account_name']), ('Checking', 'Mom'))
        self.assertIsNone(data['to_account_id'])
        self.assertEqual((data['to_currency_code'], data['to_amount'], data['rate']), ('PLN', '40.00', None))
        self.assertEqual(AccountService.balance(self.checking), Decimal('60.00'))

    def test_received_money_enters_the_account(self):
        data = self._received()

        self.assertStatus(201)
        self.assertEqual((data['from_account_name'], data['to_account_name']), ('Mom', 'Checking'))
        self.assertEqual(AccountService.balance(self.checking), Decimal('115.00'))

    def test_neither_counts_as_spending_or_income(self):
        today = date.today().isoformat()
        self._sent(date=today)
        self._received(date=today)

        flow = self.get('/api/reports/cash-flow?months=1', **self.auth_headers())

        self.assertStatus(200)
        self.assertNotIn('40.00', str(flow))
        self.assertNotIn('15.00', str(flow))

    def test_needs_an_account_and_a_name(self):
        for overrides in (
            {'from_account_id': None, 'to_account_id': None, 'counterparty': 'Mom'},
            {'to_account_id': None},
            {'to_account_id': None, 'counterparty': '   '},
            {'to_account_id': None, 'counterparty': 'x' * 121},
        ):
            with self.subTest(overrides=overrides):
                self.post('/api/transfers', self._payload(**overrides), **self.auth_headers())
                self.assertStatus(422)

    def test_the_database_refuses_a_side_without_a_name(self):
        with self.assertRaises(IntegrityError):
            TransferFactory(from_account=self.checking, to_account=None)

    def test_a_name_beside_two_accounts_is_dropped(self):
        data = self.post('/api/transfers', self._payload(counterparty='Mom'), **self.auth_headers())

        self.assertEqual(data['counterparty'], '')

    def test_one_person_keeps_one_spelling(self):
        self._sent('Mom')

        self.assertEqual(self._received('  mom ')['counterparty'], 'Mom')

    def test_an_archived_account_is_refused(self):
        self.checking.is_archived = True
        self.checking.save()

        self._sent()

        self.assertStatus(400)

    def test_can_become_a_transfer_between_own_accounts_and_back(self):
        transfer = self._sent()
        url = f'/api/transfers/{transfer["id"]}'

        own = self.put(url, self._payload(), **self.auth_headers())
        self.assertEqual((own['to_account_name'], own['counterparty']), ('Savings', ''))
        back = self.put(url, self._payload(to_account_id=None, counterparty='Dad'), **self.auth_headers())
        self.assertEqual((back['to_account_name'], back['to_account_id']), ('Dad', None))

    def test_people_lists_totals_per_currency_and_filters_the_list(self):
        self._sent(amount='40.00')
        self._sent(amount='10.00', date='2026-07-20')
        self._received(amount='15.00')
        self._received(amount='7.00', to_account_id=self.dollars.id)
        self._sent('Landlord', date='2026-07-01')
        self.post('/api/transfers', self._payload(), **self.auth_headers())

        people = self.get('/api/transfers/people', **self.auth_headers())
        listed = self.get('/api/transfers?counterparty=mom', **self.auth_headers())

        self.assertEqual(
            [(p['name'], p['currency_code'], p['sent'], p['received'], p['last_date']) for p in people],
            [
                ('Mom', 'PLN', '50.00', '15.00', '2026-07-20'),
                ('Mom', 'USD', '0.00', '7.00', '2026-07-15'),
                ('Landlord', 'PLN', '40.00', '0.00', '2026-07-01'),
            ],
        )
        self.assertEqual(listed['total'], 4)

    def test_people_of_another_workspace_stay_there(self):
        other = AccountFactory()
        TransferFactory(from_account=other, to_account=None, counterparty='Stranger')

        self.assertEqual(self.get('/api/transfers/people', **self.auth_headers()), [])

    def test_the_calendar_shows_both_directions(self):
        self._sent(date='2026-07-10')
        self._received(date='2026-07-11', to_account_id=self.dollars.id)

        data = self.get(
            '/api/reports/calendar?start_date=2026-07-10&end_date=2026-07-11&layers=transfers', **self.auth_headers()
        )

        self.assertStatus(200)
        entries = [entry for day in data['days'] for entry in day['entries']]
        self.assertEqual(
            [(e['name'], e['account_name'], e['currency_code'], e['amount']) for e in entries],
            [('Mom', 'Checking', 'PLN', '40.00'), ('Mom', 'Dollars', 'USD', '15.00')],
        )


class TestTransfersBetweenWorkspaces(TransferTestCase):
    """Two linked halves, one per workspace, for people who may see one of them only."""

    def setUp(self):
        super().setUp()
        self.family = WorkspaceFactory(name='Family')
        self.membership = WorkspaceMemberFactory(workspace=self.family, user=self.user, role=Role.MEMBER)
        self.shared = AccountFactory(workspace=self.family, name='Shared', currency=self.checking.currency)
        usd = self.dollars.currency
        self.travel = AccountFactory(workspace=self.family, name='Travel', currency=usd)

    def _move(self, **overrides):
        payload = self._payload(**{'to_account_id': self.shared.id, 'description': 'Rent', **overrides})
        return self.post('/api/transfers/between-workspaces', payload, **self.auth_headers())

    def _other_half(self):
        return Transfer.objects.get(workspace=self.family)

    def _patch(self, transfer_id, **changes):
        return self.patch(f'/api/transfers/between-workspaces/{transfer_id}', changes, **self.auth_headers())

    def _set_role(self, role):
        WorkspaceMember.objects.filter(id=self.membership.id).update(role=role)

    def test_moves_the_money_in_both_workspaces(self):
        data = self._move()

        self.assertStatus(201)
        self.assertEqual((data['from_account_name'], data['to_account_name']), ('Checking', 'Family: Shared'))
        self.assertEqual((data['to_account_id'], data['other_account_id']), (None, self.shared.id))
        self.assertEqual((data['is_cross_workspace'], data['locked']), (True, False))
        self.assertEqual(AccountService.balance(self.checking), Decimal('60.00'))
        self.assertEqual(AccountService.balance(self.shared), self.shared.opening_balance + Decimal('40.00'))
        half = self._other_half()
        self.assertEqual((half.description, str(half.date)), ('Rent', '2026-07-15'))
        self.assertEqual(half.linked_transfer_id, data['id'])

    def test_two_currencies_need_both_amounts(self):
        self._move(to_account_id=self.travel.id)
        self.assertStatus(400)

        data = self._move(to_account_id=self.travel.id, to_amount='10.00')

        self.assertStatus(201)
        self.assertEqual((data['from_amount'], data['to_amount'], data['to_currency_code']), ('40.00', '10.00', 'USD'))
        self.assertEqual(data['rate'], '0.250000')
        self.assertEqual(self._other_half().to_amount, Decimal('10.00'))

    def test_a_member_of_one_workspace_sees_no_names_of_the_other(self):
        transfer_id = self._move(to_account_id=self.travel.id, to_amount='10.00')['id']
        self.membership.delete()

        listed = self.get('/api/transfers', **self.auth_headers())['items'][0]
        single = self.get(f'/api/transfers/{transfer_id}', **self.auth_headers())

        for data in (listed, single):
            self.assertEqual((data['to_account_name'], data['other_account_id']), ('Another workspace', None))
            self.assertEqual((data['to_amount'], data['to_currency_code'], data['rate']), ('40.00', 'PLN', None))
            self.assertTrue(data['locked'])
            for secret in ('Family', 'Travel', 'USD', '10.00'):
                self.assertNotIn(secret, str(data))

    def test_the_other_workspace_sees_no_names_of_this_one(self):
        self._move()
        stranger = WorkspaceMemberFactory(workspace=self.family, role=Role.MEMBER).user
        stranger.current_workspace = self.family
        stranger.save()

        data = self.get('/api/transfers', HTTP_AUTHORIZATION=f'Bearer {create_access_token(stranger)}')

        self.assertStatus(200)
        self.assertEqual(
            [(t['from_account_name'], t['to_account_name'], t['locked']) for t in data['items']],
            [('Another workspace', 'Shared', True)],
        )
        self.assertNotIn('Checking', str(data))

    def test_destinations_are_writable_active_accounts_of_other_workspaces(self):
        AccountFactory(workspace=self.family, name='Old', is_archived=True)
        AccountFactory(name='Unrelated')
        readonly = WorkspaceMemberFactory(user=self.user, role=Role.VIEWER).workspace
        AccountFactory(workspace=readonly, name='Read only')

        data = self.get('/api/transfers/destinations', **self.auth_headers())

        self.assertStatus(200)
        self.assertEqual(
            sorted((d['workspace_name'], d['account_name'], d['currency_code']) for d in data),
            [('Family', 'Shared', 'PLN'), ('Family', 'Travel', 'USD')],
        )

    def test_refuses_accounts_the_user_cannot_use(self):
        archived = AccountFactory(workspace=self.family, name='Old', is_archived=True)
        cases = [
            ({'to_account_id': AccountFactory(name='Unrelated').id}, 404),
            ({'to_account_id': archived.id}, 404),
            ({'to_account_id': self.savings.id}, 404),
            ({'from_account_id': self.shared.id}, 404),
        ]
        for overrides, status in cases:
            with self.subTest(overrides=overrides):
                self._move(**overrides)
                self.assertStatus(status)
        self._set_role(Role.VIEWER)
        self._move()
        self.assertStatus(404)
        self.assertEqual(Transfer.objects.count(), 0)

    def test_an_edit_changes_both_halves(self):
        transfer_id = self._move()['id']

        data = self._patch(transfer_id, from_amount='55.00', date='2026-08-01', description='August')

        self.assertStatus(200)
        self.assertEqual((data['from_amount'], data['to_amount'], data['date']), ('55.00', '55.00', '2026-08-01'))
        half = self._other_half()
        self.assertEqual((half.to_amount, str(half.date), half.description), (Decimal('55.00'), '2026-08-01', 'August'))

    def test_two_currencies_change_one_amount_at_a_time(self):
        transfer_id = self._move(to_account_id=self.travel.id, to_amount='10.00')['id']

        data = self._patch(transfer_id, to_amount='11.00')

        self.assertEqual((data['from_amount'], data['to_amount']), ('40.00', '11.00'))
        self.assertEqual(self._other_half().from_amount, Decimal('11.00'))

    def test_an_edit_needs_write_access_in_both(self):
        transfer_id = self._move()['id']
        self._set_role(Role.VIEWER)

        self._patch(transfer_id, description='Changed')

        self.assertStatus(403)
        self.assertEqual(self._other_half().description, 'Rent')

    def test_the_ordinary_edit_refuses_it_and_the_other_way_round(self):
        moved = self._move()['id']
        self.put(f'/api/transfers/{moved}', self._payload(), **self.auth_headers())
        self.assertStatus(400)
        ordinary = self.post('/api/transfers', self._payload(), **self.auth_headers())['id']
        self._patch(ordinary, description='x')
        self.assertStatus(404)

    def test_deleting_removes_both_halves_with_access_to_both(self):
        transfer_id = self._move()['id']

        self.delete(f'/api/transfers/{transfer_id}', **self.auth_headers())

        self.assertStatus(204)
        self.assertEqual(Transfer.objects.count(), 0)

    def test_deleting_without_access_leaves_the_other_half(self):
        transfer_id = self._move()['id']
        self._set_role(Role.VIEWER)

        self.delete(f'/api/transfers/{transfer_id}', **self.auth_headers())

        self.assertStatus(204)
        half = self._other_half()
        self.assertEqual((half.linked_transfer_id, half.is_cross_workspace), (None, True))
        self.assertEqual(half.from_name, 'Another workspace')

    def test_a_half_on_its_own_can_still_be_changed(self):
        transfer_id = self._move()['id']
        self._other_half().delete()

        data = self._patch(transfer_id, from_amount='41.00')

        self.assertStatus(200)
        self.assertEqual(
            (data['from_amount'], data['to_account_name'], data['locked']), ('41.00', 'Another workspace', False)
        )

    def test_deleting_the_other_workspace_leaves_this_half(self):
        self._move()

        delete_workspace_financial_records(self.family.id)

        half = Transfer.objects.get(workspace=self.workspace)
        self.assertIsNone(half.linked_transfer_id)
        self.assertEqual(AccountService.balance(self.checking), Decimal('60.00'))

    def test_the_calendar_names_the_other_side_without_its_names(self):
        self._move(description='')

        data = self.get(
            '/api/reports/calendar?start_date=2026-07-15&end_date=2026-07-15&layers=transfers', **self.auth_headers()
        )

        self.assertEqual([e['name'] for d in data['days'] for e in d['entries']], ['Another workspace'])
