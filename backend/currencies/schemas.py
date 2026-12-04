"""Pydantic schemas for the currencies API."""

from typing import Annotated

from django.utils.translation import gettext as _
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

# Shared validated ISO code type - budgeting and workspaces schemas import this.
CurrencyCode = Annotated[str, Field(pattern=r'^[A-Z]{3,8}$')]


class CurrencyCatalogOut(BaseModel):
    """Schema for a catalog currency response."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    code: str
    name: str
    symbol: str
    decimals: int
    is_custom: bool


class PublicCurrencyOut(BaseModel):
    """Schema for a public catalog currency response (D87).

    The unauthenticated registration picker consumes this: code, name,
    symbol and decimals only - id and is_custom stay off the public
    response, and custom currencies never reach it.
    """

    model_config = ConfigDict(from_attributes=True)

    code: str
    name: str
    symbol: str
    decimals: int


class CurrencyUsageBudgetOut(BaseModel):
    """A budget whose currency set holds the code (the remove sheet names them)."""

    id: int
    name: str


class CurrencyUsageOut(BaseModel):
    """What references an enabled currency (D65/D66 usage reporting).

    The six counts are exactly _reference_count's keys in its order
    (budget_currencies included - the list summary needs it even though the
    error message excludes the kind); budgets carries the id and name of
    every budget whose BudgetCurrency set holds the code.
    """

    accounts: int
    category_budgets: int
    budget_currencies: int
    planned_transactions: int
    transactions: int
    recurring_rules: int
    budgets: list[CurrencyUsageBudgetOut]


class EnabledCurrencyOut(CurrencyCatalogOut):
    """One workspace-enabled currency row with its usage summary and hidden flag.

    The list endpoint stamps the usage summary as a transient attribute on
    each Currency instance it already returns (from_attributes picks it up),
    so the settings section renders usage lines from one request; the same
    stamp carries ``is_hidden`` (D67) from the enablement row - the field is
    meaningful only on enabled-currency rows, so it lives here and not on
    CurrencyCatalogOut (the POST/PUT responses keep the catalog shape).
    """

    usage: CurrencyUsageOut
    is_hidden: bool


class EnabledCurrencyHideIn(BaseModel):
    """Schema for hiding or un-hiding an enabled currency (D67)."""

    is_hidden: bool


class EnableCurrencyIn(BaseModel):
    """Schema for enabling a catalog currency or creating a custom one.

    With custom=False (default) only code is used. With custom=True,
    name and symbol are required and a workspace-owned currency is created.
    """

    code: str = Field(..., pattern=r'^[A-Z]{3,8}$')
    custom: bool = False
    name: str | None = Field(None, max_length=64)
    symbol: str | None = Field(None, max_length=8)

    @field_validator('name', 'symbol')
    @classmethod
    def strip_not_blank(cls, v):
        if v is None:
            return v
        if not v.strip():
            raise ValueError(_('Value cannot be blank'))
        return v.strip()

    @model_validator(mode='after')
    def custom_requires_name_and_symbol(self):
        if self.custom and (self.name is None or self.symbol is None):
            raise ValueError(_('name and symbol are required when creating a custom currency'))
        return self


class EnabledCurrenciesOrderIn(BaseModel):
    """Schema for reordering the workspace's enabled currencies.

    ``currency_codes`` must be a permutation of the currently-enabled set
    (same members, any order). The cap mirrors WorkspaceCreate.currency_codes
    (20); a workspace that enabled more cannot be reordered through this
    endpoint - disable something first.
    """

    currency_codes: list[CurrencyCode] = Field(..., min_length=1, max_length=20)
