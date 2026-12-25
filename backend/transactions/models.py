from django.conf import settings
from django.db import models
from django.db.models import Q
from django.db.models.functions import Lower

from common.models import WorkspaceScopedModel


class Transaction(WorkspaceScopedModel):
    """A dated money movement, optionally on an account.

    `currency` is the money's actual currency - the stored truth. Whenever an
    account is set, the currency equals the account's currency (enforced on
    create/update); account-less rows carry their own currency so history can
    be recorded in a currency without dedicating an account to it (cash
    exchanged while traveling; a closed account's past).

    The original amount/currency facet records what was paid at the point of
    sale (converted card payments): excluded from every aggregate and required
    to differ from the transaction's own currency. It is informational only
    unless an account in the facet currency was chosen, in which case the
    create path also books a linked adjustment (source_transaction) on that
    account for the original-currency leg.
    Period membership is derived from category budget + date, never stored.

    `note` is free-text user remarks - informational like `description`.
    Aggregates never read it (by disinterest, not by exclusion: nothing to
    do), and it is optional with no other invariant.
    """

    TYPE_CHOICES = [
        ('income', 'Income'),
        ('expense', 'Expense'),
        ('adjustment', 'Adjustment'),
    ]

    workspace = models.ForeignKey(
        'workspaces.Workspace',
        on_delete=models.CASCADE,
        related_name='transactions',
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_transactions',
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='updated_transactions',
    )

    account = models.ForeignKey(
        'accounts.Account',
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name='transactions',
    )
    currency = models.ForeignKey('currencies.Currency', on_delete=models.PROTECT, related_name='transactions')
    date = models.DateField()
    description = models.TextField()
    # Free-text note, informational like description; aggregates never read it.
    note = models.TextField(null=True, blank=True)
    category = models.ForeignKey(
        'categories.Category', on_delete=models.SET_NULL, null=True, blank=True, related_name='transactions'
    )
    # income/expense: amount > 0; adjustment: signed delta != 0.
    amount = models.DecimalField(max_digits=15, decimal_places=2)
    type = models.CharField(max_length=20, choices=TYPE_CHOICES)
    original_amount = models.DecimalField(max_digits=15, decimal_places=2, null=True, blank=True)
    original_currency = models.ForeignKey(
        'currencies.Currency', on_delete=models.PROTECT, null=True, blank=True, related_name='+'
    )
    # Auto-generated adjustment (type='adjustment') booking the original-
    # currency leg on the facet's account; written only through
    # TransactionService's auto-adjustment helpers (create, update sync, GDPR
    # import) when the facet carries an account. At most one per source
    # (one_adjustment_per_source). CASCADE: deleting the source removes its
    # generated adjustment with it.
    source_transaction = models.ForeignKey(
        'self',
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='generated_adjustments',
        # The one_adjustment_per_source unique index serves the lookups.
        db_index=False,
    )

    # Workspace-shared labels. The auto through table cascades both
    # ways: deleting a tag removes it from every transaction, deleting a
    # transaction drops its links. No budget aggregate ever reads this -
    # only TransactionService filtering and group-by totals do.
    tags = models.ManyToManyField('transactions.Tag', related_name='transactions', blank=True)

    class Meta:
        db_table = 'transactions'
        indexes = [
            models.Index(fields=['account', 'date']),
            models.Index(fields=['currency', 'date']),
            models.Index(fields=['workspace', 'date']),
            models.Index(fields=['category', 'date']),
        ]
        constraints = [
            models.CheckConstraint(
                condition=(
                    Q(original_amount__isnull=True, original_currency__isnull=True)
                    | Q(original_amount__isnull=False, original_currency__isnull=False)
                ),
                name='original_facet_both_or_neither',
            ),
            # original_account_id and the GDPR export read generated_adjustments[0];
            # NULLs stay distinct, so non-generated rows are unaffected.
            models.UniqueConstraint(fields=['source_transaction'], name='one_adjustment_per_source'),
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
    def category_budget_id(self) -> int | None:
        return self.category.budget_id if self.category else None

    @property
    def split_category_names(self) -> list[str]:
        """Names of the categories this transaction's money is split over.

        In item order, each category once; empty while everything lands in
        one category. Items without money never count. List views prefetch
        'items__category'; single-row reads must not (the item writes re-read
        `items` on the same instance, and a prefetched one would be stale).
        """
        prefetched = 'items' in getattr(self, '_prefetched_objects_cache', {})
        items = self.items.all() if prefetched else self.items.select_related('category')
        categories = {}
        for item in items:
            total = item.line_total if item.line_total is not None else item.quantity * (item.unit_price or 0)
            if total:
                category = item.category or self.category
                categories.setdefault(category.id if category else None, category)
        if len(categories) < 2:
            return []
        return [category.name for category in categories.values() if category]

    @property
    def original_currency_code(self) -> str | None:
        return self.original_currency.code if self.original_currency else None

    @property
    def original_account_id(self) -> int | None:
        """Account of this facet's auto-generated adjustment (None = informational-only).

        Reads `account_id` off the cached adjustment row via the cache-safe
        all() + index pattern, so a `prefetch_related('generated_adjustments')`
        on the queryset serves list views without N+1; unprefetched single-row
        fetches cost one query. Do NOT switch to .first() - on an unordered
        queryset it re-orders by pk, bypasses the prefetch cache, and emits a
        query per row. Never infers an account - None is a first-class stored
        state.
        """
        adjustments = self.generated_adjustments.all()
        return adjustments[0].account_id if adjustments else None

    @property
    def planned_id(self) -> int | None:
        """Id of the planned item this transaction was booked from
        (link back), None when no plan points at it.

        Same cache-safe all() + index pattern as original_account_id above:
        a `prefetch_related('planned_transactions')` on the queryset serves
        list views without N+1; unprefetched single-row fetches cost one
        query. Each payment books a fresh transaction, so at most one plan
        links one in practice - the first linked row wins.
        """
        planned_rows = self.planned_transactions.all()
        return planned_rows[0].id if planned_rows else None

    @property
    def planned_name(self) -> str | None:
        """Name of the linking planned item (the plan keeps its name and
        mirrors renames onto the transaction description), None when no plan
        points at this transaction. Same read pattern as planned_id."""
        planned_rows = self.planned_transactions.all()
        return planned_rows[0].name if planned_rows else None

    def __str__(self):
        return f'{self.date} - {self.description} ({self.amount} {self.currency.code})'


class Tag(WorkspaceScopedModel):
    """A workspace-shared transaction label.

    Tags color-group transactions without touching budgets: no report or
    budget aggregate reads them - filtering and group-by totals live in
    TransactionService only. Shared rows: every member sees every tag;
    writes need a write role.

    color is a palette KEY from common/appearance.json, never a hex value
    (the account/category/budget appearance fields).
    """

    name = models.CharField(max_length=100)
    color = models.CharField(max_length=20, null=True, blank=True)

    class Meta:
        db_table = 'tags'
        ordering = ['name']
        constraints = [
            # Case-insensitive name uniqueness per workspace - the
            # categories Lower('name') precedent.
            models.UniqueConstraint(Lower('name'), 'workspace', name='uniq_tag_name_per_workspace_ci'),
        ]

    def __str__(self):
        return self.name


class TransactionAttachment(models.Model):
    """A receipt image/PDF stored in the private media bucket.

    The row holds only metadata; bytes live in S3 under `file_key`. The bytes
    are served only through the authenticated API - the bucket has no public
    policy. Deleting the storage object is the caller's job (services do it)
    because Django cascades don't reach S3.
    """

    EXTRACTION_NONE = 'none'
    EXTRACTION_PENDING = 'pending'
    EXTRACTION_DONE = 'done'
    EXTRACTION_FAILED = 'failed'
    EXTRACTION_CHOICES = [
        (EXTRACTION_NONE, 'None'),
        (EXTRACTION_PENDING, 'Pending'),
        (EXTRACTION_DONE, 'Done'),
        (EXTRACTION_FAILED, 'Failed'),
    ]

    transaction = models.ForeignKey(Transaction, on_delete=models.CASCADE, related_name='attachments')
    file_key = models.CharField(max_length=500, unique=True)
    filename = models.CharField(max_length=255)
    content_type = models.CharField(max_length=100)
    size = models.PositiveIntegerField()
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='+'
    )
    created_at = models.DateTimeField(auto_now_add=True)

    # Receipt extraction. Result holds the parser's contract JSON; a review
    # screen turns it into line items on user confirmation. Failures are retryable.
    extraction_status = models.CharField(max_length=20, choices=EXTRACTION_CHOICES, default=EXTRACTION_NONE)
    extraction_result = models.JSONField(null=True, blank=True)
    extraction_error = models.TextField(blank=True, default='')

    class Meta:
        db_table = 'transaction_attachments'
        ordering = ['created_at', 'id']

    def __str__(self):
        return self.filename


