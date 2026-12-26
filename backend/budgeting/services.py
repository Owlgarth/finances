"""Business logic for the budgeting app (budgets, periods, cadence math)."""

from datetime import date, timedelta
from decimal import Decimal

from django.db import IntegrityError
from django.db import transaction as db_transaction
from django.db.models import Prefetch
from django.utils import timezone
from django.utils.translation import gettext as _

from bookmarks.models import Bookmark
from budgeting.exceptions import (
    BudgetCadenceConfigError,
    BudgetDuplicateNameError,
    BudgetMonthStartDayError,
    BudgetNotFoundError,
    CategoryBudgetInvalidCategoryError,
    CategoryBudgetNotFoundError,
    NoPeriodForDateError,
    PeriodNotEditableError,
    PeriodNotFoundError,
    PeriodOverlapError,
    PlanCopyInvalidSourceError,
)
from budgeting.models import Budget, BudgetCurrency, Cadence, CategoryBudget, Period
from budgeting.schemas import (
    BudgetArchive,
    BudgetCreate,
    BudgetUpdate,
    BudgetUsageOut,
    PeriodCreate,
    PeriodUpdate,
)
from currencies.services import CurrencyCatalogService
from planned_transactions.models import PlannedTransaction, RecurringTransaction
from transactions.models import Transaction, TransactionItem
from workspaces.models import Workspace

# How many skipped periods are created at once when a budget was left alone
# for a while. Older ones appear when they are opened or get a transaction.
MAX_GAP_PERIODS = 36


