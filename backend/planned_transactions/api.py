"""Django-Ninja API endpoints for planned_transactions app."""

import json
from datetime import date
from decimal import Decimal

from django.http import HttpRequest, HttpResponse
from django.utils.translation import gettext as _
from ninja import File, Form, Query, Router, Status
from ninja.files import UploadedFile

from common.auth import WorkspaceJWTAuth
from common.idempotency import parse_idempotency_key
from common.permissions import require_role
from common.throttle import validate_file_size
from core.schemas.common import DetailOut
from core.schemas.pagination import DEFAULT_PAGE_SIZE, PageSize, PaginatedOut
from planned_transactions.schemas import (
    PlannedTransactionCreate,
    PlannedTransactionExecute,
    PlannedTransactionOut,
    PlannedTransactionTotalsResponse,
    RecurringTransactionCreate,
    RecurringTransactionForecastOut,
    RecurringTransactionOut,
)
from planned_transactions.services import PlannedTransactionService, RecurringTransactionService
from workspaces.models import WRITE_ROLES

router = Router(tags=['Planned Transactions'])
recurring_router = Router(tags=['Recurring Transactions'])

ORDERING_PATTERN = r'^(-?(name|amount|status|planned_date|type|category__name|account__name|currency__code))$'


# =============================================================================
# Planned Transaction Endpoints
# =============================================================================


@router.get('', response=PaginatedOut[PlannedTransactionOut], auth=WorkspaceJWTAuth())
def list_planned(
    request: HttpRequest,
    status: str | None = Query(None),
    type: list[str] | None = Query(None),
    account_id: list[int] | None = Query(None),
    currency_code: list[str] | None = Query(None),
    start_date: date | None = Query(None),
    end_date: date | None = Query(None),
    category_id: list[int] | None = Query(None),
    budget_id: list[int] | None = Query(None),
    search: str | None = Query(None),
    amount_gte: Decimal | None = Query(None),
    amount_lte: Decimal | None = Query(None),
    include_overdue: bool = Query(False),
    ordering: str | None = Query(None, pattern=ORDERING_PATTERN),
    page: int = Query(1, ge=1),
    page_size: PageSize = Query(DEFAULT_PAGE_SIZE),
):
    """List planned transactions for the current workspace with optional filters.

    currency_code filters by the planned transaction's own stored currency;
    unknown codes match nothing (filters are not resource lookups).

    type filters income | expense; unknown values match nothing (filters
    are not resource lookups).

    include_overdue=true (D97) extends a start_date range back over every
    PENDING item dated before it - nothing overdue is out of sight; under
    the default planned_date ordering those rows land first. Without
    start_date it is a no-op; totals accepts the same flag (filter parity).

    Each row carries paid_amount/paid_date/paid_account_name/paid_category
    read from its linked transaction (D95/D96 - null when unpaid or gone)
    and is_overdue (pending with planned_date before today).
    """
    workspace_id = request.auth.current_workspace_id
    return PlannedTransactionService.list(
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
        ordering=ordering,
        page=page,
        page_size=page_size,
    )


@router.post(
    '', response={201: PlannedTransactionOut, 400: dict, 403: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth()
)
def create_planned(request: HttpRequest, data: PlannedTransactionCreate):
    """Create a new planned transaction (requires write access).

    Optional `Idempotency-Key` request header: if present, a replay with the
    same key (per user, within 24h) returns the original planned transaction
    instead of creating a duplicate. See `PlannedTransactionService.create`.
    """
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)

    idempotency_key, error = parse_idempotency_key(request)
    if error:
        return Status(400, error)

    planned = PlannedTransactionService.create(user, workspace_id, data, idempotency_key=idempotency_key)
    return Status(201, planned)