class TransactionItem(models.Model):
    """An ordered line item attached to a transaction.

    Items carry category spending: every non-adjustment transaction's
    items sum to its `amount` (the coverage invariant), so category
    aggregates read items, not the transaction row. A system-managed
    remainder row (`is_remainder=True`) absorbs `amount` minus the sum of
    user items; the service layer owns its existence, size, and position.
    Remainder rows are written as name='', quantity=1, unit_price=None,
    line_total=<remainder>.

    `category` NULL means "follow the transaction's category": the
    effective category is Coalesce(item.category, transaction.category)
    at read time. An explicitly-set category must belong to the
    transaction category's budget (a write-path validation, not a DB
    constraint); deleting that category SET_NULLs the items back to
    inherit, mirroring Transaction.category.

    Effective item total is line_total, else quantity × unit_price, else
    0 (see TransactionService._items_total). The transaction's `amount`
    stays the stored truth for balances, which never read items.
    """

    transaction = models.ForeignKey(Transaction, on_delete=models.CASCADE, related_name='items')
    position = models.PositiveIntegerField()
    name = models.CharField(max_length=300)
    # 3 decimal places: weighed goods print quantities like 0.782 kg.
    quantity = models.DecimalField(max_digits=12, decimal_places=3, default=1)
    unit_price = models.DecimalField(max_digits=15, decimal_places=2, null=True, blank=True)
    line_total = models.DecimalField(max_digits=15, decimal_places=2, null=True, blank=True)
    # Explicit per-item category; NULL = inherit the transaction's
    # category (read-side Coalesce). SET_NULL mirrors Transaction.category:
    # a deleted category drops items back to inherit. The same-budget rule
    # is service-validated on write, never a DB
    # invariant. db_index=False because the explicit Meta index below
    # serves category lookups (merge updates + aggregation) - a plain FK
    # index here would duplicate it physically.
    category = models.ForeignKey(
        'categories.Category',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='transaction_items',
        db_index=False,
    )
    # System-managed remainder row absorbing `amount - sum(user items)`.
    # Written only by the coverage normalization (service layer) and the
    # backfill migration; not user-deletable or directly resizable.
    is_remainder = models.BooleanField(default=False)

    class Meta:
        db_table = 'transaction_items'
        ordering = ['position', 'id']
        indexes = [
            models.Index(fields=['transaction', 'position']),
            models.Index(fields=['category']),
        ]

    @property
    def category_name(self) -> str | None:
        return self.category.name if self.category else None

    def __str__(self):
        return f'{self.name} x{self.quantity}'