class BudgetService:
    @staticmethod
    def _validated_cadence_fields(
        cadence: str, weeks: int | None, anchor: date | None
    ) -> tuple[int | None, date | None]:
        """Validate cadence configuration; normalize weeks/anchor to null for non-WEEKS cadences."""
        if cadence == Cadence.WEEKS:
            if not weeks or weeks < 1 or not anchor:
                raise BudgetCadenceConfigError()
            return weeks, anchor
        return None, None

    @staticmethod
    def _validated_month_start_day(cadence: str, month_start_day: int | None) -> int:
        """Validate the monthly start day; normalize to the default for non-monthly cadences.

        MONTHLY periods run from this day (1-28 - the bound keeps the
        anchored end-date math valid in every month). WEEKS/CUSTOM budgets
        ignore the field: any sent value normalizes to the model default (1),
        mirroring _validated_cadence_fields. The named check constraint on
        Budget is the real guard; this raises the one clear domain error.
        """
        if cadence != Cadence.MONTHLY or month_start_day is None:
            return 1
        if not 1 <= month_start_day <= 28:
            raise BudgetMonthStartDayError()
        return month_start_day

    @staticmethod
    def _set_currencies(workspace_id: int, budget: Budget, codes: list[str]) -> None:
        """Replace the budget's currency set. Order significant - index becomes position.

        Validates every code first (raises CurrencyNotEnabledError -> 404), dedupes
        preserving first occurrence, then delete-and-recreates the rows.
        """
        unique_codes = list(dict.fromkeys(codes))
        currencies = [CurrencyCatalogService.get_enabled(workspace_id, code) for code in unique_codes]
        BudgetCurrency.objects.filter(budget=budget).delete()
        BudgetCurrency.objects.bulk_create(
            BudgetCurrency(budget=budget, currency=currency, position=index)
            for index, currency in enumerate(currencies)
        )
        # Drop any prefetched currency rows from earlier reads - the currency_codes
        # property (and response serialization) would otherwise serve the stale set.
        getattr(budget, '_prefetched_objects_cache', {}).pop('currencies', None)

    @staticmethod
    def _create_starter_categories(user, workspace_id: int, budget: Budget, names: list[str]) -> None:
        """Create the budget's starter categories by name.

        Each name is checked case-insensitively against the categories the
        budget already has (the CategoryDuplicateNameError shape), so a
        duplicate inside the payload is refused and the caller's atomic
        block rolls the whole create back. The single-source duplicate
        check and display-order helper live on CategoryService; the local
        imports avoid the circular import (categories.services imports
        BudgetService).
        """
        from categories.models import Category
        from categories.services import CategoryService

        for name in names:
            CategoryService._check_ci_duplicate(budget.id, name)
            Category.objects.create(
                budget=budget,
                workspace_id=workspace_id,
                name=name,
                display_order=CategoryService._next_display_order(budget.id),
                created_by=user,
                updated_by=user,
            )

    @staticmethod
    def _copy_starting_point_from_budget(user, workspace_id: int, budget: Budget, source_budget_id: int) -> None:
        """Copy a workspace budget's active categories and newest plan (create page 22.7).

        The source budget must belong to the workspace (else 404, a foreign
        budget is indistinguishable from a missing one). Categories append
        by name: a case-insensitive name the new budget already has (starter
        names included) skips the copy and maps the source's plan rows onto
        the existing category. The source's newest existing period plan is
        copied into a first period derived from the new budget's cadence at
        the source period's start (CUSTOM cadence cannot derive a range and
        raises NoPeriodForDateError, rolling the whole create back). Rows of
        archived source categories are skipped, like copy_forward. Runs
        inside the caller's atomic block.
        """
        from categories.models import Category
        from categories.services import CategoryService

        source = Budget.objects.for_workspace(workspace_id).filter(id=source_budget_id).first()
        if not source:
            raise BudgetNotFoundError()

        categories_by_lower_name = {category.name.lower(): category for category in budget.categories.all()}
        for source_category in source.categories.filter(is_archived=False).order_by('display_order', 'name', 'id'):
            if source_category.name.lower() in categories_by_lower_name:
                continue
            category = Category.objects.create(
                budget=budget,
                workspace_id=workspace_id,
                name=source_category.name,
                color=source_category.color,
                icon=source_category.icon,
                display_order=CategoryService._next_display_order(budget.id),
                created_by=user,
                updated_by=user,
            )
            categories_by_lower_name[category.name.lower()] = category

        source_period = source.periods.order_by('-start_date').first()
        if not source_period:
            return
        start, end, name = PeriodService.compute_range(budget, source_period.start_date)
        period = Period.objects.create(
            budget=budget,
            workspace_id=workspace_id,
            name=name,
            start_date=start,
            end_date=end,
            is_custom=False,
            created_by=user,
            updated_by=user,
        )
        CategoryBudget.objects.bulk_create(
            CategoryBudget(
                period=period,
                workspace_id=workspace_id,
                category_id=categories_by_lower_name[row.category.name.lower()].id,
                currency_id=row.currency_id,
                amount=row.amount,
                created_by=user,
                updated_by=user,
            )
            for row in source_period.category_budgets.select_related('category').all()
            if not row.category.is_archived and row.category.name.lower() in categories_by_lower_name
        )

    @staticmethod
    def list(workspace_id: int, include_inactive: bool = False) -> list[Budget]:
        """List budgets in a workspace, inactive ones only on request."""
        queryset = Budget.objects.for_workspace(workspace_id).prefetch_related(
            Prefetch(
                'currencies',
                queryset=BudgetCurrency.objects.select_related('currency').order_by('position', 'id'),
            )
        )
        if not include_inactive:
            queryset = queryset.filter(is_active=True)
        return list(queryset)

    @staticmethod
    def get(budget_id: int, workspace_id: int) -> Budget:
        """Get a budget by ID within a workspace."""
        budget = (
            Budget.objects.for_workspace(workspace_id)
            .prefetch_related(
                Prefetch(
                    'currencies',
                    queryset=BudgetCurrency.objects.select_related('currency').order_by('position', 'id'),
                )
            )
            .filter(id=budget_id)
            .first()
        )
        if not budget:
            raise BudgetNotFoundError()
        return budget

    @staticmethod
    def _default_currency_codes(workspace_id: int) -> list[str]:
        """The create-time fill for an omitted/empty currency_codes:
        the workspace's main currency, i.e. position 0 of the enabled list.

        A production workspace always has at least one enabled currency
        (create_workspace enables the primary first and disable refuses to
        remove the last one); a workspace without any enablement - reachable
        only from bare test fixtures - cannot resolve a main currency, so
        the set stays empty rather than failing the create.
        """
        enabled = CurrencyCatalogService.list_enabled(workspace_id)
        return [enabled[0].code] if enabled else []

    @staticmethod
    @db_transaction.atomic
    def create(user, workspace_id: int, data: BudgetCreate) -> Budget:
        """Create a new budget with a validated cadence."""
        if Budget.objects.for_workspace(workspace_id).filter(name__iexact=data.name).exists():
            raise BudgetDuplicateNameError()

        weeks, anchor = BudgetService._validated_cadence_fields(data.cadence, data.cadence_weeks, data.cadence_anchor)
        month_start_day = BudgetService._validated_month_start_day(data.cadence, data.month_start_day)

        budget = Budget.objects.create(
            workspace_id=workspace_id,
            name=data.name,
            description=data.description,
            color=data.color,
            icon=data.icon,
            is_active=data.is_active,
            display_order=data.display_order,
            cadence=data.cadence,
            cadence_weeks=weeks,
            cadence_anchor=anchor,
            month_start_day=month_start_day,
            created_by=user,
            updated_by=user,
        )
        # An empty payload is not an error on create - it resolves to
        # the workspace's main currency (update-empty is rejected instead).
        codes = data.currency_codes or BudgetService._default_currency_codes(workspace_id)
        BudgetService._set_currencies(workspace_id, budget, codes)
        BudgetService._create_starter_categories(user, workspace_id, budget, data.category_names)
        if data.copy_from_budget_id is not None:
            BudgetService._copy_starting_point_from_budget(user, workspace_id, budget, data.copy_from_budget_id)
        return budget

    @staticmethod
    @db_transaction.atomic
    def update(user, workspace_id: int, budget_id: int, data: BudgetUpdate) -> Budget:
        """Update a budget. Cadence and month start day changes apply forward
        only - existing periods stay exactly as they are."""
        budget = BudgetService.get(budget_id, workspace_id)

        if (
            data.name is not None
            and data.name != budget.name
            and Budget.objects.for_workspace(workspace_id).filter(name__iexact=data.name).exclude(id=budget_id).exists()
        ):
            raise BudgetDuplicateNameError()

        update_data = data.model_dump(exclude_unset=True)

        # Popped before the setattr loop below - Budget.currency_codes is a
        # read-only property and setattr would raise AttributeError.
        if 'currency_codes' in update_data:
            codes = update_data.pop('currency_codes')
            BudgetService._set_currencies(workspace_id, budget, codes)

        cadence_touched = {'cadence', 'cadence_weeks', 'cadence_anchor', 'month_start_day'} & update_data.keys()
        if cadence_touched:
            cadence = update_data.pop('cadence', budget.cadence)
            weeks = update_data.pop('cadence_weeks', budget.cadence_weeks)
            anchor = update_data.pop('cadence_anchor', budget.cadence_anchor)
            month_start_day = update_data.pop('month_start_day', budget.month_start_day)
            weeks, anchor = BudgetService._validated_cadence_fields(cadence, weeks, anchor)
            month_start_day = BudgetService._validated_month_start_day(cadence, month_start_day)
            budget.cadence = cadence
            budget.cadence_weeks = weeks
            budget.cadence_anchor = anchor
            budget.month_start_day = month_start_day

        for field, value in update_data.items():
            setattr(budget, field, value)

        budget.updated_by = user
        budget.save()
        return budget

    @staticmethod
    @db_transaction.atomic
    def set_archive_status(user, workspace_id: int, budget_id: int, data: BudgetArchive) -> Budget:
        """Archive or unarchive a budget (is_active flag)."""
        budget = BudgetService.get(budget_id, workspace_id)
        budget.is_active = data.is_active
        budget.updated_by = user
        budget.save()
        if not data.is_active:
            # An archived budget cannot stay the workspace's default (the
            # setter only accepts active budgets); unarchive does not restore
            # the pointer - the workspace falls back to its first active one.
            Workspace.objects.filter(id=workspace_id, default_budget_id=budget_id).update(default_budget=None)
        return budget

    @staticmethod
    @db_transaction.atomic
    def delete(workspace_id: int, budget_id: int) -> None:
        """Delete a budget; periods (and their CategoryBudgets from B4) cascade.

        B5 wires the delete-or-uncategorize prompt for transactions pointing at
        this budget's categories.
        """
        budget = BudgetService.get(budget_id, workspace_id)
        budget.delete()

    @staticmethod
    def usage(workspace_id: int, budget_id: int) -> BudgetUsageOut:
        """Count what deleting this budget would remove.

        Eight counts, one .count() query each, no rows fetched; ownership via
        BudgetService.get (a foreign budget is 404, as everywhere). The counts
        name exactly what the real delete changes: the budget's categories,
        periods and planned amounts (CASCADE); the workspace rows whose
        category FK points at one of the budget's categories - every link is
        SET_NULL, so the delete leaves exactly those transactions, items,
        plans and rules uncategorized; and any member's bookmarks opening the
        budget (Bookmark.budget CASCADE). The delete itself is unchanged -
        the danger zone consumes these numbers before calling it.
        """
        budget = BudgetService.get(budget_id, workspace_id)
        return BudgetUsageOut(
            categories=budget.categories.count(),
            periods=budget.periods.count(),
            planned_amounts=CategoryBudget.objects.filter(period__budget=budget).count(),
            transactions=Transaction.objects.for_workspace(workspace_id).filter(category__budget=budget).count(),
            # TransactionItem is not workspace-scoped itself; the budget FK is
            # the scope (the category always belongs to this budget).
            items=TransactionItem.objects.filter(category__budget=budget).count(),
            planned_items=PlannedTransaction.objects.for_workspace(workspace_id)
            .filter(category__budget=budget)
            .count(),
            recurring_rules=RecurringTransaction.objects.for_workspace(workspace_id)
            .filter(category__budget=budget)
            .count(),
            bookmarks=Bookmark.objects.for_workspace(workspace_id).filter(budget=budget).count(),
        )


