"""Pydantic schemas for the budgeting API."""

from datetime import date, datetime
from decimal import Decimal
from typing import Any

from django.utils.translation import gettext as _
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator, model_validator

from common.dates import RecordDate
from core.schemas.common import ColorKey, IconKey
from currencies.schemas import CurrencyCode


class BudgetCreate(BaseModel):
    """Schema for creating a budget."""

    name: str = Field(..., max_length=100)
    description: str | None = None
    color: ColorKey | None = None
    icon: IconKey | None = None
    is_active: bool = True
    display_order: int = 0
    currency_codes: list[CurrencyCode] = Field(default_factory=list, max_length=10)
    cadence: str = Field(default='monthly', pattern=r'^(monthly|weeks|custom)$')
    cadence_weeks: int | None = Field(None, ge=1, le=52)
    cadence_anchor: RecordDate | None = None
    # The day a MONTHLY period runs from. The 1-28 range is validated in
    # the service (house 400, cadence-dependent); other cadences ignore it.
    month_start_day: int | None = None
    # Starting point (create page): create the budget from another workspace
    # budget's active categories and newest period plan.
    copy_from_budget_id: int | None = None
    # Starter categories created by name; stripped, max 100 chars each.
    category_names: list[str] = Field(default_factory=list, max_length=30)

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip()

    @field_validator('category_names')
    @classmethod
    def clean_category_names(cls, v):
        cleaned = []
        for name in v:
            stripped = name.strip()
            if not stripped:
                raise ValueError(_('Category name cannot be empty'))
            if len(stripped) > 100:
                raise ValueError(_('Category name cannot exceed 100 characters'))
            cleaned.append(stripped)
        return cleaned


class BudgetUpdate(BaseModel):
    """Schema for updating a budget."""

    name: str | None = Field(None, max_length=100)
    description: str | None = None
    color: ColorKey | None = None
    icon: IconKey | None = None
    is_active: bool | None = None
    display_order: int | None = None
    currency_codes: list[CurrencyCode] | None = Field(None, max_length=10)
    cadence: str | None = Field(None, pattern=r'^(monthly|weeks|custom)$')
    cadence_weeks: int | None = Field(None, ge=1, le=52)
    cadence_anchor: RecordDate | None = None
    # The day a MONTHLY period runs from; 1-28 validated in the service
    # (house 400, cadence-dependent), other cadences ignore it.
    month_start_day: int | None = None

    @field_validator('currency_codes')
    @classmethod
    def currency_codes_not_empty(cls, v):
        """An explicitly empty list is rejected (422) - a budget always
        plans in at least one currency. None (key omitted) leaves the set
        untouched, so only the empty-list shape raises here; the create path
        fills its empty payload with the main currency instead."""
        if v is not None and not v:
            raise ValueError(_('A budget must plan in at least one currency'))
        return v

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if v is not None and not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip() if v is not None else v


class BudgetArchive(BaseModel):
    """Schema for archiving/unarchiving a budget (is_active flag)."""

    is_active: bool


class BudgetOut(BaseModel):
    """Schema for budget response."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    workspace_id: int
    name: str
    description: str | None
    color: str | None
    icon: str | None
    is_active: bool
    display_order: int
    # Reads the model's `currency_codes` property (ordered list of codes).
    currency_codes: list[str]
    cadence: str
    cadence_weeks: int | None
    cadence_anchor: date | None
    month_start_day: int
    created_at: datetime


class BudgetUsageOut(BaseModel):
    """What deleting this budget would remove - each count is exactly
    what a real delete changes."""

    # The budget's own rows (CASCADE on the budget FK).
    categories: int
    periods: int
    # CategoryBudget rows of those periods (CASCADE via period and category).
    planned_amounts: int
    # Workspace rows whose category FK points at one of the budget's
    # categories. Every link is SET_NULL, so the delete leaves exactly these
    # rows uncategorized; items without an explicit category inherit the
    # transaction's and are covered by the transactions count.
    transactions: int
    items: int
    planned_items: int
    recurring_rules: int
    # Any member's bookmarks opening the budget; Bookmark.budget is CASCADE,
    # so the delete removes them.
    bookmarks: int


class PeriodCreate(BaseModel):
    """Schema for creating a custom period."""

    name: str = Field(..., max_length=100)
    start_date: RecordDate
    end_date: RecordDate

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip()

    @model_validator(mode='after')
    def end_not_before_start(self):
        if self.end_date < self.start_date:
            raise ValueError(_('end_date must be on or after start_date'))
        return self


class PeriodUpdate(BaseModel):
    """Schema for updating a custom period."""

    name: str | None = Field(None, max_length=100)
    start_date: RecordDate | None = None
    end_date: RecordDate | None = None

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if v is not None and not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip() if v is not None else v


class PeriodOut(BaseModel):
    """Schema for period response."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    budget_id: int
    name: str
    start_date: date
    end_date: date
    is_custom: bool
    # Plan provenance: the copy link's source period id/name and the
    # last plan-edit timestamp. A non-null link with a null stamp reads as
    # "copied forward, never edited"; any plan edit clears the link and
    # stamps the time. The name resolves through the FK like
    # CategoryBudgetOut's currency_code.
    plan_copied_from_id: int | None
    plan_copied_from_name: str | None = Field(
        None, validation_alias=AliasChoices('plan_copied_from_name', 'plan_copied_from')
    )
    plan_edited_at: datetime | None

    @field_validator('plan_copied_from_name', mode='before')
    @classmethod
    def extract_period_name(cls, value: Any) -> Any:
        if hasattr(value, 'name'):
            return value.name
        return value


class PeriodRangeOut(BaseModel):
    """Schema for a derived period range preview (nothing persisted)."""

    start_date: date
    end_date: date
    name: str


class CategoryBudgetSet(BaseModel):
    """Schema for upserting a planned amount (period × category × currency)."""

    category_id: int
    currency_code: CurrencyCode
    amount: Decimal = Field(..., ge=0)


class PlanCopyIn(BaseModel):
    """Schema for replacing a period's plan with another period's plan."""

    from_period_id: int


class PlanApplyForwardIn(BaseModel):
    """Schema for applying a period's plan forward for the listed categories."""

    category_ids: list[int] = Field(..., max_length=100)


class CategoryBudgetOut(BaseModel):
    """Schema for a planned amount response."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    period_id: int
    category_id: int
    # Reads the model's `currency` FK; the validator reduces it to its code.
    currency_code: str = Field(validation_alias=AliasChoices('currency_code', 'currency'))
    amount: Decimal

    @field_validator('currency_code', mode='before')
    @classmethod
    def extract_currency_code(cls, value: Any) -> str:
        if hasattr(value, 'code'):
            return value.code
        return value