class ReceiptCapture(WorkspaceScopedModel):
    """A receipt photo kept before any transaction exists.

    Bytes live in the private media bucket under `file_key`; the row holds
    metadata and the reading `state`. `saved` means the photo became a
    transaction: `transaction` is set and `file_key` is '' because the
    attachment that took the bytes over owns the object from then on.
    `error` is stored data, not UI text. Deleting the storage object is the
    caller's job (ReceiptService): Django cascades do not reach S3.
    """

    QUEUED = 'queued'  # stored; a read is due
    READING = 'reading'  # a worker is reading it
    READY = 'ready'  # result holds the parser contract document
    WAITING = 'waiting'  # parser unconfigured or unreachable; never failed for that
    FAILED = 'failed'  # parser rejected the file, or the stored bytes are gone
    SAVED = 'saved'  # became a transaction: file_key is '' and transaction is set
    STATE_CHOICES = [
        (QUEUED, 'Queued'),
        (READING, 'Reading'),
        (READY, 'Ready'),
        (WAITING, 'Waiting'),
        (FAILED, 'Failed'),
        (SAVED, 'Saved'),
    ]
    OPEN_STATES = (QUEUED, READING, READY, WAITING, FAILED)

    # Redeclared from WorkspaceScopedModel for explicit related names.
    workspace = models.ForeignKey(
        'workspaces.Workspace',
        on_delete=models.CASCADE,
        related_name='receipt_captures',
    )
    # The uploader; a receipt has no second uploader column.
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='receipt_captures',
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='+',
    )
    # '' once a transaction attachment took the bytes over (saved); see the constraints.
    file_key = models.CharField(max_length=500, blank=True, default='')
    filename = models.CharField(max_length=255)
    content_type = models.CharField(max_length=100)
    size = models.PositiveIntegerField()
    state = models.CharField(max_length=20, choices=STATE_CHOICES, default=QUEUED)
    # Parser or storage error text; data, not UI text.
    error = models.TextField(blank=True, default='')
    # The parser contract document once the photo has been read.
    result = models.JSONField(null=True, blank=True)
    # Normalized merchant from the result; the index with workspace serves lookups.
    merchant_key = models.CharField(max_length=255, null=True, blank=True)
    transaction = models.ForeignKey(
        Transaction,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='receipt_captures',
    )

    class Meta:
        db_table = 'receipt_captures'
        ordering = ['-created_at', '-id']
        indexes = [models.Index(fields=['workspace', 'merchant_key'])]
        constraints = [
            models.UniqueConstraint(condition=~Q(file_key=''), fields=['file_key'], name='unique_receipt_file_key'),
            models.CheckConstraint(condition=~Q(state='saved') | Q(file_key=''), name='receipt_saved_has_no_file'),
            models.CheckConstraint(condition=Q(state='saved') | ~Q(file_key=''), name='receipt_open_has_file'),
        ]

    def __str__(self):
        return self.filename


