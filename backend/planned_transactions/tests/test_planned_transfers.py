"""Planned and recurring transfers: planning, paying, waiting and moving between files."""

from datetime import timedelta
from decimal import Decimal

from django.db import IntegrityError, transaction
from django.test import TestCase
from django.utils import timezone

from accounts.factories import AccountFactory
from accounts.schemas import AccountArchive
from accounts.services import AccountService
from budgeting.factories import BudgetFactory
from categories.factories import CategoryFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from core.schemas import FullImportIn
from currencies.models import Currency
from notifications.services import NotificationService
from planned_transactions.models import PlannedTransaction, RecurringTransaction
from planned_transactions.services import RecurringTransactionService
from transactions.models import Transaction
from transfers.models import Transfer
from users.services import UserService

URL = '/api/planned-transactions'
RULES_URL = '/api/recurring-transactions'


class PlannedTransferTests(AuthMixin, APIClientMixin, TestCase):
    def setUp(self):
        super().setUp()
        self.today = timezone.localdate()
        self.main = AccountFactory(workspace=self.workspace, name='Main', opening_balance=Decimal('1000.00'))
        self.savings = AccountFactory(
            workspace=self.workspace, name='Savings', currency=self.main.currency, opening_balance=Decimal('0.00')
        )
        self.euros = AccountFactory(
            workspace=self.workspace, name='Euros', currency=Currency.objects.get(code='EUR', workspace=None)
        )

    def _post_plan(self, **data):
        payload = {
            'name': 'To savings',
            'type': 'transfer',
            'amount': '300.00',
            'account_id': self.main.id,
            'to_account_id': self.savings.id,
            'planned_date': str(self.today),
            **data,
        }
        return self.post(URL, payload, **self.auth_headers())

    def _plan(self, expected=201, **data):
        body = self._post_plan(**data)
        self.assertStatus(expected)
        return body

    def _rule(self, status=201, **data):
        payload = {
            'name': 'Monthly savings',
            'type': 'transfer',
            'amount': '300.00',
            'account_id': self.main.id,
            'to_account_id': self.savings.id,
            'interval_kind': 'monthly',
            'start_date': str(self.today),
            **data,
        }
        body = self.post(RULES_URL, payload, **self.auth_headers())
        self.assertStatus(status)
        return body

    def _pay(self, planned_id, status=200, **data):
        body = self.post(f'{URL}/{planned_id}/execute', data, **self.auth_headers())
        self.assertStatus(status)
        return body

    def test_paying_books_a_transfer_and_no_transaction(self):
        planned = self._plan()
        self.assertEqual(planned['to_account_name'], 'Savings')
        paid = self._pay(planned['id'])
        self.assertIsNone(paid['transaction_id'])
        self.assertEqual((paid['paid_amount'], paid['paid_account_name']), ('300.00', 'Main'))
        self.assertFalse(Transaction.objects.for_workspace(self.workspace.id).exists())
        transfer = self.get(f'/api/transfers/{paid["transfer_id"]}', **self.auth_headers())
        self.assertEqual(transfer['description'], 'To savings')
        self.assertEqual((transfer['planned_id'], transfer['planned_name']), (planned['id'], 'To savings'))
        self.assertEqual(AccountService.balance(self.main), Decimal('700.00'))
        self.assertEqual(AccountService.balance(self.savings), Decimal('300.00'))

    def test_a_plan_can_go_to_a_person(self):
        planned = self._plan(to_account_id=None, counterparty='  Mom ')
        self.assertEqual((planned['counterparty'], planned['to_account_name']), ('Mom', 'Mom'))
        self._pay(planned['id'])
        self.assertEqual(Transfer.objects.get().counterparty, 'Mom')

    def test_marked_done_at_once(self):
        planned = self._post_plan(status='done')
        self.assertStatus(201)
        self.assertEqual(Transfer.objects.get().id, planned['transfer_id'])

    def test_a_transfer_needs_both_sides(self):
        self._plan(422, account_id=None)
        self._plan(422, to_account_id=None)
        self._plan(422, to_account_id=self.main.id)
        self._plan(404, to_account_id=AccountFactory().id)
        self.savings.is_archived = True
        self.savings.save()
        self._plan(400)

    def test_a_transfer_has_no_category_and_other_types_no_destination(self):
        category = CategoryFactory(budget=BudgetFactory(workspace=self.workspace))
        self.assertIsNone(self._plan(category_id=category.id)['category_id'])
        expense = self._plan(type='expense', category_id=category.id, counterparty='Mom')
        self.assertEqual(expense['category_id'], category.id)
        self.assertEqual((expense['to_account_id'], expense['counterparty']), (None, ''))

    def test_the_database_refuses_a_transfer_without_a_destination(self):
        planned = PlannedTransaction.objects.get(id=self._plan()['id'])
        planned.to_account = None
        with self.assertRaises(IntegrityError), transaction.atomic():
            planned.save()

    def test_another_currency_needs_the_received_amount(self):
        planned = self._plan(to_account_id=self.euros.id)
        self.assertEqual(planned['to_currency_code'], 'EUR')
        self.assertEqual(self._pay(planned['id'], 400)['code'], 'transfer_to_amount_required')
        self.assertEqual(PlannedTransaction.objects.get().status, 'pending')
        self._pay(planned['id'], to_amount='70.00')
        self.assertEqual(Transfer.objects.get().to_amount, Decimal('70.00'))

    def test_paid_from_the_receiving_account_is_refused(self):
        self._pay(self._plan()['id'], 400, account_id=self.savings.id)

    def test_unpaying_removes_the_transfer(self):
        planned = self._plan()
        self._pay(planned['id'], amount='250.00')
        body = self.post(f'{URL}/{planned["id"]}/unpay', {}, **self.auth_headers())
        self.assertEqual((body['status'], body['transfer_id'], body['payment_amount']), ('pending', None, None))
        self.assertFalse(Transfer.objects.exists())

    def test_deleting_the_transfer_makes_the_plan_due_again(self):
        planned = self._plan()
        paid = self._pay(planned['id'])
        self.delete(f'/api/transfers/{paid["transfer_id"]}', **self.auth_headers())
        self.assertStatus(204)
        row = PlannedTransaction.objects.get(id=planned['id'])
        self.assertEqual((row.status, row.payment_date, row.transfer_id), ('pending', None, None))

    def test_a_paid_plan_keeps_its_sides_and_passes_its_name_on(self):
        planned = self._plan()
        self._pay(planned['id'])
        same = {
            'name': 'Rainy day',
            'type': 'transfer',
            'amount': '300.00',
            'account_id': self.main.id,
            'to_account_id': self.savings.id,
            'planned_date': str(self.today),
            'status': 'done',
        }
        self.put(f'{URL}/{planned["id"]}', same, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(Transfer.objects.get().description, 'Rainy day')
        for change in ({'to_account_id': None, 'counterparty': 'Mom'}, {'type': 'expense', 'to_account_id': None}):
            self.put(f'{URL}/{planned["id"]}', {**same, **change}, **self.auth_headers())
            self.assertStatus(400)

    def test_listed_under_both_accounts_and_kept_out_of_money_totals(self):
        self._plan()
        for account in (self.main, self.savings):
            page = self.get(f'{URL}?account_id={account.id}', **self.auth_headers())
            self.assertEqual(page['total'], 1)
        for group_by, groups in (('type', ['transfer']), ('currency', []), ('category', [])):
            totals = self.get(f'{URL}/totals?group_by={group_by}', **self.auth_headers())['totals']
            self.assertEqual([row['group'] for row in totals], groups)

    def test_the_total_follows_an_edited_transfer(self):
        self._pay(self._plan()['id'])
        Transfer.objects.update(from_amount=Decimal('310.00'), to_amount=Decimal('310.00'))
        totals = self.get(f'{URL}/totals?group_by=type', **self.auth_headers())['totals']
        self.assertEqual(totals[0]['total'], '310.00')

    def test_the_calendar_shows_it_without_a_figure(self):
        self._plan()
        self._rule(start_date=str(self.today + timedelta(days=1)), interval_kind='daily')
        data = self.get(
            f'/api/reports/calendar?start_date={self.today}&end_date={self.today + timedelta(days=3)}',
            **self.auth_headers(),
        )
        entries = [entry for day in data['days'] for entry in day['entries']]
        self.assertEqual({entry['kind'] for entry in entries}, {'planned', 'forecast'})
        self.assertEqual({entry['account_name'] for entry in entries}, {'Main → Savings'})
        self.assertEqual({entry['type'] for entry in entries}, {'transfer'})
        self.assertEqual(data['summary'], {})

    def test_low_balance_counts_what_leaves_and_what_arrives(self):
        self._plan(amount='1200.00')
        self._plan(name='Holiday', type='expense', account_id=self.savings.id, amount='1100.00')
        short = {
            candidate.data['name']: candidate.data['amount']
            for candidate in NotificationService._balance_candidates(self.workspace, 7, self.today)
        }
        self.assertEqual(short, {'Main': '200.00'})

    def test_a_rule_creates_planned_transfers(self):
        rule = self._rule(to_account_id=None, counterparty='Mom', category_id=None)
        self.assertEqual((rule['type'], rule['to_account_name']), ('transfer', 'Mom'))
        planned = PlannedTransaction.objects.order_by('planned_date').first()
        self.assertEqual((planned.type, planned.counterparty, planned.recurring_id), ('transfer', 'Mom', rule['id']))

    def test_a_rule_waits_while_either_account_is_archived(self):
        self._rule()
        PlannedTransaction.objects.all().delete()
        AccountService.set_archive_status(
            self.user, self.workspace.id, self.savings.id, AccountArchive(is_archived=True)
        )
        body = self.get(RULES_URL, **self.auth_headers())[0]
        self.assertTrue(body['account_is_archived'])
        self.assertIsNone(body['next_occurrence_date'])
        later = self.today + timedelta(days=70)
        self.assertEqual(RecurringTransactionService.generate_due(later), 0)
        AccountService.set_archive_status(
            self.user, self.workspace.id, self.savings.id, AccountArchive(is_archived=False)
        )
        self.assertGreater(RecurringTransactionService.generate_due(later), 0)

    def test_an_account_with_a_planned_transfer_is_in_use(self):
        self._plan()
        self._rule()
        usage = AccountService.usage(self.savings.id, self.workspace.id)
        self.assertFalse(usage['can_delete'])
        self.assertGreaterEqual(usage['planned_count'], 1)
        self.assertEqual(usage['recurring_count'], 1)

    def test_travels_in_an_export(self):
        self._pay(self._plan()['id'])
        self._rule(to_account_id=None, counterparty='Mom')
        data = UserService.export_all_data(self.user)
        self.workspace.name = 'Before'
        self.workspace.save()
        UserService.import_all_data(self.user, FullImportIn(data=data))
        copies = PlannedTransaction.objects.exclude(workspace=self.workspace)
        paid = copies.get(status='done')
        self.assertEqual((paid.to_account.name, paid.transfer.description), ('Savings', 'To savings'))
        self.assertNotEqual(paid.transfer.workspace_id, self.workspace.id)
        rule = RecurringTransaction.objects.exclude(workspace=self.workspace).get()
        self.assertEqual((rule.type, rule.counterparty), ('transfer', 'Mom'))

    def test_an_edited_file_without_a_destination_is_reported(self):
        self._plan()
        self._rule()
        data = UserService.export_all_data(self.user)
        for row in data['workspaces'][0]['planned_transactions'] + data['workspaces'][0]['recurring_transactions']:
            row['to_account_name'] = None
        result = UserService.import_all_data(self.user, FullImportIn(data=data))
        self.assertFalse(PlannedTransaction.objects.exclude(workspace=self.workspace).exists())
        self.assertFalse(RecurringTransaction.objects.exclude(workspace=self.workspace).exists())
        self.assertIn('destination', str(result))
