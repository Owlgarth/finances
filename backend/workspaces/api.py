"""Django-Ninja API endpoints for workspaces app."""

from django.http import HttpRequest
from ninja import Router, Status

from common.auth import JWTAuth, WorkspaceJWTAuth
from common.permissions import require_role
from core.schemas import DetailOut, MessageOut
from currencies.schemas import (
    CurrencyCatalogOut,
    CurrencyUsageOut,
    EnableCurrencyIn,
    EnabledCurrenciesOrderIn,
    EnabledCurrencyHideIn,
    EnabledCurrencyOut,
)
from currencies.services import CurrencyCatalogService
from users.two_factor import TwoFactorService
from workspaces.models import ADMIN_ROLES, OWNER_ROLES, Role
from workspaces.schemas import (
    MemberPasswordReset,
    UserWorkspaceSettingsOut,
    UserWorkspaceSettingsUpdate,
    WorkspaceCreate,
    WorkspaceDefaultBudgetIn,
    WorkspaceMemberAdd,
    WorkspaceMemberOut,
    WorkspaceMemberRoleUpdate,
    WorkspaceOut,
    WorkspaceSummaryOut,
    WorkspaceUpdate,
)
from workspaces.services import UserWorkspaceSettingsService, WorkspaceMemberService, WorkspaceService

router = Router(tags=['Workspaces'])


# =============================================================================
# Enabled Currencies Endpoints (global catalog enablement)
# =============================================================================


@router.get('/enabled-currencies', response=list[EnabledCurrencyOut], auth=WorkspaceJWTAuth())
def list_enabled_currencies(request: HttpRequest):
    """List the catalog currencies enabled for the current workspace, with usage.

    Each row carries a ``usage`` summary (counts plus the budgets whose
    currency set holds the code) so the settings section renders its usage
    lines from this one request (D65), and ``is_hidden`` (D67) so the
    section can show the hidden state and pickers can keep hidden
    currencies out of new-record offers.
    """
    workspace_id = request.auth.current_workspace_id
    rows = CurrencyCatalogService.list_enabled_rows(workspace_id)
    currencies = [row.currency for row in rows]
    usage_by_id = CurrencyCatalogService.usage_by_currency(workspace_id, currencies)
    for row in rows:
        row.currency.usage = usage_by_id[row.currency.id]
        row.currency.is_hidden = row.is_hidden
    return currencies


