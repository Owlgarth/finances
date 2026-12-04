"""Tests for workspace copy-on-create (17.4).

``create_workspace(copy_from_workspace_id=...)`` seeds the new workspace
with the source's structure - currencies (same order, first = primary,
custom rows replicated), active accounts at zero balance, budgets with
currency sets and categories, each budget's current-period planned
amounts - instead of the starter fixtures, and copies no money records.
"""

from datetime import timedelta
from decimal import Decimal

from django.test import TestCase
from django.utils import timezone

from accounts.factories import AccountFactory
from accounts.models import Account, AccountType
from budgeting.factories import BudgetCurrencyFactory, BudgetFactory, PeriodFactory
from budgeting.models import Budget, Cadence, CategoryBudget, Period
from categories.factories import CategoryFactory
from categories.models import Category
from common.auth import create_access_token
from common.tests.factories import UserFactory
from common.tests.mixins import APIClientMixin
from currencies.models import Currency
from currencies.services import CurrencyCatalogService
from planned_transactions.factories import PlannedTransactionFactory, RecurringTransactionFactory
from planned_transactions.models import PlannedTransaction, RecurringTransaction
from transactions.factories import TransactionFactory
from transactions.models import Transaction
from transfers.factories import TransferFactory
from transfers.models import Transfer
from workspaces.exceptions import WorkspaceNotFoundError
from workspaces.factories import WorkspaceFactory, WorkspaceMemberFactory
from workspaces.models import Workspace, WorkspaceMember
from workspaces.services import WorkspaceService


class WorkspaceCopyTestBase(TestCase):
    """A source workspace with a full structure to copy: three currencies
    (incl. one workspace-owned custom), four accounts (one archived), a
    budget with three categories (one archived) and a current period with
    planned amounts in every currency, plus a second budget with no
    periods yet."""

    def setUp(self):
        self.user = UserFactory()
        self.source = WorkspaceFactory(name='Source Workspace')
        WorkspaceMemberFactory(workspace=self.source, user=self.user, role='owner')

        self.pln = CurrencyCatalogService.enable(self.user, self.source.id, 'PLN')
        self.eur = CurrencyCatalogService.enable(self.user, self.source.id, 'EUR')
        self.custom = CurrencyCatalogService.create_custom(self.user, self.source.id, 'CRP', 'Credits', 'CR')

        self.main_account = AccountFactory(
            workspace=self.source,
            name='Main',
            type=AccountType.BANK,
            currency=self.pln,
            opening_balance=Decimal('1000.00'),
            is_default_for_currency=True,
            display_order=0,
            icon='landmark',
            color='blue',
        )
        self.eur_account = AccountFactory(
            workspace=self.source,
            name='Euro Jar',
            type=AccountType.CASH,
            currency=self.eur,
            opening_balance=Decimal('55.50'),
            display_order=1,
        )
        self.custom_account = AccountFactory(
            workspace=self.source,
            name='Credit Stash',
            type=AccountType.SAVINGS,
            currency=self.custom,
            opening_balance=Decimal('9.99'),
            display_order=2,
        )
        self.archived_account = AccountFactory(
            workspace=self.source,
            name='Old Archived',
            currency=self.pln,
            is_archived=True,
            display_order=3,
        )

        self.budget = BudgetFactory(
            workspace=self.source,
            name='Monthly Plan',
            cadence=Cadence.MONTHLY,
            display_order=0,
        )
        BudgetCurrencyFactory(budget=self.budget, currency=self.pln, position=0)
        BudgetCurrencyFactory(budget=self.budget, currency=self.eur, position=1)
        BudgetCurrencyFactory(budget=self.budget, currency=self.custom, position=2)
        self.food = CategoryFactory(budget=self.budget, name='Food', display_order=0)
        self.fun = CategoryFactory(budget=self.budget, name='Fun', display_order=1)
        self.old = CategoryFactory(budget=self.budget, name='Old', is_archived=True, display_order=2)
        self.period = PeriodFactory(budget=self.budget)
        CategoryBudget.objects.create(
            period=self.period,
            workspace=self.source,
            category=self.food,
            currency=self.pln,
            amount=Decimal('1200.00'),
        )
        CategoryBudget.objects.create(
            period=self.period,
            workspace=self.source,
            category=self.fun,
            currency=self.eur,
            amount=Decimal('300.00'),
        )
        CategoryBudget.objects.create(
            period=self.period,
            workspace=self.source,
            category=self.old,
            currency=self.custom,
            amount=Decimal('42.00'),
        )

        self.empty_budget = BudgetFactory(workspace=self.source, name='Future Plan', display_order=1)

    def copy_workspace(self, **kwargs):
        """create_workspace from self.source with the defaults shared by these tests."""
        params = {'user': self.user, 'name': 'Copied Workspace', 'copy_from_workspace_id': self.source.id}
        params.update(kwargs)
        return WorkspaceService.create_workspace(**params)


