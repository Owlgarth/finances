"""Business logic for the reports app (rebuilt on the account/budgeting models)."""

from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal
from typing import get_args

from django.db.models import DateField, F, Max, Q, Sum, Value
from django.db.models.functions import Coalesce, Trunc
from django.utils import timezone

from accounts.services import SIGNED_AMOUNT, AccountService
from budgeting.models import CategoryBudget
from budgeting.services import BudgetService, PeriodService
from categories.models import Category
from planned_transactions.exceptions import CalendarRangeTooLongError
from planned_transactions.models import PlannedTransaction
from planned_transactions.services import PlannedTransactionService, RecurringTransactionService
from reports.schemas import CalendarLayer
from transactions.models import ReceiptCapture, Transaction, TransactionItem
from transactions.receipts import ReceiptService
from transactions.services import EFFECTIVE_TOTAL, TransactionService
from transfers.models import Transfer

# Upper bound on the /reports/calendar query range, inclusive of both
# endpoints - the six weeks of a month grid. A longer range raises
# CalendarRangeTooLongError (the same domain error the forecast endpoint
# raises past its wider 62-day cap; a calendar request can never trip
# that one, since 42 < 62).
MAX_CALENDAR_RANGE_DAYS = 42

# Layers /reports/calendar renders when the request omits `layers`:
# every layer except transfers. The saved calendar view's null layers
# facet (workspaces settings) resolves to the same set client-side.
CALENDAR_DEFAULT_LAYERS = frozenset({'transactions', 'planned', 'forecast'})

# The overdue section's entry preview size: `count` is exact, the
# `items` list stops here.
CALENDAR_OVERDUE_PREVIEW = 10

# Entry order within a day: overdue planned first, then upcoming
# planned, forecasts, transactions by size, transfers. planned carries
# ranks 0 (overdue) and 1 (upcoming) inline - one layer, two positions;
# the rest read this map. The per-layer tiebreak rides the sort tuple
# built next to each entry.
_CALENDAR_LAYER_RANK = {'forecast': 2, 'transaction': 3, 'transfer': 4}


