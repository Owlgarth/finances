"""Business logic for the reports app (rebuilt on the account/budgeting models)."""

from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from django.db.models import Case, DateField, DecimalField, F, Max, Q, Sum, Value, When
from django.db.models.functions import Coalesce, Trunc
from django.utils import timezone

from accounts.services import AccountService
from budgeting.models import CategoryBudget
from budgeting.services import BudgetService, PeriodService
from planned_transactions.models import PlannedTransaction
from planned_transactions.services import PlannedTransactionService
from transactions.models import ReceiptCapture, Transaction, TransactionItem
from transactions.receipts import ReceiptService
from transactions.services import EFFECTIVE_TOTAL, TransactionService
from transfers.models import Transfer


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

        Outside the budget (D47): uncategorized_spending and
        uncategorized_count aggregate expense ITEM rows whose effective
        category is NULL - a mixed transaction counts only its uncategorized
        part, the count is distinct transactions - and income sums income
        transactions. All three are workspace-wide (never budget-scoped),
        bounded by the period's date range, grouped by the transaction's own
        currency, keyed in `outside_budget` - see
        TransactionService.uncategorized_and_income_by_currency.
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
            # neither create a category row nor inflate its figures (D31).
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

        Returns up to `limit` existing periods, oldest first — never materializes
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
        """
        accounts = AccountService.list(workspace_id, include_archived=include_archived)

        account_rows = []
        totals: dict[str, Decimal] = defaultdict(lambda: Decimal('0'))
        excluded_totals: dict[str, Decimal] = defaultdict(lambda: Decimal('0'))
        for account in accounts:
            balance = AccountService.balance(account)
            account_rows.append(
                {
                    'account_id': account.id,
                    'account_name': account.name,
                    'currency_code': account.currency.code,
                    'is_archived': account.is_archived,
                    'exclude_from_totals': account.exclude_from_totals,
                    'balance': balance,
                }
            )
            if account.exclude_from_totals:
                excluded_totals[account.currency.code] += balance
            else:
                totals[account.currency.code] += balance

        return {'accounts': account_rows, 'totals': dict(totals), 'excluded_totals': dict(excluded_totals)}

    @staticmethod
    def get_cash_flow(workspace_id: int, months: int = 6) -> dict:
        """Monthly income/spending/net per currency for the last `months`
        calendar months, oldest first, ending with the current month.

        Same sources as TransactionService.totals' type branch: whole
        transaction amounts grouped by the transaction's own currency,
        adjustments excluded, account-less transactions counting. One
        added rule: accounts flagged exclude_from_totals drop out here
        too - the flag otherwise affects only the balance report, so
        this aggregate applies the exclusion itself. Transfers are a
        separate model and never appear. Months with no records come
        back with zeros for every currency seen in the window so gaps
        stay visible, and values are never converted across currencies
        (D34). One Trunc aggregate covers the whole window regardless
        of its length.
        """
        today = timezone.now().date()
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
        """Month-end balance per account plus per-currency totals (D38).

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
        its balance already folds the month's later-dated records in.

        Inclusion mirrors the balance report's totals side: archived
        accounts are left out and accounts flagged exclude_from_totals
        are left out too (D38: accounts left out of totals are not
        counted). Balances stay in each account's own currency, never
        converted (D34); `totals` are per-currency sums over the
        included accounts, aligned index-for-index with `months`.
        """
        today = timezone.now().date()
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

        # D38: archived accounts and accounts flagged exclude_from_totals
        # are not counted - left out of the whole report.
        accounts = [
            account
            for account in AccountService.list(workspace_id, include_archived=False)
            if not account.exclude_from_totals
        ]
        account_ids = [account.id for account in accounts]

        # One aggregate per source over the WHOLE history (no date
        # filter): a month-end balance folds every record through that
        # month end, so buckets before the window are needed as well.
        tx_rows = (
            Transaction.objects.for_workspace(workspace_id)
            .filter(account_id__in=account_ids)
            .annotate(month=Trunc('date', 'month', output_field=DateField()))
            .values('account_id', 'month')
            .annotate(
                # Same signed amount as AccountService._transactions_delta:
                # expense negative, income and signed adjustments positive.
                delta=Sum(
                    Case(
                        When(type='expense', then=-F('amount')),
                        default=F('amount'),
                        output_field=DecimalField(max_digits=15, decimal_places=2),
                    )
                )
            )
            # Explicit order_by pins the GROUP BY (aggregation discipline).
            .order_by('account_id', 'month')
        )
        transfers_in = (
            Transfer.objects.for_workspace(workspace_id)
            .filter(to_account_id__in=account_ids)
            .annotate(month=Trunc('date', 'month', output_field=DateField()))
            .values('to_account_id', 'month')
            .annotate(incoming=Sum('to_amount'))
            # Explicit order_by pins the GROUP BY (aggregation discipline).
            .order_by('to_account_id', 'month')
        )
        transfers_out = (
            Transfer.objects.for_workspace(workspace_id)
            .filter(from_account_id__in=account_ids)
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
            # balance = opening + total - after is exactly D38.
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
        today = timezone.now().date()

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
        D47 item-side figure, which counts a mixed transaction's
        uncategorized part). overdue_planned_count: pending planned items
        dated before today - today itself is not overdue.
        last_transaction_date: the newest transaction's date, any type,
        null when the workspace has none. receipts_to_check: open receipts
        in the `ready` state - a parser result waiting to be checked
        (13.3's entry-point count, via ReceiptService.counts).
        """
        today = timezone.now().date()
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
