"""Business logic for the reports app (rebuilt on the account/budgeting models)."""

from collections import defaultdict
from decimal import Decimal

from django.db.models import Sum

from accounts.services import AccountService
from budgeting.models import CategoryBudget
from budgeting.services import BudgetService, PeriodService
from planned_transactions.services import PlannedTransactionService
from transactions.services import TransactionService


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
