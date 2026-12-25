"""A currency with active accounts always has a default account."""

from django.test import TestCase

from accounts.factories import AccountFactory
from accounts.models import Account
from budgeting.factories import BudgetFactory
from common.tests.mixins import APIClientMixin, AuthMixin


class TestDefaultAccount(AuthMixin, APIClientMixin, TestCase):
    def setUp(self):
        super().setUp()
        self.first = AccountFactory(workspace=self.workspace, name='Main', is_default_for_currency=True)

    def _defaults(self):
        return list(
            Account.objects.filter(workspace=self.workspace, is_default_for_currency=True).values_list(
                'name', flat=True
            )
        )

    def _archive(self, account, archived):
        return self.patch(f'/api/accounts/{account.id}/archive', {'is_archived': archived}, **self.auth_headers())

    def test_the_only_account_is_the_default_again_after_unarchive(self):
        self._archive(self.first, True)
        self.assertEqual(self._defaults(), [])
        data = self._archive(self.first, False)
        self.assertTrue(data['is_default_for_currency'])
        self.assertEqual(self._defaults(), ['Main'])

    def test_unarchive_leaves_another_default_alone(self):
        AccountFactory(workspace=self.workspace, name='Second', currency=self.first.currency)
        self._archive(self.first, True)
        self._archive(self.first, False)
        self.assertEqual(self._defaults(), ['Second'])

    def test_switching_the_default_off_hands_it_over(self):
        AccountFactory(workspace=self.workspace, name='Second', currency=self.first.currency)
        data = self.put(f'/api/accounts/{self.first.id}', {'is_default_for_currency': False}, **self.auth_headers())
        self.assertFalse(data['is_default_for_currency'])
        self.assertEqual(self._defaults(), ['Second'])

    def test_the_only_account_stays_the_default(self):
        data = self.put(f'/api/accounts/{self.first.id}', {'is_default_for_currency': False}, **self.auth_headers())
        self.assertTrue(data['is_default_for_currency'])
        self.assertEqual(self._defaults(), ['Main'])

    def test_deleting_the_default_hands_it_over(self):
        AccountFactory(workspace=self.workspace, name='Second', currency=self.first.currency)
        self.delete(f'/api/accounts/{self.first.id}', **self.auth_headers())
        self.assertStatus(204)
        self.assertEqual(self._defaults(), ['Second'])

    def test_an_archived_account_cannot_become_the_default(self):
        second = AccountFactory(workspace=self.workspace, name='Old', currency=self.first.currency, is_archived=True)
        self.put(f'/api/accounts/{second.id}', {'is_default_for_currency': True}, **self.auth_headers())
        self.assertStatus(400)
        self.assertEqual(self._defaults(), ['Main'])


class TestNamesIgnoreCase(AuthMixin, APIClientMixin, TestCase):
    def test_account_name_differs_by_more_than_case(self):
        account = AccountFactory(workspace=self.workspace, name='Main')
        self.post(
            '/api/accounts',
            {'name': 'MAIN', 'type': 'bank', 'currency_code': account.currency.code},
            **self.auth_headers(),
        )
        self.assertStatus(400)
        self.put(f'/api/accounts/{account.id}', {'name': 'MAIN'}, **self.auth_headers())
        self.assertStatus(200)

    def test_budget_name_differs_by_more_than_case(self):
        budget = BudgetFactory(workspace=self.workspace, name='Home')
        self.post('/api/budgets', {'name': 'home', 'cadence': 'monthly'}, **self.auth_headers())
        self.assertStatus(400)
        self.put(f'/api/budgets/{budget.id}', {'name': 'HOME'}, **self.auth_headers())
        self.assertStatus(200)