class TestWorkspaceCopyStructure(WorkspaceCopyTestBase):
    """The copied workspace carries the source's structure and nothing else."""

    def test_creates_new_workspace_without_starter_fixtures(self):
        """The copy replaces the default Main account / General budget /
        starter categories: the target holds EXACTLY the source's active
        accounts and budgets, never the starter set alongside them (a
        source account named 'Main' is copied - the starter one is not
        created, which the unique (workspace, name) constraint would
        catch if it were)."""
        workspace = self.copy_workspace()

        self.assertEqual(workspace.name, 'Copied Workspace')
        membership = WorkspaceMember.objects.filter(workspace=workspace, user=self.user).first()
        self.assertIsNotNone(membership)
        self.assertEqual(membership.role, 'owner')

        self.assertEqual(Account.objects.for_workspace(workspace.id).count(), 3)
        self.assertEqual(Budget.objects.for_workspace(workspace.id).count(), 2)
        self.assertFalse(Budget.objects.filter(workspace=workspace, name='General').exists())
        self.assertFalse(Category.objects.for_workspace(workspace.id).filter(name='Food & Groceries').exists())

    def test_budget_structure_equals_source(self):
        workspace = self.copy_workspace()

        self.assertEqual(
            list(
                Budget.objects.for_workspace(workspace.id)
                .order_by('display_order', 'name')
                .values_list('name', flat=True)
            ),
            ['Monthly Plan', 'Future Plan'],
        )
        copied = Budget.objects.get(workspace=workspace, name='Monthly Plan')
        self.assertEqual(copied.cadence, Cadence.MONTHLY)
        self.assertEqual(
            [(bc.position, bc.currency.code) for bc in copied.currencies.all()],
            [(0, 'PLN'), (1, 'EUR'), (2, 'CRP')],
        )
        self.assertEqual(
            list(copied.categories.order_by('display_order').values_list('name', 'is_archived')),
            [('Food', False), ('Fun', False), ('Old', True)],
        )

    def test_copies_current_period_with_planned_amounts(self):
        """The period covering today is copied with its planned amounts,
        mapped onto the copied categories and currencies."""
        workspace = self.copy_workspace()

        copied = Budget.objects.get(workspace=workspace, name='Monthly Plan')
        new_period = Period.objects.get(budget=copied)
        self.assertEqual(new_period.start_date, self.period.start_date)
        self.assertEqual(new_period.end_date, self.period.end_date)
        self.assertEqual(
            {
                (cb.category.name, cb.currency.code): cb.amount
                for cb in CategoryBudget.objects.filter(period=new_period)
            },
            {
                ('Food', 'PLN'): Decimal('1200.00'),
                ('Fun', 'EUR'): Decimal('300.00'),
                ('Old', 'CRP'): Decimal('42.00'),
            },
        )

    def test_copies_newest_period_when_none_covers_today(self):
        """A budget whose newest period is entirely in the past copies
        that newest period (the current-period lookup falls back)."""
        today = timezone.now().date()
        last_month_end = today.replace(day=1) - timedelta(days=1)
        last_month_start = last_month_end.replace(day=1)
        self.period.start_date = last_month_start
        self.period.end_date = last_month_end
        self.period.save(update_fields=['start_date', 'end_date'])

        workspace = self.copy_workspace()

        copied = Budget.objects.get(workspace=workspace, name='Monthly Plan')
        new_period = Period.objects.get(budget=copied)
        self.assertEqual(new_period.start_date, last_month_start)
        self.assertEqual(new_period.end_date, last_month_end)
        self.assertEqual(CategoryBudget.objects.filter(period=new_period).count(), 3)

    def test_budget_without_periods_gets_no_period(self):
        workspace = self.copy_workspace()

        copied_empty = Budget.objects.get(workspace=workspace, name='Future Plan')
        self.assertEqual(Period.objects.filter(budget=copied_empty).count(), 0)
        # Exactly one period exists in the copy - the Monthly Plan's.
        self.assertEqual(Period.objects.for_workspace(workspace.id).count(), 1)

    def test_copies_active_accounts_with_zero_opening_balances(self):
        workspace = self.copy_workspace()

        accounts = Account.objects.for_workspace(workspace.id).order_by('display_order')
        self.assertEqual([a.name for a in accounts], ['Main', 'Euro Jar', 'Credit Stash'])
        by_name = {a.name: a for a in accounts}
        for account in by_name.values():
            self.assertEqual(account.opening_balance, Decimal('0.00'))
        self.assertEqual(by_name['Main'].type, AccountType.BANK)
        self.assertEqual(by_name['Euro Jar'].type, AccountType.CASH)
        self.assertEqual(by_name['Main'].currency.code, 'PLN')
        self.assertEqual(by_name['Euro Jar'].currency.code, 'EUR')
        self.assertEqual(by_name['Credit Stash'].currency.code, 'CRP')
        self.assertEqual(by_name['Main'].icon, 'landmark')
        self.assertEqual(by_name['Main'].color, 'blue')

    def test_copies_per_currency_default_flags(self):
        workspace = self.copy_workspace()

        copied_main = Account.objects.get(workspace=workspace, name='Main')
        self.assertTrue(copied_main.is_default_for_currency)
        # The one-default-per-currency invariant survives: exactly one
        # default per copied currency.
        for currency_code in ('PLN', 'EUR', 'CRP'):
            defaults = Account.objects.for_workspace(workspace.id).filter(
                currency__code=currency_code, is_default_for_currency=True
            )
            self.assertEqual(defaults.count(), 1 if currency_code == 'PLN' else 0)

    def test_enables_source_currencies_in_order_custom_replicated(self):
        workspace = self.copy_workspace()

        self.assertEqual(
            [c.code for c in CurrencyCatalogService.list_enabled(workspace.id)],
            ['PLN', 'EUR', 'CRP'],
        )
        # The custom row is replicated workspace-owned in the target, so
        # it resolves there instead of 404ing as unknown.
        replicated = Currency.objects.get(workspace=workspace, code='CRP')
        self.assertTrue(replicated.is_custom)
        self.assertEqual(replicated.name, 'Credits')
        self.assertEqual(replicated.symbol, 'CR')

    def test_copy_ignores_currency_arguments(self):
        """The source's currency set wins; a passed currency_codes list is
        not honoured on the copy branch (the create form sends none)."""
        workspace = self.copy_workspace(currency_codes=['USD'])

        self.assertEqual(
            [c.code for c in CurrencyCatalogService.list_enabled(workspace.id)],
            ['PLN', 'EUR', 'CRP'],
        )

    def test_archived_source_accounts_are_not_copied(self):
        workspace = self.copy_workspace()

        self.assertFalse(Account.objects.filter(workspace=workspace, name='Old Archived').exists())

    def test_icon_and_color_still_applied(self):
        """Appearance keys are honoured as on the default path (the copy
        changes the fixtures, not the workspace row's appearance)."""
        workspace = self.copy_workspace(icon='home', color='violet')

        self.assertEqual(workspace.icon, 'home')
        self.assertEqual(workspace.color, 'violet')


