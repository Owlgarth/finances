"""Django-Ninja API endpoints for the favorites app."""

from django.http import HttpRequest
from ninja import Router, Status

from common.auth import WorkspaceJWTAuth
from core.schemas.common import DetailOut
from favorites.schemas import FavoriteCreate, FavoriteMove, FavoriteOut, FavoriteUpdate
from favorites.services import FavoriteService

router = Router(tags=['Favorites'])


@router.get('', response=list[FavoriteOut], auth=WorkspaceJWTAuth())
def list_favorites(request: HttpRequest):
    """List all of the current user's favorites in the current workspace.

    Ordered by (position, id). Personal resource: every role, including
    viewers, manages only their own favorites - no role gate.
    """
    workspace_id = request.auth.current_workspace_id
    return FavoriteService.list(request.auth, workspace_id)


@router.post('', response={201: FavoriteOut, 400: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth())
def create_favorite(request: HttpRequest, data: FavoriteCreate):
    """Create a favorite (any role, including viewers - favorites are personal).

    400 covers the duplicate-name check (case-insensitive per user +
    workspace). 404 covers the resource-reference lookups: an unknown,
    foreign or archived account/category. Schema violations (unknown type,
    non-positive amount, over-length name) are Django Ninja 422s.
    """
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    return Status(201, FavoriteService.create(user, workspace_id, data))


@router.put('/{favorite_id}', response={200: FavoriteOut, 400: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth())
def update_favorite(request: HttpRequest, favorite_id: int, data: FavoriteUpdate):
    """Full-replace update of every editable field.

    All fields are direct assignments: an omitted key stores the schema
    default (None), clearing the field. 400: duplicate name. 404: unknown
    favorite, or a re-validated reference that fails.
    """
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    return FavoriteService.update(user, workspace_id, favorite_id, data)


@router.post(
    '/{favorite_id}/move',
    response={200: FavoriteOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def move_favorite(request: HttpRequest, favorite_id: int, data: FavoriteMove):
    """Swap the favorite with its neighbor in the given direction.

    direction is restricted to up/down by the schema - any other value is a
    schema 422. Moving past the end of the list is a no-op returning the
    favorite unchanged.
    """
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    return FavoriteService.move(user, workspace_id, favorite_id, data.direction)


@router.delete('/{favorite_id}', response={204: None, 404: DetailOut}, auth=WorkspaceJWTAuth())
def delete_favorite(request: HttpRequest, favorite_id: int):
    """Delete a favorite permanently."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    FavoriteService.delete(user, workspace_id, favorite_id)
    return Status(204, None)
