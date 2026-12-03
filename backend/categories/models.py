from datetime import timedelta

from django.conf import settings
from django.db import models
from django.db.models.functions import Lower
from django.utils import timezone

from common.models import WorkspaceScopedModel

# How long a merge stays undoable (D51). Lives beside the record it governs
# so the undo check, the listing filter, and the cleanup sweep cannot drift
# apart - the idempotency-TTL precedent.
MERGE_UNDO_WINDOW = timedelta(hours=24)


class Category(WorkspaceScopedModel):
    """A persistent, budget-scoped category for organizing transactions.

    Categories survive across periods; retiring one is an archive, not a delete.
    """

    budget = models.ForeignKey('budgeting.Budget', on_delete=models.CASCADE, related_name='categories')
    name = models.CharField(max_length=100)
    is_archived = models.BooleanField(default=False)
    # Palette swatch KEY from common/appearance.json, never a hex value.
    color = models.CharField(max_length=20, blank=True, null=True)
    # Lucide icon key from common/appearance.json.
    icon = models.CharField(max_length=50, blank=True, null=True)
    display_order = models.IntegerField(default=0)

    class Meta:
        db_table = 'categories'
        constraints = [
            models.UniqueConstraint(Lower('name'), 'budget', name='uniq_category_name_per_budget_ci'),
        ]
        ordering = ['display_order', 'name']
        verbose_name_plural = 'Categories'

    def __str__(self):
        return f'{self.budget.name} - {self.name}'


class CategoryMerge(WorkspaceScopedModel):
    """One category merge, kept MERGE_UNDO_WINDOW so it can be undone (D51).

    Transient operational record: cascades away with its workspace, budget,
    or target category, is deleted by the daily ``cleanup-category-merges``
    beat task once past the window, and is deliberately absent from the GDPR
    export. The JSON payloads hold everything the merge changed:
    ``moved_ids`` maps each re-pointed table to the moved rows' ids, where
    ``bookmarks`` entries are ``{id, category}`` pairs carrying the bookmark's
    pre-merge params value (the merge's CSV dedup is not invertible from ids
    alone); ``summed_plans`` holds the (period, currency) rows the merge
    summed, with both sides' pre-merge amounts; ``moved_plan_ids`` holds the
    plan rows that moved without a conflict.
    """

    budget = models.ForeignKey('budgeting.Budget', on_delete=models.CASCADE, related_name='category_merges')
    source_name = models.CharField(max_length=100)
    source_archived = models.BooleanField(default=False)
    target = models.ForeignKey('categories.Category', on_delete=models.CASCADE, related_name='merges_into')
    merged_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        related_name='category_merges',
    )
    merged_at = models.DateTimeField(default=timezone.now)
    moved_ids = models.JSONField(default=dict)
    summed_plans = models.JSONField(default=list)
    moved_plan_ids = models.JSONField(default=list)

    class Meta:
        db_table = 'category_merges'
        ordering = ['-merged_at', '-id']

    def __str__(self):
        return f'{self.source_name} merged into category {self.target_id}'

    @property
    def undoable_until(self):
        """When the undo window closes (the listing's undoable_until)."""
        return self.merged_at + MERGE_UNDO_WINDOW
