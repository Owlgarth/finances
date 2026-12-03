"""Business logic for the categories app (budget-scoped, persistent categories)."""

from django.db import transaction as db_transaction
from django.db.models import Max
from django.utils import timezone
from django.utils.translation import gettext as _

from bookmarks.models import Bookmark
from budgeting.models import Budget, CategoryBudget
from budgeting.services import BudgetService
from categories.exceptions import (
    CategoryDuplicateNameError,
    CategoryMergeSelfError,
    CategoryNotFoundError,
)
from categories.models import Category
from categories.schemas import CategoryArchive, CategoryCreate, CategoryMerge, CategoryUpdate
from common.exceptions import ValidationError
from favorites.models import TransactionFavorite
from planned_transactions.models import PlannedTransaction, RecurringTransaction
from transactions.models import Transaction, TransactionItem


class CategoryService:
    @staticmethod
    def _check_ci_duplicate(budget_id: int, name: str, exclude_id: int | None = None) -> None:
        queryset = Category.objects.filter(budget_id=budget_id, name__iexact=name)
        if exclude_id is not None:
            queryset = queryset.exclude(id=exclude_id)
        if queryset.exists():
            # Only a clash needs the budget name, so the extra query stays inside this
            # branch. Both callers have already proved the budget is the caller's
            # (BudgetService.get on create, the category's own budget on rename).
            budget_name = Budget.objects.filter(pk=budget_id).values_list('name', flat=True).first()
            raise CategoryDuplicateNameError(
                _('A category named “%(name)s” already exists in %(budget)s.') % {'name': name, 'budget': budget_name}
            )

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
        # NOTE: the annotation is quoted — `list` is shadowed by the staticmethod above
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

        if data.name is not None and data.name.lower() != category.name.lower():
            CategoryService._check_ci_duplicate(budget_id, data.name, exclude_id=category_id)
        if data.name is not None:
            category.name = data.name
        if data.color is not None:
            category.color = data.color
        if data.icon is not None:
            category.icon = data.icon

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
        bookmarks are personal, the category is shared (D50).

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
    @db_transaction.atomic
    def merge(user, workspace_id: int, budget_id: int, category_id: int, data: CategoryMerge) -> Category:
        """Merge another category of the same budget into this one.

        Transactions, planned transactions, recurring rules, transaction
        items, favorites, and planned amounts move to the target category;
        planned amounts for the same period and currency are summed.
        Bookmarks that filter on the category get their id CSV rewritten.
        The source category is deleted afterwards.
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
        # exist — a concurrent merge may have deleted the source while we waited.
        # Must materialize via list(): .count() compiles to an aggregate query,
        # from which Django silently strips FOR UPDATE (Postgres forbids it),
        # acquiring no locks at all.
        locked = list(Category.objects.select_for_update().filter(id__in=[target.id, source.id]).order_by('id'))
        if len(locked) != 2:
            raise CategoryNotFoundError()

        Transaction.objects.filter(category=source).update(category=target)
        PlannedTransaction.objects.filter(category=source).update(category=target)
        RecurringTransaction.objects.filter(category=source).update(category=target)
        TransactionItem.objects.filter(category=source).update(category=target)
        TransactionFavorite.objects.filter(category=source).update(category=target)

        # Bookmarks carry no FK: their category id CSVs are rewritten row by
        # row in Python. The returned bookmark ids are the merge-history
        # record's bookmark seam (consumed by the merge-history task).
        CategoryService._rewrite_bookmark_category_params(workspace_id, source.id, target.id)

        target_amounts = {(cb.period_id, cb.currency_id): cb for cb in CategoryBudget.objects.filter(category=target)}
        for cb in CategoryBudget.objects.filter(category=source):
            existing = target_amounts.get((cb.period_id, cb.currency_id))
            if existing:
                existing.amount += cb.amount
                existing.updated_by = user
                existing.save(update_fields=['amount', 'updated_by', 'updated_at'])
                cb.delete()
            else:
                cb.category = target
                cb.updated_by = user
                cb.save(update_fields=['category', 'updated_by', 'updated_at'])

        source.delete()
        target.updated_by = user
        target.save(update_fields=['updated_by', 'updated_at'])
        return target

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
