"""Business logic for the planned_transactions app."""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

from django.db import IntegrityError
from django.db import transaction as db_transaction
from django.db.models import Case, Count, F, Max, Q, Sum, Value, When, Window
from django.db.models.functions import Coalesce, RowNumber
from django.utils import timezone

from accounts.models import Account
from accounts.services import AccountService
from categories.models import Category
from common.enums import TotalsLabel
from common.idempotency import IDEMPOTENCY_TTL, create_with_idempotency
from core.schemas.pagination import DEFAULT_PAGE_SIZE, paginate_queryset
from currencies.models import Currency
from currencies.services import CurrencyCatalogService
from planned_transactions.exceptions import (
    CalendarRangeTooLongError,
    PlannedTransactionAccountArchivedError,
    PlannedTransactionAlreadyExecutedError,
    PlannedTransactionAmountRequiredError,
    PlannedTransactionCannotRevertError,
    PlannedTransactionCategoryNotFoundError,
    PlannedTransactionCurrencyMismatchError,
    PlannedTransactionCurrencyRequiredError,
    PlannedTransactionNotFoundError,
    PlannedTransactionPaidReadOnlyError,
    PlannedTransactionRestoreNotAllowedError,
    RecurringTransactionAdoptAlreadyLinkedError,
    RecurringTransactionAdoptNotAllowedError,
    RecurringTransactionAdoptNotPendingError,
    RecurringTransactionEndDateError,
    RecurringTransactionMaterializeAllLimitError,
    RecurringTransactionMaterializeAllWithoutEndDateError,
    RecurringTransactionNotFoundError,
)
from planned_transactions.models import PlannedTransaction, PlannedTransactionIdempotencyKey, RecurringTransaction
from planned_transactions.schemas import PlannedSides, PlannedTransactionCreate, RecurringTransactionCreate
from transactions.schemas import TransactionCreate
from transactions.services import TransactionService
from transfers.exceptions import TransferAccountsEqualError
from transfers.schemas import TransferCreate
from transfers.services import TransferService

# Upper bound on how many remaining occurrences a materialize_all rule may
# have between its generation seed and end_date. _validate_materialize_all
# counts them and rejects the rule past this cap on create and update; the
# GDPR import re-enters the same check and degrades a past-cap rule to a
# rolling rule instead (flag coerced to False with a report line), so one
# generate run can never materialize an unbounded number of rows.
MAX_MATERIALIZE_OCCURRENCES = 500

# Upper bound on the forecast query range, inclusive of both endpoints -
# two month views plus margin. RecurringTransactionService.forecast raises
# CalendarRangeTooLongError past it. The reports calendar endpoint
# enforces its own tighter 42-day grid cap
# (MAX_CALENDAR_RANGE_DAYS in reports/services.py) with the same
# inclusive-days formula and the same error, so a calendar request can
# never reach this one.
MAX_FORECAST_RANGE_DAYS = 62

# Scheduled-figure read-side math for PlannedTransaction aggregates, shared
# by the budget summary's per-category figures and top-level expected
# income (reports folds these rows into its response shapes). An executed
# plan books EFFECTIVE_AMOUNT - what was paid (payment_amount) when
# recorded, else as planned - mirroring the model's effective_amount
# property; a done plan paid on PAID_DATE - its transaction's date, else
# the recorded payment_date, else the planned date.
EFFECTIVE_AMOUNT = Coalesce('payment_amount', 'amount')
PAID_DATE = Coalesce('transaction__date', 'payment_date', 'planned_date')

# What a planned row books in a Sum, always in the plan's own currency:
# - done, paid in the plan's currency: the transaction's amount, so a later
#   edit of the transaction counts;
# - done, by a transfer: the same with the amount that left the account;
# - done, paid in another currency: the planned amount - the paid figure is
#   money of another currency and must never be added to this one;
# - done without a transaction or transfer (restored data): EFFECTIVE_AMOUNT;
# - pending or cancelled: the planned amount, even when a stale
#   payment_amount rides along.
# Every planned-amount sum in this module shares the expression so the
# figures cannot drift.
BOOKED_AMOUNT = Case(
    When(status='done', transaction__currency=F('currency'), then=F('transaction__amount')),
    When(status='done', transfer__from_account__currency=F('currency'), then=F('transfer__from_amount')),
    When(status='done', transaction__isnull=True, transfer__isnull=True, then=EFFECTIVE_AMOUNT),
    default=F('amount'),
)

# What a response reads off a planned item, the record that paid it included.
_RESPONSE_RELATIONS = (
    'account',
    'to_account__currency',
    'category',
    'currency',
    'transaction__account',
    'transaction__currency',
    'transaction__category',
    'transfer__from_account__currency',
)