class PeriodService:
    @staticmethod
    def _weeks_range_name(start: date, end: date) -> str:
        """Stored-name template of a weeks range: zero-padded days, abbreviated months, en dash.

        The frontend's formatPeriodName mirrors this byte for byte, and
        displayPeriodName localizes a stored name only when it matches this
        template, so the name must be built from the dates actually stored.
        """
        return f'{start:%d %b} – {end:%d %b %Y}'

    @staticmethod
    def compute_range(budget: Budget, target_date: date) -> tuple[date, date, str]:
        """Compute the (start, end, name) of the period covering target_date per the budget cadence.

        Raises NoPeriodForDateError for CUSTOM cadence - custom ranges are never derived.
        """
        if budget.cadence == Cadence.MONTHLY:
            start_day = budget.month_start_day
            # Anchored-month math: a probe before the start day belongs
            # to the window the previous month started (January rolls back a
            # year). The default start day 1 reproduces the calendar month.
            if target_date.day < start_day:
                start_year, start_month = (
                    (target_date.year - 1, 12) if target_date.month == 1 else (target_date.year, target_date.month - 1)
                )
            else:
                start_year, start_month = target_date.year, target_date.month
            start = date(start_year, start_month, start_day)
            # End = the day before the same day next month. start_day <= 28
            # exists in every month, so the next-month date is always valid.
            end_year, end_month = (start.year + 1, 1) if start.month == 12 else (start.year, start.month + 1)
            end = date(end_year, end_month, start_day) - timedelta(days=1)
            # Stored name: the month the window STARTS in, so
            # every probe inside a window derives the same name. Byte-identical
            # to the old calendar-month name for the default start day 1.
            return start, end, start.strftime('%B %Y')

        if budget.cadence == Cadence.WEEKS:
            span = budget.cadence_weeks * 7
            # Floor division keeps windows contiguous for dates before the anchor too.
            k = (target_date - budget.cadence_anchor).days // span
            start = budget.cadence_anchor + timedelta(days=k * span)
            end = start + timedelta(days=span - 1)
            return start, end, PeriodService._weeks_range_name(start, end)

        raise NoPeriodForDateError()

    @staticmethod
    def _clamp_range(budget: Budget, start: date, end: date, target_date: date) -> tuple[date, date]:
        """Clamp a freshly derived range against neighbouring periods so ranges stay disjoint.

        target_date itself is covered by no period (checked by the caller), so
        the clamped range always still contains it.
        """
        previous_end = (
            budget.periods.filter(start_date__lte=end, end_date__lt=target_date)
            .order_by('-end_date')
            .values_list('end_date', flat=True)
            .first()
        )
        if previous_end is not None and previous_end >= start:
            start = previous_end + timedelta(days=1)
        next_start = (
            budget.periods.filter(start_date__gt=target_date, start_date__lte=end)
            .order_by('start_date')
            .values_list('start_date', flat=True)
            .first()
        )
        if next_start is not None:
            end = next_start - timedelta(days=1)
        return start, end

    @staticmethod
    def _create_derived_period(budget: Budget, user, target_date: date) -> Period:
        """Compute, clamp, name and create the derived period covering target_date.

        The single constructor for derived (non-custom) periods: clamp math,
        naming, plan copy and the plan_copied_from stamp stay together so the
        gap-fill loop and the target creation cannot drift. Runs inside the
        caller's atomic block.
        """
        start, end, name = PeriodService.compute_range(budget, target_date)
        start, end = PeriodService._clamp_range(budget, start, end, target_date)
        if budget.cadence == Cadence.WEEKS:
            # Clamping can shrink a weeks window on either side, so the name is
            # derived from the clamped range: displayPeriodName localizes a
            # stored name only when it byte-matches the template of the stored
            # dates. Monthly keeps compute_range's name.
            name = PeriodService._weeks_range_name(start, end)
        period = Period.objects.create(
            budget=budget,
            workspace_id=budget.workspace_id,
            name=name,
            start_date=start,
            end_date=end,
            is_custom=False,
            created_by=user,
            updated_by=user,
        )
        PeriodService.copy_forward(period)
        return period

    @staticmethod
    def _gap_start(budget: Budget, start: date) -> date:
        """The first day of the window MAX_GAP_PERIODS windows before `start`."""
        for _window in range(MAX_GAP_PERIODS):
            start, _end, _name = PeriodService.compute_range(budget, start - timedelta(days=1))
        return start

    @staticmethod
    def get_or_create_for_date(user, budget: Budget, target_date: date) -> Period:
        """Return the period of `budget` covering `target_date`, materializing it lazily.

        The single entry point for period resolution (transactions, reports,
        "current period" in the UI). Concurrency-safe via the unique
        (budget, start_date) constraint.

        Any existing period covering target_date wins, and a freshly derived
        range is clamped against neighbouring periods - cadence changes apply
        forward only, and periods must never overlap (overlap would
        double-count actuals in reports, which aggregate by date range).

        When the derived range starts more than a day after the newest
        existing period's end, the skipped periods in between are
        created first (the nearest MAX_GAP_PERIODS of them), each copying its
        predecessor's plan forward. Periods
        are never created before the budget's first one: a target predating
        it skips the gap fill and only the clamp math applies.
        """
        period = budget.periods.filter(start_date__lte=target_date, end_date__gte=target_date).first()
        if period:
            return period
        if budget.cadence == Cadence.CUSTOM:
            raise NoPeriodForDateError()

        start, _, _ = PeriodService.compute_range(budget, target_date)
        newest_end = budget.periods.order_by('-end_date').values_list('end_date', flat=True).first()

        try:
            with db_transaction.atomic():
                if newest_end is not None and start > newest_end + timedelta(days=1):
                    # Fill the gap between the newest existing period and
                    # the derived range, one cadence window at a time, each
                    # period copying its predecessor's plan.
                    walk = max(newest_end + timedelta(days=1), PeriodService._gap_start(budget, start))
                    while walk < start:
                        gap = PeriodService._create_derived_period(budget, user, walk)
                        walk = gap.end_date + timedelta(days=1)
                return PeriodService._create_derived_period(budget, user, target_date)
        except IntegrityError:
            # A concurrent request created it first; the unique constraint guarantees one row.
            # The gap-fill rows roll back with this request's block; the winner
            # created the same rows, so the re-fetch sees a consistent budget.
            return budget.periods.get(start_date=start)

    @staticmethod
    def copy_forward(period: Period) -> None:
        """Pre-fill a freshly created period's plan from the budget's most recent earlier period.

        Copies CategoryBudget rows (same category/currency/amount) except those
        of archived categories, and stamps plan_copied_from with that source
        period (the visible "copied from" link, cleared by the first plan
        edit). Runs inside the period-creation transaction.
        """
        previous = period.budget.periods.filter(start_date__lt=period.start_date).order_by('-start_date').first()
        if previous:
            period.plan_copied_from = previous
            period.save(update_fields=['plan_copied_from'])

        CategoryBudget.objects.bulk_create(
            [
                CategoryBudget(
                    period=period,
                    workspace_id=period.workspace_id,
                    category_id=cb.category_id,
                    currency_id=cb.currency_id,
                    amount=cb.amount,
                    created_by=period.created_by,
                    updated_by=period.updated_by,
                )
                for cb in previous.category_budgets.select_related('category').all()
                if not cb.category.is_archived
            ]
            if previous
            else []
        )

    @staticmethod
    def next_range(budget: Budget) -> tuple[date, date, str]:
        """Compute the next derived period (newest end + 1) without creating it.

        Same clamp math get_or_create_for_date applies, so the preview is
        exactly the range the next resolution would materialize. Raises
        PeriodNotFoundError when the budget has no periods yet and
        NoPeriodForDateError for CUSTOM cadence.
        """
        newest_end = budget.periods.order_by('-end_date').values_list('end_date', flat=True).first()
        if newest_end is None:
            raise PeriodNotFoundError()
        walk = newest_end + timedelta(days=1)
        start, end, name = PeriodService.compute_range(budget, walk)
        start, end = PeriodService._clamp_range(budget, start, end, walk)
        return start, end, name

    @staticmethod
    def list(workspace_id: int, budget_id: int) -> list[Period]:
        """List all periods of a budget, newest first (copy link preloaded for PeriodOut)."""
        budget = BudgetService.get(budget_id, workspace_id)
        return list(budget.periods.select_related('plan_copied_from').all())

    @staticmethod
    def _get_period(workspace_id: int, budget_id: int, period_id: int) -> Period:
        period = Period.objects.for_workspace(workspace_id).filter(id=period_id, budget_id=budget_id).first()
        if not period:
            raise PeriodNotFoundError()
        return period

    @staticmethod
    def _check_overlap(budget: Budget, start_date: date, end_date: date, exclude_id: int | None = None) -> None:
        overlapping = budget.periods.filter(start_date__lte=end_date, end_date__gte=start_date)
        if exclude_id is not None:
            overlapping = overlapping.exclude(id=exclude_id)
        if overlapping.exists():
            raise PeriodOverlapError()

    @staticmethod
    def _mark_plan_edited(period: Period) -> None:
        """Stamp a plan mutation on the period.

        Every plan mutation clears plan_copied_from (the "copied, never
        edited" provenance breaks) and records plan_edited_at. Runs inside
        the caller's atomic block.
        """
        period.plan_copied_from = None
        period.plan_edited_at = timezone.now()
        period.save(update_fields=['plan_copied_from', 'plan_edited_at'])

    @staticmethod
    @db_transaction.atomic
    def create_custom(user, workspace_id: int, budget_id: int, data: PeriodCreate) -> Period:
        """Create a custom period with an explicit, non-overlapping range."""
        budget = BudgetService.get(budget_id, workspace_id)
        PeriodService._check_overlap(budget, data.start_date, data.end_date)

        return Period.objects.create(
            budget=budget,
            workspace_id=workspace_id,
            name=data.name,
            start_date=data.start_date,
            end_date=data.end_date,
            is_custom=True,
            created_by=user,
            updated_by=user,
        )

    @staticmethod
    @db_transaction.atomic
    def update_custom(user, workspace_id: int, budget_id: int, period_id: int, data: PeriodUpdate) -> Period:
        """Update a custom period. Auto-created periods are immutable."""
        period = PeriodService._get_period(workspace_id, budget_id, period_id)
        if not period.is_custom:
            raise PeriodNotEditableError()

        new_start = data.start_date if data.start_date is not None else period.start_date
        new_end = data.end_date if data.end_date is not None else period.end_date
        if new_end < new_start:
            raise PeriodOverlapError(_('end_date must be on or after start_date'), code='period_invalid_range')
        PeriodService._check_overlap(period.budget, new_start, new_end, exclude_id=period.id)

        if data.name is not None:
            period.name = data.name
        period.start_date = new_start
        period.end_date = new_end
        period.updated_by = user
        period.save()
        return period

    @staticmethod
    @db_transaction.atomic
    def delete(workspace_id: int, budget_id: int, period_id: int) -> None:
        """Delete a custom period, or an automatic period that has not started yet.

        An automatic period whose start date is after today can be deleted
        (an unwanted pre-materialized future month); once it has started it
        holds live plan and actuals and can no longer be.
        """
        period = PeriodService._get_period(workspace_id, budget_id, period_id)
        if not period.is_custom and period.start_date <= timezone.localdate():
            raise PeriodNotEditableError()
        period.delete()


