"""Business logic for the transfers app."""

from decimal import Decimal

from django.db import transaction as db_transaction
from django.db.models import Max, Q, Sum
from django.db.models.functions import Coalesce

from accounts.exceptions import AccountNotFoundError
from accounts.models import Account
from accounts.services import AccountService
from core.schemas.pagination import DEFAULT_PAGE_SIZE, paginate_queryset
from planned_transactions.models import PlannedTransaction
from transfers.exceptions import (
    TransferAccountArchivedError,
    TransferAccountsEqualError,
    TransferAmountsMismatchError,
    TransferBetweenWorkspacesError,
    TransferNotFoundError,
    TransferOtherWorkspaceAccessError,
    TransferToAmountRequiredError,
)
from transfers.models import Transfer
from transfers.schemas import TransferBetweenCreate, TransferBetweenUpdate, TransferCreate
from workspaces.models import WRITE_ROLES, WorkspaceMember

# Everything a transfer response reads, the other half included.
_RESPONSE_RELATIONS = (
    'from_account__currency',
    'to_account__currency',
    'linked_transfer__workspace',
    'linked_transfer__from_account__currency',
    'linked_transfer__to_account__currency',
)


class TransferService:
    @staticmethod
    def for_viewer(user, transfers: 'list[Transfer]') -> 'list[Transfer]':
        """Fill in what this user may see and change of the halves in other workspaces."""
        linked = [transfer for transfer in transfers if transfer.linked_transfer_id]
        if linked:
            roles = dict(
                WorkspaceMember.objects.filter(
                    user=user, workspace_id__in={transfer.linked_transfer.workspace_id for transfer in linked}
                ).values_list('workspace_id', 'role')
            )
            for transfer in linked:
                role = roles.get(transfer.linked_transfer.workspace_id)
                transfer.visible_link = transfer.linked_transfer if role else None
                transfer.locked = role not in WRITE_ROLES
        return transfers

    @staticmethod
    def _settle_amounts(data, same_currency: bool) -> None:
        """One currency: both amounts are equal, the second defaults to the first. Two: both are required."""
        if same_currency:
            if data.to_amount is None:
                data.to_amount = data.from_amount
            elif data.to_amount != data.from_amount:
                raise TransferAmountsMismatchError()
        elif data.to_amount is None:
            raise TransferToAmountRequiredError()

    @staticmethod
    def _validate(
        workspace_id: int, data: TransferCreate, allow_archived: bool = False
    ) -> tuple[Account | None, Account | None]:
        """Resolve and validate the accounts; normalize to_amount and the person's name.

        Returns (from_account, to_account), None for the side of a person.
        Mutates data: to_amount when it can be defaulted, counterparty to the
        spelling already in use, so "mom" and "Mom" stay one person.
        allow_archived permits editing a transfer whose accounts were archived
        after the fact - retargeting to an archived account is rejected by the
        caller comparing account ids.
        """
        if data.from_account_id == data.to_account_id:
            raise TransferAccountsEqualError()

        from_account, to_account = (
            AccountService.get(account_id, workspace_id) if account_id is not None else None
            for account_id in (data.from_account_id, data.to_account_id)
        )
        accounts = [account for account in (from_account, to_account) if account]

        if not allow_archived and any(account.is_archived for account in accounts):
            raise TransferAccountArchivedError()

        if data.counterparty:
            known = (
                Transfer.objects.for_workspace(workspace_id)
                .filter(counterparty__iexact=data.counterparty)
                .order_by('-id')
                .values_list('counterparty', flat=True)
                .first()
            )
            data.counterparty = known or data.counterparty

        TransferService._settle_amounts(data, accounts[0].currency_id == accounts[-1].currency_id)
        return from_account, to_account

    @staticmethod
    def get(user, transfer_id: int, workspace_id: int) -> Transfer:
        """Get a transfer as this user sees it and verify it belongs to the workspace."""
        transfer = (
            Transfer.objects.select_related(*_RESPONSE_RELATIONS)
            .prefetch_related('planned_transactions')
            .for_workspace(workspace_id)
            .filter(id=transfer_id)
            .first()
        )
        if not transfer:
            raise TransferNotFoundError()
        return TransferService.for_viewer(user, [transfer])[0]

    @staticmethod
    def list(
        user,
        workspace_id: int,
        date_from=None,
        date_to=None,
        account_id: int | None = None,
        counterparty: str | None = None,
        page: int = 1,
        page_size: int = DEFAULT_PAGE_SIZE,
    ) -> dict:
        """List transfers, optionally filtered by date range, account (either side) and person."""
        queryset = (
            Transfer.objects.for_workspace(workspace_id)
            .select_related(*_RESPONSE_RELATIONS)
            .prefetch_related('planned_transactions')
        )

        if date_from:
            queryset = queryset.filter(date__gte=date_from)
        if date_to:
            queryset = queryset.filter(date__lte=date_to)
        if account_id:
            queryset = queryset.filter(Q(from_account_id=account_id) | Q(to_account_id=account_id))

        if counterparty:
            queryset = queryset.filter(counterparty__iexact=counterparty)

        queryset = queryset.order_by('-date', '-id')

        items, total, page, page_size, total_pages = paginate_queryset(queryset, page, page_size)
        return {
            'items': TransferService.for_viewer(user, items),
            'total': total,
            'page': page,
            'page_size': page_size,
            'total_pages': total_pages,
        }

    @staticmethod
    def people(workspace_id: int) -> 'list[dict]':
        """Everyone money was sent to or received from, the latest first, one row per currency."""
        rows = (
            Transfer.objects.for_workspace(workspace_id)
            .exclude(counterparty='')
            .values(
                'counterparty', currency_code=Coalesce('from_account__currency__code', 'to_account__currency__code')
            )
            .annotate(
                sent=Sum('from_amount', filter=Q(to_account__isnull=True)),
                received=Sum('to_amount', filter=Q(from_account__isnull=True)),
                last_date=Max('date'),
            )
            .order_by('-last_date', 'counterparty', 'currency_code')
        )
        return [
            {
                'name': row['counterparty'],
                'currency_code': row['currency_code'],
                'sent': row['sent'] or Decimal('0.00'),
                'received': row['received'] or Decimal('0.00'),
                'last_date': row['last_date'],
            }
            for row in rows
        ]

    @staticmethod
    @db_transaction.atomic
    def create(user, workspace_id: int, data: TransferCreate) -> Transfer:
        """Create a transfer between two active accounts, or between one and a person."""
        from_account, to_account = TransferService._validate(workspace_id, data)

        return Transfer.objects.create(
            workspace_id=workspace_id,
            from_account=from_account,
            to_account=to_account,
            from_amount=data.from_amount,
            to_amount=data.to_amount,
            counterparty=data.counterparty,
            date=data.date,
            description=data.description,
            created_by=user,
            updated_by=user,
        )

    @staticmethod
    @db_transaction.atomic
    def update(user, workspace_id: int, transfer_id: int, data: TransferCreate) -> Transfer:
        """Fully replace a transfer.

        Editing a transfer whose accounts were archived since is allowed, but
        retargeting either side to an archived account is rejected.
        """
        transfer = TransferService.get(user, transfer_id, workspace_id)
        if transfer.is_cross_workspace:
            raise TransferBetweenWorkspacesError()

        from_account, to_account = TransferService._validate(workspace_id, data, allow_archived=True)
        for new_account, current_id in ((from_account, transfer.from_account_id), (to_account, transfer.to_account_id)):
            if new_account and new_account.id != current_id and new_account.is_archived:
                raise TransferAccountArchivedError()

        transfer.from_account = from_account
        transfer.to_account = to_account
        transfer.from_amount = data.from_amount
        transfer.to_amount = data.to_amount
        transfer.counterparty = data.counterparty
        transfer.date = data.date
        transfer.description = data.description
        transfer.updated_by = user
        transfer.save()
        return transfer

    @staticmethod
    @db_transaction.atomic
    def delete(user, workspace_id: int, transfer_id: int) -> None:
        """Delete a transfer. Balances are computed, so nothing else to revert.

        Between workspaces both halves go, unless the user cannot write in
        the other one: its half then stays and is no longer linked. A planned
        transfer it paid waits to be paid again.
        """
        # Locked before the transfer goes: afterwards nothing links to it.
        plans = list(
            PlannedTransaction.objects.for_workspace(workspace_id)
            .select_for_update()
            .filter(transfer_id=transfer_id)
            .order_by('id')
        )
        for planned in plans:
            planned.status = 'pending'
            planned.payment_date = planned.payment_amount = planned.transfer_id = None
            planned.save(update_fields=['status', 'payment_date', 'payment_amount', 'transfer', 'updated_at'])
        transfer = TransferService.get(user, transfer_id, workspace_id)
        ids = [transfer.id]
        if transfer.linked_transfer_id and not transfer.locked:
            ids.append(transfer.linked_transfer_id)
        Transfer.objects.filter(id__in=ids).delete()

    @staticmethod
    def destinations(user, workspace_id: int):
        """Active accounts in the user's other workspaces where they may record money."""
        return (
            Account.objects.filter(
                is_archived=False, workspace__members__user=user, workspace__members__role__in=WRITE_ROLES
            )
            .exclude(workspace_id=workspace_id)
            .select_related('workspace', 'currency')
            .order_by('workspace__name', 'workspace_id', 'display_order', 'name')
        )

    @staticmethod
    @db_transaction.atomic
    def create_between(user, workspace_id: int, data: TransferBetweenCreate) -> Transfer:
        """Move money to another workspace: one row in each, linked. Returns the row of this one."""
        from_account = AccountService.get(data.from_account_id, workspace_id)
        if from_account.is_archived:
            raise TransferAccountArchivedError()
        to_account = TransferService.destinations(user, workspace_id).filter(id=data.to_account_id).first()
        if not to_account:
            raise AccountNotFoundError()
        TransferService._settle_amounts(data, from_account.currency_id == to_account.currency_id)

        shared = {
            'is_cross_workspace': True,
            'date': data.date,
            'description': data.description,
            'created_by': user,
            'updated_by': user,
        }
        sent = Transfer.objects.create(
            workspace_id=workspace_id,
            from_account=from_account,
            from_amount=data.from_amount,
            to_amount=data.from_amount,
            **shared,
        )
        received = Transfer.objects.create(
            workspace_id=to_account.workspace_id,
            to_account=to_account,
            from_amount=data.to_amount,
            to_amount=data.to_amount,
            linked_transfer=sent,
            **shared,
        )
        sent.linked_transfer = received
        sent.save(update_fields=['linked_transfer'])
        return TransferService.get(user, sent.id, workspace_id)

    @staticmethod
    @db_transaction.atomic
    def update_between(user, workspace_id: int, transfer_id: int, data: TransferBetweenUpdate) -> Transfer:
        """Change the date, description or amounts on both halves of a transfer between workspaces."""
        # Both rows are locked first, in one order, so two edits cannot leave the halves different.
        halves = Q(id=transfer_id, workspace_id=workspace_id) | Q(
            linked_transfer__id=transfer_id, linked_transfer__workspace_id=workspace_id
        )
        list(Transfer.objects.filter(halves).order_by('id').select_for_update(of=('self',)))
        transfer = TransferService.get(user, transfer_id, workspace_id)
        if not transfer.is_cross_workspace:
            raise TransferNotFoundError()
        if transfer.locked:
            raise TransferOtherWorkspaceAccessError()

        rows = [row for row in (transfer, transfer.linked_transfer) if row]
        amounts = {'from': data.from_amount, 'to': data.to_amount}
        # With one currency, or with one half left, there is one amount.
        if len({row.own_account.currency_id for row in rows}) == 1:
            given = {amount for amount in amounts.values() if amount is not None}
            if len(given) > 1:
                raise TransferAmountsMismatchError()
            amounts = dict.fromkeys(amounts, next(iter(given), None))

        for row in rows:
            amount = amounts['from' if row.from_account else 'to']
            if amount is not None:
                row.from_amount = row.to_amount = amount
            if data.date is not None:
                row.date = data.date
            if data.description is not None:
                row.description = data.description
            row.updated_by = user
            row.save()
        return transfer
