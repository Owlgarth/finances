import calendar
from datetime import date, timedelta
from decimal import Decimal

from django.conf import settings
from django.db import models
from django.db.models import F, Q, UniqueConstraint
from django.utils import timezone

from categories.models import Category
from common.models import WorkspaceScopedModel


class TransferDestination(models.Model):
    """Where the money of a planned or recurring transfer goes.

    A transfer leaves `account` for another account of the workspace or for a
    person. Income and expenses leave both fields empty.
    """

    to_account = models.ForeignKey(
        'accounts.Account', on_delete=models.PROTECT, null=True, blank=True, related_name='%(class)s_transfers'
    )
    counterparty = models.CharField(max_length=120, blank=True, default='')

    class Meta:
        abstract = True

    @property
    def to_account_name(self) -> str | None:
        """The receiving account or person; None when the item is not a transfer."""
        return self.to_account.name if self.to_account else self.counterparty or None

    @property
    def to_currency_code(self) -> str | None:
        """What the receiving account holds; None for a person or no transfer."""
        return self.to_account.currency.code if self.to_account else None

    @property
    def account_text(self) -> str | None:
        """The account, or both sides of a transfer."""
        return f'{self.account_name} → {self.to_account_name}' if self.to_account_name else self.account_name


def transfer_has_two_sides(name: str) -> models.CheckConstraint:
    """A transfer has a source, one destination and no category; nothing else has a destination."""
    return models.CheckConstraint(
        condition=(
            (~Q(type='transfer') & Q(to_account__isnull=True, counterparty=''))
            | (
                Q(type='transfer', account__isnull=False, category__isnull=True)
                & (Q(to_account__isnull=True) ^ Q(counterparty=''))
                & ~Q(account=F('to_account'))
            )
        ),
        name=name,
    )


class PlannedTransaction(WorkspaceScopedModel, TransferDestination):
    """Planned transaction model for future transactions.

    The planned amount books in the plan's own stored `currency`. When an
    account is set, the currency always equals the account's currency
    (enforced on create/update); an account-less plan carries any currency
    enabled for the workspace.
    """

    workspace = models.ForeignKey(
        'workspaces.Workspace',
        on_delete=models.CASCADE,
        related_name='planned_transactions',
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_planned_transactions',
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='updated_planned_transactions',
    )

    STATUS_CHOICES = [
        ('pending', 'Pending'),
        ('done', 'Done'),
        ('cancelled', 'Cancelled'),
    ]

    account = models.ForeignKey(
        'accounts.Account',
        on_delete=models.PROTECT,
        related_name='planned_transactions',
        null=True,
        blank=True,
    )
    currency = models.ForeignKey('currencies.Currency', on_delete=models.PROTECT, related_name='planned_transactions')
    name = models.CharField(max_length=200)
    amount = models.DecimalField(max_digits=15, decimal_places=2)
    # What the plan books as when executed: a transaction, or a Transfer for
    # the type transfer. Adjustment is a Transaction-only type.
    TYPE_CHOICES = [
        ('income', 'Income'),
        ('expense', 'Expense'),
        ('transfer', 'Transfer'),
    ]

    type = models.CharField(max_length=20, choices=TYPE_CHOICES, default='expense')
    category = models.ForeignKey(
        'categories.Category', on_delete=models.SET_NULL, null=True, blank=True, related_name='planned_transactions'
    )
    planned_date = models.DateField()
    payment_date = models.DateField(blank=True, null=True)
    # The amount that actually booked when the plan was executed. Set ONLY
    # when the caller supplied an amount at execute time; NULL means
    # "as planned" (the executed transaction booked `amount` unchanged) -
    # never materialize `amount` into it.
    payment_amount = models.DecimalField(max_digits=15, decimal_places=2, blank=True, null=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='pending')
    transaction = models.ForeignKey(
        'transactions.Transaction',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='planned_transactions',
    )
    # The transfer that paid an item of type transfer.
    transfer = models.ForeignKey(
        'transfers.Transfer',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='planned_transactions',
    )
    recurring = models.ForeignKey(
        'RecurringTransaction',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='planned_transactions',
    )

    class Meta:
        db_table = 'planned_transactions'
        constraints = [
            # Partial: rows with recurring=NULL (ordinary one-shot plans) are
            # unconstrained; a linked row may exist at most once per rule+date.
            UniqueConstraint(
                fields=['recurring', 'planned_date'],
                condition=Q(recurring__isnull=False),
                name='uniq_planned_per_recurring_date',
            ),
            transfer_has_two_sides('planned_transfer_sides'),
        ]

    @property
    def account_name(self) -> str | None:
        return self.account.name if self.account else None

    @property
    def currency_code(self) -> str:
        return self.currency.code

    @property
    def category_name(self) -> str | None:
        return self.category.name if self.category else None

    @property
    def effective_amount(self) -> Decimal:
        """The amount that books on execution: a payment_amount recorded at
        execute time (the actual) wins; NULL means as-planned."""
        return self.payment_amount if self.payment_amount is not None else self.amount

    # The paid_* properties read the linked transaction or transfer - the
    # truth for a paid item. They all null out when the item is unpaid or that
    # record is gone (FK SET_NULL); serialize read paths with
    # select_related('transaction', 'transaction__account',
    # 'transaction__currency', 'transaction__category') so the five share
    # one fetched row.

    @property
    def paid_amount(self) -> Decimal | None:
        """What actually booked: the linked transaction's amount.

        The transaction is the truth even after a post-payment edit; the
        recorded payment_amount stays the at-pay-time actual.
        """
        if self.transfer:
            return self.transfer.from_amount
        return self.transaction.amount if self.transaction else None

    @property
    def paid_currency_code(self) -> str | None:
        """Currency the linked transaction booked in - an execute account
        override may sit in another currency than the plan's own. None
        when unpaid or the transaction is gone."""
        if self.transfer:
            return self.transfer.own_account.currency.code
        return self.transaction.currency.code if self.transaction else None

    @property
    def paid_date(self) -> date | None:
        """The date the linked transaction booked - null when unpaid or the
        transaction is gone (payment_date stays as paid)."""
        booked = self.transfer or self.transaction
        return booked.date if booked else None

    @property
    def paid_account_name(self) -> str | None:
        """Account the linked transaction booked on - execute's account
        override may have moved it off the plan's own account. None
        when unpaid, the transaction is gone, or it booked account-less."""
        if self.transfer:
            return self.transfer.from_name
        if self.transaction is None or self.transaction.account is None:
            return None
        return self.transaction.account.name

    @property
    def paid_category(self) -> Category | None:
        """Category the linked transaction carries - execute's category
        override may differ from the plan's own. None when unpaid or
        the transaction is gone."""
        return self.transaction.category if self.transaction else None

    @property
    def is_overdue(self) -> bool:
        """A pending item whose planned_date is before today.

        Done and cancelled items are never overdue; an item due today is
        not overdue yet. Pure comparison - no query.
        """
        return self.status == 'pending' and self.planned_date < timezone.localdate()

    def __str__(self):
        return f'{self.name} - {self.amount} ({self.status})'