@router.get('/totals', response=PlannedTransactionTotalsResponse, auth=WorkspaceJWTAuth())
def planned_totals(
    request: HttpRequest,
    status: str | None = Query(None),
    type: list[str] | None = Query(None),
    account_id: list[int] | None = Query(None),
    start_date: date | None = Query(None),
    end_date: date | None = Query(None),
    category_id: list[int] | None = Query(None),
    budget_id: list[int] | None = Query(None),
    currency_code: list[str] | None = Query(None),
    search: str | None = Query(None),
    amount_gte: Decimal | None = Query(None),
    amount_lte: Decimal | None = Query(None),
    include_overdue: bool = Query(False),
    group_by: str = Query('currency', pattern=r'^(currency|category|type)$'),
):
    """Get aggregated planned transaction totals grouped by type, currency or category.

    The type branch mirrors the transactions totals endpoint: one row per
    (type, currency), `group` carrying "income"/"expense". The default
    stays currency (the planned strip's existing wire contract); the
    frontend sends group_by=type explicitly for the per-type strip.
    currency_code filters by the planned transaction's own stored currency;
    unknown codes match nothing (filters are not resource lookups).

    type filters income | expense (filter parity with the list endpoint);
    unknown values match nothing (filters are not resource lookups).

    include_overdue=true matches the list endpoint's flag (D97 filter
    parity). Done items sum what was paid when recorded, else the planned
    amount (D95).
    """
    workspace_id = request.auth.current_workspace_id
    return {
        'totals': PlannedTransactionService.totals(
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
            group_by=group_by,
        )
    }


# Specific routes must come before parameterized routes
@router.get('/export/', auth=WorkspaceJWTAuth())
def export_planned_transactions(
    request: HttpRequest,
    status: str | None = Query(None),
    start_date: date | None = Query(None),
    end_date: date | None = Query(None),
):
    """Export planned transactions as JSON."""
    workspace_id = request.auth.current_workspace_id

    export_data = PlannedTransactionService.export(workspace_id, status, start_date, end_date)
    response = HttpResponse(
        json.dumps(export_data, indent=2),
        content_type='application/json',
    )
    response['Content-Disposition'] = 'attachment; filename=planned_export.json'
    return response


@router.post('/import', response={201: dict, 400: dict, 403: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth())
def import_planned_transactions(
    request: HttpRequest,
    account_id: int = Form(...),
    budget_id: int | None = Form(None),
    file: UploadedFile = File(...),
):
    """Import planned transactions from a JSON file into an account (requires write access)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)

    validate_file_size(file, max_size_mb=5)

    try:
        data = json.loads(file.read())
    except (json.JSONDecodeError, UnicodeDecodeError):
        return Status(400, {'detail': _('Invalid JSON file.')})

    count = PlannedTransactionService.import_data(user, workspace_id, account_id, data, budget_id)
    if count == 0:
        return Status(201, {'message': _('No new planned transactions to import.')})
    return Status(201, {'message': _('Successfully imported %(count)s new planned transactions.') % {'count': count}})


# Parameterized routes must come after specific routes
@router.get('/{planned_id}', response={200: PlannedTransactionOut, 404: DetailOut}, auth=WorkspaceJWTAuth())
def get_planned(request: HttpRequest, planned_id: int):
    """Get a specific planned transaction by ID."""
    workspace_id = request.auth.current_workspace_id
    return PlannedTransactionService.get_planned(planned_id, workspace_id)


@router.put(
    '/{planned_id}',
    response={200: PlannedTransactionOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def update_planned(request: HttpRequest, planned_id: int, data: PlannedTransactionCreate):
    """Update a planned transaction (requires write access)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)

    planned = PlannedTransactionService.update(user, workspace_id, planned_id, data)
    return planned


