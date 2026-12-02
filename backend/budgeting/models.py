"""Budget and Period models — spending plans with per-budget cadence."""

from django.db import models
from django.db.models import F, Q

from common.models import WorkspaceScopedModel


class Cadence(models.TextChoices):
    MONTHLY = 'monthly', 'Monthly'
    WEEKS = 'weeks', 'Every N weeks'
    CUSTOM = 'custom', 'Custom periods'


class Budget(WorkspaceScopedModel):
    """A spending plan (successor of BudgetAccount). Plans money, never holds it."""

    name = models.CharField(max_length=100)
    description = models.TextField(blank=True, null=True)
    # Palette swatch KEY from common/appearance.json, never a hex value.
    color = models.CharField(max_length=20, blank=True, null=True)
    # Lucide icon key from common/appearance.json.
    icon = models.CharField(max_length=50, blank=True, null=True)
    is_active = models.BooleanField(default=True)
    display_order = models.IntegerField(default=0)
    cadence = models.CharField(max_length=10, choices=Cadence.choices, default=Cadence.MONTHLY)
    # cadence_weeks/cadence_anchor are required iff cadence == WEEKS, null otherwise.
    cadence_weeks = models.PositiveSmallIntegerField(null=True, blank=True)
    cadence_anchor = models.DateField(null=True, blank=True)
    # D45: the day a MONTHLY period runs from. The 1-28 bound (not 31) exists
    # so the anchored end-date math stays valid in every month. WEEKS/CUSTOM
    # budgets ignore the field; the service normalizes it to the default (1)
    # on those cadences, so the stored value always satisfies the constraint.
    month_start_day = models.PositiveSmallIntegerField(default=1)

    class Meta:
        db_table = 'budgets'
        unique_together = [['workspace', 'name']]
        ordering = ['display_order', 'name']
        constraints = [
            models.CheckConstraint(
                condition=Q(month_start_day__gte=1, month_start_day__lte=28),
                name='budget_month_start_day_1_to_28',
            ),
        ]

    def __str__(self):
        return self.name

    @property
    def currency_codes(self) -> list[str]:
        """Codes of the budget's currency set, in stored position order."""
        return [bc.currency.code for bc in self.currencies.all()]


class BudgetCurrency(models.Model):
    """One entry in a budget's ordered currency set (first = default view).

    Plain Model, not WorkspaceScopedModel - matches the WorkspaceCurrency
    precedent: scoped transitively via the budget FK, no audit fields.
    """

    budget = models.ForeignKey(Budget, on_delete=models.CASCADE, related_name='currencies')
    currency = models.ForeignKey('currencies.Currency', on_delete=models.PROTECT, related_name='budget_currencies')
    position = models.PositiveSmallIntegerField(default=0)

    class Meta:
        db_table = 'budget_currencies'
        verbose_name_plural = 'budget currencies'
        unique_together = [['budget', 'currency']]
        ordering = ['position', 'id']

    def __str__(self):
        return f'{self.budget.name}: {self.currency.code}'


class Period(WorkspaceScopedModel):
    """A time slice of a budget. Auto-created lazily per cadence; is_custom for manual ranges."""

    budget = models.ForeignKey(Budget, on_delete=models.CASCADE, related_name='periods')
    # Plan provenance (D43): set by copy_forward when the period's plan was
    # copied from its predecessor, cleared and stamped with plan_edited_at by
    # the first plan edit. plan_copied_from non-null = "copied, never edited".
    plan_copied_from = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, related_name='plan_copies')
    plan_edited_at = models.DateTimeField(null=True)
    name = models.CharField(max_length=100)
    start_date = models.DateField()
    end_date = models.DateField()
    is_custom = models.BooleanField(default=False)

    class Meta:
        db_table = 'periods'
        constraints = [
            models.UniqueConstraint(fields=['budget', 'start_date'], name='uniq_period_start_per_budget'),
            models.CheckConstraint(condition=Q(end_date__gte=F('start_date')), name='period_end_gte_start'),
        ]
        ordering = ['-start_date']

    def __str__(self):
        return f'{self.budget.name} - {self.name}'


class CategoryBudget(WorkspaceScopedModel):
    """Planned amount for a category within a period, per currency."""

    period = models.ForeignKey(Period, on_delete=models.CASCADE, related_name='category_budgets')
    category = models.ForeignKey('categories.Category', on_delete=models.CASCADE, related_name='category_budgets')
    currency = models.ForeignKey('currencies.Currency', on_delete=models.PROTECT, related_name='+')
    amount = models.DecimalField(max_digits=15, decimal_places=2)

    class Meta:
        db_table = 'category_budgets'
        unique_together = [['period', 'category', 'currency']]

    def __str__(self):
        return f'{self.category.name} - {self.amount} {self.currency.code}'
