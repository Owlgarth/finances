"""Business logic for the currencies app."""

from django.db import transaction as db_transaction
from django.db.models import Count, Max, Q, QuerySet

from currencies.exceptions import (
    CurrencyInUseError,
    CurrencyNotEnabledError,
    CurrencyOrderMismatchError,
    DuplicateCurrencyError,
    LastCurrencyError,
    MainCurrencyHiddenError,
    UnknownCurrencyError,
)
from currencies.models import Currency, WorkspaceCurrency


class CurrencyCatalogService:
    @staticmethod
    def _next_position(workspace_id: int) -> int:
        """Position for a new enablement: append at the end (0 for a fresh workspace)."""
        current_max = WorkspaceCurrency.objects.filter(workspace_id=workspace_id).aggregate(Max('position'))[
            'position__max'
        ]
        return 0 if current_max is None else current_max + 1

    @staticmethod
    def _reference_count(workspace_id: int, currency: Currency) -> dict[str, int]:
        """Count records in the workspace that reference this catalog currency, by type.

        Covers the PROTECT FKs whose references must block disable: accounts,
        category budgets, budget currency sets, planned transactions,
        transactions (own stored currency), and recurring rules. The
        transaction original-amount
        facet is deliberately NOT counted: it resolves against the whole
        catalog and never requires enablement (see the facet guard at the
        custom-row deletion site in disable()).
        """
        from accounts.models import Account
        from budgeting.models import BudgetCurrency, CategoryBudget
        from planned_transactions.models import PlannedTransaction, RecurringTransaction
        from transactions.models import Transaction

        return {
            'accounts': Account.objects.filter(workspace_id=workspace_id, currency=currency).count(),
            'category_budgets': CategoryBudget.objects.filter(workspace_id=workspace_id, currency=currency).count(),
            'budget_currencies': BudgetCurrency.objects.filter(
                budget__workspace_id=workspace_id, currency=currency
            ).count(),
            'planned_transactions': PlannedTransaction.objects.filter(
                workspace_id=workspace_id, currency=currency
            ).count(),
            'transactions': Transaction.objects.filter(workspace_id=workspace_id, currency=currency).count(),
            'recurring_rules': RecurringTransaction.objects.filter(
                workspace_id=workspace_id, currency=currency
            ).count(),
        }

    @staticmethod
    def _refill_empty_budget_sets(workspace_id: int, disabled: WorkspaceCurrency) -> None:
        """One-row fill for budgets the remove flag emptied (D68).

        Runs inside disable()'s atomic block, right after the flag's
        BudgetCurrency deletes: the removed currency may have been a
        budget's only member, and an empty set is the state D68 declares
        impossible (create-fill, update-422 and migration 0007 prevent it
        on every other path). The fill row is the post-removal main
        currency - the lowest-position enablement MINUS the row being
        disabled, whose currency is the one being removed and must never
        be re-inserted - created at position 0 (migration 0007's fill
        rule). disable()'s LastCurrencyError guard guarantees the
        candidate exists; the None early-return only covers the
        READ COMMITTED race, as the deletion guard below it does.
        Budgets keeping other rows are untouched: no rewrite, no
        renumbering. A blanket empty-set scan is fine - only this flag's
        deletes can empty a set post-migration.
        """
        from budgeting.models import Budget, BudgetCurrency

        empty_budgets = list(Budget.objects.filter(workspace_id=workspace_id, currencies__isnull=True))
        if not empty_budgets:
            return
        fill = (
            WorkspaceCurrency.objects.filter(workspace_id=workspace_id)
            .exclude(id=disabled.id)
            .select_related('currency')
            .order_by('position', 'id')
            .first()
        )
        if fill is None:
            return
        BudgetCurrency.objects.bulk_create(
            BudgetCurrency(budget=budget, currency=fill.currency, position=0) for budget in empty_budgets
        )

    @staticmethod
    def list_catalog(workspace_id: int) -> QuerySet[Currency]:
        """Global catalog plus this workspace's custom currencies, ordered by code."""
        return Currency.objects.filter(Q(workspace__isnull=True) | Q(workspace_id=workspace_id)).order_by('code')

    @staticmethod
    def list_public_catalog() -> QuerySet[Currency]:
        """Global ISO catalog only (D87), ordered by code.

        The unauthenticated public endpoint's read: never custom
        currencies - a custom row is workspace-owned, and no workspace
        exists on a caller-less request.
        """
        return Currency.objects.filter(workspace__isnull=True).order_by('code')

    @staticmethod
    def list_enabled_rows(workspace_id: int) -> list[WorkspaceCurrency]:
        """List the workspace's WorkspaceCurrency enablement rows in display order.

        The ordered rows behind list_enabled: endpoints that also need
        per-row enablement state (is_hidden) read it here in the same
        single query instead of a second per-currency lookup. Position 0
        is the workspace's primary currency (see list_enabled).
        """
        return list(
            WorkspaceCurrency.objects.filter(workspace_id=workspace_id)
            .select_related('currency')
            .order_by('position', 'id')
        )

    @staticmethod
    def list_enabled(workspace_id: int) -> list[Currency]:
        """List the currencies enabled for a workspace, in the workspace's order.

        Ordered by WorkspaceCurrency.position, id tiebreak (rows created
        before the column existed all share the default 0 - id keeps their
        insertion order). Position 0 is the workspace's primary currency:
        create_workspace enables it first, users reorder via
        set_enabled_order, and enable() appends at the end. The frontend
        consumes this order for every currency dropdown and derives its
        primary fallback from the first entry.
        """
        return [row.currency for row in CurrencyCatalogService.list_enabled_rows(workspace_id)]

    @staticmethod
    def usage(workspace_id: int, code: str) -> dict:
        """Usage summary for one enabled currency (D65).

        Counts mirror _reference_count plus the budgets whose currency set
        holds the code (with their names and ids - the remove sheet names
        them). 404 via get_enabled when the code is not enabled.
        """
        currency = CurrencyCatalogService.get_enabled(workspace_id, code)
        return CurrencyCatalogService.usage_by_currency(workspace_id, [currency])[currency.id]

    @staticmethod
    def usage_by_currency(workspace_id: int, currencies: list[Currency]) -> dict[int, dict]:
        """Usage summaries keyed by currency id, batched (D65/D66).

        One aggregate query per reference kind plus one budget join for the
        whole workspace - never per-currency queries, so the settings list
        renders usage lines from a single request. The six kinds and their
        filters are exactly _reference_count's; each summary adds budgets:
        the workspace budgets whose BudgetCurrency set holds the currency,
        in budget display order.
        """
        from accounts.models import Account
        from budgeting.models import Budget, BudgetCurrency, CategoryBudget
        from planned_transactions.models import PlannedTransaction, RecurringTransaction
        from transactions.models import Transaction

        summaries = {
            currency.id: {
                'accounts': 0,
                'category_budgets': 0,
                'budget_currencies': 0,
                'planned_transactions': 0,
                'transactions': 0,
                'recurring_rules': 0,
                'budgets': [],
            }
            for currency in currencies
        }
        if not summaries:
            return summaries

        currency_ids = list(summaries)
        counted = [
            ('accounts', Account, 'workspace_id'),
            ('category_budgets', CategoryBudget, 'workspace_id'),
            ('budget_currencies', BudgetCurrency, 'budget__workspace_id'),
            ('planned_transactions', PlannedTransaction, 'workspace_id'),
            ('transactions', Transaction, 'workspace_id'),
            ('recurring_rules', RecurringTransaction, 'workspace_id'),
        ]
        for kind, model, workspace_lookup in counted:
            rows = (
                model.objects.filter(**{workspace_lookup: workspace_id}, currency_id__in=currency_ids)
                .values('currency_id')
                .annotate(total=Count('id'))
                .order_by()  # Meta.ordering would split every row into its own group
            )
            for row in rows:
                summaries[row['currency_id']][kind] = row['total']

        budget_rows = (
            Budget.objects.filter(workspace_id=workspace_id, currencies__currency_id__in=currency_ids)
            .values('id', 'name', 'currencies__currency_id')
            .order_by('display_order', 'name', 'id')
        )
        for row in budget_rows:
            summaries[row['currencies__currency_id']]['budgets'].append({'id': row['id'], 'name': row['name']})
        return summaries

    @staticmethod
    def get_enabled(workspace_id: int, code: str) -> Currency:
        """Get an enabled currency by code, or raise CurrencyNotEnabledError."""
        enablement = (
            WorkspaceCurrency.objects.filter(workspace_id=workspace_id, currency__code=code)
            .select_related('currency')
            .first()
        )
        if not enablement:
            raise CurrencyNotEnabledError(code)
        return enablement.currency

    @staticmethod
    @db_transaction.atomic
    def enable(user, workspace_id: int, code: str) -> Currency:
        """Enable a catalog currency for a workspace (idempotent).

        New enablements append at the end of the workspace's currency
        order (position = max existing + 1; a fresh workspace starts at
        0, so create_workspace's sequential enables yield 0, 1, 2...).
        Enabling an already-enabled currency keeps its current position -
        get_or_create never overwrites the stored one.
        """
        global_row = Currency.objects.filter(workspace__isnull=True, code=code).first()
        currency = global_row or Currency.objects.filter(workspace_id=workspace_id, code=code).first()
        if not currency:
            raise UnknownCurrencyError(code)
        WorkspaceCurrency.objects.get_or_create(
            workspace_id=workspace_id,
            currency=currency,
            defaults={'position': CurrencyCatalogService._next_position(workspace_id)},
        )
        return currency

    @staticmethod
    @db_transaction.atomic
    def create_custom(user, workspace_id: int, code: str, name: str, symbol: str) -> Currency:
        """Create a workspace-owned custom currency and enable it.

        Storage and display are 2-decimal everywhere (every amount column is
        DecimalField(decimal_places=2); design/data-formatting.md pins
        "always exactly 2"), so custom currencies are created with
        decimals=2 - there is no decimals parameter. The global catalog's
        ISO decimals values (JPY=0 etc.) are seed data and stay untouched.
        """
        if Currency.objects.filter(workspace__isnull=True, code=code).exists():
            raise DuplicateCurrencyError(code)
        if Currency.objects.filter(workspace_id=workspace_id, code=code).exists():
            raise DuplicateCurrencyError(code)

        currency = Currency.objects.create(
            code=code,
            name=name,
            symbol=symbol,
            decimals=2,
            is_custom=True,
            workspace_id=workspace_id,
        )
        # Append at the end like any other new enablement - the model
        # default (0) would jump a fresh custom currency ahead of the
        # primary.
        WorkspaceCurrency.objects.create(
            workspace_id=workspace_id,
            currency=currency,
            position=CurrencyCatalogService._next_position(workspace_id),
        )
        return currency

    @staticmethod
    @db_transaction.atomic
    def disable(workspace_id: int, code: str, remove_from_budgets: bool = False) -> None:
        """Disable a currency for a workspace.

        Blocked when it is the last enabled currency or still referenced.
        Orphaned custom rows (no enablements left) are deleted with it.

        With remove_from_budgets the matching BudgetCurrency rows are
        deleted first, inside this same transaction - "still referenced"
        then means every non-budget-list reference is gone. Budgets the
        delete empties are refilled in the same block with one row - the
        post-removal main currency at position 0 (migration 0007's fill
        rule) - so the flag can never leave a budget with an empty
        currency set (D68); budgets keeping other rows are untouched. The
        flag never bypasses accounts, transactions, planned transactions,
        recurring rules, category budgets or the last-currency guard; a
        failed disable rolls the deletion and the refill back with the
        rest. Without the flag a budget-currency reference still blocks,
        unchanged.
        """
        enablement = (
            WorkspaceCurrency.objects.filter(workspace_id=workspace_id, currency__code=code)
            .select_related('currency')
            .first()
        )
        if not enablement:
            raise CurrencyNotEnabledError(code)

        if WorkspaceCurrency.objects.filter(workspace_id=workspace_id).count() <= 1:
            raise LastCurrencyError()

        currency = enablement.currency
        if remove_from_budgets:
            from budgeting.models import BudgetCurrency

            BudgetCurrency.objects.filter(budget__workspace_id=workspace_id, currency=currency).delete()
            CurrencyCatalogService._refill_empty_budget_sets(workspace_id, enablement)
        references = CurrencyCatalogService._reference_count(workspace_id, currency)
        if any(references.values()):
            raise CurrencyInUseError(code, references)

        # No renumbering after a disable: positions stay sparse. Ordering
        # compares positions and never assumes contiguity, gaps cost
        # nothing, and enable() appends at max+1 regardless of gaps -
        # renumbering would add writes to every disable and race
        # concurrent reorders for no observable benefit.
        enablement.delete()
        if currency.is_custom and not currency.enablements.exists():
            # PROTECT FKs that do not (or no longer) BLOCK disable still pin
            # the custom row: Transaction.original_currency (the facet) and
            # RecurringTransaction.currency. Rules are normally stopped by
            # the reference count above; this second check covers a rule
            # created between the count and the delete (READ COMMITTED
            # race) and any future FK the count misses - deleting a
            # referenced row would raise ProtectedError (a 500). A
            # referenced custom row is not orphaned - it stays in the
            # workspace catalog, re-enablable from the settings picker.
            from planned_transactions.models import RecurringTransaction
            from transactions.models import Transaction

            if (
                not Transaction.objects.filter(original_currency=currency).exists()
                and not RecurringTransaction.objects.filter(currency=currency).exists()
            ):
                currency.delete()

    @staticmethod
    @db_transaction.atomic
    def set_enabled_order(user, workspace_id: int, codes: list[str]) -> list[Currency]:
        """Rewrite the workspace's enabled-currency order from an explicit list.

        The payload must be exactly the currently-enabled set: same
        members, no duplicates, any order. Validation raises before any
        write, so a bad payload can never disturb the existing order.
        Positions are rewritten 0..n-1 in one atomic block; after the
        rewrite, position 0 is the workspace's primary currency in every
        dropdown. No row locks: reorder is admin-rare and worst case
        last-write-wins; a stale concurrent append can duplicate a
        position, which the id tiebreak resolves deterministically.
        """
        rows = list(WorkspaceCurrency.objects.filter(workspace_id=workspace_id).select_related('currency'))
        row_by_code = {wc.currency.code: wc for wc in rows}
        if len(codes) != len(rows) or set(codes) != set(row_by_code):
            raise CurrencyOrderMismatchError()
        for position, code in enumerate(codes):
            row_by_code[code].position = position
        if codes:
            # Making a hidden currency main shows it first (D67): whichever
            # row lands at position 0 loses the hidden flag.
            row_by_code[codes[0]].is_hidden = False
        WorkspaceCurrency.objects.bulk_update(rows, ['position', 'is_hidden'])
        return CurrencyCatalogService.list_enabled(workspace_id)

    @staticmethod
    @db_transaction.atomic
    def set_hidden(user, workspace_id: int, code: str, is_hidden: bool) -> Currency:
        """Hide or un-hide an enabled currency (D67).

        Hiding changes NOTHING in the write paths: enablement membership
        (not visibility) is what validates record currencies, so a hidden
        currency's accounts, transactions, plans, rules and budgets keep
        working - hiding only removes it from what pickers offer for NEW
        records. The position-0 row (the workspace's main currency,
        first of the stored order) cannot be hidden; making a hidden
        currency main via set_enabled_order clears the flag there.
        Un-hiding any row is always allowed.
        """
        enablement = (
            WorkspaceCurrency.objects.filter(workspace_id=workspace_id, currency__code=code)
            .select_related('currency')
            .first()
        )
        if not enablement:
            raise CurrencyNotEnabledError(code)
        if is_hidden:
            primary = WorkspaceCurrency.objects.filter(workspace_id=workspace_id).first()
            if primary is not None and primary.id == enablement.id:
                raise MainCurrencyHiddenError()
        enablement.is_hidden = is_hidden
        enablement.save(update_fields=['is_hidden'])
        return enablement.currency
