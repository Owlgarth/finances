"""Schemas for transactions app."""

from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Optional

from django.utils.translation import gettext as _
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, field_validator, model_validator

from core.schemas.common import ColorKey
from currencies.schemas import CurrencyCode


class TagCreate(BaseModel):
    """Schema for creating a tag (also the full-replace body for updates).

    color is a palette KEY from the shared appearance.json registry, never a
    hex value; an unknown key is a schema 422.
    """

    name: str = Field(..., max_length=100)
    color: ColorKey | None = None

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip()


class TagUpdate(TagCreate):
    """Full-replace tag update: every field is an assignment, so an omitted
    key stores the schema default (None clears the color)."""


def _coerce_tag_manager(value):
    """Accept a tags related manager (from_attributes serialization) or an
    already-list value; the manager's .all() serves the prefetch cache when
    one exists."""
    if hasattr(value, 'all'):
        return list(value.all())
    return value


# The transaction's tags on the wire: TagOut rows read through the M2M
# manager, which from_attributes cannot coerce on its own.
TagListFromManager = Annotated[list['TagOut'], BeforeValidator(_coerce_tag_manager)]


class TagOut(BaseModel):
    """Schema for a stored tag."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    color: str | None


class TransactionCreate(BaseModel):
    """Schema for creating or fully replacing a transaction.

    amount is positive for income/expense and a signed non-zero delta for
    adjustments (validated in the service, where the type semantics live).

    account_id is optional. With an account, currency_code is derived from
    the account when omitted and must MATCH it when sent; without an account,
    currency_code is required (and must be an enabled workspace currency).
    Adjustments always require an account - service-validated like the other
    type semantics.

    items is optional (defaults to empty list). When present, the service
    bulk-creates them in the same atomic block as the transaction. Omitting
    it - as planned_transactions/tasks.py does - leaves the transaction with
    zero items, preserving the historical behavior.

    note is optional free text (max 2000 chars). This is a full-replace
    schema: an absent or null note stores None, clearing any previous note.

    tags is the transaction's tag-id list (at most 20) - full-replace too:
    an absent key resolves to the empty list and clears the transaction's
    tags.
    """

    date: date
    description: str = Field(..., max_length=500)
    note: Optional[str] = Field(None, max_length=2000)
    type: str = Field(..., pattern=r'^(income|expense|adjustment)$')
    amount: Decimal
    account_id: Optional[int] = None
    currency_code: Optional[CurrencyCode] = None
    category_id: Optional[int] = None
    original_amount: Optional[Decimal] = Field(None, gt=0)
    original_currency_code: Optional[str] = Field(None, pattern=r'^[A-Z]{3,8}$')
    original_account_id: Optional[int] = None
    items: list['TransactionItemIn'] = Field(default_factory=list, max_length=200)
    # Tag ids (full-replace like every TransactionCreate field: an absent or
    # empty list clears the transaction's tags). Resolved against the
    # workspace in the service - an unknown id is a 400, not a 422.
    tags: list[int] = Field(default_factory=list, max_length=20)

    @field_validator('description')
    @classmethod
    def description_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Description cannot be empty'))
        return v.strip()

    @model_validator(mode='after')
    def original_facet_both_or_neither(self):
        if (self.original_amount is None) != (self.original_currency_code is None):
            raise ValueError(_('original_amount and original_currency_code must both be set or both be omitted'))
        if self.original_account_id is not None and self.original_amount is None:
            raise ValueError(_('original_account_id requires original_amount and original_currency_code'))
        if self.original_amount is not None and self.type == 'adjustment':
            raise ValueError(_('Adjustments cannot carry an original-currency facet'))
        return self


class TransactionImport(BaseModel):
    """Schema for importing a transaction row."""

    date: date
    description: str = Field(..., max_length=500)
    note: Optional[str] = Field(None, max_length=2000)
    category_name: Optional[str] = Field(None, max_length=100)
    amount: Decimal = Field(..., gt=0)
    type: str = Field(..., pattern=r'^(income|expense)$')

    @field_validator('description')
    @classmethod
    def description_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Description cannot be empty'))
        return v.strip()


class TransactionBulkAccountIn(BaseModel):
    """Schema for bulk account reassignment."""

    transaction_ids: list[int] = Field(..., min_length=1)
    account_id: int


class TransactionBulkAccountOut(BaseModel):
    """Schema for bulk account reassignment response."""

    updated: int


class TransactionOut(BaseModel):
    """Schema for transaction response.

    planned_id/planned_name describe the planned item this transaction was
    booked from (D95/D96 link back); null when no plan points at it. The
    list and detail reads serve them via prefetch_related; other producers
    (create/update) serialize them straight off the instance.
    """

    model_config = ConfigDict(from_attributes=True)

    id: int
    workspace_id: int
    account_id: Optional[int] = None
    account_name: Optional[str] = None
    currency_code: str
    date: date
    description: str
    note: Optional[str] = None
    category_id: Optional[int]
    category_name: Optional[str] = None
    category_budget_id: Optional[int] = None
    amount: Decimal
    type: str
    original_amount: Optional[Decimal] = None
    original_currency_code: Optional[str] = None
    source_transaction_id: Optional[int] = None
    original_account_id: Optional[int] = None
    planned_id: Optional[int] = None
    planned_name: Optional[str] = None
    tags: TagListFromManager = Field(default_factory=list)
    created_at: datetime
    updated_at: Optional[datetime] = None


class TransactionTotalsItem(BaseModel):
    """Schema for a single totals group."""

    group: str  # "income"/"expense" (type), category name (category) or tag name (tag)
    currency: str
    total: Decimal


class TransactionTotalsResponse(BaseModel):
    """Schema for transaction totals response.

    The fields are mutually exclusive depending on the group_by value:
    - group_by='type', 'category' or 'tag' → only 'totals' is populated
    - group_by='type,category' → only 'by_type' and 'by_category' are populated
    """

    totals: list[TransactionTotalsItem] | None = None
    by_type: list[TransactionTotalsItem] | None = None
    by_category: list[TransactionTotalsItem] | None = None


class FrequentDescriptionItem(BaseModel):
    """Schema for a single frequent description item.

    last_* fields describe the group's most recent transaction (max date,
    tiebreak max id). An archived category nulls last_category_id AND
    last_budget_id; an archived account nulls last_account_id; budget state
    is never consulted. All four are nullable - the newest row may lack a
    category or an account.
    """

    description: str
    count: int
    total: Decimal
    currency: str
    last_category_id: Optional[int] = None
    last_budget_id: Optional[int] = None
    last_account_id: Optional[int] = None
    last_amount: Optional[Decimal] = None


class FrequentDescriptionsResponse(BaseModel):
    """Schema for frequent descriptions response."""

    items: list[FrequentDescriptionItem]


class TransactionItemIn(BaseModel):
    """One line item in a replace-all items request. Order in the list is the stored order.

    category_id is optional (NULL = inherit the transaction's category).
    Validated in the service: must be non-archived, in-workspace, and in the
    same budget as the transaction's category.

    The remainder row is server-owned: clients never send it. Its category is
    controlled only via TransactionItemsReplace.remainder_category_id.
    """

    name: str = Field(..., max_length=300)
    quantity: Decimal = Field(Decimal('1'), gt=0)
    unit_price: Optional[Decimal] = Field(None, ge=0)
    line_total: Optional[Decimal] = Field(None, ge=0)
    category_id: Optional[int] = None

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Item name cannot be empty'))
        return v.strip()


class TransactionItemsReplace(BaseModel):
    """Full ordered item list for a transaction (add/edit/reorder/delete in one call).

    remainder_category_id / remainder_name optionally recategorize and rename
    the server-owned remainder row. The category is validated like any item
    category (same budget as the transaction's category). Omitted/None leaves
    the corresponding remainder attribute unchanged; the row keeps inheriting
    the transaction category and its stored name. Both are silently ignored
    when no remainder row results (items exactly cover the amount) - the
    system owns the row's existence and size.
    """

    items: list[TransactionItemIn] = Field(..., max_length=200)
    remainder_category_id: Optional[int] = None
    remainder_name: Optional[str] = Field(None, max_length=300)


class TransactionItemOut(BaseModel):
    """Schema for a stored line item."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    position: int
    name: str
    quantity: Decimal
    unit_price: Optional[Decimal]
    line_total: Optional[Decimal]
    category_id: Optional[int] = None
    category_name: Optional[str] = None
    is_remainder: bool = False


class TransactionItemsOut(BaseModel):
    """Item list plus the sum of all rows (remainder included) - after
    normalization this equals the transaction amount; the pre-save mismatch
    hint stays a client-side computation over the rows being edited.
    """

    items: list[TransactionItemOut]
    items_total: Decimal


class TransactionAttachmentOut(BaseModel):
    """Attachment metadata + extraction state (downloads go through the API)."""

    id: int
    filename: str
    content_type: str
    size: int
    created_at: datetime
    extraction_status: str
    extraction_error: str


class ExtractionResultOut(BaseModel):
    """Extraction state plus the parser's contract result (present when status == done)."""

    status: str
    error: str
    result: Optional[dict]


class ExtractionConfigOut(BaseModel):
    """Whether receipt extraction is configured, and whether it is answering now.

    `enabled` drives affordance visibility; `reachable` drives whether they are
    usable — the parser runs on an intermittently-available host, so configured
    but offline is a normal state the UI relabels rather than hides.
    """

    enabled: bool
    reachable: bool


class ReceiptOut(BaseModel):
    """One stored receipt, open or saved (receipts are listed and their files downloaded through the API)."""

    id: int
    state: str  # queued | reading | ready | waiting | failed | saved
    error: str  # '' when none; a raw parser message for failed rows
    filename: str
    content_type: str
    size: int
    uploader_name: Optional[str] = None  # full_name or email of created_by; None when that user is gone
    transaction_id: Optional[int] = None  # set once saved
    possible_duplicate: bool = False  # a transaction matching D18 exists; the list and detail fill it
    created_at: datetime
    updated_at: Optional[datetime] = None
    result: Optional[dict] = None  # the parser contract document, when state == ready


class ReceiptCountsOut(BaseModel):
    """Per-state counts of the workspace's open receipts (saved rows are not counted)."""

    queued: int = 0
    reading: int = 0
    ready: int = 0
    waiting: int = 0
    failed: int = 0


class ReceiptListOut(BaseModel):
    """Open receipts, newest first, with their counts."""

    items: list[ReceiptOut]
    counts: ReceiptCountsOut


class ReceiptConfirmIn(TransactionCreate):
    """Body of POST /receipts/{receipt_id}/confirm.

    Every TransactionCreate field describes the transaction the receipt becomes.
    remainder_category_id optionally recategorizes the server-owned remainder row
    (None or omitted leaves it inheriting the transaction category). It follows
    the TransactionItemsReplace rules: same budget as the transaction category,
    and silently ignored when the items exactly cover the amount.
    """

    remainder_category_id: Optional[int] = None


class ReceiptSuggestionsOut(BaseModel):
    """What the workspace's history suggests for a read receipt; computed at read time, never stored.

    description and category_id come from the latest save with the same merchant
    key, account_id from the active default account for the receipt's currency
    (else its only active account), and item_category_ids lines up with
    result.items by position. A null is "no suggestion": nothing in the history,
    or the match's category or account is archived.
    """

    description: Optional[str] = None
    category_id: Optional[int] = None
    account_id: Optional[int] = None
    item_category_ids: list[Optional[int]] = Field(default_factory=list)


class ReceiptDuplicateOut(BaseModel):
    """An existing transaction that may already be this purchase (D18)."""

    id: int
    date: date
    description: str
    amount: Decimal


class ReceiptDetailOut(ReceiptOut):
    """The receipt of GET /api/receipts/{id}, plus what its result suggests and may duplicate."""

    suggestions: Optional[ReceiptSuggestionsOut] = None
    duplicates: list[ReceiptDuplicateOut] = Field(default_factory=list)
