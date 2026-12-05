"""Django-Ninja API endpoints for reports app."""

from datetime import date
from typing import Literal

from ninja import Query, Router

from common.auth import WorkspaceJWTAuth
from core.schemas import DetailOut
from reports.schemas import (
    BalanceHistoryResponse,
    BudgetHistoryResponse,
    BudgetSummaryResponse,
    CalendarResponse,
    CashFlowResponse,
    CurrentBalancesResponse,
    HomeAttentionResponse,
    PeriodPaceResponse,
)
from reports.services import ReportService

router = Router(tags=['Reports'])

PaceCompare = Literal['previous', 'last_year', 'none']


@router.get('/budget-summary', response={200: BudgetSummaryResponse, 404: DetailOut}, auth=WorkspaceJWTAuth())
def budget_summary(request, budget_id: int = Query(...), period_id: int = Query(...)):
    """Planned vs actual per category for a budget's period."""
    workspace_id = request.auth.current_workspace_id
    return ReportService.get_budget_summary(workspace_id, budget_id, period_id)


@router.get('/budget-history', response={200: BudgetHistoryResponse, 404: DetailOut}, auth=WorkspaceJWTAuth())
def budget_history(request, budget_id: int = Query(...), limit: int = Query(6, ge=1, le=24)):
    """Planned vs actual totals per currency for the budget's most recent periods, oldest first."""
    workspace_id = request.auth.current_workspace_id
    return ReportService.get_budget_history(workspace_id, budget_id, limit)


@router.get('/current-balances', response=CurrentBalancesResponse, auth=WorkspaceJWTAuth())
def current_balances(request, include_archived: bool = Query(False)):
    """Computed balance per account plus per-currency totals."""
    workspace_id = request.auth.current_workspace_id
    return ReportService.get_current_balances(workspace_id, include_archived)


@router.get('/balance-history', response={200: BalanceHistoryResponse}, auth=WorkspaceJWTAuth())
def balance_history(request, months: int = Query(12, ge=1, le=36)):
    """Month-end balances per active account and per-currency totals, oldest first (D38)."""
    workspace_id = request.auth.current_workspace_id
    return ReportService.get_balance_history(workspace_id, months)


@router.get('/cash-flow', response={200: CashFlowResponse}, auth=WorkspaceJWTAuth())
def cash_flow(request, months: int = Query(6, ge=1, le=24)):
    """Monthly income/spending/net per currency for the last `months` calendar months, oldest first."""
    workspace_id = request.auth.current_workspace_id
    return ReportService.get_cash_flow(workspace_id, months)


@router.get('/period-pace', response={200: PeriodPaceResponse, 404: DetailOut}, auth=WorkspaceJWTAuth())
def period_pace(
    request,
    budget_id: int = Query(...),
    period_id: int = Query(...),
    compare: PaceCompare = Query('previous'),
):
    """Spending pace for a budget period: cumulative actuals per day, with an optional comparison series."""
    workspace_id = request.auth.current_workspace_id
    return ReportService.get_period_pace(workspace_id, budget_id, period_id, compare)


@router.get('/home-attention', response={200: HomeAttentionResponse}, auth=WorkspaceJWTAuth())
def home_attention(request):
    """Home attention counts: uncategorized expenses, overdue plans, last transaction date, receipts to check."""
    workspace_id = request.auth.current_workspace_id
    return ReportService.get_home_attention(workspace_id)


@router.get('/calendar', response={200: CalendarResponse, 400: DetailOut}, auth=WorkspaceJWTAuth())
def calendar(
    request,
    start_date: date = Query(...),
    end_date: date = Query(...),
    layers: list[str] | None = Query(None),
    per_day: int = Query(4, ge=1, le=50),
    account_id: list[int] | None = Query(None),
    category_id: list[int] | None = Query(None),
    currency_code: list[str] | None = Query(None),
):
    """The calendar grid over [start_date, end_date] (D100-D108).

    The range covers at most 42 days (the six weeks of a month grid); a
    longer one answers 400 (calendar_range_too_long). `layers` selects
    the entry layers (any of transactions, transfers, planned, forecast;
    default all but transfers - unknown names are ignored, filters are
    not resource lookups); `per_day` caps each day's entries (1-50,
    default 4) with `more` counting the rest. account_id/category_id/
    currency_code mirror the list endpoints' filters, so a day's spent
    equals the Transactions list total for the same day and filters.
    """
    workspace_id = request.auth.current_workspace_id
    return ReportService.get_calendar(
        workspace_id,
        start_date,
        end_date,
        layers=layers,
        per_day=per_day,
        account_id=account_id,
        category_id=category_id,
        currency_code=currency_code,
    )
