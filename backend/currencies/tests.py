"""Tests for the currencies app (catalog, enablement, API, workspace creation)."""

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase

from accounts.models import Account
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin, AuthMixin
from core.legal import get_privacy
from currencies.exceptions import (
    CurrencyInUseError,
    CurrencyNotEnabledError,
    CurrencyOrderMismatchError,
    DuplicateCurrencyError,
    LastCurrencyError,
    MainCurrencyHiddenError,
    UnknownCurrencyError,
)
from currencies.factories import CustomCurrencyFactory, WorkspaceCurrencyFactory
from currencies.models import Currency, WorkspaceCurrency
from currencies.services import CurrencyCatalogService
from workspaces.factories import WorkspaceFactory
from workspaces.services import WorkspaceService

User = get_user_model()


class TestSeedCurrenciesCommand(TestCase):
    """Tests for the seed_currencies management command."""

    def test_seed_idempotent(self):
        """Running the command twice yields the same rows with no duplicates."""
        call_command('seed_currencies', verbosity=0)
        first_count = Currency.objects.filter(workspace__isnull=True).count()

        call_command('seed_currencies', verbosity=0)
        second_count = Currency.objects.filter(workspace__isnull=True).count()

        self.assertGreater(first_count, 100)
        self.assertEqual(first_count, second_count)
        self.assertEqual(Currency.objects.filter(workspace__isnull=True, code='USD').count(), 1)

    def test_seeded_decimals(self):
        """Minor-unit exponents are correct for known currencies."""
        call_command('seed_currencies', verbosity=0)
        self.assertEqual(Currency.objects.get(workspace__isnull=True, code='USD').decimals, 2)
        self.assertEqual(Currency.objects.get(workspace__isnull=True, code='JPY').decimals, 0)
        self.assertEqual(Currency.objects.get(workspace__isnull=True, code='KWD').decimals, 3)


