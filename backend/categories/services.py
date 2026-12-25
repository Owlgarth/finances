"""Business logic for the categories app (budget-scoped, persistent categories)."""

from decimal import Decimal

from django.db import IntegrityError
from django.db import transaction as db_transaction
from django.db.models import Max
from django.utils import timezone
from django.utils.translation import gettext as _

from bookmarks.models import Bookmark
from budgeting.models import Budget, CategoryBudget
from budgeting.services import BudgetService
from categories.exceptions import (
    CategoryDuplicateNameError,
    CategoryMergeExpiredError,
    CategoryMergeNotFoundError,
    CategoryMergeSelfError,
    CategoryNotFoundError,
)
from categories.models import MERGE_UNDO_WINDOW, Category
from categories.models import CategoryMerge as CategoryMergeRecord
from categories.schemas import (
    CategoryArchive,
    CategoryCreate,
    CategoryMerge,
    CategoryUpdate,
    CategoryUsageOut,
    CategoryUsagePlan,
    MergePreviewOut,
    MergePreviewPlanLine,
)
from common.exceptions import ValidationError
from favorites.models import TransactionFavorite
from planned_transactions.models import PlannedTransaction, RecurringTransaction
from transactions.models import Transaction, TransactionItem

# The tables a merge re-points and an undo moves back, keyed by the undo
# record's payload names. Module-level constant, not a class attribute
# (service-adjacent constants live in the service's module).
_MOVED_ROW_TABLES = (
    ('transactions', Transaction),
    ('items', TransactionItem),
    ('planned_transactions', PlannedTransaction),
    ('recurring_rules', RecurringTransaction),
    ('favorites', TransactionFavorite),
)