class TestWorkspaceCopyExcludesMoneyRecords(WorkspaceCopyTestBase):
    """No money records cross the copy: transactions, transfers, planned
    items and recurring rules stay behind."""

    def test_no_money_records_copied(self):
        today = timezone.now().date()
        TransactionFactory(
            account=self.main_account,
            workspace=self.source,
            amount=Decimal('50.00'),
            type='expense',
            date=today,
        )
        TransferFactory(from_account=self.main_account, to_account=self.eur_account)
        PlannedTransactionFactory(account=self.main_account, workspace=self.source, planned_date=today)
        RecurringTransactionFactory(account=self.main_account, workspace=self.source)
        self.assertTrue(Transaction.objects.for_workspace(self.source.id).exists())

        workspace = self.copy_workspace()

        self.assertFalse(Transaction.objects.for_workspace(workspace.id).exists())
        self.assertFalse(Transfer.objects.for_workspace(workspace.id).exists())
        self.assertFalse(PlannedTransaction.objects.for_workspace(workspace.id).exists())
        self.assertFalse(RecurringTransaction.objects.for_workspace(workspace.id).exists())
        # ...and the source keeps its records.
        self.assertTrue(Transaction.objects.for_workspace(self.source.id).exists())


class TestWorkspaceCopyAuthorization(WorkspaceCopyTestBase):
    """Membership is the gate: unknown id and non-member answer the same
    404, and a rejected copy leaves nothing behind."""

    def test_non_member_of_source_raises_workspace_not_found(self):
        outsider = UserFactory()
        with self.assertRaises(WorkspaceNotFoundError):
            WorkspaceService.create_workspace(user=outsider, name='Sneaky Copy', copy_from_workspace_id=self.source.id)
        # The atomic block rolled back: no workspace was created.
        self.assertFalse(Workspace.objects.filter(name='Sneaky Copy').exists())

    def test_unknown_source_id_raises_workspace_not_found(self):
        with self.assertRaises(WorkspaceNotFoundError):
            WorkspaceService.create_workspace(user=self.user, name='Copy', copy_from_workspace_id=999999)
        self.assertFalse(Workspace.objects.filter(name='Copy').exists())