class CategoryBudgetService:
    @staticmethod
    def list_for_period(workspace_id: int, budget_id: int, period_id: int) -> list[CategoryBudget]:
        """List planned amounts of a period."""
        period = PeriodService._get_period(workspace_id, budget_id, period_id)
        return list(period.category_budgets.select_related('category', 'currency').order_by('category__name'))

    @staticmethod
    @db_transaction.atomic
    def set_amount(
        user,
        workspace_id: int,
        budget_id: int,
        period_id: int,
        category_id: int,
        currency_code: str,
        amount,
    ) -> CategoryBudget:
        """Upsert the planned amount for (period, category, currency)."""
        from categories.models import Category

        period = PeriodService._get_period(workspace_id, budget_id, period_id)

        category = Category.objects.filter(id=category_id, budget_id=budget_id).first()
        if not category:
            raise CategoryBudgetInvalidCategoryError()

        currency = CurrencyCatalogService.get_enabled(workspace_id, currency_code)

        category_budget, _ = CategoryBudget.objects.update_or_create(
            period=period,
            category=category,
            currency=currency,
            defaults={
                'workspace_id': workspace_id,
                'amount': amount,
                'updated_by': user,
            },
        )
        if category_budget.created_by is None:
            category_budget.created_by = user
            category_budget.save(update_fields=['created_by'])
        # The plan changed: break the copy provenance and stamp the edit.
        PeriodService._mark_plan_edited(period)
        return category_budget

    @staticmethod
    @db_transaction.atomic
    def remove(workspace_id: int, budget_id: int, period_id: int, category_budget_id: int) -> None:
        """Delete a planned amount row."""
        period = PeriodService._get_period(workspace_id, budget_id, period_id)
        category_budget = period.category_budgets.filter(id=category_budget_id).first()
        if not category_budget:
            raise CategoryBudgetNotFoundError()
        category_budget.delete()
        # The plan changed: break the copy provenance and stamp the edit.
        PeriodService._mark_plan_edited(period)

    @staticmethod
    @db_transaction.atomic
    def clear_plan(user, workspace_id: int, budget_id: int, period_id: int) -> Period:
        """Set every planned amount of the period to zero, keeping the rows.

        The rows survive with amount zero so the plan layout (categories and
        currencies) stays in place for the user to refill. Bulk update
        bypasses save(), so updated_at is stamped explicitly. The plan
        changed: the copy provenance breaks and the edit stamp is set.
        """
        period = PeriodService._get_period(workspace_id, budget_id, period_id)
        period.category_budgets.update(amount=Decimal('0.00'), updated_by=user, updated_at=timezone.now())
        PeriodService._mark_plan_edited(period)
        return period

    @staticmethod
    @db_transaction.atomic
    def copy_plan(user, workspace_id: int, budget_id: int, period_id: int, from_period_id: int) -> Period:
        """Replace the period's plan with another period's plan of the SAME budget.

        The source must be a period of this budget (a period of another
        budget, of the same workspace or not, raises the 400 the done
        criterion pins). Replace = delete the period's rows, then
        bulk-create the source's, skipping archived categories (the
        copy_forward precedent). The source rows are materialized before
        the delete so copying a period onto itself is safe. The copy link
        points at the source (the latest copy IS the provenance) and the
        edit stamp is set: a copy is a plan mutation.
        """
        period = PeriodService._get_period(workspace_id, budget_id, period_id)
        source = Period.objects.for_workspace(workspace_id).filter(id=from_period_id, budget_id=budget_id).first()
        if not source:
            raise PlanCopyInvalidSourceError()

        source_rows = list(source.category_budgets.select_related('category').all())
        period.category_budgets.all().delete()
        CategoryBudget.objects.bulk_create(
            CategoryBudget(
                period=period,
                workspace_id=workspace_id,
                category_id=row.category_id,
                currency_id=row.currency_id,
                amount=row.amount,
                created_by=user,
                updated_by=user,
            )
            for row in source_rows
            if not row.category.is_archived
        )
        period.plan_copied_from = source
        period.plan_edited_at = timezone.now()
        period.save(update_fields=['plan_copied_from', 'plan_edited_at'])
        return period

    @staticmethod
    @db_transaction.atomic
    def apply_forward(user, workspace_id: int, budget_id: int, period_id: int, category_ids: list[int]) -> Period:
        """Copy the listed categories' amounts from this period to every later period.

        Every listed category must belong to this budget (the validation
        runs before any write, so a bad payload leaves every period
        untouched). Per category and later period the amount is
        delete-then-copy, mirroring plan/copy per category: only the listed
        categories and only later periods (start_date after this period's)
        are touched. Each changed target period has its copy link cleared
        and its edit stamp set; the source period's own plan and
        flags are unchanged, so it is not stamped.
        """
        from categories.models import Category

        period = PeriodService._get_period(workspace_id, budget_id, period_id)
        unique_ids = list(dict.fromkeys(category_ids))
        if unique_ids:
            found_ids = set(
                Category.objects.filter(id__in=unique_ids, budget_id=budget_id).values_list('id', flat=True)
            )
            if any(category_id not in found_ids for category_id in unique_ids):
                raise CategoryBudgetInvalidCategoryError()

        source_rows: dict[int, list[CategoryBudget]] = {}
        for row in period.category_budgets.filter(category_id__in=unique_ids):
            source_rows.setdefault(row.category_id, []).append(row)

        targets = list(
            Period.objects.filter(budget_id=period.budget_id, start_date__gt=period.start_date).order_by('start_date')
        )
        for target in targets:
            changed = False
            for category_id in unique_ids:
                _, deleted = target.category_budgets.filter(category_id=category_id).delete()
                rows = source_rows.get(category_id, [])
                CategoryBudget.objects.bulk_create(
                    CategoryBudget(
                        period=target,
                        workspace_id=workspace_id,
                        category_id=category_id,
                        currency_id=row.currency_id,
                        amount=row.amount,
                        created_by=user,
                        updated_by=user,
                    )
                    for row in rows
                )
                if deleted or rows:
                    changed = True
            if changed:
                PeriodService._mark_plan_edited(target)
        return period
