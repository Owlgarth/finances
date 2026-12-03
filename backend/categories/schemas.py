"""Pydantic schemas for categories."""

from datetime import datetime

from django.utils.translation import gettext as _
from pydantic import BaseModel, ConfigDict, Field, field_validator

from core.schemas.common import ColorKey, IconKey


class CategoryCreate(BaseModel):
    """Schema for creating a category under a budget."""

    name: str = Field(..., max_length=100)
    color: ColorKey | None = None
    icon: IconKey | None = None

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip()


class CategoryUpdate(BaseModel):
    """Schema for renaming a category or changing its appearance."""

    name: str | None = Field(None, max_length=100)
    color: ColorKey | None = None
    icon: IconKey | None = None

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if v is not None and not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip() if v is not None else v


class CategoryArchive(BaseModel):
    """Schema for archiving/unarchiving a category."""

    is_archived: bool


class CategoryMerge(BaseModel):
    """Schema for merging another category into this one."""

    source_category_id: int


class CategoryMove(BaseModel):
    """Schema for moving a category one slot up or down its budget ordering."""

    direction: str = Field(..., pattern=r'^(up|down)$')


class CategoryOut(BaseModel):
    """Schema for category response."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    budget_id: int
    name: str
    is_archived: bool
    color: str | None
    icon: str | None
    display_order: int
    created_at: datetime


class CategoryMergeOut(CategoryOut):
    """The merge response: the surviving target plus the undo record's id (D51).

    One response schema (AD-11): merge_id rides alongside the CategoryOut
    fields, and the frontend offers the undo until the record's window
    closes, 24 hours after the merge.
    """

    merge_id: int


class CategoryMergeListOut(BaseModel):
    """One undoable merge into a category (undo menu entry)."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    source_name: str
    merged_at: datetime
    undoable_until: datetime


class MergePreviewPlanLine(BaseModel):
    """One (period, currency) plan row the merge would sum or move (D49).

    Amounts are wire money strings - a Decimal quantized to two places and
    serialized - like every amount the budgeting API sends.
    """

    period_name: str
    currency_code: str
    source_amount: str
    target_amount: str
    total_amount: str


class MergePreviewOut(BaseModel):
    """What merging the source into the target would change (D49), read-only.

    The five counts are exactly the rows the merge re-points; plan_lines
    mirrors its sum-or-move logic, one line per (period, currency) planned
    on either side. Counts only: no bookmark or favorite count - D49's list
    is the wire contract.
    """

    transactions_count: int
    items_count: int
    pending_planned_count: int
    done_planned_count: int
    recurring_count: int
    plan_lines: list[MergePreviewPlanLine]


class CategoryUsagePlan(BaseModel):
    """One (period, currency) planned amount of the category (delete sheet)."""

    period_name: str
    currency_code: str
    amount: str


class CategoryUsageOut(BaseModel):
    """What a category is used by (delete sheet).

    The merge preview's same five counts (a delete uncategorizes exactly
    those rows via SET_NULL) plus the planned amounts the delete cascades
    away.
    """

    transactions_count: int
    items_count: int
    pending_planned_count: int
    done_planned_count: int
    recurring_count: int
    plans: list[CategoryUsagePlan]
