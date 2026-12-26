"""Business logic for the accounts app."""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from django.db import transaction as db_transaction
from django.db.models import Case, DecimalField, F, ProtectedError, Q, Sum, When
from django.utils import timezone

from accounts.exceptions import (
    AccountArchivedDefaultError,
    AccountCurrencyImmutableError,
    AccountDuplicateNameError,
    AccountInUseError,
    AccountNotFoundError,
    AccountOrderMismatchError,
)
from accounts.models import Account
from accounts.schemas import AccountArchive, AccountCreate, AccountOrderIn, AccountUpdate
from currencies.services import CurrencyCatalogService
from transactions.models import Transaction
from transfers.models import Transfer

# What a transaction does to its account: spending takes, income gives, an
# adjustment carries its own sign.
SIGNED_AMOUNT = Case(
    When(type='expense', then=-F('amount')),
    default=F('amount'),
    output_field=DecimalField(max_digits=15, decimal_places=2),
)


@dataclass(frozen=True)
class AccountFigures:
    """An account's money today, and what records dated later will change."""

    balance: Decimal
    reserved: Decimal
    incoming: Decimal

    @property
    def available(self) -> Decimal:
        """What is free to use: money still to come is not counted."""
        return self.balance - self.reserved


class AccountService:
    @staticmethod
    def _record_count(account: Account) -> int:
        """Count financial records referencing this account."""
        return (
            account.transactions.count()
            + account.planned_transactions.count()
            + account.recurring_transactions.count()
            + account.plannedtransaction_transfers.count()
            + account.recurringtransaction_transfers.count()
            + account.transfers_in.count()
            + account.transfers_out.count()
        )

    @staticmethod
    def figures(accounts: Iterable[Account]) -> dict[int, AccountFigures]:
        """What each account holds today, and what its future records already claim.

        A record dated after today has not moved money yet, so it is not part
        of the balance: money going out is `reserved`, money coming in is
        `incoming`. Three queries, however many accounts.
        """
        accounts = {account.id: account for account in accounts}
        today = timezone.localdate()
        done, later = Q(date__lte=today), Q(date__gt=today)
        balance = {account.id: account.opening_balance for account in accounts.values()}
        reserved = dict.fromkeys(accounts, Decimal('0.00'))
        incoming = dict.fromkeys(accounts, Decimal('0.00'))

        transactions = (
            Transaction.objects.filter(account_id__in=accounts)
            .annotate(effect=SIGNED_AMOUNT)
            .values('account_id')
            .annotate(
                moved=Sum('effect', filter=done),
                claimed=Sum('effect', filter=later & Q(effect__lt=0)),
                expected=Sum('effect', filter=later & Q(effect__gt=0)),
            )
            .order_by('account_id')
        )
        for row in transactions:
            balance[row['account_id']] += row['moved'] or 0
            reserved[row['account_id']] -= row['claimed'] or 0
            incoming[row['account_id']] += row['expected'] or 0
        received = (
            Transfer.objects.filter(to_account_id__in=accounts)
            .values('to_account_id')
            .annotate(moved=Sum('to_amount', filter=done), expected=Sum('to_amount', filter=later))
            .order_by('to_account_id')
        )
        for row in received:
            balance[row['to_account_id']] += row['moved'] or 0
            incoming[row['to_account_id']] += row['expected'] or 0
        sent = (
            Transfer.objects.filter(from_account_id__in=accounts)
            .values('from_account_id')
            .annotate(moved=Sum('from_amount', filter=done), claimed=Sum('from_amount', filter=later))
            .order_by('from_account_id')
        )
        for row in sent:
            balance[row['from_account_id']] -= row['moved'] or 0
            reserved[row['from_account_id']] += row['claimed'] or 0

        return {id_: AccountFigures(balance[id_], reserved[id_], incoming[id_]) for id_ in accounts}

    @staticmethod
    def list(workspace_id: int, include_archived: bool = False) -> list[Account]:
        """List accounts in a workspace, archived ones only on request."""
        queryset = Account.objects.for_workspace(workspace_id).select_related('currency')
        if not include_archived:
            queryset = queryset.filter(is_archived=False)
        return list(queryset)

    @staticmethod
    def get(account_id: int, workspace_id: int) -> Account:
        """Get an account by ID within a workspace."""
        account = Account.objects.for_workspace(workspace_id).select_related('currency').filter(id=account_id).first()
        if not account:
            raise AccountNotFoundError()
        return account

    @staticmethod
    @db_transaction.atomic
    def create(user, workspace_id: int, data: AccountCreate) -> Account:
        """Create a new account in an enabled currency."""
        if Account.objects.for_workspace(workspace_id).filter(name__iexact=data.name).exists():
            raise AccountDuplicateNameError()

        currency = CurrencyCatalogService.get_enabled(workspace_id, data.currency_code)

        # Enforce the one-default-per-(workspace, currency) rule at the service
        # level so a well-behaved client never hits the partial unique
        # constraint (one_default_account_per_currency). No id yet → clear all.
        # Automatic default: the FIRST account in a currency becomes its
        # default even when the client did not ask; with an existing default
        # holder, only an explicit ask takes the flag over.
        currency_has_default = (
            Account.objects.for_workspace(workspace_id).filter(currency=currency, is_default_for_currency=True).exists()
        )
        becomes_default = data.is_default_for_currency or not currency_has_default
        if becomes_default:
            Account.objects.for_workspace(workspace_id).filter(currency=currency, is_default_for_currency=True).update(
                is_default_for_currency=False
            )

        return Account.objects.create(
            workspace_id=workspace_id,
            name=data.name,
            type=data.type,
            currency=currency,
            opening_balance=data.opening_balance,
            display_order=data.display_order,
            is_default_for_currency=becomes_default,
            color=data.color,
            icon=data.icon,
            note=data.note,
            exclude_from_totals=data.exclude_from_totals,
            created_by=user,
            updated_by=user,
        )

    @staticmethod
    @db_transaction.atomic
    def update(user, workspace_id: int, account_id: int, data: AccountUpdate) -> Account:
        """Update an account. Currency is immutable after creation."""
        account = AccountService.get(account_id, workspace_id)

        if data.currency_code is not None and data.currency_code != account.currency.code:
            raise AccountCurrencyImmutableError()

        if (
            data.name is not None
            and data.name != account.name
            and Account.objects.for_workspace(workspace_id)
            .filter(name__iexact=data.name)
            .exclude(id=account_id)
            .exists()
        ):
            raise AccountDuplicateNameError()

        update_data = data.model_dump(exclude_unset=True)
        update_data.pop('currency_code', None)

        # If the client explicitly set this account as the default for its
        # currency, clear any *other* default in that currency first (currency is
        # immutable, so account.currency is the right filter). Then the setattr
        # loop below sets this account's flag to True and save() persists it.
        # Switching the flag off hands it over after the save (_ensure_default).
        if update_data.get('is_default_for_currency') is True:
            if account.is_archived:
                raise AccountArchivedDefaultError()
            Account.objects.for_workspace(workspace_id).filter(
                currency=account.currency, is_default_for_currency=True
            ).exclude(id=account_id).update(is_default_for_currency=False)

        for field, value in update_data.items():
            setattr(account, field, value)

        account.updated_by = user
        account.save()
        if update_data.get('is_default_for_currency') is False:
            if AccountService._ensure_default(workspace_id, account.currency, last_choice=account) == account:
                account.is_default_for_currency = True
        return account

    @staticmethod
    def _ensure_default(workspace_id: int, currency, last_choice: Account | None = None) -> Account | None:
        """Give the currency a default account when it has active accounts but no default.

        The first active account by (display_order, name) gets the flag;
        `last_choice` only when there is no other. Returns the promoted
        account, None when nothing changed.
        """
        active = Account.objects.for_workspace(workspace_id).filter(currency=currency, is_archived=False)
        if active.filter(is_default_for_currency=True).exists():
            return None
        ranked = list(active.order_by('display_order', 'name'))
        successor = next((account for account in ranked if account != last_choice), None) or next(iter(ranked), None)
        if successor:
            # Same queryset-update discipline as every flag write in this
            # service (the create/update pre-clears): no audit stamp.
            Account.objects.for_workspace(workspace_id).filter(id=successor.id).update(is_default_for_currency=True)
        return successor

    @staticmethod
    @db_transaction.atomic
    def set_archive_status(user, workspace_id: int, account_id: int, data: AccountArchive) -> Account:
        """Archive or unarchive an account. Archived accounts keep all history.

        Archiving the currency's default hands the flag to the first remaining
        ACTIVE account in the currency ordered by (display_order, name); the
        handover target rides back as the transient ``new_default_account_id``
        attribute on the returned instance (serialized by AccountArchiveOut,
        None when nothing was handed over). An unarchived account becomes the
        default only when its currency has none.

        Recurring rules on an archived account wait: the generator skips them.
        Unarchiving starts them again from today, without the payments that
        fell in between.
        """
        # Imported here: the planned transactions service imports this module.
        from planned_transactions.services import RecurringTransactionService

        account = AccountService.get(account_id, workspace_id)
        is_returning = account.is_archived and not data.is_archived
        account.is_archived = data.is_archived
        new_default_account_id = None
        if data.is_archived and account.is_default_for_currency:
            account.is_default_for_currency = False
            # Persist the clear BEFORE promoting the successor so the partial
            # unique constraint (one_default_account_per_currency) never sees
            # two True rows inside this atomic block. updated_at rides
            # update_fields: auto_now stamps only the listed fields.
            account.updated_by = user
            account.save(update_fields=['is_archived', 'is_default_for_currency', 'updated_by', 'updated_at'])
            successor = AccountService._ensure_default(workspace_id, account.currency)
            if successor:
                new_default_account_id = successor.id
        else:
            account.updated_by = user
            account.save()
        if is_returning:
            if AccountService._ensure_default(workspace_id, account.currency) == account:
                account.is_default_for_currency = True
            for rules in (account.recurring_transactions, account.recurringtransaction_transfers):
                RecurringTransactionService.skip_missed(rules.filter(is_active=True))
        account.new_default_account_id = new_default_account_id
        return account

    @staticmethod
    @db_transaction.atomic
    def delete(workspace_id: int, account_id: int) -> None:
        """Delete an account. Allowed only when it has no financial records."""
        account = AccountService.get(account_id, workspace_id)
        if AccountService._record_count(account) > 0:
            raise AccountInUseError()
        try:
            account.delete()
        except ProtectedError:
            # Safety net: a PROTECT relation the count missed (a future FK, or
            # a row created between the count and the delete) must surface as
            # the same domain 400, never as a server error.
            raise AccountInUseError()
        AccountService._ensure_default(workspace_id, account.currency)

    @staticmethod
    @db_transaction.atomic
    def reorder(user, workspace_id: int, data: AccountOrderIn) -> list[Account]:
        """Rewrite display_order for all ACTIVE accounts in the submitted order.

        The submitted ids must be a permutation of exactly the workspace's
        active accounts - anything else (missing, extra, foreign, duplicate)
        raises AccountOrderMismatchError before any row is touched. Empty
        submissions 422 at the schema; the duplicate check below keeps the
        same guard for direct service callers.
        """
        submitted = data.account_ids
        if len(submitted) != len(set(submitted)):
            raise AccountOrderMismatchError()

        # Lock every active row up front (id order, the house lock order),
        # then re-check the permutation against the locked set so a row
        # archived or deleted while we waited surfaces as the domain 400.
        active = list(
            Account.objects.for_workspace(workspace_id)
            .select_related('currency')
            .filter(is_archived=False)
            .order_by('id')
            .select_for_update()
        )
        if set(submitted) != {account.id for account in active}:
            raise AccountOrderMismatchError()

        position_by_id = {account_id: position for position, account_id in enumerate(submitted)}
        by_id = {account.id: account for account in active}
        moved = []
        for account in active:
            position = position_by_id[account.id]
            if account.display_order != position:
                account.display_order = position
                account.updated_by = user
                moved.append(account)
        if moved:
            # Same-set reorder: bulk_update, no row recreation.
            Account.objects.bulk_update(moved, ['display_order', 'updated_by'])
        return [by_id[account_id] for account_id in submitted]

    @staticmethod
    def later_movements(account_ids: Iterable[int], until: date) -> Iterable[tuple[int, date, Decimal]]:
        """(account, date, signed amount) of the records dated after today, up to `until`."""
        account_ids = [*account_ids]
        dates = Q(date__gt=timezone.localdate(), date__lte=until)
        yield from (
            Transaction.objects.filter(dates, account_id__in=account_ids)
            .annotate(effect=SIGNED_AMOUNT)
            .values_list('account_id', 'date', 'effect')
        )
        yield from Transfer.objects.filter(dates, to_account_id__in=account_ids).values_list(
            'to_account_id', 'date', 'to_amount'
        )
        for account_id, on, amount in Transfer.objects.filter(dates, from_account_id__in=account_ids).values_list(
            'from_account_id', 'date', 'from_amount'
        ):
            yield account_id, on, -amount

    @staticmethod
    def balance(account: Account) -> Decimal:
        """What the account holds today: opening balance plus every record up to today."""
        return AccountService.figures([account])[account.id].balance

    @staticmethod
    def usage(account_id: int, workspace_id: int) -> dict:
        """Usage census for one account: per-type record counts plus balance.

        ``can_delete`` derives from the same five-count sum the delete guard
        enforces (_record_count), so the preview can never disagree with the
        actual delete. The balance is NOT part of it - an account holding
        money is archived, not undeletable.
        """
        account = AccountService.get(account_id, workspace_id)
        return {
            'account_id': account.id,
            'transaction_count': account.transactions.count(),
            'transfer_in_count': account.transfers_in.count(),
            'transfer_out_count': account.transfers_out.count(),
            'planned_count': account.planned_transactions.count() + account.plannedtransaction_transfers.count(),
            'recurring_count': (
                account.recurring_transactions.count() + account.recurringtransaction_transfers.count()
            ),
            'currency_code': account.currency.code,
            'balance': AccountService.balance(account),
            'can_delete': AccountService._record_count(account) == 0,
        }