@router.get(
    '/enabled-currencies/{code}/usage',
    response={200: CurrencyUsageOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def get_enabled_currency_usage(request: HttpRequest, code: str):
    """Report what references an enabled currency (counts + budget names).

    No role gate - any member may read it (it feeds the row labels).
    """
    return CurrencyCatalogService.usage(request.auth.current_workspace_id, code)


@router.post(
    '/enabled-currencies',
    response={201: CurrencyCatalogOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def enable_currency(request: HttpRequest, data: EnableCurrencyIn):
    """Enable a catalog currency, or create and enable a custom currency (custom=true)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, ADMIN_ROLES)
    if data.custom:
        currency = CurrencyCatalogService.create_custom(user, workspace_id, data.code, data.name, data.symbol)
    else:
        currency = CurrencyCatalogService.enable(user, workspace_id, data.code)
    return Status(201, currency)


@router.delete(
    '/enabled-currencies/{code}',
    response={204: None, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def disable_currency(request: HttpRequest, code: str, remove_from_budgets: bool = False):
    """Disable a currency for the current workspace (owner or admin).

    With ``remove_from_budgets=true`` the budget currency-set rows holding
    it are deleted too, in the same transaction; every other reference
    (accounts, transactions, plans, rules, category budgets) still blocks.
    """
    workspace_id = request.auth.current_workspace_id
    require_role(request.auth, workspace_id, ADMIN_ROLES)
    CurrencyCatalogService.disable(workspace_id, code, remove_from_budgets=remove_from_budgets)
    return Status(204, None)


@router.put(
    '/enabled-currencies',
    response={200: list[CurrencyCatalogOut], 400: DetailOut, 403: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def reorder_enabled_currencies(request: HttpRequest, data: EnabledCurrenciesOrderIn):
    """Reorder the workspace's enabled currencies (owner or admin).

    ``currency_codes`` must list exactly the currently-enabled codes in
    their new order (same set, any order; anything else is a 400
    currency_order_mismatch). Returns the reordered enabled list - its
    first entry (position 0) becomes the workspace's primary currency.
    """
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, ADMIN_ROLES)
    return CurrencyCatalogService.set_enabled_order(user, workspace_id, data.currency_codes)


@router.patch(
    '/enabled-currencies/{code}',
    response={200: EnabledCurrencyOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def set_enabled_currency_hidden(request: HttpRequest, code: str, data: EnabledCurrencyHideIn):
    """Hide or un-hide an enabled currency for the current workspace (owner or admin).

    Hiding only changes what pickers offer for NEW records (D67) - records
    using the currency keep working. Hiding the position-first row (the
    workspace's main currency) is rejected with 400 main_currency_hidden;
    un-hiding any row is always allowed, and making a hidden currency main
    via the reorder endpoint clears the flag. Returns the row with its
    fresh usage summary.
    """
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, ADMIN_ROLES)
    currency = CurrencyCatalogService.set_hidden(user, workspace_id, code, data.is_hidden)
    currency.usage = CurrencyCatalogService.usage(workspace_id, code)
    currency.is_hidden = data.is_hidden
    return currency


# =============================================================================
# Workspace Endpoints
# =============================================================================


@router.get('', response=list[WorkspaceOut], auth=JWTAuth())
def list_workspaces(request: HttpRequest):
    """List all workspaces the current user has access to."""
    return WorkspaceService.list_for_user(request.auth)


@router.post('', response={201: WorkspaceOut, 404: DetailOut}, auth=JWTAuth())
def create_workspace_endpoint(request: HttpRequest, data: WorkspaceCreate):
    """Create a new workspace. User becomes owner; switch_to=false (D83)
    leaves the current workspace unchanged instead of auto-switching.

    ``currency_codes`` (optional, first = primary) is enabled verbatim when
    sent; otherwise ``currency_code`` plus silent defaults. Unknown codes in
    an explicit list return 404 (unknown_currency).
    """
    workspace = WorkspaceService.create_workspace(
        user=request.auth,
        name=data.name,
        currency_code=data.currency_code,
        create_demo=False,
        currency_codes=data.currency_codes,
        icon=data.icon,
        color=data.color,
        switch_to=data.switch_to,
    )
    return Status(201, WorkspaceService._to_response(workspace, Role.OWNER))


# IMPORTANT: /current routes must come BEFORE /{workspace_id} routes
@router.get('/current', response={200: WorkspaceOut, 404: DetailOut}, auth=WorkspaceJWTAuth())
def get_current_workspace_info(request: HttpRequest):
    """Get current workspace details."""
    return WorkspaceService.get_current(request.auth)


@router.get(
    '/current/summary',
    response={200: WorkspaceSummaryOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def get_current_workspace_summary(request: HttpRequest):
    """Member/account/budget counts for the current workspace's overview (D81).

    No role gate - any member may read it (it feeds the overview cards).
    Accounts count non-archived rows; budgets count active rows.
    """
    return WorkspaceService.get_current_summary(request.auth)


@router.put('/current', response={200: WorkspaceOut, 403: DetailOut}, auth=WorkspaceJWTAuth())
def update_current_workspace(request: HttpRequest, data: WorkspaceUpdate):
    """Update current workspace (requires owner or admin role)."""
    workspace_id = request.auth.current_workspace_id
    user_role = require_role(request.auth, workspace_id, ADMIN_ROLES)
    return WorkspaceService.update(workspace_id, data, user_role)


# IMPORTANT: flat personal routes (like /current above) must come BEFORE the
# /{workspace_id} routes - the {workspace_id} pattern matches ANY non-slash
# segment, so a flat route registered below it answers 405 (Allow: DELETE)
# into the delete-workspace pattern instead of its own operation.
@router.get('/member-settings', response=UserWorkspaceSettingsOut, auth=WorkspaceJWTAuth())
def get_member_settings(request: HttpRequest):
    """Get the current member's page-default settings for the current workspace.

    Personal resource (bookmarks precedent): every role, including viewers,
    manages only their own settings - no role gate. get_or_create: a member
    who never touched their defaults still gets the full fresh shape
    (every facet null = no preference; the page falls back to its built-in).
    """
    return UserWorkspaceSettingsService.get(request.auth, request.auth.current_workspace_id)


@router.patch('/member-settings', response=UserWorkspaceSettingsOut, auth=WorkspaceJWTAuth())
def update_member_settings(request: HttpRequest, data: UserWorkspaceSettingsUpdate):
    """Update the current member's page defaults (any role, including viewers - personal).

    Only changed page keys are sent; a present page key replaces that page's
    whole sub-object (facets omitted inside it reset to null), absent page
    keys are untouched. Returns the full GET shape. Schema violations
    (unknown enum literal, wrong type) are Django Ninja 422s.
    """
    return UserWorkspaceSettingsService.update(request.auth, request.auth.current_workspace_id, data)


@router.delete('/{workspace_id}', response={204: None, 403: DetailOut, 404: DetailOut}, auth=JWTAuth())
def delete_workspace_endpoint(request: HttpRequest, workspace_id: int):
    """Delete a workspace. Only the owner can delete it."""
    WorkspaceMemberService.validate_access(workspace_id, request.auth)
    require_role(request.auth, workspace_id, OWNER_ROLES)
    WorkspaceService.delete_workspace(user=request.auth, workspace_id=workspace_id)
    return Status(204, None)


@router.post('/{workspace_id}/switch', response={200: MessageOut, 404: DetailOut}, auth=JWTAuth())
def switch_workspace(request: HttpRequest, workspace_id: int):
    """Switch to a different workspace."""
    return WorkspaceService.switch_workspace(request.auth, workspace_id)


@router.put(
    '/{workspace_id}/default-budget',
    response={200: WorkspaceOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=JWTAuth(),
)
def set_default_budget(request: HttpRequest, workspace_id: int, data: WorkspaceDefaultBudgetIn):
    """Set (or clear) the workspace's default budget (requires owner or admin role).

    Takes an explicit workspace id so it works right after a legacy import,
    which can create several workspaces beyond the current one.
    """
    WorkspaceMemberService.validate_access(workspace_id, request.auth)
    user_role = require_role(request.auth, workspace_id, ADMIN_ROLES)
    return WorkspaceService.set_default_budget(workspace_id, data.budget_id, user_role)


# =============================================================================
# Workspace Members Endpoints
# =============================================================================

# IMPORTANT: Specific routes must come BEFORE parameterized routes to avoid
# path matching issues (e.g., "leave" or "add" being matched as {member_user_id})


@router.get('/{workspace_id}/members', response={200: list[WorkspaceMemberOut], 404: DetailOut}, auth=JWTAuth())
def list_workspace_members(request: HttpRequest, workspace_id: int):
    """
    List all members in the workspace.
    Any workspace member can view the member list.
    """
    WorkspaceMemberService.validate_access(workspace_id, request.auth)
    return WorkspaceMemberService.list_members(workspace_id)


@router.post(
    '/{workspace_id}/members/add', response={201: dict, 400: DetailOut, 403: DetailOut, 404: DetailOut}, auth=JWTAuth()
)
def add_member_to_workspace(request: HttpRequest, workspace_id: int, data: WorkspaceMemberAdd):
    """
    Add a new member to the workspace.

    Behavior:
    - If user exists: Add them to workspace (password ignored)
    - If user doesn't exist: Create user, add to workspace. With a password it
      becomes their initial password; without one the new user gets a
      set-password link by email.
    """
    user = request.auth
    WorkspaceMemberService.validate_access(workspace_id, user)
    require_role(user, workspace_id, ADMIN_ROLES)
    return Status(201, WorkspaceMemberService.add_member(user, workspace_id, data))


@router.post(
    '/{workspace_id}/members/leave', response={200: MessageOut, 400: DetailOut, 404: DetailOut}, auth=JWTAuth()
)
def leave_workspace(request: HttpRequest, workspace_id: int):
    """
    Leave the workspace (remove yourself).

    Business rules:
    - Owner cannot leave (must transfer ownership first)
    """
    WorkspaceMemberService.validate_access(workspace_id, request.auth)
    return WorkspaceMemberService.leave(request.auth, workspace_id)


@router.put(
    '/{workspace_id}/members/{member_user_id}/role',
    response={200: dict, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=JWTAuth(),
)
def update_member_role(
    request: HttpRequest,
    workspace_id: int,
    member_user_id: int,
    data: WorkspaceMemberRoleUpdate,
):
    """
    Update a member's role in the workspace.

    Business rules:
    - Cannot change owner role (only one owner per workspace)
    - Admin cannot change other admins or owner
    - Cannot change your own role
    """
    user = request.auth
    WorkspaceMemberService.validate_access(workspace_id, user)
    current_role = require_role(user, workspace_id, ADMIN_ROLES)
    return WorkspaceMemberService.update_role(user, workspace_id, member_user_id, data.role, current_role)


@router.delete(
    '/{workspace_id}/members/{member_user_id}',
    response={204: None, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=JWTAuth(),
)
def remove_member_from_workspace(request: HttpRequest, workspace_id: int, member_user_id: int):
    """
    Remove a member from the workspace.

    Business rules:
    - Cannot remove owner
    - Admin cannot remove other admins
    - Cannot remove yourself (use leave endpoint instead)
    """
    user = request.auth
    WorkspaceMemberService.validate_access(workspace_id, user)
    current_role = require_role(user, workspace_id, ADMIN_ROLES)
    WorkspaceMemberService.remove_member(user, workspace_id, member_user_id, current_role)
    return Status(204, None)


@router.put(
    '/{workspace_id}/members/{user_id}/reset-password',
    response={200: MessageOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=JWTAuth(),
)
def reset_member_password(
    request: HttpRequest,
    workspace_id: int,
    user_id: int,
    data: MemberPasswordReset,
):
    """
    Reset a workspace member's password (admin action).

    Security rules:
    - Owner can reset password for: admin, member, viewer
    - Admin can reset password for: member, viewer only (NOT other admins)
    - Cannot reset own password (use change password feature instead)
    - Cannot reset owner's password
    """
    user = request.auth
    WorkspaceMemberService.validate_access(workspace_id, user)
    current_role = require_role(user, workspace_id, ADMIN_ROLES)
    return WorkspaceMemberService.reset_password(user, workspace_id, user_id, data.new_password, current_role)


@router.post(
    '/{workspace_id}/members/{user_id}/reset-2fa',
    response={200: MessageOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=JWTAuth(),
)
def reset_member_2fa(request: HttpRequest, workspace_id: int, user_id: int):
    """Reset a workspace member's two-factor authentication (admin action)."""
    user = request.auth
    WorkspaceMemberService.validate_access(workspace_id, user)
    current_role = require_role(user, workspace_id, ADMIN_ROLES)
    return Status(200, TwoFactorService.admin_reset(user, workspace_id, user_id, current_role))
