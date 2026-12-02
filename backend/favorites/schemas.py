"""Pydantic schemas for the favorites API."""

from decimal import Decimal
from typing import Literal

from django.utils.translation import gettext as _
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator


class FavoriteCreate(BaseModel):
    """Schema for creating a favorite.

    type is a closed Literal - any other value is a schema 422. amount must
    be strictly positive when sent (0 and negatives are 422s); omitted or
    null stores None. account_id/category_id are resource references
    resolved in the service (must be active rows of the workspace, else
    404); a null reference clears.
    """

    name: str = Field(..., max_length=100)
    type: Literal['income', 'expense'] = 'expense'
    description: str = Field(..., max_length=500)
    amount: Decimal | None = Field(None, gt=0)
    account_id: int | None = None
    category_id: int | None = None
    note: str | None = Field(None, max_length=2000)

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip()

    @field_validator('description')
    @classmethod
    def description_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Description cannot be empty'))
        return v.strip()


class FavoriteUpdate(FavoriteCreate):
    """Schema for updating a favorite: full replace of every editable field.

    Direct-assignment fields (type, description, amount, account_id,
    category_id, note), so an omitted key stores the schema default - it
    CLEARS the field; that is the documented full-replace behavior, pinned
    by test. position is NOT a member: the move endpoint is the way to
    change the order.
    """


class FavoriteMove(BaseModel):
    """Schema for moving a favorite one slot (neighbor swap)."""

    direction: str = Field(..., pattern=r'^(up|down)$')


class FavoriteOut(BaseModel):
    """Schema for favorite responses (flat; account/category names joined
    from the FKs, budget_id derived from the category)."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    type: str
    description: str
    amount: Decimal | None
    account_id: int | None
    # Reads the model's `account` FK; the validator reduces it to its name
    # (BookmarkOut.budget_name precedent).
    account_name: str | None = Field(None, validation_alias=AliasChoices('account_name', 'account'))
    category_id: int | None
    category_name: str | None = Field(None, validation_alias=AliasChoices('category_name', 'category'))
    # The category's budget, for the chip's budget prefill - the model
    # property, not a model field.
    budget_id: int | None
    note: str | None
    position: int

    @field_validator('account_name', mode='before')
    @classmethod
    def extract_account_name(cls, value):
        if hasattr(value, 'name'):
            return value.name
        return value

    @field_validator('category_name', mode='before')
    @classmethod
    def extract_category_name(cls, value):
        if hasattr(value, 'name'):
            return value.name
        return value
