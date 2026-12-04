"""Pydantic schemas for reports API."""

from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel


class BudgetSummaryNextScheduled(BaseModel):
    """The next pending scheduled item behind a summary row."""

    name: str
    planned_date: date


class BudgetSummaryItem(BaseModel):
    """Planned vs actual vs scheduled for one category in one currency."""

    category_id: int
    category_name: str
    currency_code: str
    planned: Decimal
    actual: Decimal
    remaining: Decimal
    scheduled: Decimal
    scheduled_pending: Decimal
    scheduled_count: int
    next_scheduled: BudgetSummaryNextScheduled | None = None
    last_paid_date: date | None = None


class BudgetSummaryTotals(BaseModel):
    """Per-currency totals across the summary."""

    planned: Decimal
    actual: Decimal
    remaining: Decimal
    scheduled: Decimal
    scheduled_pending: Decimal
    free_after_scheduled: Decimal


class BudgetSummaryOutside(BaseModel):
    """Workspace-wide figures outside the budget's categories (D47).

    Uncategorized spending/count aggregate expense items whose effective
    category is NULL (the count is distinct transactions); income sums
    income transactions. Neither is ever budget-scoped or part of a
    category row's figures.
    """

    uncategorized_spending: Decimal
    uncategorized_count: int
    income: Decimal


class BudgetSummaryBudget(BaseModel):
    id: int
    name: str


class BudgetSummaryPeriod(BaseModel):
    id: int
    name: str
    start_date: date
    end_date: date


class BudgetSummaryResponse(BaseModel):
    """Schema for the budget summary response."""

    budget: BudgetSummaryBudget
    period: BudgetSummaryPeriod
    items: list[BudgetSummaryItem]
    totals: dict[str, BudgetSummaryTotals]
    expected_income: dict[str, Decimal]
    outside_budget: dict[str, BudgetSummaryOutside]


class BudgetHistoryTotals(BaseModel):
    """Per-currency planned/actual totals for one period."""

    planned: Decimal
    actual: Decimal


class BudgetHistoryPeriod(BaseModel):
    """One period's aggregate in the budget history report."""

    id: int
    name: str
    start_date: date
    end_date: date
    totals: dict[str, BudgetHistoryTotals]


class BudgetHistoryResponse(BaseModel):
    """Planned vs actual totals per period, oldest first."""

    budget: BudgetSummaryBudget
    periods: list[BudgetHistoryPeriod]


class AccountBalanceRow(BaseModel):
    """Computed balance of a single account."""

    account_id: int
    account_name: str
    currency_code: str
    is_archived: bool
    exclude_from_totals: bool
    balance: Decimal


class CurrentBalancesResponse(BaseModel):
    """Schema for current balances response."""

    accounts: list[AccountBalanceRow]
    totals: dict[str, Decimal]
    # Per-currency sums over accounts flagged exclude_from_totals; they stay
    # out of `totals`. Empty when no account is flagged.
    excluded_totals: dict[str, Decimal]


class CashFlowMonthTotals(BaseModel):
    """One month's income/spending/net in one currency."""

    income: Decimal
    spending: Decimal
    net: Decimal


class CashFlowMonth(BaseModel):
    """One calendar month's cash flow, keyed by the transaction's own currency.

    Values are never converted across currencies (D34); `month` is the
    month's first day.
    """

    month: date
    currencies: dict[str, CashFlowMonthTotals]
    # Set on the current month's row only - the days counted so far - so
    # the client can tell a partial month from a complete one.
    days_counted: int | None = None


class CashFlowResponse(BaseModel):
    """Monthly income/spending/net per currency, oldest first."""

    months: list[CashFlowMonth]


class PeriodPacePeriod(BaseModel):
    """The pace report's period (or comparison period) descriptor."""

    id: int
    name: str
    start_date: date
    end_date: date


class PeriodPaceCurrency(BaseModel):
    """Pace figures for one currency of the period.

    `cumulative` holds one running-actual value per day from the period
    start through today or the period end (whichever is earlier);
    `compare_cumulative` mirrors the comparison period by day index and is
    null when there is no comparison. Values are never converted across
    currencies (D34).
    """

    planned: Decimal
    days: int
    cumulative: list[Decimal]
    compare_cumulative: list[Decimal] | None = None


class PeriodPaceResponse(BaseModel):
    """Cumulative spending pace for a budget period, per currency."""

    budget: BudgetSummaryBudget
    period: PeriodPacePeriod
    compare: Literal['previous', 'last_year', 'none']
    comparison_period: PeriodPacePeriod | None = None
    currencies: dict[str, PeriodPaceCurrency]


class BalanceHistoryAccount(BaseModel):
    """One account's month-end balance series.

    `balances` aligns index-for-index with the response's `months` and
    stays in the account's own currency, never converted (D34).
    """

    id: int
    name: str
    currency_code: str
    balances: list[Decimal]


class BalanceHistoryResponse(BaseModel):
    """Month-end balances worked back from today's balance (D38).

    `months` holds month-end dates oldest first (the current month's end
    included); each account's `balances` and each currency's totals list
    align with it index by index.
    """

    months: list[date]
    accounts: list[BalanceHistoryAccount]
    totals: dict[str, list[Decimal]]


class HomeAttentionResponse(BaseModel):
    """The Home screen's attention counts - counts only, no rows.

    `uncategorized_count` covers expense transactions of the current
    calendar month with no category on themselves or on any item;
    `overdue_planned_count` counts pending planned items dated before
    today; `last_transaction_date` is the newest transaction's date (any
    type, null when the workspace has none); `receipts_to_check` counts
    open receipts in the `ready` state (13.3).
    """

    uncategorized_count: int
    overdue_planned_count: int
    last_transaction_date: date | None = None
    receipts_to_check: int
