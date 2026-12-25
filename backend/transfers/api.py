"""Django-Ninja API endpoints for the transfers app."""

from datetime import date

from django.http import HttpRequest
from ninja import Query, Router, Status

from common.auth import WorkspaceJWTAuth
from common.permissions import require_role
from core.schemas.common import DetailOut
from core.schemas.pagination import DEFAULT_PAGE_SIZE, PageSize, PaginatedOut
from transfers.schemas import (
    TransferBetweenCreate,
    TransferBetweenUpdate,
    TransferCreate,
    TransferDestinationOut,
    TransferOut,
    TransferPersonOut,
)
from transfers.services import TransferService
from workspaces.models import WRITE_ROLES

router = Router(tags=['Transfers'])


@router.get('', response=PaginatedOut[TransferOut], auth=WorkspaceJWTAuth())
def list_transfers(
    request: HttpRequest,
    date_from: date | None = Query(None),
    date_to: date | None = Query(None),
    account_id: int | None = Query(None),
    counterparty: str | None = Query(None, max_length=120),
    page: int = Query(1, ge=1),
    page_size: PageSize = Query(DEFAULT_PAGE_SIZE),
):
    """List transfers for the current workspace (account_id matches either side, counterparty a person)."""
    workspace_id = request.auth.current_workspace_id
    return TransferService.list(
        user=request.auth,
        workspace_id=workspace_id,
        date_from=date_from,
        date_to=date_to,
        account_id=account_id,
        counterparty=counterparty,
        page=page,
        page_size=page_size,
    )


@router.get('/people', response=list[TransferPersonOut], auth=WorkspaceJWTAuth())
def list_people(request: HttpRequest):
    """Everyone money was sent to or received from, with totals per currency."""
    return TransferService.people(request.auth.current_workspace_id)


@router.get('/destinations', response=list[TransferDestinationOut], auth=WorkspaceJWTAuth())
def list_destinations(request: HttpRequest):
    """Accounts in the user's other workspaces that money can be moved to."""
    return TransferService.destinations(request.auth, request.auth.current_workspace_id)


@router.post(
    '/between-workspaces',
    response={201: TransferOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def create_transfer_between_workspaces(request: HttpRequest, data: TransferBetweenCreate):
    """Move money to an account in another workspace (requires write access in both)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    return Status(201, TransferService.create_between(user, workspace_id, data))


@router.patch(
    '/between-workspaces/{transfer_id}',
    response={200: TransferOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def update_transfer_between_workspaces(request: HttpRequest, transfer_id: int, data: TransferBetweenUpdate):
    """Change a transfer between workspaces on both sides (requires write access in both)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    return TransferService.update_between(user, workspace_id, transfer_id, data)


@router.get('/{transfer_id}', response={200: TransferOut, 404: DetailOut}, auth=WorkspaceJWTAuth())
def get_transfer(request: HttpRequest, transfer_id: int):
    """Get a specific transfer by ID."""
    workspace_id = request.auth.current_workspace_id
    return TransferService.get(request.auth, transfer_id, workspace_id)


@router.post('', response={201: TransferOut, 400: DetailOut, 403: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth())
def create_transfer(request: HttpRequest, data: TransferCreate):
    """Create a transfer between two accounts or with a person (requires write access)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    return Status(201, TransferService.create(user, workspace_id, data))


@router.put(
    '/{transfer_id}',
    response={200: TransferOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def update_transfer(request: HttpRequest, transfer_id: int, data: TransferCreate):
    """Update a transfer (requires write access)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    return TransferService.update(user, workspace_id, transfer_id, data)


@router.delete('/{transfer_id}', response={204: None, 403: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth())
def delete_transfer(request: HttpRequest, transfer_id: int):
    """Delete a transfer (requires write access)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    TransferService.delete(user, workspace_id, transfer_id)
    return Status(204, None)
