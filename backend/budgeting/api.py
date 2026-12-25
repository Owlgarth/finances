"""Django-Ninja API endpoints for the budgeting app."""

from django.http import HttpRequest
from django.utils import timezone
from ninja import Query, Router, Status

from budgeting.schemas import (
    BudgetArchive,
    BudgetCreate,
    BudgetOut,
    BudgetUpdate,
    BudgetUsageOut,
    CategoryBudgetOut,
    CategoryBudgetSet,
    PeriodCreate,
    PeriodOut,
    PeriodRangeOut,
    PeriodUpdate,
    PlanApplyForwardIn,
    PlanCopyIn,
)
from budgeting.services import BudgetService, CategoryBudgetService, PeriodService
from categories.schemas import (
    CategoryArchive,
    CategoryCreate,
    CategoryMerge,
    CategoryMergeListOut,
    CategoryMergeOut,
    CategoryMove,
    CategoryOut,
    CategoryUpdate,
    CategoryUsageOut,
    MergePreviewOut,
)
from categories.services import CategoryService
from common.auth import WorkspaceJWTAuth
from common.dates import RecordDate
from common.permissions import require_role
from core.schemas.common import DetailOut
from workspaces.models import ADMIN_ROLES, WRITE_ROLES

router = Router(tags=['Budgets'])


# =============================================================================
# Budget Endpoints
# =============================================================================


@router.get('', response=list[BudgetOut], auth=WorkspaceJWTAuth())
def list_budgets(request: HttpRequest, include_inactive: bool = Query(False)):
    """List all budgets in the current workspace."""
    workspace_id = request.auth.current_workspace_id
    return BudgetService.list(workspace_id, include_inactive)