class PlannedTransactionService:
    @staticmethod
    def _resolve_account(workspace_id: int, account_id: int | None, stored_id: int | None = None) -> Account | None:
        """Resolve the explicitly-set account; None means an account-less plan.

        There is no single-active-account default: an omitted account_id IS
        the account-less request. An archived account raises, except the one
        the edited row already has (`stored_id`).
        """
        if account_id is None:
            return None
        account = AccountService.get(account_id, workspace_id)
        if account.is_archived and account.id != stored_id:
            raise PlannedTransactionAccountArchivedError()
        return account

    @staticmethod
    def _transfer_side(data: PlannedSides, workspace_id: int, stored_id: int | None = None) -> dict:
        """The fields that say where a transfer goes, the account checked like the one it leaves."""
        return {
            'to_account': PlannedTransactionService._resolve_account(workspace_id, data.to_account_id, stored_id),
            'counterparty': data.counterparty,
        }

    @staticmethod
    def _resolve_currency(workspace_id: int, account: Account | None, currency_code: str | None) -> Currency:
        """Resolve the plan's own stored currency.

        With an account set, the plan books in the account's currency: derived
        from the account when currency_code is omitted, mismatch raises 400.
        The plain code comparison is exact - an account's currency is always
        enabled (accounts block currency disable), so no get_enabled lookup is
        needed on this branch. Without an account, currency_code is required
        and must be enabled for the workspace (404 otherwise).
        """
        if account is not None:
            if currency_code is not None and currency_code != account.currency.code:
                raise PlannedTransactionCurrencyMismatchError()
            return account.currency
        if currency_code is None:
            raise PlannedTransactionCurrencyRequiredError()
        return CurrencyCatalogService.get_enabled(workspace_id, currency_code)

    @staticmethod
    def _validate_category(category_id: int | None, workspace_id: int, stored_id: int | None = None) -> None:
        """Raise if the category is missing, in another workspace, or archived.

        An archived category stays valid on the row that already has it
        (`stored_id`): only choosing it anew is refused.
        """
        if not category_id:
            return
        category = Category.objects.for_workspace(workspace_id).filter(id=category_id).first()
        if not category or (category.is_archived and category.id != stored_id):
            raise PlannedTransactionCategoryNotFoundError()

    @staticmethod
    def _build_filtered_queryset(
        workspace_id: int,
        status: str | None = None,
        account_id: list | None = None,
        start_date: date | None = None,
        end_date: date | None = None,
        type: list | None = None,
        category_id: list | None = None,
        budget_id: list | None = None,
        currency_code: list | None = None,
        search: str | None = None,
        amount_gte: Decimal | None = None,
        amount_lte: Decimal | None = None,
        include_overdue: bool = False,
    ):
        """Build a filtered queryset for planned transactions.

        type filters income | expense | transfer; unknown values match
        nothing (filters are not resource lookups). List and totals both pass it,
        so the aggregation stays in filter parity with the list.

        include_overdue extends a start_date range back over every
        PENDING item dated before it - rows inside the range keep their own
        filters, before-range rows join only when pending. Without
        start_date it is a no-op (list and totals pass the same flag, so
        the aggregation stays in filter parity with the list).
        """
        queryset = PlannedTransaction.objects.for_workspace(workspace_id)
        if status:
            queryset = queryset.filter(status=status)
        if account_id:
            # A transfer belongs to both of its accounts.
            queryset = queryset.filter(Q(account_id__in=account_id) | Q(to_account_id__in=account_id))
        if start_date:
            if include_overdue:
                queryset = queryset.filter(
                    Q(planned_date__gte=start_date) | Q(status='pending', planned_date__lt=start_date)
                )
            else:
                queryset = queryset.filter(planned_date__gte=start_date)
        if end_date:
            queryset = queryset.filter(planned_date__lte=end_date)
        if type:
            queryset = queryset.filter(type__in=type)
        if category_id:
            queryset = queryset.filter(category_id__in=category_id)
        if budget_id:
            queryset = queryset.filter(category__budget_id__in=budget_id)
        if currency_code:
            queryset = queryset.filter(currency__code__in=currency_code)
        if search:
            queryset = queryset.filter(name__icontains=search)
        if amount_gte is not None:
            queryset = queryset.filter(amount__gte=amount_gte)
        if amount_lte is not None:
            queryset = queryset.filter(amount__lte=amount_lte)
        return queryset

    @staticmethod
    def _lookup_idempotency_key(user, workspace_id: int, key: str) -> PlannedTransactionIdempotencyKey | None:
        """Return the user's unexpired dedup record for `key` in this workspace, or None.

        Mirror of TransactionService._lookup_idempotency_key - "unexpired" = created
        within IDEMPOTENCY_TTL; a record whose planned FK was SET_NULL'd by a delete is
        returned as-is (create_with_idempotency decides what to do with it). Scoped to
        workspace so a replay under workspace B cannot return workspace A's planned row.
        """
        cutoff = timezone.now() - IDEMPOTENCY_TTL
        return (
            PlannedTransactionIdempotencyKey.objects.filter(
                key=key, user=user, workspace_id=workspace_id, created_at__gt=cutoff
            )
            .select_related('planned_transaction')
            .first()
        )

    @staticmethod
    def _do_create(user, workspace_id: int, data: PlannedTransactionCreate) -> PlannedTransaction:
        """Build and persist the planned transaction (no idempotency logic).

        Runs inside the caller's atomic block when a key is given
        (create_with_idempotency's SAVEPOINT); standalone otherwise. Do NOT
        add a method-level @db_transaction.atomic: create_with_idempotency
        calls do_create inside its own SAVEPOINT and requires no outer
        atomic here. The done branch books in-request (like execute):
        the planned row and its executed transaction are created in one
        transaction and the caller's return carries transaction_id -
        nothing is deferred to a worker, so the booking works with the
        Celery worker stopped (no deferred booking path remains).
        """
        account = PlannedTransactionService._resolve_account(workspace_id, data.account_id)
        currency = PlannedTransactionService._resolve_currency(workspace_id, account, data.currency_code)
        PlannedTransactionService._validate_category(data.category_id, workspace_id)
        transfer_side = PlannedTransactionService._transfer_side(data, workspace_id)

        if data.status == 'done':
            with db_transaction.atomic():
                planned = PlannedTransaction.objects.create(
                    workspace_id=workspace_id,
                    account=account,
                    **transfer_side,
                    currency=currency,
                    name=data.name,
                    amount=data.amount,
                    type=data.type,
                    category_id=data.category_id,
                    planned_date=data.planned_date,
                    status='done',
                    payment_date=PlannedTransactionService._derive_payment_date(data.planned_date, None),
                    created_by=user,
                    updated_by=user,
                )
                # In-request booking: the executed transaction joins
                # the planned row inside this transaction - no worker and
                # no dispatch. The row is brand-new here (invisible to
                # concurrent writers until commit), so unlike execute/update
                # it needs no select_for_update read first.
                PlannedTransactionService._book_payment(user, planned, planned.payment_date)
                planned.save()
            return planned

        return PlannedTransaction.objects.create(
            workspace_id=workspace_id,
            account=account,
            **transfer_side,
            currency=currency,
            name=data.name,
            amount=data.amount,
            type=data.type,
            category_id=data.category_id,
            planned_date=data.planned_date,
            status=data.status,
            created_by=user,
            updated_by=user,
        )

    @staticmethod
    def _get_planned_locked(planned_id: int, workspace_id: int) -> PlannedTransaction:
        """Fetch a planned row with select_for_update; caller holds an atomic block.

        The get()-inside-try form is the sanctioned lock+query-in-one-call
        pattern. No select_related: it cannot combine with select_for_update
        on nullable FKs (category) - PostgreSQL raises on the outer-join side.
        Every mutation path on the row (update, execute, unpay, restore) takes
        this same lock, so concurrent writes serialize in one order.
        """
        try:
            return PlannedTransaction.objects.select_for_update().for_workspace(workspace_id).get(id=planned_id)
        except PlannedTransaction.DoesNotExist:
            raise PlannedTransactionNotFoundError()

    @staticmethod
    def _derive_payment_date(planned_date: date, payment_date: date | None) -> date:
        """Resolve the paid date for an execution.

        An explicit payment_date is honored as given. The server-side default
        (no payment_date) is the planned date, or today when the planned date
        is still ahead - paying early books today, never a future date.
        """
        if payment_date is not None:
            return payment_date
        today = timezone.localdate()
        return planned_date if planned_date <= today else today

    @staticmethod
    def _book_payment(
        user,
        planned: PlannedTransaction,
        payment_date: date,
        account_id: int | None = None,
        category_id: int | None = None,
        to_amount: Decimal | None = None,
    ) -> None:
        """Create the record that pays a planned row and link it (in-request).

        A transfer books a Transfer, anything else a Transaction. The caller
        saves the planned row.

        Runs inside the caller's atomic block. The execute/update callers
        hold the planned row's lock and have re-checked
        status/transaction_id; the create caller books for a brand-new row
        invisible to concurrent writers until commit, so it needs no lock.
        Builds on
        TransactionService.create, so the payload is validated like a
        transaction create (account resolved and not archived, currency
        derived from the account, category checked; the plan's own category
        may be archived since). Overrides apply to the
        transaction only: the plan's own values stay untouched. An
        account-less booking carries the plan's stored currency explicitly -
        a transaction without an account has no account to derive it from.
        """
        tx_account_id = account_id if account_id is not None else planned.account_id
        if planned.type == 'transfer':
            if tx_account_id == planned.to_account_id:
                raise TransferAccountsEqualError()
            planned.transfer = TransferService.create(
                user,
                planned.workspace_id,
                TransferCreate(
                    from_account_id=tx_account_id,
                    to_account_id=planned.to_account_id,
                    counterparty=planned.counterparty,
                    from_amount=planned.effective_amount,
                    to_amount=to_amount,
                    date=payment_date,
                    description=planned.name,
                ),
            )
            return
        tx_category_id = category_id if category_id is not None else planned.category_id
        planned.transaction = TransactionService.create(
            user,
            planned.workspace_id,
            TransactionCreate(
                date=payment_date,
                description=planned.name,
                account_id=tx_account_id,
                currency_code=planned.currency.code if tx_account_id is None else None,
                category_id=tx_category_id,
                amount=planned.effective_amount,
                type=planned.type,
            ),
            stored_category_id=planned.category_id,
        )

    @staticmethod
    def _raise_if_paid_read_only(planned: PlannedTransaction, data: PlannedTransactionCreate) -> None:
        """Reject paid-item edits the transaction owns (paid is read-only).

        A done item's amount, date, account, currency and category come from
        its transaction and change only through it (unpay, edit, pay again);
        the name may still change and is copied onto the transaction by
        update. Compares raw payload values before any resolution so the
        read-only rejection wins over payload-validity errors for the fields
        it protects.
        """
        currency_changed = data.currency_code is not None and data.currency_code != planned.currency.code
        if (
            data.amount != planned.amount
            or data.planned_date != planned.planned_date
            or data.account_id != planned.account_id
            or currency_changed
            or data.category_id != planned.category_id
            or data.to_account_id != planned.to_account_id
            or data.counterparty != planned.counterparty
            or (data.type != planned.type and 'transfer' in (data.type, planned.type))
        ):
            raise PlannedTransactionPaidReadOnlyError()

    @staticmethod
    def get_planned(planned_id: int, workspace_id: int) -> PlannedTransaction:
        """Get a planned transaction and verify it belongs to the workspace.

        The transaction select_related chain feeds the paid_* fields in the
        detail response.
        """
        planned = (
            PlannedTransaction.objects.select_related(
                *_RESPONSE_RELATIONS,
            )
            .for_workspace(workspace_id)
            .filter(id=planned_id)
            .first()
        )
        if not planned:
            raise PlannedTransactionNotFoundError()
        return planned

    @staticmethod
    def list(
        workspace_id: int,
        status: str | None = None,
        account_id: list | None = None,
        start_date: date | None = None,
        end_date: date | None = None,
        type: list | None = None,
        category_id: list | None = None,
        budget_id: list | None = None,
        currency_code: list | None = None,
        search: str | None = None,
        amount_gte: Decimal | None = None,
        amount_lte: Decimal | None = None,
        include_overdue: bool = False,
        ordering: str | None = None,
        page: int = 1,
        page_size: int = DEFAULT_PAGE_SIZE,
    ) -> dict:
        """List planned transactions with optional filters and pagination.

        type filters income | expense | transfer; unknown values match nothing
        (filters are not resource lookups). ordering accepts type / -type alongside
        the other allowlisted fields.

        include_overdue extends a start_date range back over every pending
        item dated before it; under the default planned_date-ascending
        ordering those rows land before the range's items. The transaction
        select_related chain feeds the paid_* read-from-transaction fields -
        unpaid items skip it (a null FK never queries).
        """
        queryset = PlannedTransactionService._build_filtered_queryset(
            workspace_id,
            status,
            account_id,
            start_date,
            end_date,
            type=type,
            category_id=category_id,
            budget_id=budget_id,
            currency_code=currency_code,
            search=search,
            amount_gte=amount_gte,
            amount_lte=amount_lte,
            include_overdue=include_overdue,
        )
        sort_order = ordering or 'planned_date'
        queryset = queryset.select_related(*_RESPONSE_RELATIONS).order_by(sort_order, '-id')

        items, total, page, page_size, total_pages = paginate_queryset(queryset, page, page_size)
        return {
            'items': items,
            'total': total,
            'page': page,
            'page_size': page_size,
            'total_pages': total_pages,
        }

    @staticmethod
    def totals(
        workspace_id: int,
        status: str | None = None,
        account_id: list | None = None,
        start_date: date | None = None,
        end_date: date | None = None,
        type: list | None = None,
        category_id: list | None = None,
        budget_id: list | None = None,
        currency_code: list | None = None,
        search: str | None = None,
        amount_gte: Decimal | None = None,
        amount_lte: Decimal | None = None,
        include_overdue: bool = False,
        group_by: str = 'currency',
    ) -> list[dict]:
        """Return aggregated totals grouped by type, currency or category.

        The type branch mirrors TransactionService.totals' default: one row
        per (type, currency), `group` carrying the type. The other two
        branches leave transfers out: money that only moves is neither spent
        nor earned.

        Done items sum EFFECTIVE_AMOUNT: what was paid when recorded,
        else the planned amount; pending and cancelled items book their
        planned amount even when a stale payment_amount rides along (the
        data import or a direct write can pair them), so a sum never
        reads an unpaid row as paid. The same seam `scheduled_by_category`
        sums, so the planned strip and the budget's scheduled figures
        cannot drift. The type filter and include_overdue match the list
        endpoint (filter parity).

        Accounts flagged exclude_from_totals are not counted, unless the
        request names accounts (the TransactionService.totals rule).
        """
        queryset = PlannedTransactionService._build_filtered_queryset(
            workspace_id,
            status,
            account_id,
            start_date,
            end_date,
            type=type,
            category_id=category_id,
            budget_id=budget_id,
            currency_code=currency_code,
            search=search,
            amount_gte=amount_gte,
            amount_lte=amount_lte,
            include_overdue=include_overdue,
        )

        if not account_id:
            queryset = queryset.exclude(account__exclude_from_totals=True)
        if group_by != 'type':
            queryset = queryset.exclude(type='transfer')

        if group_by == 'category':
            rows = (
                queryset.annotate(
                    currency_code=F('currency__code'),
                    grouped_category_name=Coalesce('category__name', Value(str(TotalsLabel.UNCATEGORIZED))),
                )
                .values('grouped_category_name', 'currency_code')
                .annotate(total=Sum(BOOKED_AMOUNT))
                .order_by('grouped_category_name', 'currency_code')
            )
            return [
                {'group': r['grouped_category_name'], 'currency': r['currency_code'], 'total': r['total']} for r in rows
            ]

        if group_by == 'type':
            rows = (
                queryset.annotate(currency_code=F('currency__code'))
                .values('type', 'currency_code')
                .annotate(total=Sum(BOOKED_AMOUNT))
                .order_by('type', 'currency_code')
            )
            return [{'group': r['type'], 'currency': r['currency_code'], 'total': r['total']} for r in rows]

        # Default: group by currency
        rows = (
            queryset.annotate(currency_code=F('currency__code'))
            .values('currency_code')
            .annotate(total=Sum(BOOKED_AMOUNT))
            .order_by('currency_code')
        )
        return [{'group': r['currency_code'], 'currency': r['currency_code'], 'total': r['total']} for r in rows]

    @staticmethod
    def left_out_count(workspace_id: int, status=None, account_id: list | None = None, *args, **filters) -> int:
        """How many planned items match the filters but are in no total,
        because their account is left out of totals."""
        if account_id:
            return 0
        return (
            PlannedTransactionService._build_filtered_queryset(workspace_id, status, None, *args, **filters)
            .filter(account__exclude_from_totals=True)
            .count()
        )

    @staticmethod
    def scheduled_by_category(workspace_id: int, budget_id: int, date_from: date, date_to: date) -> list[dict]:
        """Scheduled sums per (category, currency, type) for a budget period.

        Rows of {'category_id', 'category_name', 'currency_code', 'type',
        'scheduled', 'scheduled_pending', 'scheduled_count',
        'scheduled_pending_count', 'last_paid_date'} for planned items
        dated within [date_from, date_to] whose category belongs to
        `budget_id`, cancelled rows and accounts left out of totals excluded.
        payment_amount resolves only
        for done rows: a done item books what was paid (EFFECTIVE_AMOUNT),
        a pending item its planned amount even when it still carries a
        payment_amount (the data import or a direct write can pair them) -
        the pair scheduled/scheduled_pending then never reads as a negative
        paid figure. `scheduled_pending` sums pending amounts only (an
        empty pending sum reads as 0, never None), `scheduled_count` counts
        pending plus done, `scheduled_pending_count` counts pending only
        (COUNT reads an empty filtered group as 0), and `last_paid_date` is
        the latest PAID_DATE among done items (None when no done item).
        Expense rows feed the
        budget summary's per-category scheduled figures, income rows its
        top-level expected income. Totals are unquantized sums; callers
        quantize. One grouped query - the count is constant in the number
        of categories.
        """
        rows = (
            PlannedTransaction.objects.for_workspace(workspace_id)
            .filter(
                category__budget_id=budget_id,
                planned_date__gte=date_from,
                planned_date__lte=date_to,
            )
            .exclude(status='cancelled')
            .exclude(account__exclude_from_totals=True)
            .annotate(currency_code=F('currency__code'), category_name=F('category__name'))
            # order_by() clears any inherited ordering; left in place it
            # would enter the GROUP BY and split every row apart.
            .order_by()
            .values('category_id', 'category_name', 'currency_code', 'type')
            .annotate(
                scheduled=Sum(BOOKED_AMOUNT),
                # A done-only group has no pending row; Coalesce keeps the
                # contract that scheduled_pending is always a number.
                scheduled_pending=Coalesce(Sum('amount', filter=Q(status='pending')), Value(Decimal('0'))),
                scheduled_count=Count('id'),
                # Still-to-pay item count: the basis the budget phone card
                # pluralizes with, so paid items drop out of "N items".
                scheduled_pending_count=Count('id', filter=Q(status='pending')),
                last_paid_date=Max(PAID_DATE, filter=Q(status='done')),
            )
        )
        return list(rows)

    @staticmethod
    def next_scheduled_by_category(
        workspace_id: int, budget_id: int, date_from: date, date_to: date
    ) -> dict[tuple[int, str], dict]:
        """Earliest pending expense item per (category, currency) in a period.

        One window-function query: row_number() over partition by
        (category, currency code), ordered planned_date asc then id asc
        (tiebreak: min id). Django disallows filtering on window
        annotations, so rn=1 rows are kept in Python during evaluation -
        the query count stays constant in the number of categories. Maps
        each (category_id, currency_code) to {'name', 'planned_date'} of
        the next scheduled item.
        """
        rows = (
            PlannedTransaction.objects.for_workspace(workspace_id)
            .filter(
                type='expense',
                category__budget_id=budget_id,
                planned_date__gte=date_from,
                planned_date__lte=date_to,
                status='pending',
            )
            .exclude(account__exclude_from_totals=True)
            .annotate(
                currency_code=F('currency__code'),
                rn=Window(
                    expression=RowNumber(),
                    partition_by=[F('category_id'), F('currency__code')],
                    order_by=[F('planned_date').asc(), F('id').asc()],
                ),
            )
            .values('category_id', 'currency_code', 'name', 'planned_date', 'rn')
        )
        return {
            (r['category_id'], r['currency_code']): {'name': r['name'], 'planned_date': r['planned_date']}
            for r in rows
            if r['rn'] == 1
        }

    @staticmethod
    def create(
        user,
        workspace_id: int,
        data: PlannedTransactionCreate,
        idempotency_key: str | None = None,
    ) -> PlannedTransaction:
        """Create a planned transaction on an account.

        If `idempotency_key` is provided, dedup within a 24h window per user per
        workspace: a replay with the same key returns the originally-created
        planned transaction instead of creating a second one (Stripe-style -
        same key, same result, regardless of payload). Mirrors
        TransactionService.create; the dedup flow itself is shared in
        common.idempotency.create_with_idempotency.
        """
        if not idempotency_key:
            return PlannedTransactionService._do_create(user, workspace_id, data)
        return create_with_idempotency(
            user=user,
            workspace_id=workspace_id,
            data=data,
            key=idempotency_key,
            lookup=PlannedTransactionService._lookup_idempotency_key,
            do_create=PlannedTransactionService._do_create,
            record_model=PlannedTransactionIdempotencyKey,
            target_model=PlannedTransaction,
            target_field='planned_transaction',
        )

    @staticmethod
    def create_from_recurring(rule: RecurringTransaction, occurrence: date) -> PlannedTransaction | None:
        """Materialize one occurrence of a recurring rule as a pending planned transaction.

        THE single creation path for generated rows (case file 2026-05-21: Celery
        tasks never create DB records directly) - the nightly beat task and the
        sync-generate on rule create both reach this method through
        RecurringTransactionService's materialization helpers.

        Copies name/amount/type/account/currency/category from the rule as
        stored. The archived-account and category validations deliberately do
        NOT re-run: the rule was validated at create time, and a rule whose
        account got archived later still generates - the row is a plan,
        execution validates.

        Returns None when a concurrent generator already created this occurrence
        (IntegrityError on the partial unique constraint uniq_planned_per_recurring_date
        (recurring, planned_date)): the caller still advances its last_generated_date
        pointer, which is what makes the race loss self-healing. Any OTHER
        IntegrityError re-raises - swallowing it would advance the pointer past an
        unmaterialized occurrence and silently drop a row.
        """
        try:
            with db_transaction.atomic():  # SAVEPOINT - IntegrityError must not poison the caller's transaction
                return PlannedTransaction.objects.create(
                    workspace_id=rule.workspace_id,
                    account_id=rule.account_id,
                    to_account_id=rule.to_account_id,
                    counterparty=rule.counterparty,
                    currency_id=rule.currency_id,
                    name=rule.name,
                    amount=rule.amount,
                    type=rule.type,
                    category_id=rule.category_id,
                    planned_date=occurrence,
                    status='pending',
                    recurring=rule,
                    created_by=rule.created_by,
                    updated_by=rule.created_by,
                )
        except IntegrityError as exc:
            # Swallow ONLY the race guard's constraint: the wrapped DB error
            # names the constraint it violated (psycopg2 diag). Anything else
            # is a real integrity failure and must propagate; a missing name
            # (no __cause__) fails the equality and re-raises too.
            constraint = getattr(getattr(exc.__cause__, 'diag', None), 'constraint_name', None)
            if constraint != 'uniq_planned_per_recurring_date':
                raise
            return None

    @staticmethod
    @db_transaction.atomic
    def update(user, workspace_id: int, planned_id: int, data: PlannedTransactionCreate) -> PlannedTransaction:
        """Update a planned transaction (full-replace).

        A paid (done) item is read-only: the transaction is the
        truth - its amount, date, account, currency and category change only
        through it, so a PUT that changes any of them raises
        planned_paid_read_only. The name may still change and is copied onto
        the transaction; the type stays the plan's own and is not mirrored.
        Reverting a done item's status still raises - unpay is the way back.
        A pending item PUT to done books its transaction in-request
        and returns with transaction_id set. A status flip between pending
        and cancelled is a plain field update and books nothing (the Skip
        path).
        """
        planned = PlannedTransactionService._get_planned_locked(planned_id, workspace_id)

        if planned.status == 'done' and data.status != 'done':
            raise PlannedTransactionCannotRevertError()
        if planned.status == 'done':
            PlannedTransactionService._raise_if_paid_read_only(planned, data)

        account = PlannedTransactionService._resolve_account(workspace_id, data.account_id, planned.account_id)
        currency = PlannedTransactionService._resolve_currency(workspace_id, account, data.currency_code)
        PlannedTransactionService._validate_category(data.category_id, workspace_id, planned.category_id)

        transfer_side = PlannedTransactionService._transfer_side(data, workspace_id, planned.to_account_id)

        planned.account = account
        planned.to_account = transfer_side['to_account']
        planned.counterparty = transfer_side['counterparty']
        planned.currency = currency
        planned.name = data.name
        planned.amount = data.amount
        planned.type = data.type
        planned.category_id = data.category_id
        planned.planned_date = data.planned_date
        planned.updated_by = user
        # Guarded: 'done' is assigned only by the booking branch below - an
        # unguarded assignment here would satisfy its planned.status != 'done'
        # condition before the branch fires and silently skip the booking.
        if data.status != 'done':
            planned.status = data.status

        if data.status == 'done' and planned.status != 'done':
            paid_date = PlannedTransactionService._derive_payment_date(planned.planned_date, None)
            PlannedTransactionService._book_payment(user, planned, paid_date)
            planned.status = 'done'
            planned.payment_date = paid_date

        planned.save()

        # The name is the only plan field that still mirrors onto the record
        # that paid it (a fresh booking already carries it).
        mirror = planned.transfer or planned.transaction
        if mirror and mirror.description != planned.name:
            mirror.description = planned.name
            mirror.updated_by = user
            mirror.save()
        return planned

    @staticmethod
    @db_transaction.atomic
    def delete(workspace_id: int, planned_id: int) -> None:
        """Delete a planned transaction.

        The row is read under select_for_update - the same locked read every
        other mutation path (update, execute, unpay, restore) takes - so a
        concurrent unpay/execute cannot slip between the read and the
        delete (phase 31 closed the last unlocked mutation path).
        """
        planned = PlannedTransactionService._get_planned_locked(planned_id, workspace_id)
        planned.delete()

    @staticmethod
    @db_transaction.atomic
    def execute(
        user,
        workspace_id: int,
        planned_id: int,
        payment_date: date | None = None,
        amount: Decimal | None = None,
        account_id: int | None = None,
        category_id: int | None = None,
        to_amount: Decimal | None = None,
    ) -> PlannedTransaction:
        """Execute a planned transaction, booking the transaction in-request.

        The transaction is created inside the same database transaction as
        the status change and returned with transaction_id set - no Celery
        worker involved. Optional overrides apply to the transaction
        only: account_id and category_id re-target where it books
        (validated like a transaction create), a supplied amount records the
        actual paid (planned.payment_amount stores it; the plan's own amount
        is never rewritten), and an explicit payment_date is honored as
        given - the server-side default is the planned date, or today when
        the planned date is still ahead. An account in another currency needs
        the amount in that currency. A transfer whose money arrives in
        another currency needs to_amount: the rate is known only on the day.
        """
        # Unlocked fast path: the 404 and the already-executed 400 cost no
        # row lock. The locked re-check below closes the concurrent race.
        planned = PlannedTransactionService.get_planned(planned_id, workspace_id)
        if planned.status == 'done':
            raise PlannedTransactionAlreadyExecutedError()

        planned = PlannedTransactionService._get_planned_locked(planned_id, workspace_id)
        if planned.status == 'done' or planned.transaction_id or planned.transfer_id:
            raise PlannedTransactionAlreadyExecutedError()

        paid_date = PlannedTransactionService._derive_payment_date(planned.planned_date, payment_date)
        # Record the actual BEFORE booking: the transaction books
        # effective_amount (a recorded payment_amount wins over the planned
        # amount), so the override must be on the instance first.
        if amount is not None:
            planned.payment_amount = amount
        elif account_id is not None:
            # The planned figure is money of the plan's currency: booking it
            # as is on an account in another currency would change its value.
            account = AccountService.get(account_id, workspace_id)
            if account.currency_id != planned.currency_id:
                raise PlannedTransactionAmountRequiredError()
        PlannedTransactionService._book_payment(user, planned, paid_date, account_id, category_id, to_amount)
        planned.status = 'done'
        planned.payment_date = paid_date
        planned.updated_by = user
        planned.save()
        return planned

    @staticmethod
    @db_transaction.atomic
    def unpay(user, workspace_id: int, planned_id: int) -> PlannedTransaction:
        """Undo a payment: delete the linked transaction or transfer, return to pending.

        The transaction goes through TransactionService.delete, which sweeps
        attachment storage for it (and its linked adjustment) alongside the
        row delete. payment_date and payment_amount clear with the status -
        the plan returns to its pre-payment shape. An item with no
        transaction left (its row was deleted on the transactions side, FK
        SET_NULL) just becomes pending.
        """
        planned = PlannedTransactionService._get_planned_locked(planned_id, workspace_id)
        if planned.transaction_id:
            TransactionService.delete(workspace_id, planned.transaction_id)
        if planned.transfer_id:
            TransferService.delete(user, workspace_id, planned.transfer_id)
        planned.status = 'pending'
        planned.payment_date = None
        planned.payment_amount = None
        planned.transaction_id = None
        planned.transfer_id = None
        planned.updated_by = user
        planned.save()
        return planned

    @staticmethod
    @db_transaction.atomic
    def restore(user, workspace_id: int, planned_id: int) -> PlannedTransaction:
        """Restore a cancelled planned transaction to pending.

        The dedicated endpoint replaces the frontend's old full-replace PUT
        for the cancel-undo action; only cancelled items restore (a done
        item PUT to another status still raises, as today).
        """
        planned = PlannedTransactionService._get_planned_locked(planned_id, workspace_id)
        if planned.status != 'cancelled':
            raise PlannedTransactionRestoreNotAllowedError()
        planned.status = 'pending'
        planned.updated_by = user
        planned.save()
        return planned

    @staticmethod
    def export(
        workspace_id: int,
        status: str | None = None,
        start_date: date | None = None,
        end_date: date | None = None,
    ) -> list[dict]:
        """Return serialisable planned transaction data filtered by status and date range."""
        queryset = PlannedTransactionService._build_filtered_queryset(
            workspace_id, status=status, start_date=start_date, end_date=end_date
        ).select_related('account', 'to_account', 'category', 'currency')

        return [
            {
                'name': pt.name,
                'amount': str(pt.amount),
                'type': pt.type,
                'account_name': pt.account_name,
                'to_account_name': pt.to_account_name,
                'currency_code': pt.currency_code,
                'category_name': pt.category_name,
                'planned_date': pt.planned_date.isoformat(),
            }
            for pt in queryset.order_by('planned_date')
        ]