class TestCurrencyCatalogService(TestCase):
    """Tests for CurrencyCatalogService."""

    def setUp(self):
        self.user = UserFactory()
        self.workspace = WorkspaceFactory()
        self.other_workspace = WorkspaceFactory()

    def test_list_catalog_includes_global_and_own_custom_only(self):
        own_custom = CustomCurrencyFactory(workspace=self.workspace, code='GOLD')
        other_custom = CustomCurrencyFactory(workspace=self.other_workspace, code='SILV')

        catalog = list(CurrencyCatalogService.list_catalog(self.workspace.id))

        self.assertIn(own_custom, catalog)
        self.assertNotIn(other_custom, catalog)
        codes = [c.code for c in catalog]
        self.assertIn('USD', codes)
        self.assertEqual(codes, sorted(codes))

    def test_list_public_catalog_global_rows_only(self):
        own_custom = CustomCurrencyFactory(workspace=self.workspace, code='GOLD')
        other_custom = CustomCurrencyFactory(workspace=self.other_workspace, code='SILV')

        catalog = list(CurrencyCatalogService.list_public_catalog())

        self.assertNotIn(own_custom, catalog)
        self.assertNotIn(other_custom, catalog)
        codes = [c.code for c in catalog]
        # Exactly the global catalog rows (Meta.ordering orders both sides by code).
        self.assertEqual(codes, list(Currency.objects.filter(workspace__isnull=True).values_list('code', flat=True)))
        self.assertEqual(codes, sorted(codes))

    def test_enable_is_idempotent(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')

        enablements = WorkspaceCurrency.objects.filter(workspace=self.workspace, currency__code='USD')
        self.assertEqual(enablements.count(), 1)

    def test_enable_unknown_code_raises(self):
        with self.assertRaises(UnknownCurrencyError):
            CurrencyCatalogService.enable(self.user, self.workspace.id, 'XXX')

    def test_enable_does_not_leak_other_workspace_custom(self):
        CustomCurrencyFactory(workspace=self.other_workspace, code='GOLD')
        with self.assertRaises(UnknownCurrencyError):
            CurrencyCatalogService.enable(self.user, self.workspace.id, 'GOLD')

    def test_get_enabled(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        currency = CurrencyCatalogService.get_enabled(self.workspace.id, 'USD')
        self.assertEqual(currency.code, 'USD')

        with self.assertRaises(CurrencyNotEnabledError):
            CurrencyCatalogService.get_enabled(self.workspace.id, 'EUR')

    def test_list_enabled_scoped_to_workspace(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        CurrencyCatalogService.enable(self.user, self.other_workspace.id, 'EUR')

        own = [c.code for c in CurrencyCatalogService.list_enabled(self.workspace.id)]
        other = [c.code for c in CurrencyCatalogService.list_enabled(self.other_workspace.id)]

        self.assertEqual(own, ['USD'])
        self.assertEqual(other, ['EUR'])

    def test_list_enabled_orders_by_creation_order(self):
        # Enabled in deliberately non-alphabetical order; the list must follow.
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')

        codes = [c.code for c in CurrencyCatalogService.list_enabled(self.workspace.id)]
        self.assertEqual(codes, ['USD', 'PLN', 'EUR'])

    def test_list_enabled_atomic_batch_keeps_insertion_order(self):
        # Workspace creation enables several currencies inside ONE atomic
        # block; each enable() appends at max+1, so insertion order is
        # preserved by construction (the id tiebreak covers rows that
        # predate the position column and still share its default 0).
        from django.db import transaction as db_transaction

        with db_transaction.atomic():
            CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
            CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
            CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')

        codes = [c.code for c in CurrencyCatalogService.list_enabled(self.workspace.id)]
        self.assertEqual(codes, ['PLN', 'EUR', 'USD'])

    def test_create_custom_creates_and_enables(self):
        currency = CurrencyCatalogService.create_custom(
            self.user, self.workspace.id, code='GOLD', name='Gold grams', symbol='g'
        )

        self.assertTrue(currency.is_custom)
        self.assertEqual(currency.workspace_id, self.workspace.id)
        self.assertEqual(currency.decimals, 2)
        self.assertTrue(WorkspaceCurrency.objects.filter(workspace=self.workspace, currency=currency).exists())

    def test_create_custom_collides_with_global_code(self):
        with self.assertRaises(DuplicateCurrencyError):
            CurrencyCatalogService.create_custom(self.user, self.workspace.id, code='USD', name='My Dollar', symbol='$')

    def test_create_custom_same_code_in_two_workspaces(self):
        first = CurrencyCatalogService.create_custom(self.user, self.workspace.id, code='GOLD', name='Gold', symbol='g')
        second = CurrencyCatalogService.create_custom(
            self.user, self.other_workspace.id, code='GOLD', name='Gold', symbol='g'
        )
        self.assertNotEqual(first.id, second.id)

        with self.assertRaises(DuplicateCurrencyError):
            CurrencyCatalogService.create_custom(self.user, self.workspace.id, code='GOLD', name='Gold', symbol='g')

    def test_disable_last_currency_blocked(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        with self.assertRaises(LastCurrencyError):
            CurrencyCatalogService.disable(self.workspace.id, 'USD')

    def test_disable_not_enabled_raises(self):
        with self.assertRaises(CurrencyNotEnabledError):
            CurrencyCatalogService.disable(self.workspace.id, 'USD')

    def test_disable_happy_path(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')

        CurrencyCatalogService.disable(self.workspace.id, 'EUR')

        codes = [c.code for c in CurrencyCatalogService.list_enabled(self.workspace.id)]
        self.assertEqual(codes, ['USD'])
        # Global catalog row untouched
        self.assertTrue(Currency.objects.filter(workspace__isnull=True, code='EUR').exists())

    def test_disable_cleans_up_orphaned_custom_row(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        custom = CurrencyCatalogService.create_custom(
            self.user, self.workspace.id, code='GOLD', name='Gold', symbol='g'
        )

        CurrencyCatalogService.disable(self.workspace.id, 'GOLD')

        self.assertFalse(Currency.objects.filter(id=custom.id).exists())

    def test_disable_in_use_blocked(self):
        """The breakdown guard via a stub (per-type dict shape)."""
        from unittest.mock import patch

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')

        with patch.object(
            CurrencyCatalogService,
            '_reference_count',
            return_value={
                'accounts': 2,
                'category_budgets': 1,
                'budget_currencies': 0,
                'planned_transactions': 0,
                'transactions': 0,
                'recurring_rules': 0,
            },
        ):
            with self.assertRaises(CurrencyInUseError) as ctx:
                CurrencyCatalogService.disable(self.workspace.id, 'EUR')
        # Locale-independent: the disabled code and both stub counts
        # survive every catalog; the frame text is translated.
        detail = str(ctx.exception)
        self.assertIn('EUR', detail)
        self.assertIn('2', detail)
        self.assertIn('1', detail)

        # Still enabled after the failed disable
        codes = [c.code for c in CurrencyCatalogService.list_enabled(self.workspace.id)]
        self.assertIn('EUR', codes)

    def test_disable_facet_referenced_currency_succeeds(self):
        """The original facet resolves against the whole catalog - never requires enablement, so it must not block disable."""
        from decimal import Decimal

        from accounts.factories import AccountFactory
        from transactions.factories import TransactionFactory

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        account = AccountFactory(workspace=self.workspace)
        TransactionFactory(account=account, original_amount=Decimal('10.00'), original_currency=eur)

        CurrencyCatalogService.disable(self.workspace.id, 'EUR')

        codes = [c.code for c in CurrencyCatalogService.list_enabled(self.workspace.id)]
        self.assertEqual(codes, ['PLN'])
        # Global catalog row untouched regardless of the facet reference.
        self.assertTrue(Currency.objects.filter(workspace__isnull=True, code='EUR').exists())

    def test_disable_custom_facet_currency_succeeds_and_keeps_row(self):
        """A facet-referenced custom currency disables cleanly; the PROTECT FK pins the row (not orphaned), so no ProtectedError and no deletion."""
        from decimal import Decimal

        from accounts.factories import AccountFactory
        from transactions.factories import TransactionFactory

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        custom = CurrencyCatalogService.create_custom(
            self.user, self.workspace.id, code='GOLD', name='Gold', symbol='g'
        )
        account = AccountFactory(workspace=self.workspace)
        TransactionFactory(account=account, original_amount=Decimal('1.00'), original_currency=custom)

        CurrencyCatalogService.disable(self.workspace.id, 'GOLD')

        self.assertFalse(WorkspaceCurrency.objects.filter(workspace=self.workspace, currency=custom).exists())
        # The row stays (facet-referenced, PROTECT-pinned) and remains re-enablable.
        self.assertTrue(Currency.objects.filter(id=custom.id).exists())
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'GOLD')

    def test_disable_blocked_by_budget_currency(self):
        from budgeting.factories import BudgetCurrencyFactory, BudgetFactory

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        budget = BudgetFactory(workspace=self.workspace)
        BudgetCurrencyFactory(budget=budget, currency=eur)

        with self.assertRaises(CurrencyInUseError):
            CurrencyCatalogService.disable(self.workspace.id, 'EUR')

    def test_disable_with_remove_from_budgets_deletes_budget_rows(self):
        from budgeting.factories import BudgetCurrencyFactory, BudgetFactory
        from budgeting.models import BudgetCurrency

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        budget = BudgetFactory(workspace=self.workspace)
        BudgetCurrencyFactory(budget=budget, currency=eur, position=0)
        pln = Currency.objects.get(workspace__isnull=True, code='PLN')
        other = BudgetFactory(workspace=self.workspace)
        BudgetCurrencyFactory(budget=other, currency=pln, position=0)

        CurrencyCatalogService.disable(self.workspace.id, 'EUR', remove_from_budgets=True)

        codes = [c.code for c in CurrencyCatalogService.list_enabled(self.workspace.id)]
        self.assertEqual(codes, ['PLN'])
        self.assertFalse(BudgetCurrency.objects.filter(budget=budget, currency=eur).exists())
        # EUR was the set's only member: the refill leaves exactly the
        # post-removal main currency (PLN, position 0) - never an empty set (D68).
        self.assertEqual(
            list(BudgetCurrency.objects.filter(budget=budget).values_list('currency__code', 'position')),
            [('PLN', 0)],
        )
        # The other budget's set is untouched.
        self.assertEqual(list(other.currency_codes), ['PLN'])

    def test_disable_flag_refill_uses_next_position_when_main_removed(self):
        """Removed currency is the workspace main (position 0): the refill
        falls to the next-position enabled row - never the removed one."""
        from budgeting.factories import BudgetCurrencyFactory, BudgetFactory
        from budgeting.models import BudgetCurrency

        pln = CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        budget = BudgetFactory(workspace=self.workspace)
        BudgetCurrencyFactory(budget=budget, currency=pln, position=0)

        CurrencyCatalogService.disable(self.workspace.id, 'PLN', remove_from_budgets=True)

        self.assertEqual(
            list(BudgetCurrency.objects.filter(budget=budget).values_list('currency__code', 'position')),
            [('EUR', 0)],
        )

    def test_disable_flag_keeps_budget_holding_removed_currency_among_others(self):
        """A budget holding the removed currency among others keeps its
        remaining rows and their positions - no rewrite, no renumbering."""
        from budgeting.factories import BudgetCurrencyFactory, BudgetFactory
        from budgeting.models import BudgetCurrency

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'GBP')
        pln = Currency.objects.get(workspace__isnull=True, code='PLN')
        gbp = Currency.objects.get(workspace__isnull=True, code='GBP')
        budget = BudgetFactory(workspace=self.workspace)
        BudgetCurrencyFactory(budget=budget, currency=eur, position=0)
        BudgetCurrencyFactory(budget=budget, currency=pln, position=1)
        BudgetCurrencyFactory(budget=budget, currency=gbp, position=2)

        CurrencyCatalogService.disable(self.workspace.id, 'EUR', remove_from_budgets=True)

        self.assertEqual(
            list(BudgetCurrency.objects.filter(budget=budget).values_list('currency__code', 'position')),
            [('PLN', 1), ('GBP', 2)],
        )

    def test_disable_remove_from_budgets_still_blocked_by_account(self):
        from accounts.factories import AccountFactory
        from budgeting.factories import BudgetCurrencyFactory, BudgetFactory
        from budgeting.models import BudgetCurrency

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        AccountFactory(workspace=self.workspace, currency=eur)
        budget = BudgetFactory(workspace=self.workspace)
        BudgetCurrencyFactory(budget=budget, currency=eur, position=0)

        with self.assertRaises(CurrencyInUseError) as ctx:
            CurrencyCatalogService.disable(self.workspace.id, 'EUR', remove_from_budgets=True)
        # Locale-independent: the disabled code and account count survive
        # every catalog - the AD-2 frame itself is translated text.
        detail = str(ctx.exception)
        self.assertIn('EUR', detail)
        self.assertIn('1', detail)
        # EUR stays enabled, and the atomic block rolled the budget-row
        # deletion - and the mid-block refill - back with the rest: the set
        # keeps exactly EUR at position 0, untouched.
        codes = [c.code for c in CurrencyCatalogService.list_enabled(self.workspace.id)]
        self.assertIn('EUR', codes)
        self.assertEqual(
            list(BudgetCurrency.objects.filter(budget=budget).values_list('currency__code', 'position')),
            [('EUR', 0)],
        )

    def test_disable_without_flag_keeps_budget_reference_blocking(self):
        """Byte-for-byte today's behavior without the flag: a budget-currency
        reference blocks disable even though the flag would delete it."""
        from budgeting.factories import BudgetCurrencyFactory, BudgetFactory

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        eur = CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        budget = BudgetFactory(workspace=self.workspace)
        BudgetCurrencyFactory(budget=budget, currency=eur, position=0)

        with self.assertRaises(CurrencyInUseError):
            CurrencyCatalogService.disable(self.workspace.id, 'EUR')

        codes = [c.code for c in CurrencyCatalogService.list_enabled(self.workspace.id)]
        self.assertIn('EUR', codes)
        self.assertIn('EUR', list(budget.currency_codes))

    def test_disable_blocked_by_account_enumerates_blockers(self):
        from accounts.factories import AccountFactory

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        eur = Currency.objects.get(workspace__isnull=True, code='EUR')
        AccountFactory(workspace=self.workspace, currency=eur)

        with self.assertRaises(CurrencyInUseError) as ctx:
            CurrencyCatalogService.disable(self.workspace.id, 'EUR')
        # Locale-independent: the disabled code and reference count
        # survive every catalog; the label is translated.
        detail = str(ctx.exception)
        self.assertIn('EUR', detail)
        self.assertIn('1', detail)

    def test_disable_blocked_by_transaction_own_currency(self):
        from accounts.factories import AccountFactory
        from transactions.factories import TransactionFactory

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        eur = Currency.objects.get(workspace__isnull=True, code='EUR')
        eur_account = AccountFactory(workspace=self.workspace, currency=eur)
        TransactionFactory(account=eur_account, workspace=self.workspace)

        with self.assertRaises(CurrencyInUseError) as ctx:
            CurrencyCatalogService.disable(self.workspace.id, 'EUR')
        # Locale-independent: the disabled code and reference count
        # survive every catalog; the label is translated.
        detail = str(ctx.exception)
        self.assertIn('EUR', detail)
        self.assertIn('1', detail)

    def test_disable_blocked_by_planned_transaction(self):
        from accounts.factories import AccountFactory
        from planned_transactions.factories import PlannedTransactionFactory

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        eur = Currency.objects.get(workspace__isnull=True, code='EUR')
        account = AccountFactory(workspace=self.workspace, currency=eur)
        PlannedTransactionFactory(workspace=self.workspace, account=account)

        with self.assertRaises(CurrencyInUseError) as ctx:
            CurrencyCatalogService.disable(self.workspace.id, 'EUR')
        # Locale-independent: the disabled code and reference count
        # survive every catalog; the label is translated.
        detail = str(ctx.exception)
        self.assertIn('EUR', detail)
        self.assertIn('1', detail)

    def test_disable_blocked_by_recurring_rule(self):
        from planned_transactions.factories import RecurringTransactionFactory

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        eur = Currency.objects.get(workspace__isnull=True, code='EUR')
        RecurringTransactionFactory(account=None, currency=eur, workspace=self.workspace)

        with self.assertRaises(CurrencyInUseError) as ctx:
            CurrencyCatalogService.disable(self.workspace.id, 'EUR')
        # Locale-independent: the disabled code and reference count
        # survive every catalog; the label is translated.
        detail = str(ctx.exception)
        self.assertIn('EUR', detail)
        self.assertIn('1', detail)

    def test_disable_custom_referenced_by_recurring_rule_raises_instead_of_500(self):
        """Regression: a custom row referenced only by a recurring rule used to
        reach currency.delete() and blow up with ProtectedError (HTTP 500) -
        the count missed the rule and the deletion guard only checked the
        transaction facet."""
        from planned_transactions.factories import RecurringTransactionFactory

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        custom = CurrencyCatalogService.create_custom(
            self.user, self.workspace.id, code='GOLD', name='Gold', symbol='g'
        )
        # Account-less rule carrying GOLD; factories never sync-generate, so
        # no planned rows exist - the rule is GOLD's only reference.
        RecurringTransactionFactory(account=None, currency=custom, workspace=self.workspace)

        with self.assertRaises(CurrencyInUseError) as ctx:
            CurrencyCatalogService.disable(self.workspace.id, 'GOLD')
        # Locale-independent: the disabled code and rule count survive
        # every catalog; the label is translated.
        detail = str(ctx.exception)
        self.assertIn('GOLD', detail)
        self.assertIn('1', detail)

        # Still enabled, custom row intact.
        codes = [c.code for c in CurrencyCatalogService.list_enabled(self.workspace.id)]
        self.assertIn('GOLD', codes)
        self.assertTrue(Currency.objects.filter(id=custom.id).exists())

    def test_disable_keeps_rule_referenced_custom_row_when_count_misses_it(self):
        """Deletion-guard extension (count->delete race proxy): even with the
        count stubbed to all-zero, a rule referencing the custom row pins it -
        no ProtectedError, no deletion, row re-enablable."""
        from unittest.mock import patch

        from planned_transactions.factories import RecurringTransactionFactory

        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        custom = CurrencyCatalogService.create_custom(
            self.user, self.workspace.id, code='GOLD', name='Gold', symbol='g'
        )
        RecurringTransactionFactory(account=None, currency=custom, workspace=self.workspace)

        with patch.object(
            CurrencyCatalogService,
            '_reference_count',
            return_value={
                'accounts': 0,
                'category_budgets': 0,
                'budget_currencies': 0,
                'planned_transactions': 0,
                'transactions': 0,
                'recurring_rules': 0,
            },
        ):
            CurrencyCatalogService.disable(self.workspace.id, 'GOLD')

        # The disable completed (enablement gone), but the PROTECT-pinned
        # custom row survives and stays re-enablable.
        self.assertFalse(WorkspaceCurrency.objects.filter(workspace=self.workspace, currency=custom).exists())
        self.assertTrue(Currency.objects.filter(id=custom.id).exists())
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'GOLD')


class TestCurrencyOrderService(TestCase):
    """Tests for enablement ordering: append-at-end, reorder, mismatch rejection."""

    def setUp(self):
        self.user = UserFactory()
        self.workspace = WorkspaceFactory()

    def test_enable_appends_at_end(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')

        codes = [c.code for c in CurrencyCatalogService.list_enabled(self.workspace.id)]
        self.assertEqual(codes, ['PLN', 'EUR', 'USD'])
        usd = WorkspaceCurrency.objects.get(workspace=self.workspace, currency__code='USD')
        self.assertEqual(usd.position, 2)

    def test_create_custom_appends_at_end(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.create_custom(self.user, self.workspace.id, code='GOLD', name='Gold', symbol='g')

        codes = [c.code for c in CurrencyCatalogService.list_enabled(self.workspace.id)]
        self.assertEqual(codes, ['PLN', 'GOLD'])

    def test_idempotent_enable_keeps_position(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        CurrencyCatalogService.set_enabled_order(self.user, self.workspace.id, ['USD', 'PLN', 'EUR'])

        # Re-enabling a moved currency must not send it back to the end.
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')

        codes = [c.code for c in CurrencyCatalogService.list_enabled(self.workspace.id)]
        self.assertEqual(codes, ['USD', 'PLN', 'EUR'])

    def test_set_enabled_order_rewrites_positions(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')

        result = CurrencyCatalogService.set_enabled_order(self.user, self.workspace.id, ['EUR', 'USD', 'PLN'])

        self.assertEqual([c.code for c in result], ['EUR', 'USD', 'PLN'])
        positions = {wc.currency.code: wc.position for wc in WorkspaceCurrency.objects.filter(workspace=self.workspace)}
        self.assertEqual(positions, {'PLN': 2, 'EUR': 0, 'USD': 1})

    def test_set_enabled_order_unknown_code_rejected(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')

        with self.assertRaises(CurrencyOrderMismatchError):
            CurrencyCatalogService.set_enabled_order(self.user, self.workspace.id, ['PLN', 'EUR', 'XXX'])

        # Validate-all-first: the failed reorder left the order untouched.
        codes = [c.code for c in CurrencyCatalogService.list_enabled(self.workspace.id)]
        self.assertEqual(codes, ['PLN', 'EUR'])

    def test_set_enabled_order_missing_code_rejected(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')

        with self.assertRaises(CurrencyOrderMismatchError):
            CurrencyCatalogService.set_enabled_order(self.user, self.workspace.id, ['PLN'])

    def test_set_enabled_order_extra_code_rejected(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')

        with self.assertRaises(CurrencyOrderMismatchError):
            CurrencyCatalogService.set_enabled_order(self.user, self.workspace.id, ['PLN', 'EUR'])

    def test_set_enabled_order_duplicate_rejected(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')

        with self.assertRaises(CurrencyOrderMismatchError):
            CurrencyCatalogService.set_enabled_order(self.user, self.workspace.id, ['PLN', 'PLN', 'EUR'])

    def test_set_enabled_order_empty_rejected(self):
        # The schema 422s empty lists at the API; the service shields
        # direct callers with the same set-mismatch error.
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')

        with self.assertRaises(CurrencyOrderMismatchError):
            CurrencyCatalogService.set_enabled_order(self.user, self.workspace.id, [])


class TestCurrencyHideService(TestCase):
    """Tests for set_hidden and its reorder interplay (D67)."""

    def setUp(self):
        self.user = UserFactory()
        self.workspace = WorkspaceFactory()

    def test_set_hidden_round_trip(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')

        CurrencyCatalogService.set_hidden(self.user, self.workspace.id, 'EUR', True)
        row = WorkspaceCurrency.objects.get(workspace=self.workspace, currency__code='EUR')
        self.assertTrue(row.is_hidden)
        # The main row is untouched.
        main = WorkspaceCurrency.objects.get(workspace=self.workspace, currency__code='PLN')
        self.assertFalse(main.is_hidden)

        CurrencyCatalogService.set_hidden(self.user, self.workspace.id, 'EUR', False)
        row.refresh_from_db()
        self.assertFalse(row.is_hidden)

    def test_hide_main_currency_rejected(self):
        """The position-0 row is the workspace's main currency - it cannot hide."""
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')

        with self.assertRaises(MainCurrencyHiddenError):
            CurrencyCatalogService.set_hidden(self.user, self.workspace.id, 'PLN', True)

        # Rejected before any write: the main row stays visible.
        row = WorkspaceCurrency.objects.get(workspace=self.workspace, currency__code='PLN')
        self.assertFalse(row.is_hidden)

    def test_hide_not_enabled_raises(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')

        with self.assertRaises(CurrencyNotEnabledError):
            CurrencyCatalogService.set_hidden(self.user, self.workspace.id, 'GBP', True)

    def test_set_enabled_order_to_front_clears_hidden(self):
        """Making a hidden currency main shows it first (D67): position 0
        loses the flag; the other hidden row keeps it."""
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'USD')
        CurrencyCatalogService.set_hidden(self.user, self.workspace.id, 'EUR', True)
        CurrencyCatalogService.set_hidden(self.user, self.workspace.id, 'USD', True)

        result = CurrencyCatalogService.set_enabled_order(self.user, self.workspace.id, ['EUR', 'PLN', 'USD'])

        self.assertEqual([c.code for c in result], ['EUR', 'PLN', 'USD'])
        rows = {wc.currency.code: wc.is_hidden for wc in WorkspaceCurrency.objects.filter(workspace=self.workspace)}
        self.assertFalse(rows['EUR'])
        self.assertTrue(rows['USD'])
        self.assertFalse(rows['PLN'])


class TestCurrencyCatalogAPI(AuthMixin, APIClientMixin, TestCase):
    """Tests for GET /api/currencies and /api/workspaces/enabled-currencies as admin/owner."""

    def test_list_catalog(self):
        data = self.get('/api/currencies', **self.auth_headers())
        self.assertStatus(200)
        codes = [row['code'] for row in data]
        self.assertIn('USD', codes)
        self.assertIn('PLN', codes)

    def test_list_catalog_requires_auth(self):
        self.get('/api/currencies')
        self.assertStatus(401)

    def test_list_catalog_excludes_other_workspace_custom(self):
        other_workspace = WorkspaceFactory()
        CustomCurrencyFactory(workspace=other_workspace, code='SILV')
        CustomCurrencyFactory(workspace=self.workspace, code='GOLD')

        data = self.get('/api/currencies', **self.auth_headers())
        codes = [row['code'] for row in data]
        self.assertIn('GOLD', codes)
        self.assertNotIn('SILV', codes)

    def test_enable_currency(self):
        data = self.post('/api/workspaces/enabled-currencies', {'code': 'USD'}, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['code'], 'USD')
        self.assertFalse(data['is_custom'])

    def test_enable_unknown_currency_returns_404(self):
        self.post('/api/workspaces/enabled-currencies', {'code': 'XXX'}, **self.auth_headers())
        self.assertStatus(404)

    def test_create_custom_currency(self):
        payload = {'code': 'GOLD', 'custom': True, 'name': 'Gold grams', 'symbol': 'g'}
        data = self.post('/api/workspaces/enabled-currencies', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertTrue(data['is_custom'])
        self.assertEqual(data['decimals'], 2)

    def test_create_custom_currency_ignores_decimals_payload(self):
        # The field no longer exists on the schema; a stale client sending it
        # cannot influence storage - the row is created at 2 decimals.
        payload = {'code': 'GOLD', 'custom': True, 'name': 'Gold grams', 'symbol': 'g', 'decimals': 3}
        data = self.post('/api/workspaces/enabled-currencies', payload, **self.auth_headers())
        self.assertStatus(201)
        self.assertEqual(data['decimals'], 2)
        row = Currency.objects.get(workspace=self.workspace, code='GOLD')
        self.assertEqual(row.decimals, 2)

    def test_create_custom_currency_missing_name_returns_422(self):
        self.post('/api/workspaces/enabled-currencies', {'code': 'GOLD', 'custom': True}, **self.auth_headers())
        self.assertStatus(422)

    def test_create_custom_currency_colliding_with_global_returns_400(self):
        payload = {'code': 'USD', 'custom': True, 'name': 'My Dollar', 'symbol': '$'}
        self.post('/api/workspaces/enabled-currencies', payload, **self.auth_headers())
        self.assertStatus(400)

    def test_list_enabled_currencies(self):
        self.post('/api/workspaces/enabled-currencies', {'code': 'USD'}, **self.auth_headers())
        data = self.get('/api/workspaces/enabled-currencies', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual([row['code'] for row in data], ['USD'])

    def test_list_enabled_does_not_leak_across_workspaces(self):
        other_workspace = WorkspaceFactory()
        WorkspaceCurrencyFactory(workspace=other_workspace)  # enables USD there

        data = self.get('/api/workspaces/enabled-currencies', **self.auth_headers())
        self.assertEqual(data, [])

    def test_list_enabled_includes_usage_summary(self):
        from accounts.factories import AccountFactory

        self.post('/api/workspaces/enabled-currencies', {'code': 'PLN'}, **self.auth_headers())
        self.post('/api/workspaces/enabled-currencies', {'code': 'EUR'}, **self.auth_headers())
        eur = Currency.objects.get(workspace__isnull=True, code='EUR')
        AccountFactory(workspace=self.workspace, currency=eur)

        data = self.get('/api/workspaces/enabled-currencies', **self.auth_headers())
        self.assertStatus(200)
        by_code = {row['code']: row for row in data}
        self.assertEqual(by_code['EUR']['usage']['accounts'], 1)
        self.assertEqual(by_code['EUR']['usage']['transactions'], 0)
        self.assertEqual(by_code['EUR']['usage']['budgets'], [])
        self.assertEqual(by_code['PLN']['usage']['accounts'], 0)
        self.assertEqual(by_code['PLN']['usage']['transactions'], 0)

    def test_list_enabled_usage_constant_in_currency_count(self):
        """The usage summaries are batched: the list endpoint's query count
        does not scale with the number of enabled currencies."""
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        self.post('/api/workspaces/enabled-currencies', {'code': 'USD'}, **self.auth_headers())
        with CaptureQueriesContext(connection) as one_currency:
            self.get('/api/workspaces/enabled-currencies', **self.auth_headers())
        for code in ('EUR', 'PLN', 'GBP', 'CHF'):
            self.post('/api/workspaces/enabled-currencies', {'code': code}, **self.auth_headers())
            self.assertStatus(201)
        with CaptureQueriesContext(connection) as five_currencies:
            self.get('/api/workspaces/enabled-currencies', **self.auth_headers())
        self.assertEqual(len(one_currency.captured_queries), len(five_currencies.captured_queries))

    def test_usage_endpoint_returns_counts_and_budgets(self):
        from accounts.factories import AccountFactory
        from budgeting.factories import BudgetCurrencyFactory, BudgetFactory
        from transactions.factories import TransactionFactory

        self.post('/api/workspaces/enabled-currencies', {'code': 'PLN'}, **self.auth_headers())
        self.post('/api/workspaces/enabled-currencies', {'code': 'EUR'}, **self.auth_headers())
        eur = Currency.objects.get(workspace__isnull=True, code='EUR')
        pln = Currency.objects.get(workspace__isnull=True, code='PLN')
        eur_account = AccountFactory(workspace=self.workspace, currency=eur)
        TransactionFactory(account=eur_account, workspace=self.workspace)
        pln_account = AccountFactory(workspace=self.workspace, currency=pln)
        TransactionFactory(account=pln_account, workspace=self.workspace)
        budget = BudgetFactory(workspace=self.workspace, name='General')
        BudgetCurrencyFactory(budget=budget, currency=eur, position=0)
        other = BudgetFactory(workspace=self.workspace, name='Savings')
        BudgetCurrencyFactory(budget=other, currency=pln, position=0)

        data = self.get('/api/workspaces/enabled-currencies/EUR/usage', **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['accounts'], 1)
        self.assertEqual(data['transactions'], 1)
        self.assertEqual(data['budget_currencies'], 1)
        self.assertEqual(data['category_budgets'], 0)
        self.assertEqual(data['planned_transactions'], 0)
        self.assertEqual(data['recurring_rules'], 0)
        # Only the budgets whose currency set holds EUR, by id and name.
        self.assertEqual(data['budgets'], [{'id': budget.id, 'name': 'General'}])

    def test_usage_endpoint_not_enabled_returns_404(self):
        self.get('/api/workspaces/enabled-currencies/GBP/usage', **self.auth_headers())
        self.assertStatus(404)

    def test_disable_currency(self):
        self.post('/api/workspaces/enabled-currencies', {'code': 'USD'}, **self.auth_headers())
        self.post('/api/workspaces/enabled-currencies', {'code': 'EUR'}, **self.auth_headers())

        self.delete('/api/workspaces/enabled-currencies/EUR', **self.auth_headers())
        self.assertStatus(204)

        data = self.get('/api/workspaces/enabled-currencies', **self.auth_headers())
        self.assertEqual([row['code'] for row in data], ['USD'])

    def test_disable_last_currency_returns_400(self):
        self.post('/api/workspaces/enabled-currencies', {'code': 'USD'}, **self.auth_headers())
        self.delete('/api/workspaces/enabled-currencies/USD', **self.auth_headers())
        self.assertStatus(400)

    def test_disable_in_use_returns_400_with_enumerated_detail(self):
        from accounts.factories import AccountFactory

        self.post('/api/workspaces/enabled-currencies', {'code': 'PLN'}, **self.auth_headers())
        self.post('/api/workspaces/enabled-currencies', {'code': 'EUR'}, **self.auth_headers())
        eur = Currency.objects.get(workspace__isnull=True, code='EUR')
        AccountFactory(workspace=self.workspace, currency=eur)

        self.delete('/api/workspaces/enabled-currencies/EUR', **self.auth_headers())
        self.assertStatus(400)
        body = self.response.json()
        # Locale-independent: the error code, disabled code and account
        # count survive every catalog; the frame text is translated.
        self.assertEqual(body['code'], 'currency_in_use')
        self.assertIn('EUR', body['detail'])
        self.assertIn('1', body['detail'])

    def test_disable_in_use_by_recurring_rule_returns_400_with_enumerated_detail(self):
        from planned_transactions.factories import RecurringTransactionFactory

        self.post('/api/workspaces/enabled-currencies', {'code': 'PLN'}, **self.auth_headers())
        self.post('/api/workspaces/enabled-currencies', {'code': 'EUR'}, **self.auth_headers())
        eur = Currency.objects.get(workspace__isnull=True, code='EUR')
        RecurringTransactionFactory(account=None, currency=eur, workspace=self.workspace)

        self.delete('/api/workspaces/enabled-currencies/EUR', **self.auth_headers())
        self.assertStatus(400)
        body = self.response.json()
        # Locale-independent: the error code, disabled code and rule
        # count survive every catalog; the frame text is translated.
        self.assertEqual(body['code'], 'currency_in_use')
        self.assertIn('EUR', body['detail'])
        self.assertIn('1', body['detail'])

    def test_disable_with_remove_from_budgets_query_flag(self):
        from budgeting.factories import BudgetCurrencyFactory, BudgetFactory
        from budgeting.models import BudgetCurrency

        self.post('/api/workspaces/enabled-currencies', {'code': 'PLN'}, **self.auth_headers())
        self.post('/api/workspaces/enabled-currencies', {'code': 'EUR'}, **self.auth_headers())
        eur = Currency.objects.get(workspace__isnull=True, code='EUR')
        budget = BudgetFactory(workspace=self.workspace, name='General')
        BudgetCurrencyFactory(budget=budget, currency=eur, position=0)

        self.delete('/api/workspaces/enabled-currencies/EUR?remove_from_budgets=true', **self.auth_headers())
        self.assertStatus(204)

        data = self.get('/api/workspaces/enabled-currencies', **self.auth_headers())
        self.assertEqual([row['code'] for row in data], ['PLN'])
        # EUR was the set's only member: the refill gives General exactly the
        # post-removal main currency at position 0 - never an empty set (D68).
        self.assertEqual(
            list(BudgetCurrency.objects.filter(budget=budget).values_list('currency__code', 'position')),
            [('PLN', 0)],
        )

    def test_disable_flag_still_blocked_by_account_returns_used_by_message(self):
        from accounts.factories import AccountFactory

        self.post('/api/workspaces/enabled-currencies', {'code': 'PLN'}, **self.auth_headers())
        self.post('/api/workspaces/enabled-currencies', {'code': 'EUR'}, **self.auth_headers())
        eur = Currency.objects.get(workspace__isnull=True, code='EUR')
        AccountFactory(workspace=self.workspace, currency=eur)

        self.delete('/api/workspaces/enabled-currencies/EUR?remove_from_budgets=true', **self.auth_headers())
        self.assertStatus(400)
        body = self.response.json()
        # Locale-independent: the error code, disabled code and account
        # count survive every catalog; the frame text is translated.
        self.assertEqual(body['code'], 'currency_in_use')
        self.assertIn('EUR', body['detail'])
        self.assertIn('1', body['detail'])

    def test_disable_not_enabled_returns_404(self):
        self.delete('/api/workspaces/enabled-currencies/EUR', **self.auth_headers())
        self.assertStatus(404)

    def test_reorder_enabled_currencies(self):
        self.post('/api/workspaces/enabled-currencies', {'code': 'PLN'}, **self.auth_headers())
        self.post('/api/workspaces/enabled-currencies', {'code': 'EUR'}, **self.auth_headers())
        self.post('/api/workspaces/enabled-currencies', {'code': 'USD'}, **self.auth_headers())

        data = self.put(
            '/api/workspaces/enabled-currencies',
            {'currency_codes': ['USD', 'PLN', 'EUR']},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual([row['code'] for row in data], ['USD', 'PLN', 'EUR'])

        # The stored order survives a fresh read.
        refreshed = self.get('/api/workspaces/enabled-currencies', **self.auth_headers())
        self.assertEqual([row['code'] for row in refreshed], ['USD', 'PLN', 'EUR'])

    def test_reorder_mismatch_returns_400(self):
        self.post('/api/workspaces/enabled-currencies', {'code': 'PLN'}, **self.auth_headers())
        self.post('/api/workspaces/enabled-currencies', {'code': 'EUR'}, **self.auth_headers())

        data = self.put(
            '/api/workspaces/enabled-currencies',
            {'currency_codes': ['PLN']},
            **self.auth_headers(),
        )
        self.assertStatus(400)
        # Locale-independent: the error code pins which 400 fired; the
        # frame text is translated.
        self.assertEqual(data['code'], 'currency_order_mismatch')
        self.assertTrue(data['detail'])

    def test_reorder_unknown_code_returns_400(self):
        self.post('/api/workspaces/enabled-currencies', {'code': 'PLN'}, **self.auth_headers())

        self.put('/api/workspaces/enabled-currencies', {'currency_codes': ['PLN', 'XXX']}, **self.auth_headers())
        self.assertStatus(400)

    def test_reorder_empty_list_returns_422(self):
        self.put('/api/workspaces/enabled-currencies', {'currency_codes': []}, **self.auth_headers())
        self.assertStatus(422)

    def test_reorder_bad_pattern_returns_422(self):
        self.put('/api/workspaces/enabled-currencies', {'currency_codes': ['pln']}, **self.auth_headers())
        self.assertStatus(422)


class TestPublicCurrencyCatalog(APIClientMixin, TestCase):
    """Tests for GET /api/currencies/public-catalog (D87): no auth, global rows only."""

    def test_public_catalog_matches_global_rows_and_excludes_custom(self):
        CustomCurrencyFactory(code='GOLD')
        CustomCurrencyFactory(code='SILV', workspace=WorkspaceFactory())

        data = self.get('/api/currencies/public-catalog')

        self.assertStatus(200)
        codes = [row['code'] for row in data]
        # Exactly the global catalog rows (Meta.ordering orders both sides by code).
        self.assertEqual(codes, list(Currency.objects.filter(workspace__isnull=True).values_list('code', flat=True)))
        self.assertIn('USD', codes)
        self.assertNotIn('GOLD', codes)
        self.assertNotIn('SILV', codes)
        # Only the public fields: id and is_custom stay off the response.
        self.assertEqual(set(data[0]), {'code', 'name', 'symbol', 'decimals'})

    def test_public_catalog_sets_cache_header(self):
        self.get('/api/currencies/public-catalog')
        self.assertStatus(200)
        self.assertEqual(self.response['Cache-Control'], 'public, max-age=86400')

    def test_public_catalog_rate_limited_per_ip(self):
        for _ in range(settings.RATE_LIMIT_PUBLIC_CATALOG):
            self.get('/api/currencies/public-catalog')
            self.assertStatus(200)
        self.get('/api/currencies/public-catalog')
        self.assertStatus(429)


class TestCurrencyRolePermissions(AuthMixin, APIClientMixin, TestCase):
    """Members cannot manage enabled currencies."""

    user_role = 'member'

    def test_member_cannot_enable(self):
        self.post('/api/workspaces/enabled-currencies', {'code': 'USD'}, **self.auth_headers())
        self.assertStatus(403)

    def test_member_cannot_disable(self):
        WorkspaceCurrencyFactory(workspace=self.workspace)
        self.delete('/api/workspaces/enabled-currencies/USD', **self.auth_headers())
        self.assertStatus(403)

    def test_member_cannot_reorder(self):
        WorkspaceCurrencyFactory(workspace=self.workspace)
        self.put('/api/workspaces/enabled-currencies', {'currency_codes': ['USD']}, **self.auth_headers())
        self.assertStatus(403)

    def test_member_cannot_hide(self):
        WorkspaceCurrencyFactory(workspace=self.workspace)
        self.patch('/api/workspaces/enabled-currencies/USD', {'is_hidden': True}, **self.auth_headers())
        self.assertStatus(403)

    def test_member_can_view(self):
        self.get('/api/workspaces/enabled-currencies', **self.auth_headers())
        self.assertStatus(200)
        self.get('/api/currencies', **self.auth_headers())
        self.assertStatus(200)


class TestCurrencyHideAdminPermissions(AuthMixin, APIClientMixin, TestCase):
    """Admins manage the hidden flag like the other enablement writes."""

    user_role = 'admin'

    def test_admin_can_hide_and_unhide(self):
        self.post('/api/workspaces/enabled-currencies', {'code': 'PLN'}, **self.auth_headers())
        self.post('/api/workspaces/enabled-currencies', {'code': 'EUR'}, **self.auth_headers())

        data = self.patch('/api/workspaces/enabled-currencies/EUR', {'is_hidden': True}, **self.auth_headers())
        self.assertStatus(200)
        self.assertTrue(data['is_hidden'])

        data = self.patch('/api/workspaces/enabled-currencies/EUR', {'is_hidden': False}, **self.auth_headers())
        self.assertStatus(200)
        self.assertFalse(data['is_hidden'])


class TestCurrencyHideAPI(AuthMixin, APIClientMixin, TestCase):
    """Tests for PATCH /api/workspaces/enabled-currencies/{code} (D67)."""

    def _enable_pln_eur(self):
        self.post('/api/workspaces/enabled-currencies', {'code': 'PLN'}, **self.auth_headers())
        self.post('/api/workspaces/enabled-currencies', {'code': 'EUR'}, **self.auth_headers())

    def test_hide_and_unhide_currency(self):
        self._enable_pln_eur()

        data = self.patch('/api/workspaces/enabled-currencies/EUR', {'is_hidden': True}, **self.auth_headers())
        self.assertStatus(200)
        self.assertEqual(data['code'], 'EUR')
        self.assertTrue(data['is_hidden'])
        # The response row carries the usage summary like every list row.
        self.assertIn('usage', data)

        listed = self.get('/api/workspaces/enabled-currencies', **self.auth_headers())
        by_code = {row['code']: row['is_hidden'] for row in listed}
        self.assertTrue(by_code['EUR'])
        self.assertFalse(by_code['PLN'])

        data = self.patch('/api/workspaces/enabled-currencies/EUR', {'is_hidden': False}, **self.auth_headers())
        self.assertStatus(200)
        self.assertFalse(data['is_hidden'])

    def test_hide_main_currency_returns_400(self):
        self._enable_pln_eur()

        data = self.patch('/api/workspaces/enabled-currencies/PLN', {'is_hidden': True}, **self.auth_headers())
        self.assertStatus(400)
        # Locale-independent: the error code pins which 400 fired; the
        # frame text is translated.
        self.assertEqual(data['code'], 'main_currency_hidden')
        self.assertTrue(data['detail'])

        # Un-hiding the main row is a no-op that succeeds.
        self.patch('/api/workspaces/enabled-currencies/PLN', {'is_hidden': False}, **self.auth_headers())
        self.assertStatus(200)

    def test_hide_not_enabled_returns_404(self):
        self.patch('/api/workspaces/enabled-currencies/GBP', {'is_hidden': True}, **self.auth_headers())
        self.assertStatus(404)

    def test_reorder_to_front_clears_hidden_flag(self):
        self._enable_pln_eur()
        self.patch('/api/workspaces/enabled-currencies/EUR', {'is_hidden': True}, **self.auth_headers())
        self.assertStatus(200)

        data = self.put(
            '/api/workspaces/enabled-currencies',
            {'currency_codes': ['EUR', 'PLN']},
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual([row['code'] for row in data], ['EUR', 'PLN'])

        listed = self.get('/api/workspaces/enabled-currencies', **self.auth_headers())
        by_code = {row['code']: row['is_hidden'] for row in listed}
        self.assertEqual([row['code'] for row in listed], ['EUR', 'PLN'])
        self.assertFalse(by_code['EUR'])
        self.assertFalse(by_code['PLN'])

    def test_hidden_currency_still_accepted_on_transaction_edit(self):
        """D67 regression: hiding changes nothing in the write paths - an
        existing transaction on a hidden currency still edits fine."""
        from accounts.factories import AccountFactory

        self._enable_pln_eur()
        eur = Currency.objects.get(workspace__isnull=True, code='EUR')
        account = AccountFactory(workspace=self.workspace, currency=eur)
        created = self.post(
            '/api/transactions',
            {
                'date': '2026-07-15',
                'description': 'Euro expense',
                'type': 'expense',
                'amount': '20.00',
                'account_id': account.id,
            },
            **self.auth_headers(),
        )
        self.assertStatus(201)
        self.assertEqual(created['currency_code'], 'EUR')

        self.patch('/api/workspaces/enabled-currencies/EUR', {'is_hidden': True}, **self.auth_headers())
        self.assertStatus(200)

        data = self.put(
            f'/api/transactions/{created["id"]}',
            {
                'date': '2026-07-15',
                'description': 'Euro expense edited',
                'type': 'expense',
                'amount': '25.00',
                'account_id': account.id,
            },
            **self.auth_headers(),
        )
        self.assertStatus(200)
        self.assertEqual(data['currency_code'], 'EUR')
        self.assertEqual(data['description'], 'Euro expense edited')


class TestRegistrationCurrencyCode(APIClientMixin, TestCase):
    """Registration propagates currency_codes into workspace creation."""

    def _register(self, email: str, **extra):
        payload = {
            'email': email,
            'password': 'securepassword123',
            'workspace_name': 'My Workspace',
            'accepted_terms_version': '2.1',
            'accepted_privacy_version': get_privacy()['version'],
            **extra,
        }
        return self.post('/api/auth/register', payload)

    def test_register_with_currency_codes(self):
        self._register('eur_user@example.com', currency_codes=['EUR', 'USD'])
        self.assertStatus(201)

        user = User.objects.get(email='eur_user@example.com')
        enabled = CurrencyCatalogService.list_enabled(user.current_workspace_id)
        self.assertEqual([c.code for c in enabled], ['EUR', 'USD'])

    def test_register_defaults_to_pln(self):
        self._register('pln_user@example.com')
        self.assertStatus(201)

        user = User.objects.get(email='pln_user@example.com')
        enabled = CurrencyCatalogService.list_enabled(user.current_workspace_id)
        self.assertEqual([c.code for c in enabled], ['PLN', 'EUR', 'USD'])


class TestCreateWorkspaceEndpointCurrency(AuthMixin, APIClientMixin, TestCase):
    """POST /api/workspaces accepts currency_code and optional currency_codes."""

    def test_create_workspace_with_currency_code(self):
        data = self.post('/api/workspaces', {'name': 'EUR Workspace', 'currency_code': 'EUR'}, **self.auth_headers())
        self.assertStatus(201)

        enabled = CurrencyCatalogService.list_enabled(data['id'])
        self.assertEqual([c.code for c in enabled], ['EUR', 'USD'])

    def test_create_workspace_service_direct(self):
        user = UserFactory()
        workspace = WorkspaceService.create_workspace(user=user, name='Direct', currency_code='EUR')

        self.assertEqual([c.code for c in CurrencyCatalogService.list_enabled(workspace.id)], ['EUR', 'USD'])

    def test_create_workspace_with_currency_codes_verbatim(self):
        data = self.post(
            '/api/workspaces', {'name': 'Dollar WS', 'currency_codes': ['USD', 'EUR']}, **self.auth_headers()
        )
        self.assertStatus(201)

        enabled = CurrencyCatalogService.list_enabled(data['id'])
        self.assertEqual([c.code for c in enabled], ['USD', 'EUR'])

        account = Account.objects.filter(workspace_id=data['id'], name='Main').first()
        self.assertIsNotNone(account)
        self.assertEqual(account.currency.code, 'USD')

    def test_create_workspace_currency_codes_unknown_returns_404(self):
        self.post('/api/workspaces', {'name': 'Bad WS', 'currency_codes': ['USD', 'XXX']}, **self.auth_headers())
        self.assertStatus(404)

    def test_create_workspace_currency_codes_empty_returns_422(self):
        self.post('/api/workspaces', {'name': 'Empty WS', 'currency_codes': []}, **self.auth_headers())
        self.assertStatus(422)

    def test_create_workspace_currency_codes_over_max_returns_422(self):
        # 21 pattern-valid letter codes > max_length=20; the cap fires at
        # schema validation before any catalog lookup.
        codes = ['ZZ' + chr(ord('A') + idx) for idx in range(21)]
        self.post('/api/workspaces', {'name': 'Big WS', 'currency_codes': codes}, **self.auth_headers())
        self.assertStatus(422)


class TestHiddenCurrencyExportImport(AuthMixin, TestCase):
    """The hidden flag rides the GDPR export and survives the import (D67)."""

    def _enable_pln_eur(self):
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'PLN')
        CurrencyCatalogService.enable(self.user, self.workspace.id, 'EUR')

    def test_export_carries_hidden_flag(self):
        from users.services import UserService

        self._enable_pln_eur()
        CurrencyCatalogService.set_hidden(self.user, self.workspace.id, 'EUR', True)

        export = UserService.export_all_data(self.user)
        rows = {row['code']: row for row in export['workspaces'][0]['enabled_currencies']}
        self.assertTrue(rows['EUR']['is_hidden'])
        self.assertFalse(rows['PLN']['is_hidden'])

    def test_import_round_trips_hidden_flag(self):
        from core.schemas import FullImportIn
        from users.services import UserService
        from workspaces.models import Workspace

        self._enable_pln_eur()
        CurrencyCatalogService.set_hidden(self.user, self.workspace.id, 'EUR', True)

        export = UserService.export_all_data(self.user)
        # A real export carries the source workspace's name and the importing
        # user is its member, so the default conflict_strategy='rename' would
        # land the restore under a renamed copy - rewrite to a fresh name so
        # the lookup stays deterministic.
        export['workspaces'][0]['workspace_name'] = 'Restored Workspace'

        result = UserService.import_all_data(self.user, FullImportIn(data=export))

        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Restored Workspace')
        rows = {wc.currency.code: wc.is_hidden for wc in WorkspaceCurrency.objects.filter(workspace=ws)}
        self.assertTrue(rows['EUR'])
        self.assertFalse(rows['PLN'])

    def test_import_without_key_defaults_visible(self):
        """Older v3 files predate the key: rows import visible (False)."""
        from core.schemas import FullImportIn
        from users.services import UserService
        from workspaces.models import Workspace

        payload = {
            'export_version': '3.0',
            'workspaces': [
                {
                    'workspace_name': 'Imported Workspace',
                    'enabled_currencies': [
                        {'code': 'PLN'},
                        {'code': 'EUR', 'is_hidden': True},
                        {'code': 'USD'},  # no key at all -> False
                    ],
                    'accounts': [],
                    'budgets': [],
                }
            ],
        }

        result = UserService.import_all_data(self.user, FullImportIn(data=payload))

        self.assertEqual(result['skipped']['errors'], [])
        ws = Workspace.objects.get(owner=self.user, name='Imported Workspace')
        rows = {wc.currency.code: wc.is_hidden for wc in WorkspaceCurrency.objects.filter(workspace=ws)}
        self.assertFalse(rows['PLN'])
        self.assertTrue(rows['EUR'])
        self.assertFalse(rows['USD'])
