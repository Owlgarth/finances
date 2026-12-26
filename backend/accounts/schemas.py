"""Pydantic schemas for the accounts API."""

from datetime import datetime
from decimal import Decimal
from typing import Any

from django.utils.translation import gettext as _
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator

from core.schemas.common import ColorKey, IconKey


class AccountCreate(BaseModel):
    """Schema for creating an account."""

    name: str = Field(..., max_length=100)
    type: str = Field(default='bank', pattern=r'^(cash|bank|savings|card|other)$')
    currency_code: str = Field(..., pattern=r'^[A-Z]{3,8}$')
    opening_balance: Decimal = Field(default=Decimal('0'))
    display_order: int = 0
    is_default_for_currency: bool = False
    color: ColorKey | None = None
    icon: IconKey | None = None
    note: str | None = Field(None, max_length=2000)
    exclude_from_totals: bool = False

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip()


class AccountUpdate(BaseModel):
    """Schema for updating an account. Currency is immutable after creation."""

    name: str | None = Field(None, max_length=100)
    type: str | None = Field(None, pattern=r'^(cash|bank|savings|card|other)$')
    currency_code: str | None = Field(None, pattern=r'^[A-Z]{3,8}$')
    opening_balance: Decimal | None = None
    display_order: int | None = None
    is_default_for_currency: bool = False
    color: ColorKey | None = None
    icon: IconKey | None = None
    note: str | None = Field(None, max_length=2000)
    exclude_from_totals: bool = False

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if v is not None and not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip() if v is not None else v


class AccountArchive(BaseModel):
    """Schema for archiving/unarchiving an account."""

    is_archived: bool


class AccountOut(BaseModel):
    """Schema for account response."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    workspace_id: int
    name: str
    type: str
    # Reads the model's `currency` FK; the validator below reduces it to its code.
    currency_code: str = Field(validation_alias=AliasChoices('currency_code', 'currency'))
    opening_balance: Decimal
    is_archived: bool
    is_default_for_currency: bool
    display_order: int
    color: str | None
    icon: str | None
    note: str | None
    exclude_from_totals: bool
    created_at: datetime

    @field_validator('currency_code', mode='before')
    @classmethod
    def extract_currency_code(cls, value: Any) -> str:
        """Extract code string from a catalog Currency FK object."""
        if hasattr(value, 'code'):
            return value.code
        return value


class AccountBalanceOut(BaseModel):
    """What an account holds today; later-dated records are not in it."""

    account_id: int
    currency_code: str
    balance: Decimal


class AccountUsageOut(BaseModel):
    """Schema for the account usage census (delete-safety preview).

    ``can_delete`` mirrors the delete guard exactly: true iff every record
    count is zero. The balance is NOT part of it - an account holding money
    is archived, not undeletable.
    """

    account_id: int
    transaction_count: int
    transfer_in_count: int
    transfer_out_count: int
    planned_count: int
    recurring_count: int
    currency_code: str
    balance: Decimal
    can_delete: bool


class AccountOrderIn(BaseModel):
    """Schema for reordering accounts: the full list of ACTIVE account ids."""

    account_ids: list[int] = Field(..., min_length=1)


class AccountArchiveOut(AccountOut):
    """Archive/unarchive response: the account plus the default handover result.

    ``new_default_account_id`` names the account that received the currency's
    default flag as a result of this operation; null when nothing was handed
    over (the archived account held no flag, or no other active account in the
    currency remained).
    """

    new_default_account_id: int | None = None