class ReportService:
    @staticmethod
    def get_budget_summary(workspace_id: int, budget_id: int, period_id: int) -> dict:
        """Planned vs actual vs scheduled per category for a budget's period.

        Planned amounts come from CategoryBudget rows; actuals are the sums of
        transaction items per effective category (an item's own category when
        set, else the transaction's) by the transaction's own currency within
        the period's date range - see TransactionService.actuals_by_category
        (account-less transactions count). Adjustments and income never count
        as actuals. Scheduled figures come from the budget's planned expense
        items dated within the period, done ones at what was paid - see
        PlannedTransactionService.scheduled_by_category; expected_income is
        the same math over planned income items, keyed by the item's currency.

        Outside the budget: uncategorized_spending and
        uncategorized_count aggregate expense ITEM rows whose effective
        category is NULL - a mixed transaction counts only its uncategorized
        part, the count is distinct transactions - and income sums income
        transactions. All three are workspace-wide (never budget-scoped),
        bounded by the period's date range, grouped by the transaction's own
        currency, keyed in `outside_budget` - see
        TransactionService.uncategorized_and_income_by_currency.

        Accounts flagged exclude_from_totals are in none of these figures.
        """
        budget = BudgetService.get(budget_id, workspace_id)
        period = PeriodService._get_period(workspace_id, budget_id, period_id)

        planned_rows = period.category_budgets.select_related('category', 'currency')
        planned_map: dict[tuple[int, str], Decimal] = {
            (cb.category_id, cb.currency.code): cb.amount for cb in planned_rows
        }
        category_names = {cb.category_id: cb.category.name for cb in planned_rows}

        actual_map: dict[tuple[int, str], Decimal] = {}
        for row in TransactionService.actuals_by_category(workspace_id, budget_id, period.start_date, period.end_date):
            actual_map[(row['effective_category_id'], row['currency_code'])] = row['total']
            category_names.setdefault(row['effective_category_id'], row['effective_category_name'])

        scheduled_map: dict[tuple[int, str], dict] = {}
        income_totals: dict[str, Decimal] = defaultdict(Decimal)
        for row in PlannedTransactionService.scheduled_by_category(
            workspace_id, budget_id, period.start_date, period.end_date
        ):
            # Income items feed only the top-level expected income; they
            # neither create a category row nor inflate its figures.
            if row['type'] == 'income':
                income_totals[row['currency_code']] += row['scheduled']
                continue
            scheduled_map[(row['category_id'], row['currency_code'])] = row
            category_names.setdefault(row['category_id'], row['category_name'])
        next_scheduled_map = PlannedTransactionService.next_scheduled_by_category(
            workspace_id, budget_id, period.start_date, period.end_date
        )

        cents = Decimal('0.01')
        items = []
        for category_id, currency_code in sorted(
            planned_map.keys() | actual_map.keys() | scheduled_map.keys(),
            key=lambda key: (category_names[key[0]].lower(), key[1]),
        ):
            planned = planned_map.get((category_id, currency_code), Decimal('0')).quantize(cents)
            actual = actual_map.get((category_id, currency_code), Decimal('0')).quantize(cents)
            remaining = (planned - actual).quantize(cents)
            scheduled_row = scheduled_map.get((category_id, currency_code))
            items.append(
                {
                    'category_id': category_id,
                    'category_name': category_names[category_id],
                    'currency_code': currency_code,
                    'planned': planned,
                    'actual': actual,
                    'remaining': remaining,
                    'scheduled': scheduled_row['scheduled'].quantize(cents) if scheduled_row else Decimal('0.00'),
                    'scheduled_pending': (
                        scheduled_row['scheduled_pending'].quantize(cents) if scheduled_row else Decimal('0.00')
                    ),
                    'scheduled_count': scheduled_row['scheduled_count'] if scheduled_row else 0,
                    'scheduled_pending_count': scheduled_row['scheduled_pending_count'] if scheduled_row else 0,
                    'next_scheduled': next_scheduled_map.get((category_id, currency_code)),
                    'last_paid_date': scheduled_row['last_paid_date'] if scheduled_row else None,
                }
            )

        totals: dict[str, dict[str, Decimal]] = defaultdict(
            lambda: {
                'planned': Decimal('0.00'),
                'actual': Decimal('0.00'),
                'remaining': Decimal('0.00'),
                'scheduled': Decimal('0.00'),
                'scheduled_pending': Decimal('0.00'),
                'free_after_scheduled': Decimal('0.00'),
            }
        )
        for item in items:
            bucket = totals[item['currency_code']]
            bucket['planned'] += item['planned']
            bucket['actual'] += item['actual']
            bucket['remaining'] += item['remaining']
            bucket['scheduled'] += item['scheduled']
            bucket['scheduled_pending'] += item['scheduled_pending']
            # Remaining money after the still-pending plans: both operands
            # are already quantized, so the sum stays exact.
            bucket['free_after_scheduled'] += item['remaining'] - item['scheduled_pending']

        return {
            'budget': {'id': budget.id, 'name': budget.name},
            'period': {
                'id': period.id,
                'name': period.name,
                'start_date': period.start_date,
                'end_date': period.end_date,
            },
            'items': items,
            'totals': dict(totals),
            'expected_income': {code: total.quantize(cents) for code, total in income_totals.items()},
            'outside_budget': {
                code: {
                    'uncategorized_spending': row['uncategorized_spending'].quantize(cents),
                    'uncategorized_count': row['uncategorized_count'],
                    'income': row['income'].quantize(cents),
                }
                for code, row in TransactionService.uncategorized_and_income_by_currency(
                    workspace_id, period.start_date, period.end_date
                ).items()
            },
        }

    @staticmethod
    def get_budget_history(workspace_id: int, budget_id: int, limit: int = 6) -> dict:
        """Planned vs actual totals per currency for the budget's most recent periods.

        Returns up to `limit` existing periods, oldest first - never materializes
        new ones. Same actual semantics as the summary: expense items of the
        budget's effective categories within each period's date range, grouped
        by the transaction's own currency (account-less transactions count).
        """
        budget = BudgetService.get(budget_id, workspace_id)
        recent = list(budget.periods.order_by('-start_date')[:limit])
        recent.reverse()

        planned_rows = (
            CategoryBudget.objects.filter(period__in=[p.id for p in recent])
            .values('period_id', 'currency__code')
            .annotate(total=Sum('amount'))
        )
        planned_map: dict[tuple[int, str], Decimal] = {
            (row['period_id'], row['currency__code']): row['total'] for row in planned_rows
        }

        cents = Decimal('0.01')
        periods = []
        for period in recent:
            actual_map: dict[str, Decimal] = defaultdict(Decimal)
            for row in TransactionService.actuals_by_category(
                workspace_id, budget_id, period.start_date, period.end_date
            ):
                actual_map[row['currency_code']] += row['total']

            totals = {}
            for code in sorted({c for (pid, c) in planned_map if pid == period.id} | set(actual_map)):
                totals[code] = {
                    'planned': planned_map.get((period.id, code), Decimal('0')).quantize(cents),
                    'actual': actual_map.get(code, Decimal('0')).quantize(cents),
                }
            periods.append(
                {
                    'id': period.id,
                    'name': period.name,
                    'start_date': period.start_date,
                    'end_date': period.end_date,
                    'totals': totals,
                }
            )

        return {'budget': {'id': budget.id, 'name': budget.name}, 'periods': periods}

    @staticmethod
    def get_current_balances(workspace_id: int, include_archived: bool = False) -> dict:
        """Computed balance per account plus per-currency totals.

        Accounts flagged exclude_from_totals stay in `accounts` with their
        balance but are summed into `excluded_totals` instead of `totals`.
        Balances are today's; later-dated records count as reserved or incoming.
        """
        accounts = AccountService.list(workspace_id, include_archived=include_archived)
        figures = AccountService.figures(accounts)

        account_rows = []
        totals: dict[str, Decimal] = defaultdict(lambda: Decimal('0'))
        excluded_totals: dict[str, Decimal] = defaultdict(lambda: Decimal('0'))
        reserved_totals: dict[str, Decimal] = defaultdict(lambda: Decimal('0'))
        for account in accounts:
            own = figures[account.id]
            balance = own.balance
            account_rows.append(
                {
                    'account_id': account.id,
                    'account_name': account.name,
                    'currency_code': account.currency.code,
                    'is_archived': account.is_archived,
                    'exclude_from_totals': account.exclude_from_totals,
                    'balance': balance,
                    'reserved': own.reserved,
                    'incoming': own.incoming,
                    'available': own.available,
                }
            )
            if account.exclude_from_totals:
                excluded_totals[account.currency.code] += balance
            else:
                totals[account.currency.code] += balance
                reserved_totals[account.currency.code] += own.reserved

        counted = [account.id for account in accounts if not account.exclude_from_totals]
        internal = (
            Transfer.objects.for_workspace(workspace_id)
            .filter(
                date__gt=timezone.localdate(),
                from_account_id__in=counted,
                to_account_id__in=counted,
                from_account__currency_id=F('to_account__currency_id'),
            )
            .values_list('from_account__currency__code')
            .annotate(total=Sum('from_amount'))
            .order_by('from_account__currency__code')
        )
        for code, total in internal:
            reserved_totals[code] -= total

        return {
            'accounts': account_rows,
            'totals': dict(totals),
            'excluded_totals': dict(excluded_totals),
            'reserved_totals': {code: total for code, total in reserved_totals.items() if total},
        }

    @staticmethod
    def get_cash_flow(workspace_id: int, months: int = 6) -> dict:
        """Monthly income/spending/net per currency for the last `months`
        calendar months, oldest first, ending with the current month.

        Same sources as TransactionService.totals' type branch: whole
        transaction amounts grouped by the transaction's own currency,
        adjustments and accounts flagged exclude_from_totals excluded,
        account-less transactions counting. Transfers are a
        separate model and never appear. Months with no records come
        back with zeros for every currency seen in the window so gaps
        stay visible, and values are never converted across currencies.
        One Trunc aggregate covers the whole window regardless
        of its length.
        """
        today = timezone.localdate()
        current_month = today.replace(day=1)
        first_month = current_month
        for _ in range(months - 1):
            first_month = (first_month - timedelta(days=1)).replace(day=1)
        next_month = (current_month + timedelta(days=32)).replace(day=1)

        rows = (
            Transaction.objects.for_workspace(workspace_id)
            .filter(date__gte=first_month, date__lt=next_month)
            .exclude(type='adjustment')
            # Keeps unflagged accounts and account-less rows alike: NULL
            # (no account) never matches the excluded value.
            .exclude(account__exclude_from_totals=True)
            .annotate(month=Trunc('date', 'month', output_field=DateField()), currency_code=F('currency__code'))
            .values('month', 'currency_code')
            .annotate(
                # A (month, currency) group holding only one type
                # aggregates the other Sum to None - Coalesce meets that
                # with 0.
                income=Coalesce(Sum('amount', filter=Q(type='income')), Value(Decimal('0'))),
                spending=Coalesce(Sum('amount', filter=Q(type='expense')), Value(Decimal('0'))),
            )
            # Explicit order_by pins the GROUP BY (aggregation discipline).
            .order_by('month', 'currency_code')
        )

        rows_by_key = {(row['month'], row['currency_code']): row for row in rows}
        currencies = sorted({row['currency_code'] for row in rows})

        window = []
        month = first_month
        while month <= current_month:
            window.append(month)
            month = (month + timedelta(days=32)).replace(day=1)

        cents = Decimal('0.01')
        months_out = []
        for month in window:
            month_currencies = {}
            for code in currencies:
                row = rows_by_key.get((month, code))
                income = (row['income'] if row else Decimal('0')).quantize(cents)
                spending = (row['spending'] if row else Decimal('0')).quantize(cents)
                # Both operands already quantized, so the difference is exact.
                month_currencies[code] = {
                    'income': income,
                    'spending': spending,
                    'net': (income - spending).quantize(cents),
                }
            months_out.append(
                {
                    'month': month,
                    'currencies': month_currencies,
                    # Set on the current month only - the days counted so
                    # far - so the client can tell a partial month from a
                    # complete one.
                    'days_counted': today.day if month == current_month else None,
                }
            )

        return {'months': months_out}

    @staticmethod
    def get_balance_history(workspace_id: int, months: int = 12) -> dict:
        """Month-end balance per account plus per-currency totals.

        Each month-end balance is today's computed balance minus the net
        effect of records dated after that month end - opening balance
        plus every record's effect through the month end, under the same
        sign rules as AccountService.balance (income +, expense -,
        signed adjustments, transfers in +, transfers out -). The
        per-month deltas come from one aggregate per source
        (transactions, transfers in, transfers out) over all included
        accounts - never per account per month - so the query count is
        constant in accounts and months. The window ends with the
        current month; its month-end date is the month's last day, and
        its balance is today's: records dated after today are left out,
        as in the balance report.

        Inclusion mirrors the balance report's totals side: archived
        accounts are left out and accounts flagged exclude_from_totals
        are left out too (accounts left out of totals are not
        counted). Balances stay in each account's own currency, never
        converted; `totals` are per-currency sums over the
        included accounts, aligned index-for-index with `months`.
        """
        today = timezone.localdate()
        current_month = today.replace(day=1)
        first_month = current_month
        for _ in range(months - 1):
            first_month = (first_month - timedelta(days=1)).replace(day=1)

        window_months = []
        month = first_month
        while month <= current_month:
            window_months.append(month)
            month = (month + timedelta(days=32)).replace(day=1)
        # Month-end dates oldest first; the last is the current month's end.
        month_ends = [(month + timedelta(days=32)).replace(day=1) - timedelta(days=1) for month in window_months]

        # Archived accounts and accounts flagged exclude_from_totals
        # are not counted - left out of the whole report.
        accounts = [
            account
            for account in AccountService.list(workspace_id, include_archived=False)
            if not account.exclude_from_totals
        ]
        account_ids = [account.id for account in accounts]

        # One aggregate per source over the WHOLE history up to today: a
        # month-end balance folds every record through that month end, so
        # buckets before the window are needed as well.
        tx_rows = (
            Transaction.objects.for_workspace(workspace_id)
            .filter(account_id__in=account_ids, date__lte=today)
            .annotate(month=Trunc('date', 'month', output_field=DateField()))
            .values('account_id', 'month')
            .annotate(delta=Sum(SIGNED_AMOUNT))
            # Explicit order_by pins the GROUP BY (aggregation discipline).
            .order_by('account_id', 'month')
        )
        transfers_in = (
            Transfer.objects.for_workspace(workspace_id)
            .filter(to_account_id__in=account_ids, date__lte=today)
            .annotate(month=Trunc('date', 'month', output_field=DateField()))
            .values('to_account_id', 'month')
            .annotate(incoming=Sum('to_amount'))
            # Explicit order_by pins the GROUP BY (aggregation discipline).
            .order_by('to_account_id', 'month')
        )
        transfers_out = (
            Transfer.objects.for_workspace(workspace_id)
            .filter(from_account_id__in=account_ids, date__lte=today)
            .annotate(month=Trunc('date', 'month', output_field=DateField()))
            .values('from_account_id', 'month')
            .annotate(outgoing=Sum('from_amount'))
            # Explicit order_by pins the GROUP BY (aggregation discipline).
            .order_by('from_account_id', 'month')
        )

        deltas: dict[int, dict[date, Decimal]] = defaultdict(lambda: defaultdict(Decimal))
        for row in tx_rows:
            deltas[row['account_id']][row['month']] += row['delta']
        for row in transfers_in:
            deltas[row['to_account_id']][row['month']] += row['incoming']
        for row in transfers_out:
            deltas[row['from_account_id']][row['month']] -= row['outgoing']

        cents = Decimal('0.01')
        balances_by_account: dict[int, list[Decimal]] = {}
        for account in accounts:
            per_month = deltas.get(account.id, {})
            total = sum(per_month.values(), Decimal('0'))
            # Walking the window backwards from today: `after` always
            # holds the net effect dated after the month end being
            # solved, starting with the buckets beyond the window - so
            # balance = opening + total - after is the month-end balance.
            after = sum((delta for bucket, delta in per_month.items() if bucket > current_month), Decimal('0'))
            series: list[Decimal] = []
            for position in range(len(month_ends) - 1, -1, -1):
                series.append((account.opening_balance + total - after).quantize(cents))
                after += per_month.get(window_months[position], Decimal('0'))
            series.reverse()
            balances_by_account[account.id] = series

        account_rows = [
            {
                'id': account.id,
                'name': account.name,
                'currency_code': account.currency.code,
                'balances': balances_by_account[account.id],
            }
            for account in accounts
        ]

        totals: dict[str, list[Decimal]] = {}
        for account in accounts:
            series = totals.setdefault(account.currency.code, [Decimal('0.00')] * len(month_ends))
            for position, balance in enumerate(balances_by_account[account.id]):
                # Both operands already quantized, so the sum stays exact.
                series[position] += balance

        return {'months': month_ends, 'accounts': account_rows, 'totals': totals}

    @staticmethod
    def _shift_year(day: date) -> date:
        """`day` moved one calendar year earlier; Feb 29 clamps to Feb 28."""
        try:
            return day.replace(year=day.year - 1)
        except ValueError:
            return day.replace(year=day.year - 1, day=28)

    @staticmethod
    def _days_through(start: date, last: date) -> list[date]:
        """Every day of [start, last] ascending; empty when last < start."""
        if last < start:
            return []
        return [start + timedelta(days=n) for n in range((last - start).days + 1)]

    @staticmethod
    def _actuals_by_day(workspace_id: int, budget_id: int, date_from, date_to) -> dict[tuple[date, str], Decimal]:
        """Budget actuals summed per (transaction date, own currency).

        The pace report's cumulative fold input. Same actual semantics as
        TransactionService.actuals_by_category (item-level effective
        categories of `budget_id`, expenses only, account-less rows count)
        and it shares the same EFFECTIVE_TOTAL module constant rather than
        re-deriving it - only the grouping tail differs (day + currency
        instead of category + currency). Totals are unquantized; callers
        quantize.
        """
        rows = (
            TransactionItem.objects.filter(
                transaction__workspace_id=workspace_id,
                transaction__type='expense',
                transaction__date__gte=date_from,
                transaction__date__lte=date_to,
            )
            .exclude(transaction__account__exclude_from_totals=True)
            .filter(
                Q(category__budget_id=budget_id) | Q(category__isnull=True, transaction__category__budget_id=budget_id)
            )
            .annotate(day=F('transaction__date'), currency_code=F('transaction__currency__code'))
            # Explicit order_by pins the GROUP BY and clears
            # TransactionItem.Meta.ordering ('position', 'id'), which would
            # otherwise split every item into its own group (aggregation
            # discipline).
            .order_by('day', 'currency_code')
            .values('day', 'currency_code')
            .annotate(total=Sum(EFFECTIVE_TOTAL))
        )
        return {(row['day'], row['currency_code']): row['total'] for row in rows}

    @staticmethod
    def _cumulative_series(
        days: list[date], sums: dict[tuple[date, str], Decimal], currency_codes: list[str]
    ) -> dict[str, list[Decimal]]:
        """Running actual sums per currency, one quantized value per day.

        A day with no records for a currency contributes zero, so gaps stay
        visible as a flat stretch instead of a missing index.
        """
        running = {code: Decimal('0') for code in currency_codes}
        series: dict[str, list[Decimal]] = {code: [] for code in currency_codes}
        cents = Decimal('0.01')
        for day in days:
            for code in currency_codes:
                running[code] += sums.get((day, code), Decimal('0'))
                series[code].append(running[code].quantize(cents))
        return series

    @staticmethod
    def get_period_pace(workspace_id: int, budget_id: int, period_id: int, compare: str = 'previous') -> dict:
        """Spending pace for one budget period: cumulative actuals per day.

        Per currency of the period (the planned CategoryBudget currencies
        plus currencies with actuals in the elapsed window): `planned` is
        the period's planned total, `days` the period's length, and
        `cumulative` holds one running-actual value per day from the period
        start through today or the period end, whichever is earlier (a
        future period yields an empty series). The actuals carry the budget
        summary's semantics (item-level effective categories of this
        budget, adjustments and income excluded). `compare` picks the
        comparison period: `previous` is the one ending the day before this
        period starts, `last_year` the one spanning the same dates a year
        earlier - both looked up by their dates (the BudgetInsights
        compareDay precedent), never by list position; `none` skips the
        comparison. A missing comparison period leaves `comparison_period`
        and every `compare_cumulative` null; an existing one contributes
        its own cumulative series indexed by day (itself truncated at
        today), zero-filled for currencies it has no records for.
        """
        budget = BudgetService.get(budget_id, workspace_id)
        period = PeriodService._get_period(workspace_id, budget_id, period_id)
        today = timezone.localdate()

        planned_rows = (
            period.category_budgets
            # Explicit order_by pins the GROUP BY (aggregation discipline).
            .order_by('currency__code')
            .values('currency__code')
            .annotate(total=Sum('amount'))
        )
        planned = {row['currency__code']: row['total'] for row in planned_rows}

        series_end = min(today, period.end_date)
        elapsed_days = ReportService._days_through(period.start_date, series_end)
        day_sums = (
            ReportService._actuals_by_day(workspace_id, budget_id, period.start_date, series_end)
            if elapsed_days
            else {}
        )
        currency_codes = sorted(set(planned) | {code for _, code in day_sums})

        comparison = None
        if compare == 'previous':
            comparison = budget.periods.filter(end_date=period.start_date - timedelta(days=1)).first()
        elif compare == 'last_year':
            comparison = budget.periods.filter(
                start_date=ReportService._shift_year(period.start_date),
                end_date=ReportService._shift_year(period.end_date),
            ).first()

        compare_series: dict[str, list[Decimal]] = {}
        if comparison:
            compare_end = min(today, comparison.end_date)
            compare_days = ReportService._days_through(comparison.start_date, compare_end)
            compare_sums = (
                ReportService._actuals_by_day(workspace_id, budget_id, comparison.start_date, compare_end)
                if compare_days
                else {}
            )
            compare_series = ReportService._cumulative_series(compare_days, compare_sums, currency_codes)

        current_series = ReportService._cumulative_series(elapsed_days, day_sums, currency_codes)
        period_days = (period.end_date - period.start_date).days + 1

        return {
            'budget': {'id': budget.id, 'name': budget.name},
            'period': {
                'id': period.id,
                'name': period.name,
                'start_date': period.start_date,
                'end_date': period.end_date,
            },
            'compare': compare,
            'comparison_period': (
                {
                    'id': comparison.id,
                    'name': comparison.name,
                    'start_date': comparison.start_date,
                    'end_date': comparison.end_date,
                }
                if comparison
                else None
            ),
            'currencies': {
                code: {
                    'planned': planned.get(code, Decimal('0')).quantize(Decimal('0.01')),
                    'days': period_days,
                    'cumulative': current_series[code],
                    'compare_cumulative': compare_series[code] if comparison else None,
                }
                for code in currency_codes
            },
        }

    @staticmethod
    def get_home_attention(workspace_id: int) -> dict:
        """The Home screen's attention counts - counts only, no rows.

        uncategorized_count: expense transactions of the current calendar
        month carrying no category on themselves or on ANY item - one
        categorized item (or a transaction-level category) already makes
        the row categorized, so only fully uncategorized expenses ask for
        attention here (deliberately narrower than the budget summary's
        item-side figure, which counts a mixed transaction's
        uncategorized part). overdue_planned_count: pending planned items
        dated before today - today itself is not overdue.
        last_transaction_date: the newest transaction's date, any type,
        null when the workspace has none. receipts_to_check: open receipts
        in the `ready` state - a parser result waiting to be checked
        (the receipts entry-point count, via ReceiptService.counts).
        """
        today = timezone.localdate()
        current_month = today.replace(day=1)
        next_month = (current_month + timedelta(days=32)).replace(day=1)

        uncategorized_count = (
            Transaction.objects.for_workspace(workspace_id)
            .filter(type='expense', date__gte=current_month, date__lt=next_month, category__isnull=True)
            # exclude() spans the items join as NOT EXISTS: the row drops
            # out the moment one item carries an explicit category, while
            # an item-less transaction stays counted.
            .exclude(items__category__isnull=False)
            .count()
        )
        overdue_planned_count = (
            PlannedTransaction.objects.for_workspace(workspace_id)
            .filter(status='pending', planned_date__lt=today)
            .count()
        )
        last_transaction_date = Transaction.objects.for_workspace(workspace_id).aggregate(last_date=Max('date'))[
            'last_date'
        ]
        receipts_to_check = ReceiptService.counts(workspace_id).get(ReceiptCapture.READY, 0)

        return {
            'uncategorized_count': uncategorized_count,
            'overdue_planned_count': overdue_planned_count,
            'last_transaction_date': last_transaction_date,
            'receipts_to_check': receipts_to_check,
        }

    # ---- Calendar ----

    @staticmethod
    def _calendar_empty_totals() -> dict[str, Decimal]:
        """A zeroed five-figure totals row (the shape CalendarDayTotals pins)."""
        return {
            'spent': Decimal('0'),
            'received': Decimal('0'),
            'to_pay': Decimal('0'),
            'to_receive': Decimal('0'),
            'forecast': Decimal('0'),
        }

    @staticmethod
    def _calendar_add_total(day_totals: dict, day: date, currency_code: str, figure: str, amount: Decimal) -> None:
        """Fold one row's amount into (day, currency, figure). Creates the
        nested rows on first touch; amounts are unquantized here, callers
        quantize when the response is built."""
        per_currency = day_totals.setdefault(day, {})
        figures = per_currency.setdefault(currency_code, ReportService._calendar_empty_totals())
        figures[figure] += amount

    @staticmethod
    def _calendar_category(category: Category | None) -> dict | None:
        """The entry's category shape: id, name and the appearance keys;
        None when the record carries no category."""
        if category is None:
            return None
        return {'id': category.id, 'name': category.name, 'color': category.color, 'icon': category.icon}

    @staticmethod
    def _calendar_transaction_entry(trans: Transaction) -> tuple[tuple, dict]:
        """One transaction's (sort key, entry) pair.

        The planned link reads through the prefetch cache (the model
        property's documented read pattern), so the queryset must come
        with prefetch_related('planned_transactions').
        """
        entry = {
            'kind': 'transaction',
            'id': trans.id,
            'name': trans.description,
            'amount': trans.amount,
            'currency_code': trans.currency.code,
            'start_date': trans.date,
            'end_date': trans.date,
            'status': None,
            'type': trans.type,
            'category': ReportService._calendar_category(trans.category),
            'account_name': trans.account.name if trans.account else None,
            'planned_id': trans.planned_id,
            'rule_id': None,
        }
        # Transactions sit after the forecast layer, largest first.
        return (_CALENDAR_LAYER_RANK['transaction'], -trans.amount, -trans.id), entry

    @staticmethod
    def _calendar_transfer_entry(transfer: Transfer) -> tuple[tuple, dict]:
        """One transfer's (sort key, entry) pair: the from leg (the
        outflow) is the entry's amount, currency and account. Money received
        from outside the workspace has no from leg; its own account stands in."""
        entry = {
            'kind': 'transfer',
            'id': transfer.id,
            'name': transfer.description or transfer.other_side_name,
            'amount': transfer.from_amount,
            'currency_code': transfer.own_account.currency.code,
            'start_date': transfer.date,
            'end_date': transfer.date,
            'status': None,
            'type': None,
            'category': None,
            'account_name': transfer.own_account.name,
            'planned_id': None,
            'rule_id': None,
        }
        # Transfers render last within a day, largest first.
        return (_CALENDAR_LAYER_RANK['transfer'], -transfer.from_amount, -transfer.id), entry

    @staticmethod
    def _calendar_planned_entry(planned: PlannedTransaction, today: date) -> tuple[tuple, dict]:
        """One pending planned item's (sort key, entry) pair.

        status is 'overdue' for a pending item dated before today (the
        model's is_overdue semantics: due-today is upcoming), 'upcoming'
        otherwise. Overdue sorts ahead of upcoming regardless of the day.
        """
        status = 'overdue' if planned.planned_date < today else 'upcoming'
        entry = {
            'kind': 'planned',
            'id': planned.id,
            'name': planned.name,
            'amount': planned.amount,
            'currency_code': planned.currency.code,
            'start_date': planned.planned_date,
            'end_date': planned.planned_date,
            'status': status,
            'type': planned.type,
            'category': ReportService._calendar_category(planned.category),
            'account_name': planned.account_text,
            'planned_id': None,
            'rule_id': None,
        }
        rank = 0 if status == 'overdue' else 1
        return (rank, planned.id), entry

    @staticmethod
    def _calendar_forecast_entry(row: dict, category: Category | None) -> tuple[tuple, dict]:
        """One forecast occurrence's (sort key, entry) pair.

        A projected occurrence has no row of its own: `id` and `rule_id`
        both carry the rule id (the actionable record to open). The
        category's color/icon resolve through the pre-fetched map - the
        forecast helper returns ids and names only.
        """
        entry = {
            'kind': 'forecast',
            'id': row['rule_id'],
            'name': row['name'],
            'amount': row['amount'],
            'currency_code': row['currency_code'],
            'start_date': row['date'],
            'end_date': row['date'],
            'status': None,
            'type': row['type'],
            'category': ReportService._calendar_category(category),
            'account_name': row['account_name'],
            'planned_id': None,
            'rule_id': row['rule_id'],
        }
        return (_CALENDAR_LAYER_RANK['forecast'], row['rule_id']), entry

    @staticmethod
    def _counted(account_id: list | None, account) -> bool:
        """True when a row on `account` feeds the calendar figures.

        Accounts left out of totals stay in no figure unless the request
        names accounts; account-less rows always count.
        """
        return bool(account_id) or account is None or not account.exclude_from_totals

    @staticmethod
    def get_calendar(
        workspace_id: int,
        start_date: date,
        end_date: date,
        layers: list[str] | None = None,
        per_day: int = 4,
        account_id: list | None = None,
        category_id: list | None = None,
        currency_code: list | None = None,
    ) -> dict:
        """The calendar grid over [start_date, end_date].

        Every date of the range - up to MAX_CALENDAR_RANGE_DAYS (the six
        weeks of a month grid) - comes back with `entries` (at most
        `per_day`, overdue planned first, then upcoming planned,
        forecasts, transactions by size, transfers), `more` (how many
        were left out) and per-currency `totals`: spent/received (whole
        transaction amounts, adjustments count in no total),
        to_pay/to_receive (pending planned items by type) and the
        forecast layer's net expected movement. `summary` folds the same
        figures for the whole range. When the range contains today,
        `overdue` lists the pending planned items dated before the range
        (the exact count and the first ten) - those items sit on no day
        of the grid.

        `layers` selects which entry layers render and which figures the
        totals fold (a hidden layer's figures would summarize nothing
        visible); unknown names are ignored and an omitted list means
        CALENDAR_DEFAULT_LAYERS. `overdue` is a response section, not a
        layer - it never depends on `layers`.

        Nothing appears twice: only pending planned items render
        (a paid one exists solely as its transaction, linked through
        planned_id), and the forecast layer skips dates a materialized
        row of the same rule already occupies - the shared range-check
        and forecast math come from RecurringTransactionService.

        Same rules as the lists: the day figures reuse the
        Transactions, Transfers and Planned lists' filter builders, and
        the forecast layer narrows its rules with the same three
        filters, so a day's spent equals the Transactions list total
        for the same day and filters. Accounts left out of totals keep
        their entries but are in no figure, unless `account_id` names
        accounts. Values stay per currency, never converted.
        The query count is constant in the range length and in per_day:
        one query per selected layer over the whole range (the forecast
        layer's own two plus one category map), then Python-side
        bucketing by date.
        """
        if (end_date - start_date).days + 1 > MAX_CALENDAR_RANGE_DAYS:
            raise CalendarRangeTooLongError(MAX_CALENDAR_RANGE_DAYS)

        if layers is None:
            selected_layers = CALENDAR_DEFAULT_LAYERS
        else:
            selected_layers = {layer for layer in layers if layer in frozenset(get_args(CalendarLayer))}

        today = timezone.localdate()
        days = ReportService._days_through(start_date, end_date)
        cents = Decimal('0.01')

        # (sort key, entry) pairs per day; totals per (day, currency).
        buckets: dict[date, list[tuple[tuple, dict]]] = defaultdict(list)
        day_totals: dict[date, dict[str, dict[str, Decimal]]] = defaultdict(dict)

        if 'transactions' in selected_layers:
            # Filter parity with the transactions list: the same
            # builder feeds the list, its totals strip and these days, so
            # a day's spent equals the list total for the same filters.
            transactions = (
                TransactionService._build_filtered_queryset(
                    workspace_id=workspace_id,
                    date_from=start_date,
                    date_to=end_date,
                    account_id=account_id,
                    category_id=category_id,
                    currency_code=currency_code,
                )
                # select_related feeds the entry's category/account/
                # currency reads; the prefetch serves the planned_id
                # property without N+1 (the model's documented pattern).
                .select_related('currency', 'account', 'category')
                .prefetch_related('planned_transactions')
            )
            for trans in transactions:
                day = trans.date
                key, entry = ReportService._calendar_transaction_entry(trans)
                buckets[day].append((key, entry))
                if not ReportService._counted(account_id, trans.account):
                    continue
                if trans.type == 'expense':
                    ReportService._calendar_add_total(day_totals, day, trans.currency.code, 'spent', trans.amount)
                elif trans.type == 'income':
                    ReportService._calendar_add_total(day_totals, day, trans.currency.code, 'received', trans.amount)
                # Adjustments count in no total; they still render.

        if 'transfers' in selected_layers:
            # The transfers list' filter shape (date range + account on
            # either side), widened to the list-form account filter.
            transfers = Transfer.objects.for_workspace(workspace_id).filter(date__gte=start_date, date__lte=end_date)
            if account_id:
                transfers = transfers.filter(Q(from_account_id__in=account_id) | Q(to_account_id__in=account_id))
            transfers = transfers.select_related('from_account__currency', 'to_account__currency')
            for transfer in transfers:
                key, entry = ReportService._calendar_transfer_entry(transfer)
                buckets[transfer.date].append((key, entry))
                # A transfer is never an income/expense figure.

        if 'planned' in selected_layers:
            # Pending items only: a done item exists solely as its
            # transaction, a cancelled one nowhere.
            planned_rows = (
                PlannedTransactionService._build_filtered_queryset(
                    workspace_id,
                    'pending',
                    account_id,
                    start_date,
                    end_date,
                    category_id=category_id,
                    currency_code=currency_code,
                )
                .select_related('account', 'to_account', 'category', 'currency')
                .order_by('planned_date', '-id')
            )
            for planned in planned_rows:
                key, entry = ReportService._calendar_planned_entry(planned, today)
                buckets[planned.planned_date].append((key, entry))
                if planned.type == 'transfer' or not ReportService._counted(account_id, planned.account):
                    continue  # moved money is in no figure
                figure = 'to_pay' if planned.type == 'expense' else 'to_receive'
                ReportService._calendar_add_total(
                    day_totals, planned.planned_date, planned.currency.code, figure, planned.amount
                )

        if 'forecast' in selected_layers:
            # Pure projection: no rows created, and dates a materialized
            # row of the rule already occupies are skipped. The rules
            # follow the request's account/category/currency filters -
            # filter parity with the other layers.
            forecast_rows = RecurringTransactionService.forecast(
                workspace_id,
                start_date,
                end_date,
                account_id=account_id,
                category_id=category_id,
                currency_code=currency_code,
            )
            # The forecast helper returns category ids and names only;
            # one map query adds the appearance keys (color/icon).
            forecast_category_ids = {row['category_id'] for row in forecast_rows if row['category_id'] is not None}
            forecast_categories = {}
            if forecast_category_ids:
                forecast_categories = {
                    category.id: category
                    for category in Category.objects.for_workspace(workspace_id).filter(id__in=forecast_category_ids)
                }
            for row in forecast_rows:
                key, entry = ReportService._calendar_forecast_entry(row, forecast_categories.get(row['category_id']))
                buckets[row['date']].append((key, entry))
                if row['type'] == 'transfer' or (row['left_out'] and not account_id):
                    continue
                # Net expected movement: income occurrences forward,
                # expense ones backward (the cash-flow net arithmetic).
                figure = 'forecast'
                sign = 1 if row['type'] == 'income' else -1
                ReportService._calendar_add_total(
                    day_totals, row['date'], row['currency_code'], figure, sign * row['amount']
                )

        days_out = []
        summary: dict[str, dict[str, Decimal]] = {}
        for day in days:
            pairs = sorted(buckets.get(day, []), key=lambda pair: pair[0])
            entries = [entry for _key, entry in pairs]
            totals = {
                currency_code_key: {figure: value.quantize(cents) for figure, value in figures.items()}
                for currency_code_key, figures in day_totals.get(day, {}).items()
            }
            for currency_code_key, figures in totals.items():
                fold = summary.setdefault(currency_code_key, ReportService._calendar_empty_totals())
                for figure, value in figures.items():
                    # Both operands already quantized, so the sum stays exact.
                    fold[figure] += value
            days_out.append(
                {
                    'date': day,
                    'entries': entries[:per_day],
                    'more': max(len(entries) - per_day, 0),
                    'totals': totals,
                }
            )

        overdue = None
        if days and days[0] <= today <= days[-1]:
            # Pending items dated before the range, list filters
            # applied (filter parity). end_date = the day before the
            # range start; a cancelled/done item never matches.
            overdue_queryset = (
                PlannedTransactionService._build_filtered_queryset(
                    workspace_id,
                    'pending',
                    account_id,
                    None,
                    start_date - timedelta(days=1),
                    category_id=category_id,
                    currency_code=currency_code,
                )
                .select_related('account', 'to_account', 'category', 'currency')
                .order_by('planned_date', '-id')
            )
            overdue = {
                'count': overdue_queryset.count(),
                'items': [
                    ReportService._calendar_planned_entry(row, today)[1]
                    for row in overdue_queryset[:CALENDAR_OVERDUE_PREVIEW]
                ],
            }

        return {
            'start_date': start_date,
            'end_date': end_date,
            'days': days_out,
            'summary': {
                currency_code_key: {figure: value.quantize(cents) for figure, value in figures.items()}
                for currency_code_key, figures in summary.items()
            },
            'overdue': overdue,
        }