class RecurringTransactionService:
    @staticmethod
    def _validate_end_date(start_date: date, end_date: date | None) -> None:
        """Raise when end_date precedes start_date.

        The model carries a CheckConstraint for the same rule; this guard
        turns the violation into a clean 400 instead of an IntegrityError
        (500). Applied identically on create and update.
        """
        if end_date is not None and end_date < start_date:
            raise RecurringTransactionEndDateError()

    @staticmethod
    def _get_adoptable_planned(workspace_id: int, planned_id: int) -> PlannedTransaction:
        """Fetch and lock a planned row eligible for adoption.

        Raises planned's own NotFoundError when the row does not exist in
        this workspace (identical semantics - reuse, not a duplicate
        class), AdoptNotPending when it is done/cancelled, and
        AdoptAlreadyLinked when another rule already owns it. Runs inside
        the caller's atomic block (select_for_update requires it); the
        get()-inside-try form is the sanctioned lock+query-in-one-call
        pattern.
        """
        try:
            planned = PlannedTransaction.objects.select_for_update().for_workspace(workspace_id).get(id=planned_id)
        except PlannedTransaction.DoesNotExist:
            raise PlannedTransactionNotFoundError()
        if planned.status != 'pending':
            raise RecurringTransactionAdoptNotPendingError()
        if planned.recurring_id is not None:
            raise RecurringTransactionAdoptAlreadyLinkedError()
        return planned

    @staticmethod
    def _validate_materialize_all(
        interval_kind: str,
        interval_count: int,
        start_date: date,
        end_date: date | None,
        materialize_all: bool,
        last_generated_date: date | None,
        created_at_date: date,
    ) -> None:
        """Raise when materialize_all is set without end_date or past the cap.

        materialize_all makes the generation loop skip the upfront-window
        BREAK entirely, so two guards run BEFORE any mutation on create and
        update alike (a rejected rule leaves zero rows/rules behind):
          - materialize_all requires end_date (else the loop would have no
            stopping condition other than the cap), and
          - at most MAX_MATERIALIZE_OCCURRENCES occurrences may remain from
            the generation seed to end_date.

        The occurrence-count walk seeds exactly like the generation loop
        (pointer + 1 day, else max(start_date, created_at)) and steps with
        the rule's NEW schedule on an unsaved probe instance -
        next_occurrence_on_or_after is pure date math, no DB access. The
        walk mirrors the loop's no-backfill skip (occurrences before
        created_at never generate, so they never count) and stops at
        MAX + 1 counted steps, so it terminates even for an end_date far
        in the future.
        """
        if not materialize_all:
            return
        if end_date is None:
            raise RecurringTransactionMaterializeAllWithoutEndDateError()
        probe = RecurringTransaction(
            interval_kind=interval_kind,
            interval_count=interval_count,
            start_date=start_date,
        )
        search_from = (
            last_generated_date + timedelta(days=1)
            if last_generated_date is not None
            else max(start_date, created_at_date)
        )
        count = 0
        while True:
            occurrence = probe.next_occurrence_on_or_after(search_from)
            if occurrence > end_date:
                return
            if occurrence >= created_at_date:  # mirror the loop's no-backfill skip
                count += 1
                if count > MAX_MATERIALIZE_OCCURRENCES:
                    raise RecurringTransactionMaterializeAllLimitError()
            search_from = occurrence + timedelta(days=1)

    @staticmethod
    def skip_missed(rules) -> None:
        """Let rules that start again continue from today.

        Moves the pointer of every rule in the queryset that stands before
        yesterday to yesterday, so the occurrences of the pause never appear.
        """
        yesterday = timezone.localdate() - timedelta(days=1)
        rules.filter(Q(last_generated_date__isnull=True) | Q(last_generated_date__lt=yesterday)).update(
            last_generated_date=yesterday, updated_at=timezone.now()
        )

    @staticmethod
    def _generate_for_rule(rule: RecurringTransaction, today: date) -> int:
        """Run the materialization loop for ONE rule; return rows created.

        Opens its own atomic and re-fetches the rule with select_for_update so
        last_generated_date is read under the lock (double idempotency guard:
        generate_due's is_active scan is the fast path; this is the locked
        re-check). A rule deleted or paused between scan and lock returns 0.

        Materialization window rule - the loop maintains the invariant
        "upfront_count PENDING rows with planned_date > today per rule" (ALL
        remaining occurrences when materialize_all is set). Occurrence D
        generates iff ALL hold:
          - D > last_generated_date (candidates step strictly past the pointer;
            a defensive break if the stepper ever fails to advance),
          - D >= the day the rule was created (never backfill occurrences predating
            the rule itself; a violation SKIPS forward - it does NOT break,
            because the pointer only advances on generation and a fixed seed
            would deadlock rules created with a past start_date),
          - materialize_all OR D <= today OR future_pending < upfront_count
            (an occurrence at or before today always generates - catch-up:
            downtime must not lose rows - and a future one generates while
            the window has room; monotone within a run because future_pending
            only grows, so a full window BREAKS - later occurrences would
            only keep it full),
          - end_date is None OR D <= end_date (monotone in D, BREAKS).

        future_pending counts the rule's pending rows with planned_date >
        today, read under the lock (plain related-manager count - the rule row
        is what carries the lock), and increments for EVERY future occurrence
        the loop handles, generated or race-lost: the partial unique
        constraint only fires when another generator already created the
        occurrence, so the row exists either way and the window slot is
        consumed. Worked example (upfront_count=3, monthly rule created
        2026-10-23 starting Nov 2): creation materializes Nov 2, Dec 2,
        Jan 2 - three pending future rows; on Nov 2, the day the first row
        comes due, Feb 2 appears: always 3 pending future rows. The default
        N=1 reproduces "the next row appears on the previous occurrence's
        due date". materialize_all rules are capped at
        MAX_MATERIALIZE_OCCURRENCES remaining occurrences at create/update
        (see _validate_materialize_all), so the loop is bounded.

        The pointer advances on every generated OR race-lost occurrence, which
        is what makes repeated runs idempotent (run twice = same rows).
        """
        with db_transaction.atomic():
            locked = RecurringTransaction.objects.select_for_update().filter(id=rule.id).first()
            if locked is None or not locked.is_active or locked.account_is_archived:
                return 0

            created = 0
            # Window count under the lock: done/cancelled rows do not hold a
            # window slot, only pending ones strictly after today do.
            future_pending = locked.planned_transactions.filter(status='pending', planned_date__gt=today).count()
            search_from = (
                locked.last_generated_date + timedelta(days=1)
                if locked.last_generated_date is not None
                else max(locked.start_date, timezone.localdate(locked.created_at))
            )
            while True:
                occurrence = locked.next_occurrence_on_or_after(search_from)
                if locked.last_generated_date is not None and occurrence <= locked.last_generated_date:
                    break  # defensive: the stepper must advance past the pointer
                if locked.end_date is not None and occurrence > locked.end_date:
                    break  # rule is finished
                if occurrence < timezone.localdate(locked.created_at):
                    # Occurrence predates the rule: never generate, skip forward.
                    # Only reachable when the pointer predates created_at (adopt
                    # mechanic, GDPR import restore) - the never-generated seed
                    # already starts at the later of start_date and that day.
                    search_from = occurrence + timedelta(days=1)
                    continue
                if occurrence > today and not locked.materialize_all and future_pending >= locked.upfront_count:
                    break  # window full - monotone BREAK (later occurrences only keep it full)
                if PlannedTransactionService.create_from_recurring(locked, occurrence) is not None:
                    created += 1
                if occurrence > today:
                    # Race loss consumes a slot too: the constraint fired
                    # because another generator created this occurrence, so
                    # the row exists either way.
                    future_pending += 1
                # Advance on generation AND on race loss (create_from_recurring
                # returned None): the constraint only fires when another
                # generator already created this occurrence, so it is handled.
                locked.last_generated_date = occurrence
                locked.save(update_fields=['last_generated_date', 'updated_at'])
                search_from = occurrence + timedelta(days=1)
            return created

    @staticmethod
    def list(workspace_id: int, include_inactive: bool = True) -> list[RecurringTransaction]:
        """List a workspace's recurring rules, paused ones included by default.

        Deliberate divergence from BudgetService.list (inactive only on
        request): a paused rule must stay visible so the UI can surface it
        with a paused chip and a resume action - hiding it by default
        would strand the rule. pending_planned_count is a queryset
        annotation (not a model field) powering the delete dialog's
        "also delete N pending planned transactions" label.
        """
        queryset = (
            RecurringTransaction.objects.for_workspace(workspace_id)
            .select_related('account', 'to_account__currency', 'category', 'currency')
            .annotate(
                pending_planned_count=Count('planned_transactions', filter=Q(planned_transactions__status='pending'))
            )
            .order_by('name', 'id')
        )
        if not include_inactive:
            queryset = queryset.filter(is_active=True)
        return list(queryset)

    @staticmethod
    def forecast(
        workspace_id: int,
        start_date: date,
        end_date: date,
        account_id: list | None = None,
        category_id: list | None = None,
        currency_code: list | None = None,
    ) -> list[dict]:
        """Forecast upcoming occurrences of the workspace's active recurring rules.

        Read-only projection of the rules' schedules over [start_date,
        end_date] - no rows are created and no last_generated_date pointer
        moves. Each active rule contributes the occurrences it would
        materialize: the walk starts at the rule's next unmaterialized
        occurrence (next_occurrence_date, None for paused, ended and
        exhausted rules - they forecast nothing) or at the first occurrence
        on/after start_date when that is later, steps with the model's
        _step (monthly day-of-month clamping included), and stops at
        end_date and at the rule's own end_date. A date is skipped when a
        planned item from that rule already exists on it in ANY status, so
        a skipped occurrence never comes back as a forecast.

        The optional account_id, category_id and currency_code filters
        narrow the rules with the planned list's filter semantics
        (list-form __in matches; a rule with a NULL account or category
        never matches a set filter; currency matches on its code).

        Two queries total, constant in the number of rules: one for the
        rules (select_related feeds the account/category/currency fields)
        and one for the (rule, planned_date) pairs those rules already have
        in the range - scoped to the filtered rules, so the filters add no
        query. Entries are ordered by date, tiebreak rule_id.
        """
        if (end_date - start_date).days + 1 > MAX_FORECAST_RANGE_DAYS:
            raise CalendarRangeTooLongError(MAX_FORECAST_RANGE_DAYS)

        rules_queryset = RecurringTransaction.objects.for_workspace(workspace_id).filter(is_active=True)
        if account_id:
            rules_queryset = rules_queryset.filter(Q(account_id__in=account_id) | Q(to_account_id__in=account_id))
        if category_id:
            rules_queryset = rules_queryset.filter(category_id__in=category_id)
        if currency_code:
            rules_queryset = rules_queryset.filter(currency__code__in=currency_code)
        rules = list(rules_queryset.select_related('account', 'to_account', 'category', 'currency').order_by('id'))
        taken: set[tuple[int, date]] = set(
            PlannedTransaction.objects.for_workspace(workspace_id)
            .filter(
                recurring_id__in=[rule.id for rule in rules],
                planned_date__gte=start_date,
                planned_date__lte=end_date,
            )
            .values_list('recurring_id', 'planned_date')
        )

        entries: list[dict] = []
        for rule in rules:
            occurrence = rule.next_occurrence_date
            if occurrence is None:
                continue  # paused, ended or exhausted: forecast nothing
            if occurrence < start_date:
                occurrence = rule.next_occurrence_on_or_after(start_date)
            while occurrence <= end_date and (rule.end_date is None or occurrence <= rule.end_date):
                if (rule.id, occurrence) not in taken:
                    entries.append(
                        {
                            'rule_id': rule.id,
                            'name': rule.name,
                            'date': occurrence,
                            'amount': rule.amount,
                            'currency_code': rule.currency_code,
                            'type': rule.type,
                            'account_name': rule.account_text,
                            'left_out': rule.account is not None and rule.account.exclude_from_totals,
                            'category_id': rule.category_id,
                            'category_name': rule.category_name,
                        }
                    )
                occurrence = rule._step(occurrence)
        entries.sort(key=lambda entry: (entry['date'], entry['rule_id']))
        return entries

    @staticmethod
    def get_recurring(rule_id: int, workspace_id: int) -> RecurringTransaction:
        """Get a recurring rule and verify it belongs to the workspace.

        Fetches through the same annotated queryset as list() so both
        endpoints serialize pending_planned_count identically.
        """
        rule = (
            RecurringTransaction.objects.select_related('account', 'to_account__currency', 'category', 'currency')
            .annotate(
                pending_planned_count=Count('planned_transactions', filter=Q(planned_transactions__status='pending'))
            )
            .for_workspace(workspace_id)
            .filter(id=rule_id)
            .first()
        )
        if not rule:
            raise RecurringTransactionNotFoundError()
        return rule

    @staticmethod
    @db_transaction.atomic
    def create(user, workspace_id: int, data: RecurringTransactionCreate) -> RecurringTransaction:
        """Create a recurring rule.

        adopt_planned_id links an existing pending planned row as the
        rule's first occurrence ("make recurring" conversion): the row's
        recurring FK is set and the rule's last_generated_date pointer
        advances to the row's planned_date, so generation starts strictly
        after it and never materializes a duplicate. The adopt fetch runs
        BEFORE the rule create so the pointer rides the single INSERT (no
        second save). Sync-generation then materializes the first due
        occurrence(s) - the full upfront window for a future-starting rule -
        inline before the rule is returned. The returned instance is a fresh
        read through get_recurring, so it carries the POST-generation pointer
        and pending count.
        """
        account = PlannedTransactionService._resolve_account(workspace_id, data.account_id)
        currency = PlannedTransactionService._resolve_currency(workspace_id, account, data.currency_code)
        PlannedTransactionService._validate_category(data.category_id, workspace_id)
        transfer_side = PlannedTransactionService._transfer_side(data, workspace_id)
        RecurringTransactionService._validate_end_date(data.start_date, data.end_date)

        planned = None
        if data.adopt_planned_id is not None:
            planned = RecurringTransactionService._get_adoptable_planned(workspace_id, data.adopt_planned_id)

        # Before any INSERT. Needs the adopt pointer (it is the seed the
        # generator will start from), so it runs after the adopt fetch;
        # created_at is "now" - the INSERT stamps the same transaction's clock.
        RecurringTransactionService._validate_materialize_all(
            interval_kind=data.interval_kind,
            interval_count=data.interval_count,
            start_date=data.start_date,
            end_date=data.end_date,
            materialize_all=data.materialize_all,
            last_generated_date=planned.planned_date if planned is not None else None,
            created_at_date=timezone.localdate(),
        )

        rule = RecurringTransaction.objects.create(
            workspace_id=workspace_id,
            account=account,
            **transfer_side,
            currency=currency,
            category_id=data.category_id,
            name=data.name,
            amount=data.amount,
            type=data.type,
            interval_kind=data.interval_kind,
            interval_count=data.interval_count,
            start_date=data.start_date,
            upfront_count=data.upfront_count,
            materialize_all=data.materialize_all,
            end_date=data.end_date,
            is_active=data.is_active,
            last_generated_date=planned.planned_date if planned is not None else None,
            created_by=user,
            updated_by=user,
        )

        if planned is not None:
            planned.recurring = rule
            planned.updated_by = user
            planned.save(update_fields=['recurring', 'updated_by', 'updated_at'])

        # Sync-generate: materialize the rule's due window
        # (the first due occurrence, or the full upfront window for a
        # future-starting rule) now instead of waiting for the nightly beat,
        # so the rows are visible the moment the create response returns.
        # Runs inline in the SAME transaction (same DB connection): it reads
        # the rule this transaction wrote, and nothing here dispatches to
        # Celery - so no on_commit deferral applies.
        RecurringTransactionService._generate_for_rule(rule, timezone.localdate())
        # Fresh read: `rule` still holds its pre-generation state (the
        # generator ran on its own locked re-fetch), so the response
        # serializes the generated pointer and pending count through the
        # same annotated queryset list() uses.
        return RecurringTransactionService.get_recurring(rule.id, workspace_id)

    @staticmethod
    @db_transaction.atomic
    def update(user, workspace_id: int, rule_id: int, data: RecurringTransactionCreate) -> RecurringTransaction:
        """Full-replace update of a rule; is_active rides the payload.

        Pause/resume is a plain update (is_active in the PUT body), not a
        dedicated endpoint. Edits are future-only: already-materialized
        planned rows are never rewritten here, and the last_generated_date
        pointer is untouched so generation never re-emits past occurrences.
        adopt_planned_id is create-only and rejected here. After the save,
        the same sync-generate call create makes runs in this transaction:
        it tops up the materialization window (or the materialize-all gap)
        immediately - extend end_date, raise upfront_count, toggle
        materialize_all, or resume a paused rule and the new rows land now;
        a rule saved with is_active=false generates nothing (the locked
        re-check guard). A resumed rule starts from today: what fell in the
        pause was not wanted and is not created. After sync-generation the rule is re-read through
        get_recurring (the same annotated queryset list() uses), so the wire
        response serializes the POST-generation state: last_generated_date
        and pending_planned_count include the rows just materialized.
        """
        rule = RecurringTransactionService.get_recurring(rule_id, workspace_id)
        is_resuming = data.is_active and not rule.is_active
        if data.adopt_planned_id is not None:
            raise RecurringTransactionAdoptNotAllowedError()

        account = PlannedTransactionService._resolve_account(workspace_id, data.account_id, rule.account_id)
        currency = PlannedTransactionService._resolve_currency(workspace_id, account, data.currency_code)
        PlannedTransactionService._validate_category(data.category_id, workspace_id, rule.category_id)
        transfer_side = PlannedTransactionService._transfer_side(data, workspace_id, rule.to_account_id)
        RecurringTransactionService._validate_end_date(data.start_date, data.end_date)
        # Before any mutation: the walk seeds from the rule's EXISTING pointer
        # and created_at (edits are future-only; the pointer never moves here)
        # but steps with the NEW schedule the payload carries.
        RecurringTransactionService._validate_materialize_all(
            interval_kind=data.interval_kind,
            interval_count=data.interval_count,
            start_date=data.start_date,
            end_date=data.end_date,
            materialize_all=data.materialize_all,
            last_generated_date=rule.last_generated_date,
            created_at_date=timezone.localdate(rule.created_at),
        )

        rule.account = account
        rule.to_account = transfer_side['to_account']
        rule.counterparty = transfer_side['counterparty']
        rule.currency = currency
        rule.category_id = data.category_id
        rule.name = data.name
        rule.amount = data.amount
        rule.type = data.type
        rule.interval_kind = data.interval_kind
        rule.interval_count = data.interval_count
        rule.start_date = data.start_date
        rule.upfront_count = data.upfront_count
        rule.materialize_all = data.materialize_all
        rule.end_date = data.end_date
        rule.is_active = data.is_active
        rule.updated_by = user
        rule.save()
        if is_resuming:
            RecurringTransactionService.skip_missed(RecurringTransaction.objects.filter(id=rule.id))

        # Sync-generate with the same call create makes. The generator
        # re-fetches its own locked instance, so `rule` here still holds the
        # pre-generation state - the fresh read below is what reports the
        # generated one.
        RecurringTransactionService._generate_for_rule(rule, timezone.localdate())
        return RecurringTransactionService.get_recurring(rule.id, workspace_id)

    @staticmethod
    @db_transaction.atomic
    def delete(workspace_id: int, rule_id: int, delete_pending: bool = False) -> None:
        """Delete a rule; with delete_pending, its pending materialized rows too.

        Done and cancelled rows always survive - they are history. All
        survivors keep existing once the rule is gone: the recurring FK's
        on_delete is SET_NULL (task 1), so they simply lose the link.
        """
        rule = RecurringTransactionService.get_recurring(rule_id, workspace_id)
        if delete_pending:
            rule.planned_transactions.filter(status='pending').delete()
        rule.delete()

    @staticmethod
    def generate_due(today: date | None = None) -> int:
        """Generate every due occurrence for every active rule in EVERY workspace.

        The one RecurringTransactionService method that deliberately crosses
        workspaces (no for_workspace): it runs from the daily Celery beat task -
        a system schedule, not a user request - so the is_active filter IS the
        scope. No API endpoint exposes it (Task 4 wires CRUD only).

        Each rule materializes in its own transaction (see _generate_for_rule),
        so a failure on one rule leaves earlier rules' rows and pointers
        committed; the task's autoretry re-runs the whole pass and every
        already-caught-up rule is a no-op thanks to the pointer plus the full
        upfront window. Safe to run any
        number of times, from beat, manually, or concurrently with itself (the
        partial unique constraint is the hard duplicate guard).

        Returns the number of planned transactions created.
        """
        if today is None:
            today = timezone.localdate()
        created = 0
        waiting = Q(account__is_archived=True) | Q(to_account__is_archived=True)
        for rule in RecurringTransaction.objects.filter(is_active=True).exclude(waiting):
            created += RecurringTransactionService._generate_for_rule(rule, today)
        return created
