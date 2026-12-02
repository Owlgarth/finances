"""Favorite model - personal transaction templates, one user's rows per workspace."""

from django.conf import settings
from django.db import models
from django.db.models.functions import Lower

from common.models import WorkspaceScopedModel


class FavoriteType(models.TextChoices):
    INCOME = 'income', 'Income'
    EXPENSE = 'expense', 'Expense'


class TransactionFavorite(WorkspaceScopedModel):
    """A personal saved transaction template for one user inside one workspace.

    Carries the wire fields a transaction create form needs as a starting
    point (name, type, description, optional amount, optional account and
    category, optional note); the transactions create flow mirrors the
    TransactionCreate field shapes. Amount is never defaulted from anything:
    None stays None.

    Personal per workspace: rows carry user + workspace; a member sees and
    manages only their own favorites, in every role (the bookmarks rule).

    Both references are SET_NULL: deleting the account or category clears
    the reference rather than blocking, and the favorite survives. A
    favorite is therefore never a PROTECT ref in the workspace-deletion
    ordering (common/services/base.py stays untouched).

    position is sparse (never renumbered; stays at the column default 0
    until the service assigns the next position on create) and ordering
    never assumes contiguity.
    """

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='favorites',
    )
    name = models.CharField(max_length=100)
    type = models.CharField(max_length=10, choices=FavoriteType.choices, default=FavoriteType.EXPENSE)
    description = models.CharField(max_length=500)
    amount = models.DecimalField(max_digits=15, decimal_places=2, null=True, blank=True)
    account = models.ForeignKey(
        'accounts.Account',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='favorites',
    )
    category = models.ForeignKey(
        'categories.Category',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='favorites',
    )
    note = models.TextField(null=True, blank=True)
    position = models.PositiveSmallIntegerField(default=0)

    class Meta:
        db_table = 'transaction_favorites'
        ordering = ['position', 'id']
        constraints = [
            # Case-insensitive name uniqueness per (user, workspace) - the
            # bookmarks/categories Lower('name') precedent.
            models.UniqueConstraint(
                Lower('name'), 'user', 'workspace', name='uniq_favorite_name_per_user_workspace_ci'
            ),
        ]

    def __str__(self):
        return self.name

    @property
    def budget_id(self) -> int | None:
        """The category's budget, for the chip's budget prefill (None without a category)."""
        return self.category.budget_id if self.category else None
