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
    scheduled_pending_count: int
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
    """Workspace-wide figures outside the budget's categories.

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
    # What the account holds today. Records dated later are not in it:
    # `reserved` is what they will take, `incoming` what they will bring.
    balance: Decimal
    reserved: Decimal
    incoming: Decimal
    available: Decimal


class CurrentBalancesResponse(BaseModel):
    """Schema for current balances response."""

    accounts: list[AccountBalanceRow]
    totals: dict[str, Decimal]
    # Per-currency sums over accounts flagged exclude_from_totals; they stay
    # out of `totals`. Empty when no account is flagged.
    excluded_totals: dict[str, Decimal]
    # The share of `totals` that later-dated records already claim, only for
    # currencies that have any. Money moving between two counted accounts of one
    # currency stays in the total and is not claimed.
    reserved_totals: dict[str, Decimal]


class CashFlowMonthTotals(BaseModel):
    """One month's income/spending/net in one currency."""

    income: Decimal
    spending: Decimal
    net: Decimal


class CashFlowMonth(BaseModel):
    """One calendar month's cash flow, keyed by the transaction's own currency.

    Values are never converted across currencies; `month` is the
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
    currencies.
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
    stays in the account's own currency, never converted.
    """

    id: int
    name: str
    currency_code: str
    balances: list[Decimal]


class BalanceHistoryResponse(BaseModel):
    """Month-end balances worked back from today's balance.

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
    open receipts in the `ready` state.
    """

    uncategorized_count: int
    overdue_planned_count: int
    last_transaction_date: date | None = None
    receipts_to_check: int


# Calendar entry layers. The saved calendar view's layers facet
# (workspaces/schemas.py CalendarLayerValue) mirrors this vocabulary so
# the frontend passes stored values straight through as the query param.
CalendarLayer = Literal['transactions', 'transfers', 'planned', 'forecast']


class CalendarCategory(BaseModel):
    """A calendar entry's category: id and name plus the appearance keys
    (Lucide icon key and palette swatch key)."""

    id: int
    name: str
    color: str | None
    icon: str | None


class CalendarEntry(BaseModel):
    """One calendar day entry.

    `start_date`/`end_date` are equal for every kind today (tasks will
    span days later). `status` is a planned-only field (upcoming | overdue);
    `planned_id` rides transactions booked from a plan (link back);
    `rule_id` rides forecasts, whose `id` is the rule id (a projected
    occurrence has no row of its own, so the actionable id IS the rule's).
    Balance adjustments appear as transaction entries but count in no
    total; a paid planned item appears only as its transaction.
    """

    kind: Literal['transaction', 'transfer', 'planned', 'forecast']
    id: int
    name: str
    amount: Decimal
    currency_code: str
    start_date: date
    end_date: date
    status: Literal['upcoming', 'overdue'] | None
    # transfer rides planned items and forecasts; a booked transfer has none.
    type: Literal['income', 'expense', 'adjustment', 'transfer'] | None
    category: CalendarCategory | None
    account_name: str | None
    planned_id: int | None
    rule_id: int | None


class CalendarDayTotals(BaseModel):
    """Per-currency day figures: actuals (spent/received), pending
    plans (to_pay/to_receive) and the forecast layer's net expected
    movement (income occurrences minus expense occurrences - the
    cash-flow report's net arithmetic). Values are never converted across
    currencies; balance adjustments count in no total."""

    spent: Decimal
    received: Decimal
    to_pay: Decimal
    to_receive: Decimal
    forecast: Decimal


class CalendarDay(BaseModel):
    """One day of the requested range: at most `per_day` entries (`more`
    counts the rest), plus the day's per-currency totals. Every date of
    the range has a day here - empty ones included - so the grid renders
    without client-side date math."""

    date: date
    entries: list[CalendarEntry]
    more: int
    totals: dict[str, CalendarDayTotals]


class CalendarOverdue(BaseModel):
    """Pending planned items dated before the range, listed when
    the range contains today: the exact count and the first ten entries."""

    count: int
    items: list[CalendarEntry]


class CalendarResponse(BaseModel):
    """The /reports/calendar response: every day of the range,
    the whole-range per-currency summary and the overdue section."""

    start_date: date
    end_date: date
    days: list[CalendarDay]
    summary: dict[str, CalendarDayTotals]
    overdue: CalendarOverdue | None
