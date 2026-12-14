"""Schemas for planned_transactions app."""

from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Optional

from django.utils.translation import gettext as _
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, field_validator

from currencies.schemas import CurrencyCode


def _extract_user_id(value: Any) -> Optional[int]:
    """Extract a user ID from a Django User ForeignKey value (instance or raw id)."""
    if value is None:
        return None
    if hasattr(value, 'id'):
        return value.id
    if isinstance(value, int):
        return value
    return None


UserIdOut = Annotated[Optional[int], BeforeValidator(_extract_user_id)]


class PlannedTransactionCreate(BaseModel):
    """Schema for creating or fully replacing a planned transaction.

    currency_code is optional when account_id is set (auto-derived from the
    account in the service) and required when the plan has no account.
    type is income | expense: what execution books as. It rides the
    full-replace PUT payload like status - the frontend always sends it;
    an omitted field stores the default expense (matching the model
    default, so pre-change clients keep creating expenses).
    """

    name: str = Field(..., max_length=200)
    amount: Decimal = Field(..., gt=0)
    type: str = Field(default='expense', pattern=r'^(income|expense)$')
    account_id: Optional[int] = None
    currency_code: Optional[CurrencyCode] = None
    category_id: Optional[int] = None
    planned_date: date
    status: str = Field(default='pending', pattern=r'^(pending|done|cancelled)$')

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip()


class PlannedTransactionExecute(BaseModel):
    """Schema for executing a planned transaction.

    All fields optional: an omitted payment_date books on the plan's own
    planned_date (or today when that is still ahead), an omitted
    amount books the planned amount with payment_amount left NULL ("as
    planned"), and omitted account_id/category_id book on the plan's own
    account/category. The overrides apply to the transaction only -
    the plan's own values are never rewritten - and are validated like a
    transaction create in the service.
    """

    payment_date: Optional[date] = None
    amount: Optional[Decimal] = Field(None, gt=0)
    account_id: Optional[int] = None
    category_id: Optional[int] = None


class PlannedTransactionImport(BaseModel):
    """Schema for importing a planned transaction.

    type is income | expense: it rides the export payload and
    restores verbatim; an old file without the key imports as expense
    (the model default, same tolerance as the GDPR importer).
    """

    name: str = Field(..., max_length=200)
    amount: Decimal = Field(..., gt=0)
    type: str = Field(default='expense', pattern=r'^(income|expense)$')
    category_name: Optional[str] = Field(None, max_length=100)
    planned_date: date

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip()


class CategoryOut(BaseModel):
    """Schema for category in planned transaction response."""

    id: int
    budget_id: int
    name: str

    model_config = ConfigDict(from_attributes=True)


class PlannedTransactionOut(BaseModel):
    """Schema for planned transaction response.

    recurring_id is set when the row was materialized by (or adopted into) a
    recurring rule - the frontend recurring badge keys on it.

    paid_amount/paid_currency_code/paid_date/paid_account_name/paid_category
    describe what actually booked: read from the linked transaction, null
    when the item is unpaid or its transaction is gone. is_overdue is a
    pending item whose planned_date is before today.
    """

    model_config = ConfigDict(from_attributes=True)

    id: int
    workspace_id: int
    account_id: Optional[int] = None
    account_name: Optional[str] = None
    currency_code: str
    name: str
    amount: Decimal
    type: str
    category_id: Optional[int]
    category: Optional[CategoryOut] = None
    planned_date: date
    payment_date: Optional[date]
    payment_amount: Optional[Decimal] = None
    paid_amount: Optional[Decimal] = None
    paid_currency_code: Optional[str] = None
    paid_date: Optional[date] = None
    paid_account_name: Optional[str] = None
    paid_category: Optional[CategoryOut] = None
    is_overdue: bool = False
    status: str
    transaction_id: Optional[int]
    recurring_id: Optional[int] = None
    created_by: UserIdOut = None
    updated_by: UserIdOut = None
    created_at: datetime
    updated_at: Optional[datetime] = None


class PlannedTransactionTotalsItem(BaseModel):
    """Schema for a single planned transaction totals group."""

    group: str  # "income"/"expense" (when group_by=type), currency code (when group_by=currency) or category name (when group_by=category)
    currency: str
    total: Decimal


class PlannedTransactionTotalsResponse(BaseModel):
    """Schema for planned transaction totals response."""

    totals: list[PlannedTransactionTotalsItem]


class RecurringTransactionCreate(BaseModel):
    """Schema for creating or fully replacing a recurring transaction rule.

    currency_code follows the planned-transaction contract: optional when
    account_id is set (derived from the account in the service), required
    when the rule has no account. type is income | expense and is
    copied onto every materialized planned row; it rides the full-replace
    PUT payload like is_active - the frontend always sends it; an omitted
    field stores the default expense (matching the model default).
    adopt_planned_id is create-only - it
    adopts an existing pending planned transaction as the rule's first
    occurrence ("make recurring" conversion); the service rejects it on
    update. is_active rides the payload on create and update alike, so
    pause/resume is a plain full-replace PUT, not a dedicated endpoint
    (an omitted is_active stores the default True - full-replace
    semantics, same as every other absent field). upfront_count and
    materialize_all extend the materialization policy (upfront_count
    occurrences exist immediately; materialize_all puts every occurrence
    through end_date there at once and requires an end_date) and ride the
    same full-replace PUT payload -
    the frontend always sends them; an omitted field stores the default.
    """

    name: str = Field(..., max_length=200)
    amount: Decimal = Field(..., gt=0)
    type: str = Field(default='expense', pattern=r'^(income|expense)$')
    account_id: Optional[int] = None
    currency_code: Optional[CurrencyCode] = None
    category_id: Optional[int] = None
    interval_kind: str = Field(..., pattern=r'^(daily|weekly|monthly)$')
    interval_count: int = Field(1, ge=1)
    start_date: date
    upfront_count: int = Field(1, ge=1, le=24)
    materialize_all: bool = False
    end_date: Optional[date] = None
    adopt_planned_id: Optional[int] = None
    is_active: bool = True

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip()


class RecurringTransactionOut(BaseModel):
    """Schema for recurring transaction rule response."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    workspace_id: int
    account_id: Optional[int] = None
    account_name: Optional[str] = None
    currency_code: str
    name: str
    amount: Decimal
    type: str
    category_id: Optional[int]
    category: Optional[CategoryOut] = None
    interval_kind: str
    interval_count: int
    start_date: date
    upfront_count: int
    materialize_all: bool
    end_date: Optional[date] = None
    is_active: bool
    last_generated_date: Optional[date] = None
    next_occurrence_date: Optional[date] = None
    pending_planned_count: int = 0
    created_by: UserIdOut = None
    updated_by: UserIdOut = None
    created_at: datetime
    updated_at: Optional[datetime] = None


class RecurringTransactionForecastOut(BaseModel):
    """Schema for one forecasted occurrence of a recurring rule.

    `date` is the occurrence's planned date. The forecast is a read-only
    projection - no planned rows are created and no rule pointer moves;
    `rule_id` links the occurrence back to the rule it belongs to.
    """

    rule_id: int
    name: str
    date: date
    amount: Decimal
    currency_code: str
    type: str
    account_name: Optional[str] = None
    category_id: Optional[int] = None
    category_name: Optional[str] = None