@router.delete('/{planned_id}', response={204: None, 403: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth())
def delete_planned(request: HttpRequest, planned_id: int):
    """Delete a planned transaction (requires write access)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)

    PlannedTransactionService.delete(workspace_id, planned_id)
    return Status(204, None)


@router.post(
    '/{planned_id}/execute',
    response={200: PlannedTransactionOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def execute_planned(request: HttpRequest, planned_id: int, data: PlannedTransactionExecute):
    """Execute a planned transaction, booking the actual transaction in-request (requires write access).

    All body fields are optional: an omitted payment_date books on the
    plan's own planned_date (or today when that is still ahead), an omitted
    amount books the planned amount (payment_amount stays NULL - as
    planned), and omitted account_id/category_id book on the plan's own
    account/category. The overrides apply to the transaction only - the
    plan's own values are never rewritten. The transaction and the done
    status land in one request: the response carries transaction_id.
    """
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)

    planned = PlannedTransactionService.execute(
        user,
        workspace_id,
        planned_id,
        payment_date=data.payment_date,
        amount=data.amount,
        account_id=data.account_id,
        category_id=data.category_id,
    )
    return planned


@router.post(
    '/{planned_id}/unpay',
    response={200: PlannedTransactionOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def unpay_planned(request: HttpRequest, planned_id: int):
    """Undo a payment (requires write access).

    Deletes the linked transaction (attachment storage swept with it) and
    returns the item to pending with payment_date and payment_amount
    cleared - the pay notice's Undo action. An item with no transaction
    left just becomes pending.
    """
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    return PlannedTransactionService.unpay(user, workspace_id, planned_id)


@router.post(
    '/{planned_id}/restore',
    response={200: PlannedTransactionOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def restore_planned(request: HttpRequest, planned_id: int):
    """Restore a cancelled planned transaction to pending (requires write access).

    The dedicated endpoint replaces the frontend's full-replace PUT for the
    cancel-undo action; only cancelled items restore.
    """
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    return PlannedTransactionService.restore(user, workspace_id, planned_id)


# =============================================================================
# Recurring Transaction Endpoints
# =============================================================================


@recurring_router.get('', response=list[RecurringTransactionOut], auth=WorkspaceJWTAuth())
def list_recurring(request: HttpRequest, include_inactive: bool = Query(False)):
    """List recurring transaction rules of the current workspace (non-paginated).

    Active rules only by default; include_inactive=true also returns paused rules.
    """
    workspace_id = request.auth.current_workspace_id
    return RecurringTransactionService.list(workspace_id, include_inactive)


@recurring_router.post(
    '',
    response={201: RecurringTransactionOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def create_recurring(request: HttpRequest, data: RecurringTransactionCreate):
    """Create a recurring transaction rule (requires write access).

    The first upfront_count occurrences materialize immediately
    (sync-generate); with materialize_all, every occurrence up to end_date
    materializes instead. With adopt_planned_id in the payload, the
    referenced pending planned transaction is adopted as the first
    occurrence instead of duplicated.
    """
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    return Status(201, RecurringTransactionService.create(user, workspace_id, data))


# Flat routes register BEFORE the parameterized /{recurring_id} routes below:
# registration order is the only mechanism, and Ninja compiles /{recurring_id}
# to a str converter, so a /forecast route placed after it is unreachable.
@recurring_router.get(
    '/forecast',
    response={200: list[RecurringTransactionForecastOut], 400: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def forecast_recurring(
    request: HttpRequest,
    start_date: date = Query(...),
    end_date: date = Query(...),
):
    """Forecast upcoming occurrences of the workspace's active recurring rules.

    Read-only projection of the rules' schedules over [start_date,
    end_date]: each active rule contributes its occurrences from its next
    unmaterialized occurrence (or the first on/after start_date when that
    is later) through end_date and the rule's own end date. A date that
    already has a planned item from the same rule (any status) is skipped;
    paused and ended rules forecast nothing. The range spans at most
    MAX_FORECAST_RANGE_DAYS days - a longer one answers 400
    calendar_range_too_long. No rows are created and no generation
    pointers move.
    """
    workspace_id = request.auth.current_workspace_id
    return RecurringTransactionService.forecast(workspace_id, start_date, end_date)


@recurring_router.get(
    '/{recurring_id}', response={200: RecurringTransactionOut, 404: DetailOut}, auth=WorkspaceJWTAuth()
)
def get_recurring(request: HttpRequest, recurring_id: int):
    """Get a specific recurring transaction rule by ID."""
    workspace_id = request.auth.current_workspace_id
    return RecurringTransactionService.get_recurring(recurring_id, workspace_id)


@recurring_router.put(
    '/{recurring_id}',
    response={200: RecurringTransactionOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def update_recurring(request: HttpRequest, recurring_id: int, data: RecurringTransactionCreate):
    """Update (full-replace) a recurring transaction rule (requires write access).

    is_active is part of the replace payload: omitted it defaults to True (a
    PUT that leaves it out re-activates a paused rule), send false to pause.
    Edits are future-only - already-materialized pending rows are untouched.
    The update also sync-generates like create: the upfront window fills
    to upfront_count immediately, and materialize_all materializes new
    occurrences up to end_date.
    """
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    return RecurringTransactionService.update(user, workspace_id, recurring_id, data)


@recurring_router.delete(
    '/{recurring_id}', response={204: None, 403: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth()
)
def delete_recurring(request: HttpRequest, recurring_id: int, delete_pending: bool = Query(False)):
    """Delete a recurring transaction rule (requires write access).

    delete_pending=true also deletes the rule's linked PENDING planned
    transactions; done/cancelled rows always survive.
    """
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    RecurringTransactionService.delete(workspace_id, recurring_id, delete_pending=delete_pending)
    return Status(204, None)
