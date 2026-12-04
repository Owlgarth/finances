"""Pydantic schemas for the bookmarks API (endpoints land in task 3)."""

from typing import Annotated

from django.utils.translation import gettext as _
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator, model_validator

# One filter-param value: the pages write CSV lists inside a single string.
ParamValue = Annotated[str, Field(max_length=500)]

# Pinned params limits (design contract): at most 20 entries, each value at
# most 500 chars, at most 4000 serialized characters across keys + values -
# comfortably above every filter combination the transactions/planned pages
# can write into the URL query string.
PARAMS_MAX_ENTRIES = 20
PARAMS_MAX_TOTAL_LENGTH = 4000


class BookmarkCreate(BaseModel):
    """Schema for creating a bookmark.

    Target shape per kind: budget bookmarks carry budget_id + currency_code
    and no params; account bookmarks carry account_id and no params;
    transactions/planned/transfers bookmarks carry params (possibly empty -
    a plain page link) and none of the target fields. Kind coherence and
    budget/account/currency resolution are validated in the service
    (BookmarkService._validate_target), not here.
    """

    kind: str = Field(..., pattern=r'^(budget|transactions|planned|transfers|account)$')
    name: str = Field(..., max_length=100)
    # Kebab-case lucide icon key (frontend registry), or null.
    icon: str | None = Field(None, max_length=50, pattern=r'^[a-z0-9-]+$')
    # Swatch KEY ('neutral', 'positive', ...), never a hex value: the pattern
    # rejects '#RRGGBB' by construction. The palette itself is frontend CSS
    # variables; the backend validates format only.
    color: str | None = Field(None, max_length=20, pattern=r'^[a-z][a-z0-9-]*$')
    budget_id: int | None = None
    account_id: int | None = None
    # 3-char ISO code, matching the model column (CharField(3)). Deliberately
    # NOT the shared currencies CurrencyCode type, which allows custom 3-8
    # char codes this column cannot store.
    currency_code: str | None = Field(None, max_length=3, pattern=r'^[A-Z]{3}$')
    params: dict[str, ParamValue] = Field(default_factory=dict, max_length=PARAMS_MAX_ENTRIES)

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip()

    @model_validator(mode='after')
    def params_total_length(self):
        total = sum(len(key) + len(value) for key, value in self.params.items())
        if total > PARAMS_MAX_TOTAL_LENGTH:
            raise ValueError(_('params total length must not exceed 4000 characters'))
        return self


class BookmarkUpdate(BaseModel):
    """Schema for updating a bookmark: full replace of the editable fields.

    name is required; icon/color are direct-assignment fields, so an omitted
    key stores None (clears the field) - full-replace semantics, pinned by
    test. The target is editable within the kind (D75): params is editable
    for the list kinds (transactions/planned/transfers; omitted key stores
    {} - a plain page link) and currency_code for budget bookmarks (omitted
    key fails the create validation - a budget bookmark always carries a
    currency). Kind and the budget or account stay fixed: the schema has no
    members for them (extra keys are ignored), and recreating the bookmark
    is the documented way to change the kind or target entity.
    """

    name: str = Field(..., max_length=100)
    icon: str | None = Field(None, max_length=50, pattern=r'^[a-z0-9-]+$')
    color: str | None = Field(None, max_length=20, pattern=r'^[a-z][a-z0-9-]*$')
    # Editable target facets (D75); applicability per kind is validated in
    # the service with the create validations.
    currency_code: str | None = Field(None, max_length=3, pattern=r'^[A-Z]{3}$')
    params: dict[str, ParamValue] = Field(default_factory=dict, max_length=PARAMS_MAX_ENTRIES)

    @field_validator('name')
    @classmethod
    def name_not_empty(cls, v):
        if not v.strip():
            raise ValueError(_('Name cannot be empty'))
        return v.strip()

    @model_validator(mode='after')
    def params_total_length(self):
        total = sum(len(key) + len(value) for key, value in self.params.items())
        if total > PARAMS_MAX_TOTAL_LENGTH:
            raise ValueError(_('params total length must not exceed 4000 characters'))
        return self


class BookmarkVisibility(BaseModel):
    """Partial pinned update (D73 - pinned is the one visibility setting):
    an omitted toggle is left unchanged."""

    is_pinned: bool | None = None


class BookmarkMove(BaseModel):
    """Schema for moving a bookmark one slot (neighbor swap)."""

    direction: str = Field(..., pattern=r'^(up|down)$')


class BookmarkOrderIn(BaseModel):
    """Schema for reordering bookmarks: the full id list in the new order.

    ``ids`` must be a permutation of the user's own bookmarks in the
    workspace (same members, any order) - validated in the service, matching
    the currencies reorder endpoint's full-set contract. Empty lists are
    rejected here (422), mirroring EnabledCurrenciesOrderIn's min_length.
    """

    ids: list[int] = Field(..., min_length=1)


class BookmarkOut(BaseModel):
    """Schema for bookmark responses (flat; target names joined from the FKs)."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    kind: str
    name: str
    icon: str | None
    color: str | None
    position: int
    is_pinned: bool
    budget_id: int | None
    # Reads the model's `budget` FK; the validator reduces it to its name
    # (CategoryBudgetOut currency_code precedent). account_name mirrors it
    # for account bookmarks.
    budget_name: str | None = Field(None, validation_alias=AliasChoices('budget_name', 'budget'))
    account_id: int | None
    account_name: str | None = Field(None, validation_alias=AliasChoices('account_name', 'account'))
    currency_code: str | None
    params: dict[str, str]

    @field_validator('budget_name', mode='before')
    @classmethod
    def extract_budget_name(cls, value):
        if hasattr(value, 'name'):
            return value.name
        return value

    @field_validator('account_name', mode='before')
    @classmethod
    def extract_account_name(cls, value):
        if hasattr(value, 'name'):
            return value.name
        return value