@router.post('', response={201: BudgetOut, 400: DetailOut, 403: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth())
def create_budget(request: HttpRequest, data: BudgetCreate):
    """Create a new budget (requires owner or admin role)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, ADMIN_ROLES)
    return Status(201, BudgetService.create(user, workspace_id, data))


# Registered before /{budget_id}; the int converter also keeps 'categories' from
# ever matching that route.
@router.get('/categories', response=list[CategoryOut], auth=WorkspaceJWTAuth())
def list_workspace_categories(request: HttpRequest, include_archived: bool = Query(False)):
    """List categories across all budgets of the current workspace (filter pickers)."""
    workspace_id = request.auth.current_workspace_id
    return CategoryService.list_workspace(workspace_id, include_archived)


@router.get('/{budget_id}', response={200: BudgetOut, 404: DetailOut}, auth=WorkspaceJWTAuth())
def get_budget(request: HttpRequest, budget_id: int):
    """Get a specific budget."""
    workspace_id = request.auth.current_workspace_id
    return BudgetService.get(budget_id, workspace_id)


@router.put(
    '/{budget_id}', response={200: BudgetOut, 400: DetailOut, 403: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth()
)
def update_budget(request: HttpRequest, budget_id: int, data: BudgetUpdate):
    """Update a budget (requires owner or admin role). Cadence changes apply forward only."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, ADMIN_ROLES)
    return BudgetService.update(user, workspace_id, budget_id, data)


@router.patch(
    '/{budget_id}/archive', response={200: BudgetOut, 403: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth()
)
def set_budget_archive_status(request: HttpRequest, budget_id: int, data: BudgetArchive):
    """Archive or unarchive a budget (set is_active)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, ADMIN_ROLES)
    return BudgetService.set_archive_status(user, workspace_id, budget_id, data)


@router.delete('/{budget_id}', response={204: None, 403: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth())
def delete_budget(request: HttpRequest, budget_id: int):
    """Delete a budget and its periods (requires owner or admin role)."""
    workspace_id = request.auth.current_workspace_id
    require_role(request.auth, workspace_id, ADMIN_ROLES)
    BudgetService.delete(workspace_id, budget_id)
    return Status(204, None)


@router.get(
    '/{budget_id}/usage', response={200: BudgetUsageOut, 403: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth()
)
def get_budget_usage(request: HttpRequest, budget_id: int):
    """Count what deleting this budget would remove (requires owner or admin role).

    Admin-gated: the counts, other members' bookmarks included, feed
    the delete confirmation - BudgetService.usage documents each number."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, ADMIN_ROLES)
    return BudgetService.usage(workspace_id, budget_id)


# =============================================================================
# Period Endpoints
# =============================================================================


@router.get(
    '/{budget_id}/periods/current', response={200: PeriodOut, 400: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth()
)
def get_current_period(request: HttpRequest, budget_id: int, date_: RecordDate | None = Query(None, alias='date')):
    """Get the period covering the given date (default today), materializing it lazily."""
    workspace_id = request.auth.current_workspace_id
    budget = BudgetService.get(budget_id, workspace_id)
    target_date = date_ or timezone.localdate()
    return PeriodService.get_or_create_for_date(request.auth, budget, target_date)


# Flat '/periods/next' registered before the parameterized /{period_id} routes,
# like '/periods/current' above.
@router.get(
    '/{budget_id}/periods/next', response={200: PeriodRangeOut, 400: DetailOut, 404: DetailOut}, auth=WorkspaceJWTAuth()
)
def get_next_period(request: HttpRequest, budget_id: int):
    """Preview the next auto-created period (newest end + 1, same clamp) without creating it."""
    workspace_id = request.auth.current_workspace_id
    budget = BudgetService.get(budget_id, workspace_id)
    start, end, name = PeriodService.next_range(budget)
    return PeriodRangeOut(start_date=start, end_date=end, name=name)


@router.get('/{budget_id}/periods', response={200: list[PeriodOut], 404: DetailOut}, auth=WorkspaceJWTAuth())
def list_periods(request: HttpRequest, budget_id: int):
    """List all periods of a budget, newest first."""
    workspace_id = request.auth.current_workspace_id
    return PeriodService.list(workspace_id, budget_id)


@router.post(
    '/{budget_id}/periods',
    response={201: PeriodOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def create_custom_period(request: HttpRequest, budget_id: int, data: PeriodCreate):
    """Create a custom period with an explicit range (requires owner or admin role)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, ADMIN_ROLES)
    return Status(201, PeriodService.create_custom(user, workspace_id, budget_id, data))


@router.put(
    '/{budget_id}/periods/{period_id}',
    response={200: PeriodOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def update_custom_period(request: HttpRequest, budget_id: int, period_id: int, data: PeriodUpdate):
    """Update a custom period (auto-created periods are immutable)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, ADMIN_ROLES)
    return PeriodService.update_custom(user, workspace_id, budget_id, period_id, data)


@router.delete(
    '/{budget_id}/periods/{period_id}',
    response={204: None, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def delete_custom_period(request: HttpRequest, budget_id: int, period_id: int):
    """Delete a custom period, or an automatic period that has not started
    yet (once it has started it holds live plan and actuals and can no
    longer be deleted)."""
    workspace_id = request.auth.current_workspace_id
    require_role(request.auth, workspace_id, ADMIN_ROLES)
    PeriodService.delete(workspace_id, budget_id, period_id)
    return Status(204, None)


# Plan operations: bulk plan mutations are admin-gated, like the
# budget write/archive/delete routes above.
@router.post(
    '/{budget_id}/periods/{period_id}/plan/clear',
    response={200: PeriodOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def clear_period_plan(request: HttpRequest, budget_id: int, period_id: int):
    """Set every planned amount of the period to zero, keeping the rows (requires owner or admin role)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, ADMIN_ROLES)
    return CategoryBudgetService.clear_plan(user, workspace_id, budget_id, period_id)


@router.post(
    '/{budget_id}/periods/{period_id}/plan/copy',
    response={200: PeriodOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def copy_period_plan(request: HttpRequest, budget_id: int, period_id: int, data: PlanCopyIn):
    """Replace the period's plan with another period's plan of this budget (requires owner or admin role)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, ADMIN_ROLES)
    return CategoryBudgetService.copy_plan(user, workspace_id, budget_id, period_id, data.from_period_id)


@router.post(
    '/{budget_id}/periods/{period_id}/plan/apply-forward',
    response={200: PeriodOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def apply_period_plan_forward(request: HttpRequest, budget_id: int, period_id: int, data: PlanApplyForwardIn):
    """Copy the listed categories' amounts from this period to every later period (requires owner or admin role)."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, ADMIN_ROLES)
    return CategoryBudgetService.apply_forward(user, workspace_id, budget_id, period_id, data.category_ids)


# =============================================================================
# Category Endpoints (day-to-day budgeting: WRITE_ROLES, like transactions)
# =============================================================================


@router.get('/{budget_id}/categories', response={200: list[CategoryOut], 404: DetailOut}, auth=WorkspaceJWTAuth())
def list_categories(request: HttpRequest, budget_id: int, include_archived: bool = Query(False)):
    """List categories of a budget."""
    workspace_id = request.auth.current_workspace_id
    return CategoryService.list(workspace_id, budget_id, include_archived)


@router.post(
    '/{budget_id}/categories',
    response={201: CategoryOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def create_category(request: HttpRequest, budget_id: int, data: CategoryCreate):
    """Create a category under a budget."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    return Status(201, CategoryService.create(user, workspace_id, budget_id, data))


@router.put(
    '/{budget_id}/categories/{category_id}',
    response={200: CategoryOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def update_category(request: HttpRequest, budget_id: int, category_id: int, data: CategoryUpdate):
    """Rename a category."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    return CategoryService.update(user, workspace_id, budget_id, category_id, data)


@router.patch(
    '/{budget_id}/categories/{category_id}/archive',
    response={200: CategoryOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def set_category_archive_status(request: HttpRequest, budget_id: int, category_id: int, data: CategoryArchive):
    """Archive or unarchive a category."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    return CategoryService.set_archive_status(user, workspace_id, budget_id, category_id, data)


@router.post(
    '/{budget_id}/categories/{category_id}/merge',
    response={200: CategoryMergeOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def merge_category(request: HttpRequest, budget_id: int, category_id: int, data: CategoryMerge):
    """Merge another category into this one; the source category is deleted.

    The response adds merge_id to the category fields - the undo record's
    id, undoable for 24 hours after the merge.
    """
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    target, merge_id = CategoryService.merge(user, workspace_id, budget_id, category_id, data)
    payload = CategoryOut.model_validate(target)
    return Status(200, CategoryMergeOut(**payload.model_dump(), merge_id=merge_id))


@router.get(
    '/{budget_id}/categories/{category_id}/merges',
    response={200: list[CategoryMergeListOut], 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def list_category_merges(request: HttpRequest, budget_id: int, category_id: int):
    """List the undoable merges into this category, newest first.

    No role gate: merge history into a shared category is member-visible,
    like the category list. Each entry carries undoable_until so the UI
    can show when the undo closes.
    """
    workspace_id = request.auth.current_workspace_id
    return CategoryService.list_merges_into(workspace_id, budget_id, category_id)


@router.post(
    '/{budget_id}/categories/merges/{merge_id}/undo',
    response={200: CategoryOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def undo_category_merge(request: HttpRequest, budget_id: int, merge_id: int):
    """Undo a merge within 24 hours of it: the source category is recreated.

    Rows the merge moved return to the recreated source (rows deleted since
    are skipped), summed plans split back to their original amounts, and the
    record is consumed. Requires owner, admin or member role (the merge's
    own gate).
    """
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    return CategoryService.undo(user, workspace_id, budget_id, merge_id)


@router.get(
    '/{budget_id}/categories/{source_id}/merge-preview',
    response={200: MergePreviewOut, 400: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def get_category_merge_preview(request: HttpRequest, budget_id: int, source_id: int, into: int = Query(...)):
    """Preview what merging this category into another would change.

    Read-only mirror of the merge: the counts are exactly the rows it
    re-points and the plan lines mirror its sum-or-move logic. Validation
    matches the merge (same budget, never itself). No role gate.
    """
    workspace_id = request.auth.current_workspace_id
    return CategoryService.merge_preview(workspace_id, budget_id, source_id, into)


@router.post(
    '/{budget_id}/categories/{category_id}/move',
    response={200: CategoryOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def move_category(request: HttpRequest, budget_id: int, category_id: int, data: CategoryMove):
    """Move a category one slot up or down its budget's active ordering."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    return CategoryService.move(user, workspace_id, budget_id, category_id, data.direction)


@router.get(
    '/{budget_id}/categories/{category_id}/usage',
    response={200: CategoryUsageOut, 400: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def get_category_usage(request: HttpRequest, budget_id: int, category_id: int):
    """Count what a delete would uncategorize and list the category's plans.

    Feed for the delete confirmation sheet: the merge preview's five counts
    plus the planned amounts per period and currency. No role gate.
    """
    workspace_id = request.auth.current_workspace_id
    return CategoryService.usage(workspace_id, budget_id, category_id)


@router.delete(
    '/{budget_id}/categories/{category_id}',
    response={204: None, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def delete_category(request: HttpRequest, budget_id: int, category_id: int):
    """Delete a category (transactions referencing it become uncategorized)."""
    workspace_id = request.auth.current_workspace_id
    require_role(request.auth, workspace_id, WRITE_ROLES)
    CategoryService.delete(workspace_id, budget_id, category_id)
    return Status(204, None)


# =============================================================================
# CategoryBudget Endpoints (planned amounts per period)
# =============================================================================


@router.get(
    '/{budget_id}/periods/{period_id}/category-budgets',
    response={200: list[CategoryBudgetOut], 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def list_category_budgets(request: HttpRequest, budget_id: int, period_id: int):
    """List planned amounts of a period."""
    workspace_id = request.auth.current_workspace_id
    return CategoryBudgetService.list_for_period(workspace_id, budget_id, period_id)


@router.put(
    '/{budget_id}/periods/{period_id}/category-budgets',
    response={200: CategoryBudgetOut, 400: DetailOut, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def set_category_budget(request: HttpRequest, budget_id: int, period_id: int, data: CategoryBudgetSet):
    """Upsert the planned amount for (category, currency) within a period."""
    user = request.auth
    workspace_id = request.auth.current_workspace_id
    require_role(user, workspace_id, WRITE_ROLES)
    return CategoryBudgetService.set_amount(
        user, workspace_id, budget_id, period_id, data.category_id, data.currency_code, data.amount
    )


@router.delete(
    '/{budget_id}/periods/{period_id}/category-budgets/{category_budget_id}',
    response={204: None, 403: DetailOut, 404: DetailOut},
    auth=WorkspaceJWTAuth(),
)
def delete_category_budget(request: HttpRequest, budget_id: int, period_id: int, category_budget_id: int):
    """Delete a planned amount row."""
    workspace_id = request.auth.current_workspace_id
    require_role(request.auth, workspace_id, WRITE_ROLES)
    CategoryBudgetService.remove(workspace_id, budget_id, period_id, category_budget_id)
    return Status(204, None)