class RecurringIntervalKind(models.TextChoices):
    DAILY = 'daily', 'Daily'
    WEEKLY = 'weekly', 'Weekly'
    MONTHLY = 'monthly', 'Monthly'


class RecurringTransaction(WorkspaceScopedModel, TransferDestination):
    """Recurring payment rule that materializes into PlannedTransaction rows.

    Standalone schedule grammar (no budget-cadence linkage): interval_kind x
    interval_count anchored at start_date, optional end_date, an upfront
    materialization window (upfront_count pending rows kept ahead of today;
    materialize_all with end_date materializes every remaining occurrence),
    and an is_active pause flag. The day-of-month for monthly rules is derived
    from start_date.day and clamped in short months (Jan 31 -> Feb 28/29 -> Mar
    31). Materialized rows link back via PlannedTransaction.recurring;
    last_generated_date is the occurrence pointer guaranteeing an occurrence
    never generates twice; the schedule itself is derived by
    next_occurrence_on_or_after (pure date math on the model).
    """

    workspace = models.ForeignKey(
        'workspaces.Workspace',
        on_delete=models.CASCADE,
        related_name='recurring_transactions',
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_recurring_transactions',
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='updated_recurring_transactions',
    )

    account = models.ForeignKey(
        'accounts.Account',
        on_delete=models.PROTECT,
        related_name='recurring_transactions',
        null=True,
        blank=True,
    )
    currency = models.ForeignKey('currencies.Currency', on_delete=models.PROTECT, related_name='recurring_transactions')
    category = models.ForeignKey(
        'categories.Category', on_delete=models.SET_NULL, null=True, blank=True, related_name='recurring_transactions'
    )
    name = models.CharField(max_length=200)
    amount = models.DecimalField(max_digits=15, decimal_places=2)
    # Copied onto every materialized planned row; adjustment is a
    # Transaction-only type.
    TYPE_CHOICES = [
        ('income', 'Income'),
        ('expense', 'Expense'),
        ('transfer', 'Transfer'),
    ]

    type = models.CharField(max_length=20, choices=TYPE_CHOICES, default='expense')
    interval_kind = models.CharField(
        max_length=10, choices=RecurringIntervalKind.choices, default=RecurringIntervalKind.MONTHLY
    )
    interval_count = models.PositiveSmallIntegerField(default=1)
    start_date = models.DateField()
    upfront_count = models.PositiveSmallIntegerField(default=1)
    materialize_all = models.BooleanField(default=False)
    end_date = models.DateField(null=True, blank=True)
    is_active = models.BooleanField(default=True)
    last_generated_date = models.DateField(null=True, blank=True)

    class Meta:
        db_table = 'recurring_transactions'
        constraints = [
            models.CheckConstraint(condition=Q(interval_count__gte=1), name='recurring_interval_count_gte_1'),
            models.CheckConstraint(
                condition=Q(end_date__isnull=True) | Q(end_date__gte=F('start_date')),
                name='recurring_end_gte_start',
            ),
            models.CheckConstraint(
                condition=Q(upfront_count__gte=1, upfront_count__lte=24), name='recurring_upfront_count_range'
            ),
            models.CheckConstraint(
                condition=Q(materialize_all=False) | Q(end_date__isnull=False),
                name='recurring_materialize_all_requires_end',
            ),
            transfer_has_two_sides('recurring_transfer_sides'),
        ]

    @property
    def account_name(self) -> str | None:
        return self.account.name if self.account else None

    @property
    def account_is_archived(self) -> bool:
        return any(account is not None and account.is_archived for account in (self.account, self.to_account))

    @property
    def currency_code(self) -> str:
        return self.currency.code

    @property
    def category_name(self) -> str | None:
        return self.category.name if self.category else None

    @property
    def next_occurrence_date(self) -> date | None:
        """Next unmaterialized occurrence, or None when paused, ended, or exhausted.

        The candidate is the first occurrence strictly after the
        last_generated_date pointer once anything has been generated, else
        the grammar's first occurrence on/after start_date - the same
        derivation the generator starts its catch-up loop from. Paused
        rules report None (a paused rule has no upcoming occurrence), and so
        do rules on an archived account.
        """
        if not self.is_active or self.account_is_archived:
            return None
        if self.last_generated_date is not None:
            candidate = self.next_occurrence_on_or_after(self.last_generated_date + timedelta(days=1))
        else:
            candidate = self.next_occurrence_on_or_after(self.start_date)
        if self.end_date is not None and candidate > self.end_date:
            return None
        return candidate

    def _step(self, occurrence: date) -> date:
        """Return the occurrence strictly after `occurrence` (pure date math).

        Monthly = month-stepping with the day-of-month taken from
        start_date.day (NOT the previous occurrence's day, which would drag
        31 down to 28 permanently) and clamped to the target month's length.
        """
        if self.interval_kind == RecurringIntervalKind.DAILY:
            return occurrence + timedelta(days=self.interval_count)
        if self.interval_kind == RecurringIntervalKind.WEEKLY:
            return occurrence + timedelta(weeks=self.interval_count)
        day = self.start_date.day
        total = occurrence.year * 12 + (occurrence.month - 1) + self.interval_count
        year, month = divmod(total, 12)
        month += 1
        return date(year, month, min(day, calendar.monthrange(year, month)[1]))

    def next_occurrence_on_or_after(self, target: date) -> date:
        """First occurrence on or after `target` (pure math, no DB access).

        interval_count >= 1 is enforced by the check constraint, so every
        step strictly advances and the loop terminates. end_date/is_active
        filtering is the materialization engine's concern (Task 3), not this
        method's.
        """
        occurrence = self.start_date
        while occurrence < target:
            occurrence = self._step(occurrence)
        return occurrence

    def __str__(self):
        return f'{self.name} - every {self.interval_count} {self.interval_kind}(s) from {self.start_date}'


class PlannedTransactionIdempotencyKey(models.Model):
    """Transient dedup record mapping (key, user, workspace) → planned transaction
    for POST /planned-transactions. Field-for-field mirror of
    TransactionIdempotencyKey (transactions app) - see that model's docstring for
    the full rationale (24h TTL, SET_NULL target link, CASCADE user/workspace,
    never in GDPR export/import). The dedup flow itself is shared:
    common.idempotency.create_with_idempotency.
    """

    key = models.CharField(max_length=100)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='planned_transaction_idempotency_keys',
    )
    workspace = models.ForeignKey(
        'workspaces.Workspace',
        on_delete=models.CASCADE,
        related_name='planned_transaction_idempotency_keys',
    )
    planned_transaction = models.ForeignKey(
        'PlannedTransaction',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='idempotency_keys',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'planned_transaction_idempotency_keys'
        indexes = [models.Index(fields=['created_at'])]
        constraints = [
            models.UniqueConstraint(fields=['key', 'user', 'workspace'], name='unique_planned_key_per_user_workspace'),
        ]

    def __str__(self):
        return f'{self.key} → planned:{self.planned_transaction_id}'