class TestWorkspaceCopySwitchTo(WorkspaceCopyTestBase):
    """switch_to (D83) is honoured on the copy branch as on the default one."""

    def test_switch_to_true_sets_current_workspace(self):
        self.user.current_workspace = self.source
        self.user.save(update_fields=['current_workspace'])

        workspace = self.copy_workspace()

        self.user.refresh_from_db()
        self.assertEqual(self.user.current_workspace_id, workspace.id)

    def test_switch_to_false_keeps_current_workspace(self):
        self.user.current_workspace = self.source
        self.user.save(update_fields=['current_workspace'])

        workspace = self.copy_workspace(switch_to=False)

        self.user.refresh_from_db()
        self.assertEqual(self.user.current_workspace_id, self.source.id)
        # The copy itself is complete despite not switching.
        self.assertEqual(Budget.objects.for_workspace(workspace.id).count(), 2)


class TestCreateWorkspaceCopyEndpoint(APIClientMixin, TestCase):
    """POST /api/workspaces threads copy_from_workspace_id through."""

    def setUp(self):
        APIClientMixin.setUp(self)
        self.user = UserFactory()
        self.auth_token = create_access_token(self.user)
        self.source = WorkspaceFactory(name='Source Workspace')
        WorkspaceMemberFactory(workspace=self.source, user=self.user, role='owner')
        pln = CurrencyCatalogService.enable(self.user, self.source.id, 'PLN')
        budget = BudgetFactory(workspace=self.source, name='Main Plan')
        food = CategoryFactory(budget=budget, name='Food')
        period = PeriodFactory(budget=budget)
        CategoryBudget.objects.create(
            period=period,
            workspace=self.source,
            category=food,
            currency=pln,
            amount=Decimal('500.00'),
        )

    def auth_headers(self):
        return {'HTTP_AUTHORIZATION': f'Bearer {self.auth_token}'}

    def test_copy_payload_creates_workspace_with_copied_structure(self):
        data = self.post(
            '/api/workspaces',
            {'name': 'Copied', 'copy_from_workspace_id': self.source.id},
            **self.auth_headers(),
        )
        self.assertStatus(201)
        self.assertEqual(data['name'], 'Copied')
        self.assertEqual(data['user_role'], 'owner')

        workspace = Workspace.objects.get(id=data['id'])
        self.assertEqual(
            list(Budget.objects.for_workspace(workspace.id).values_list('name', flat=True)),
            ['Main Plan'],
        )
        self.assertFalse(Budget.objects.filter(workspace=workspace, name='General').exists())

    def test_copy_field_omitted_creates_starter_workspace(self):
        """Backward compat: without the field the starter fixtures apply
        exactly as before."""
        data = self.post('/api/workspaces', {'name': 'Plain'}, **self.auth_headers())
        self.assertStatus(201)

        workspace = Workspace.objects.get(id=data['id'])
        self.assertTrue(Account.objects.filter(workspace=workspace, name='Main').exists())
        self.assertTrue(Budget.objects.filter(workspace=workspace, name='General').exists())

    def test_copy_from_non_member_returns_404(self):
        outsider = UserFactory()
        token = create_access_token(outsider)
        data = self.post(
            '/api/workspaces',
            {'name': 'Sneaky Copy', 'copy_from_workspace_id': self.source.id},
            HTTP_AUTHORIZATION=f'Bearer {token}',
        )
        self.assertStatus(404)
        self.assertEqual(data['code'], 'workspace_not_found')
        self.assertFalse(Workspace.objects.filter(name='Sneaky Copy').exists())

    def test_copy_from_unknown_id_returns_404(self):
        data = self.post(
            '/api/workspaces',
            {'name': 'Copied', 'copy_from_workspace_id': 999999},
            **self.auth_headers(),
        )
        self.assertStatus(404)
        self.assertEqual(data['code'], 'workspace_not_found')
        self.assertFalse(Workspace.objects.filter(name='Copied').exists())