class TransactionIdempotencyKey(models.Model):
    """Transient dedup record mapping (key, user, workspace) → transaction for POST /transactions.

    Purpose: survive network-blip double-clicks. When the frontend sends an
    `Idempotency-Key` header, the service looks up (key, user, workspace)
    within a 24h window; on a hit it returns the stored transaction instead of
    creating a second one. The record is NOT user data - it MUST NOT appear in
    GDPR export or import. It CASCADE-deletes with the user and the workspace;
    the transaction link is SET_NULL so a deleted transaction's record can still
    serve replays of its own original response until the 24h TTL expires.

    The unique constraint is (key, user_id, workspace_id): two distinct users
    OR workspaces may use the same key without colliding. created_at is indexed
    for TTL lookups.
    """

    key = models.CharField(max_length=100)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='transaction_idempotency_keys',
    )
    workspace = models.ForeignKey(
        'workspaces.Workspace',
        on_delete=models.CASCADE,
        related_name='transaction_idempotency_keys',
    )
    transaction = models.ForeignKey(
        'Transaction',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='idempotency_keys',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'transaction_idempotency_keys'
        indexes = [models.Index(fields=['created_at'])]
        constraints = [
            models.UniqueConstraint(fields=['key', 'user', 'workspace'], name='unique_key_per_user_workspace'),
        ]

    def __str__(self):
        return f'{self.key} → tx:{self.transaction_id}'