class CategoryService:
    @staticmethod
    def _duplicate_name_error(budget_id: int, name: str) -> CategoryDuplicateNameError:
        """Build the budget-naming clash error, shared by every raise path.

        The pre-write duplicate check and the undo recreation's savepoint
        guard must produce the same error, so the budget-name lookup and
        the gettext wrap live here; only a clash pays the extra query.
        """
        budget_name = Budget.objects.filter(pk=budget_id).values_list('name', flat=True).first()
        return CategoryDuplicateNameError(
            _('A category named “%(name)s” already exists in %(budget)s.') % {'name': name, 'budget': budget_name}
        )

    @staticmethod
    def _check_ci_duplicate(budget_id: int, name: str, exclude_id: int | None = None) -> None:
        queryset = Category.objects.filter(budget_id=budget_id, name__iexact=name)
        if exclude_id is not None:
            queryset = queryset.exclude(id=exclude_id)
        if queryset.exists():
            raise CategoryService._duplicate_name_error(budget_id, name)

    @staticmethod
    def get(category_id: int, workspace_id: int) -> Category:
        """Get a category and verify it belongs to the workspace."""
        category = Category.objects.for_workspace(workspace_id).filter(id=category_id).first()
        if not category:
            raise CategoryNotFoundError()
        return category

    @staticmethod
    def list(workspace_id: int, budget_id: int, include_archived: bool = False) -> list[Category]:
        """List categories of a budget, archived ones only on request."""
        BudgetService.get(budget_id, workspace_id)
        queryset = Category.objects.filter(budget_id=budget_id)
        if not include_archived:
            queryset = queryset.filter(is_archived=False)
        return list(queryset)

    @staticmethod
    def list_workspace(workspace_id: int, include_archived: bool = False) -> 'list[Category]':
        # NOTE: the annotation is quoted - `list` is shadowed by the staticmethod above
        # inside this class body.
        """List categories across all budgets of a workspace (for cross-budget filters)."""
        queryset = Category.objects.for_workspace(workspace_id).order_by('budget_id', 'display_order', 'name')
        if not include_archived:
            queryset = queryset.filter(is_archived=False)
        return list(queryset)

    @staticmethod
    def _next_display_order(budget_id: int) -> int:
        """Append position for a new category: max + 1 once an order exists, else 0.

        Rows created before the first move all share the default 0 and list
        alphabetically; after any move the active rows are dense, so new rows
        append after the current maximum.
        """
        active_max = Category.objects.filter(budget_id=budget_id, is_archived=False).aggregate(
            max_order=Max('display_order')
        )['max_order']
        if active_max is not None and active_max > 0:
            return active_max + 1
        return 0

    @staticmethod
    @db_transaction.atomic
    def create(user, workspace_id: int, budget_id: int, data: CategoryCreate) -> Category:
        """Create a category under a budget (case-insensitively unique name per budget)."""
        BudgetService.get(budget_id, workspace_id)
        CategoryService._check_ci_duplicate(budget_id, data.name)

        # Append under the lock move takes: lock the budget's active rows in
        # ascending id (move's exact scope and order) before reading the max
        # display order, so a create racing a move appends after the
        # renumbered list instead of landing mid-list. Materialize via
        # list(): .aggregate() compiles to an aggregate query, from which
        # Django silently strips FOR UPDATE, so the lock must be its own
        # row-returning read.
        list(Category.objects.select_for_update().filter(budget_id=budget_id, is_archived=False).order_by('id'))

        return Category.objects.create(
            budget_id=budget_id,
            workspace_id=workspace_id,
            name=data.name,
            color=data.color,
            icon=data.icon,
            display_order=CategoryService._next_display_order(budget_id),
            created_by=user,
            updated_by=user,
        )

    @staticmethod
    @db_transaction.atomic
    def update(user, workspace_id: int, budget_id: int, category_id: int, data: CategoryUpdate) -> Category:
        """Rename a category (case-insensitive duplicate check) or change its appearance."""
        category = CategoryService.get(category_id, workspace_id)
        if category.budget_id != budget_id:
            raise CategoryNotFoundError()

        update_data = data.model_dump(exclude_unset=True)
        name = update_data.get('name')
        if name is not None and name.lower() != category.name.lower():
            CategoryService._check_ci_duplicate(budget_id, name, exclude_id=category_id)
        # Key presence decides: an omitted key keeps its value, an explicit
        # null clears icon/color; name (no null state) only moves when non-null.
        for field, value in update_data.items():
            if field == 'name' and value is None:
                continue
            setattr(category, field, value)

        category.updated_by = user
        category.save()
        return category

    @staticmethod
    @db_transaction.atomic
    def set_archive_status(
        user, workspace_id: int, budget_id: int, category_id: int, data: CategoryArchive
    ) -> Category:
        """Archive or unarchive a category. Archived categories keep their history."""
        category = CategoryService.get(category_id, workspace_id)
        if category.budget_id != budget_id:
            raise CategoryNotFoundError()
        category.is_archived = data.is_archived
        category.updated_by = user
        category.save()
        return category

    @staticmethod
    def _rewrite_bookmark_category_params(workspace_id: int, source_id: int, target_id: int | None) -> list[int]:
        """Rewrite the category id CSV in every filter bookmark of the workspace.

        Bookmark params hold the transactions/planned pages' URL query params
        verbatim, and their 'category' key is a CSV of category ids - JSON
        has no FK, so merges and deletes clean those ids up here explicitly.
        A merge passes target_id: every source id becomes the target id,
        collapsing to one entry when the CSV held both. A delete passes
        None: the id is removed, and a key left empty drops from params
        entirely (the _export_bookmark_params house rule - an empty CSV
        would narrow the restored page filter to nothing). Tokens that do
        not parse as ids ride along untouched, and rows whose params end up
        unchanged are not saved. Every member's bookmarks are in scope:
        bookmarks are personal, the category is shared.

        Returns the ids of the bookmarks whose params changed (the
        merge-history record's bookmark seam).
        """
        touched = []
        for bookmark in Bookmark.objects.for_workspace(workspace_id).filter(kind__in=('transactions', 'planned')):
            raw_csv = bookmark.params.get('category')
            if not raw_csv:
                continue
            rewritten = []
            changed = False
            target_seen = False
            for token in str(raw_csv).split(','):
                try:
                    value = int(token.strip())
                except ValueError:
                    rewritten.append(token)
                    continue
                if value == source_id:
                    changed = True
                    if target_id is None:
                        continue
                    value = target_id
                if target_id is not None and value == target_id:
                    if target_seen:
                        continue
                    target_seen = True
                rewritten.append(value)
            if not changed:
                continue
            if rewritten:
                bookmark.params['category'] = ','.join(str(entry) for entry in rewritten)
            else:
                bookmark.params.pop('category', None)
            bookmark.save(update_fields=['params', 'updated_at'])
            touched.append(bookmark.id)
        return touched

    @staticmethod
    def _restore_bookmark_category_params(workspace_id: int, record: CategoryMergeRecord) -> None:
        """Undo-side inverse of _rewrite_bookmark_category_params.

        For every bookmark the merge rewrote - recorded with its pre-merge
        params value - restore the 'category' key to that value: the merge's
        CSV dedup makes an id-only inverse lossy (a CSV holding both sides
        collapsed to one entry). Other params keys keep any edit made since
        the merge, and a bookmark deleted since is skipped.
        """
        for entry in record.moved_ids.get('bookmarks') or []:
            bookmark = Bookmark.objects.for_workspace(workspace_id).filter(id=entry['id']).first()
            if not bookmark:
                continue
            if entry['category'] is None:
                bookmark.params.pop('category', None)
            else:
                bookmark.params['category'] = entry['category']
            bookmark.save(update_fields=['params', 'updated_at'])

    @staticmethod
    @db_transaction.atomic
    def merge(user, workspace_id: int, budget_id: int, category_id: int, data: CategoryMerge) -> 'tuple[Category, int]':
        """Merge another category of the same budget into this one.

        Transactions, planned transactions, recurring rules, transaction
        items, favorites, and planned amounts move to the target category;
        planned amounts for the same period and currency are summed.
        Bookmarks that filter on the category get their id CSV rewritten.
        The source category is deleted afterwards.

        Everything the merge changed is recorded in a CategoryMerge row
        so the merge can be undone within MERGE_UNDO_WINDOW; the
        returned pair is the surviving target and the record's id (the
        response's merge_id).
        """
        target = CategoryService.get(category_id, workspace_id)
        if target.budget_id != budget_id:
            raise CategoryNotFoundError()
        if data.source_category_id == target.id:
            raise CategoryMergeSelfError()
        source = CategoryService.get(data.source_category_id, workspace_id)
        if source.budget_id != budget_id:
            raise CategoryNotFoundError()

        # Serialize concurrent merges touching either category: lock both rows in a
        # deterministic order (by id) to avoid deadlock, and re-verify both still
        # exist - a concurrent merge may have deleted the source while we waited.
        # Must materialize via list(): .count() compiles to an aggregate query,
        # from which Django silently strips FOR UPDATE (Postgres forbids it),
        # acquiring no locks at all.
        locked = list(Category.objects.select_for_update().filter(id__in=[target.id, source.id]).order_by('id'))
        if len(locked) != 2:
            raise CategoryNotFoundError()

        # Capture the ids each re-point is about to move - the undo record's
        # per-table payloads. The recurring move is the pinned bulk
        # form, which returns only a count, so every table's ids must be
        # read before its update.
        moved_ids = {
            key: list(model.objects.filter(category=source).values_list('id', flat=True))
            for key, model in _MOVED_ROW_TABLES
        }

        Transaction.objects.filter(category=source).update(category=target)
        PlannedTransaction.objects.filter(category=source).update(category=target)
        RecurringTransaction.objects.filter(category=source).update(category=target)
        TransactionItem.objects.filter(category=source).update(category=target)
        TransactionFavorite.objects.filter(category=source).update(category=target)

        # Bookmarks carry no FK: their category id CSVs are rewritten row by
        # row in Python. The rewrite's CSV dedup (a CSV holding both sides
        # collapses to one target entry) is not invertible from ids alone,
        # so the record keeps each touched bookmark's pre-merge params value
        # for a byte-exact restore.
        pre_rewrite_csvs = {
            row['id']: row['params'].get('category')
            for row in Bookmark.objects.for_workspace(workspace_id)
            .filter(kind__in=('transactions', 'planned'))
            .values('id', 'params')
        }
        touched_bookmarks = CategoryService._rewrite_bookmark_category_params(workspace_id, source.id, target.id)
        moved_ids['bookmarks'] = [
            {'id': bookmark_id, 'category': pre_rewrite_csvs.get(bookmark_id)} for bookmark_id in touched_bookmarks
        ]

        summed_plans = []
        moved_plan_ids = []
        target_amounts = {(cb.period_id, cb.currency_id): cb for cb in CategoryBudget.objects.filter(category=target)}
        for cb in CategoryBudget.objects.filter(category=source):
            existing = target_amounts.get((cb.period_id, cb.currency_id))
            if existing:
                summed_plans.append(
                    {
                        'period_id': cb.period_id,
                        'currency_id': cb.currency_id,
                        'source_amount': str(cb.amount),
                        'target_amount_before': str(existing.amount),
                    }
                )
                existing.amount += cb.amount
                existing.updated_by = user
                existing.save(update_fields=['amount', 'updated_by', 'updated_at'])
                cb.delete()
            else:
                moved_plan_ids.append(cb.id)
                cb.category = target
                cb.updated_by = user
                cb.save(update_fields=['category', 'updated_by', 'updated_at'])

        record = CategoryMergeRecord.objects.create(
            workspace_id=workspace_id,
            budget_id=budget_id,
            source_name=source.name,
            source_archived=source.is_archived,
            target=target,
            merged_by=user,
            moved_ids=moved_ids,
            summed_plans=summed_plans,
            moved_plan_ids=moved_plan_ids,
        )

        source.delete()
        target.updated_by = user
        target.save(update_fields=['updated_by', 'updated_at'])
        return target, record.id

    @staticmethod
    @db_transaction.atomic
    def undo(user, workspace_id: int, budget_id: int, merge_id: int) -> Category:
        """Undo a merge within MERGE_UNDO_WINDOW of its record.

        Recreates the source category (new id, old name and archived flag;
        a name taken since the merge refuses the whole undo), moves the
        recorded rows back, restores the bookmark params rewrites, splits
        the summed plans back to their original amounts, and deletes the
        record. Rows deleted since the merge are skipped (existence-filtered
        id lists); rows edited since keep their edits except the category
        (category-only updates). One atomic transaction; the record row is
        locked first, then the target row (merge precedent) - a concurrent
        undo of the same record collapses to the merge-not-found 404, and
        a name that slips past the duplicate check (a concurrent undo of a
        different record recreating the same name) surfaces as the
        duplicate-name 400 via a savepoint guard on the recreation.
        """
        # Serialize concurrent undos of the same record: the locked read makes
        # a second undo of the same record wait, and after the winner commits
        # (source recreated, record deleted) the filter re-evaluates to
        # nothing - the clean merge-not-found 404, never a half-applied
        # second undo racing past the checks below. The window and
        # duplicate-name checks run on the locked state.
        record = (
            CategoryMergeRecord.objects.select_for_update()
            .for_workspace(workspace_id)
            .filter(id=merge_id, budget_id=budget_id)
            .first()
        )
        if not record:
            raise CategoryMergeNotFoundError()
        if timezone.now() > record.undoable_until:
            raise CategoryMergeExpiredError()
        # The recreated source must not collide with a name taken since the
        # merge; the check runs before any write so a refusal leaves the
        # recorded state untouched.
        CategoryService._check_ci_duplicate(budget_id, record.source_name)

        target = Category.objects.select_for_update().filter(id=record.target_id).first()
        if not target:
            raise CategoryMergeNotFoundError()

        # The duplicate check above cannot see a concurrent undo of a
        # DIFFERENT record whose source_name recreates the same name
        # (different record, its own lock), so the unique constraint is the
        # real guard for that race: the create runs under a savepoint and a
        # constraint violation surfaces as the same duplicate-name 400,
        # never an unhandled IntegrityError 500. The savepoint rollback
        # removes the failed insert, and nothing else has been written yet,
        # so a refused undo still leaves the recorded state untouched
        # (idempotency savepoint precedent).
        try:
            with db_transaction.atomic():
                source = Category.objects.create(
                    budget_id=budget_id,
                    workspace_id=workspace_id,
                    name=record.source_name,
                    is_archived=record.source_archived,
                    display_order=CategoryService._next_display_order(budget_id),
                    created_by=user,
                    updated_by=user,
                )
        except IntegrityError:
            raise CategoryService._duplicate_name_error(budget_id, record.source_name)

        for key, model in _MOVED_ROW_TABLES:
            ids = (record.moved_ids or {}).get(key) or []
            if ids:
                model.objects.filter(id__in=ids).update(category=source)

        CategoryService._restore_bookmark_category_params(workspace_id, record)

        moved_plan_ids = record.moved_plan_ids or []
        if moved_plan_ids:
            CategoryBudget.objects.filter(id__in=moved_plan_ids).update(category=source)
        for entry in record.summed_plans or []:
            # The target row keeps its identity and is set back to its own
            # pre-merge amount; a row deleted since the merge is skipped.
            CategoryBudget.objects.filter(
                period_id=entry['period_id'], currency_id=entry['currency_id'], category=target
            ).update(amount=Decimal(entry['target_amount_before']))
            CategoryBudget.objects.create(
                period_id=entry['period_id'],
                workspace_id=workspace_id,
                category=source,
                currency_id=entry['currency_id'],
                amount=Decimal(entry['source_amount']),
                created_by=user,
                updated_by=user,
            )

        record.delete()
        return source

    @staticmethod
    def list_merges_into(workspace_id: int, budget_id: int, category_id: int) -> 'list[CategoryMergeRecord]':
        """The undoable merges into a category, newest first (undo menu feed).

        Only records inside MERGE_UNDO_WINDOW can still be undone. No role
        gate (list precedent): merge history into a shared category is
        member-visible, like the category list itself.
        """
        category = CategoryService.get(category_id, workspace_id)
        if category.budget_id != budget_id:
            raise CategoryNotFoundError()
        return list(
            CategoryMergeRecord.objects.for_workspace(workspace_id)
            .filter(budget_id=budget_id, target_id=category_id, merged_at__gt=timezone.now() - MERGE_UNDO_WINDOW)
            .order_by('-merged_at', '-id')
        )

    @staticmethod
    def cleanup_expired_merges() -> int:
        """Delete merge records past the undo window (the beat task's worker).

        Plain filtered delete, idempotent by construction - a rerun deletes
        nothing - so the task carries no retry semantics.
        """
        cutoff = timezone.now() - MERGE_UNDO_WINDOW
        _, deleted = CategoryMergeRecord.objects.filter(merged_at__lt=cutoff).delete()
        return deleted.get('categories.CategoryMerge', 0)

    @staticmethod
    def _reference_counts(source: Category, workspace_id: int) -> dict[str, int]:
        """The five counts of rows pointing at the category.

        Shared by merge_preview and usage: these are exactly the rows the
        merge re-points and the delete uncategorizes (SET_NULL), so the
        preview's numbers equal what either operation then changes. One
        .count() query each, no rows fetched. TransactionItem is not
        workspace-scoped itself - the category FK is the scope
        (BudgetService.usage precedent). Planned rows split pending/done
        via one filtered count each; 'cancelled' plans move under merge and
        uncategorize under delete too but carry no count (the previewed
        list is the contract).
        """
        return {
            'transactions_count': Transaction.objects.for_workspace(workspace_id).filter(category=source).count(),
            'items_count': TransactionItem.objects.filter(category=source).count(),
            'pending_planned_count': PlannedTransaction.objects.for_workspace(workspace_id)
            .filter(category=source, status='pending')
            .count(),
            'done_planned_count': PlannedTransaction.objects.for_workspace(workspace_id)
            .filter(category=source, status='done')
            .count(),
            'recurring_count': RecurringTransaction.objects.for_workspace(workspace_id).filter(category=source).count(),
        }

    @staticmethod
    def _merge_plan_lines(source: Category, target: Category) -> list[MergePreviewPlanLine]:
        """The per-(period, currency) plan lines the merge's sum-or-move logic produces.

        Read-only mirror of merge's CategoryBudget loop: one line per
        (period, currency) planned on either side - summed where both
        categories planned, moved where only the source planned, shown
        unchanged where only the target planned; the absent side
        contributes 0.00. Ordered newest period first, then currency code
        (the query's order; period start dates are unique per budget, so it
        is total). One query, folded in Python - no per-row queries.
        """
        rows = (
            CategoryBudget.objects.filter(category__in=[source, target])
            .order_by('-period__start_date', 'currency__code')
            .values(
                'period_id',
                'period__name',
                'currency_id',
                'currency__code',
                'category_id',
                'amount',
            )
        )
        cents = Decimal('0.01')
        by_pair: dict[tuple[int, int], dict] = {}
        for row in rows:
            key = (row['period_id'], row['currency_id'])
            if key not in by_pair:
                by_pair[key] = {
                    'period_name': row['period__name'],
                    'currency_code': row['currency__code'],
                    'source': Decimal('0.00'),
                    'target': Decimal('0.00'),
                }
            # unique_together (period, category, currency): at most one row per side.
            if row['category_id'] == source.id:
                by_pair[key]['source'] = row['amount'].quantize(cents)
            else:
                by_pair[key]['target'] = row['amount'].quantize(cents)
        return [
            MergePreviewPlanLine(
                period_name=side['period_name'],
                currency_code=side['currency_code'],
                source_amount=str(side['source'].quantize(cents)),
                target_amount=str(side['target'].quantize(cents)),
                total_amount=str((side['source'] + side['target']).quantize(cents)),
            )
            for side in by_pair.values()
        ]

    @staticmethod
    def merge_preview(workspace_id: int, budget_id: int, source_id: int, into_id: int) -> MergePreviewOut:
        """Preview what merging source into `into` would change, read-only.

        Same validation as merge (both categories of this budget, never
        itself; a foreign row is 404, as everywhere) and the numbers it
        returns are exactly what the merge then changes: the five counts of
        rows its re-point block moves plus plan lines mirroring its
        sum-or-move loop. Counts only, no rows fetched - a constant number
        of queries - so the sheet can show them before the user confirms.
        """
        source = CategoryService.get(source_id, workspace_id)
        if source.budget_id != budget_id:
            raise CategoryNotFoundError()
        if into_id == source.id:
            raise CategoryMergeSelfError()
        target = CategoryService.get(into_id, workspace_id)
        if target.budget_id != budget_id:
            raise CategoryNotFoundError()

        return MergePreviewOut(
            **CategoryService._reference_counts(source, workspace_id),
            plan_lines=CategoryService._merge_plan_lines(source, target),
        )

    @staticmethod
    def usage(workspace_id: int, budget_id: int, category_id: int) -> CategoryUsageOut:
        """Count what a delete would uncategorize and list the category's plans (delete sheet).

        The same five counts the merge preview reports - delete
        uncategorizes exactly those rows via SET_NULL, items falling back to
        inheriting their transaction's category - plus the CategoryBudget
        rows the delete cascades away, newest period first, then currency
        code. Counts only, no rows fetched.
        """
        category = CategoryService.get(category_id, workspace_id)
        if category.budget_id != budget_id:
            raise CategoryNotFoundError()

        cents = Decimal('0.01')
        plan_rows = (
            CategoryBudget.objects.filter(category=category)
            .order_by('-period__start_date', 'currency__code')
            .values('period__name', 'currency__code', 'amount')
        )
        return CategoryUsageOut(
            **CategoryService._reference_counts(category, workspace_id),
            plans=[
                CategoryUsagePlan(
                    period_name=row['period__name'],
                    currency_code=row['currency__code'],
                    amount=str(row['amount'].quantize(cents)),
                )
                for row in plan_rows
            ],
        )

    @staticmethod
    @db_transaction.atomic
    def move(user, workspace_id: int, budget_id: int, category_id: int, direction: str) -> Category:
        """Swap the category with its neighbor in the (display_order, name) ordering.

        That ordering is the budget's ACTIVE categories - archived rows are
        skipped by the neighbor search and keep their stored order while
        active rows reorder around them. Moving past either end is a
        documented no-op returning the category unchanged. Every active row
        is renumbered densely 0..k-1 in the new order, so a later create
        appends after the maximum.

        The budget's active rows are locked in ascending id order (categories
        merge precedent) so concurrent moves can never deadlock; a row that
        vanished (or was archived) while we waited on the lock surfaces as a
        domain 404 instead of a 500.
        """
        if direction not in ('up', 'down'):
            raise ValidationError(_('direction must be one of: up, down'))

        category = CategoryService.get(category_id, workspace_id)
        if category.budget_id != budget_id:
            raise CategoryNotFoundError()

        locked = list(
            Category.objects.select_for_update().filter(budget_id=budget_id, is_archived=False).order_by('id')
        )
        locked_by_id = {row.id: row for row in locked}
        if category_id not in locked_by_id:
            raise CategoryNotFoundError()

        ordered = sorted(locked, key=lambda row: (row.display_order, row.name))
        index = next(i for i, row in enumerate(ordered) if row.id == category_id)
        neighbor_index = index - 1 if direction == 'up' else index + 1
        if neighbor_index < 0 or neighbor_index >= len(ordered):
            return locked_by_id[category_id]

        ordered[index], ordered[neighbor_index] = ordered[neighbor_index], ordered[index]

        # bulk_update bypasses save(), so auto_now does not fire - stamp it here.
        now = timezone.now()
        for position, row in enumerate(ordered):
            row.display_order = position
            row.updated_by = user
            row.updated_at = now
        Category.objects.bulk_update(ordered, ['display_order', 'updated_by', 'updated_at'])
        return locked_by_id[category_id]

    @staticmethod
    @db_transaction.atomic
    def delete(workspace_id: int, budget_id: int, category_id: int) -> None:
        """Delete a category. Transaction FKs are SET_NULL, so this uncategorizes records.

        Item FKs are SET_NULL too - a deleted item category falls back to
        inheriting the transaction's category (NULL = inherit). Recurring
        rules and favorites also SET_NULL and survive uncategorized.

        Bookmark params hold the category as an id CSV rather than an FK, so
        the id is removed there explicitly; a key left empty drops entirely.

        B5: the budget-deletion prompt flow (delete-or-uncategorize transactions)
        arrives when transactions live on accounts.
        """
        category = CategoryService.get(category_id, workspace_id)
        if category.budget_id != budget_id:
            raise CategoryNotFoundError()
        CategoryService._rewrite_bookmark_category_params(workspace_id, category.id, None)
        category.delete()
