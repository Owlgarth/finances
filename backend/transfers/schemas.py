"""Pydantic schemas for the transfers API."""

from datetime import date, datetime
from decimal import Decimal
from typing import Any, Optional

from django.utils.translation import gettext as _
from pydantic import AliasPath, BaseModel, ConfigDict, Field, field_validator, model_validator

from common.dates import RecordDate

# A field called date with a default hides the type of the same name.
OptionalDate = RecordDate | None


class TransferCreate(BaseModel):
    """Schema for creating or fully replacing a transfer.

    Both accounts: money moved inside the workspace. One account: money sent
    to (only from_account_id) or received from (only to_account_id) the
    person named in counterparty.

    to_amount may be omitted for same-currency transfers (defaults to
    from_amount); it is required for cross-currency transfers.
    """

    from_account_id: int | None = None
    to_account_id: int | None = None
    counterparty: str = Field('', max_length=120)
    from_amount: Decimal = Field(..., gt=0)
    to_amount: Optional[Decimal] = Field(None, gt=0)
    date: RecordDate
    description: str = Field('', max_length=500)

    @model_validator(mode='after')
    def sides_are_known(self):
        self.counterparty = ' '.join(self.counterparty.split())
        if self.from_account_id is None and self.to_account_id is None:
            raise ValueError(_('Choose at least one of your accounts'))
        if self.from_account_id == self.to_account_id:
            raise ValueError(_('From and to accounts must differ'))
        if self.from_account_id is not None and self.to_account_id is not None:
            self.counterparty = ''
        elif not self.counterparty:
            raise ValueError(_('Enter who sends or receives the money'))
        return self


class TransferBetweenCreate(BaseModel):
    """Money moved from an account here to an account in another workspace.

    to_amount follows the same rule as in TransferCreate.
    """

    from_account_id: int
    to_account_id: int
    from_amount: Decimal = Field(..., gt=0)
    to_amount: Decimal | None = Field(None, gt=0)
    date: RecordDate
    description: str = Field('', max_length=500)


class TransferBetweenUpdate(BaseModel):
    """The fields to change on both halves; the accounts stay as they are."""

    from_amount: Decimal | None = Field(None, gt=0)
    to_amount: Decimal | None = Field(None, gt=0)
    date: OptionalDate = None
    description: str | None = Field(None, max_length=500)


class TransferDestinationOut(BaseModel):
    """An account in another workspace of the user that can receive money."""

    model_config = ConfigDict(from_attributes=True)

    account_id: int = Field(validation_alias='id')
    account_name: str = Field(validation_alias='name')
    currency_code: str = Field(validation_alias=AliasPath('currency', 'code'))
    workspace_id: int
    workspace_name: str = Field(validation_alias=AliasPath('workspace', 'name'))


class TransferPersonOut(BaseModel):
    """What went to and came from one person, per currency."""

    name: str
    currency_code: str
    sent: Decimal
    received: Decimal
    last_date: date


class TransferOut(BaseModel):
    """Schema for transfer response.

    rate is the implied exchange rate (to_amount / from_amount), present only
    for cross-currency transfers - it is computed, never stored.

    A side without an account has a null id, the person's name as its
    account name, and the currency of the other side. In a transfer between
    workspaces that side reads "Another workspace", unless the user is a
    member there: then it carries the real names, currency and amount.
    """

    model_config = ConfigDict(from_attributes=True)

    id: int
    workspace_id: int
    from_account_id: int | None
    from_account_name: str
    from_currency_code: str
    from_amount: Decimal
    to_account_id: int | None
    to_account_name: str
    to_currency_code: str
    to_amount: Decimal
    counterparty: str
    is_cross_workspace: bool
    # The account in the other workspace, null when the user may not see it.
    other_account_id: int | None
    # True when a change needs write access to the other workspace that the
    # user does not have. Deleting then removes this half only.
    locked: bool
    # The planned item this transfer paid.
    planned_id: int | None = None
    planned_name: str | None = None
    date: date
    description: str
    rate: str | None = None
    created_at: datetime

    @model_validator(mode='before')
    @classmethod
    def compute_derived_fields(cls, value: Any):
        if isinstance(value, dict):
            return value
        # ORM instance: derive account/currency fields and the implied rate.
        link = value.visible_link
        sent = link if link and link.from_account else value
        received = link if link and link.to_account else value
        from_account, to_account = sent.own_account, received.to_account or received.own_account
        link_name = f'{link.workspace.name}: {link.own_account.name}' if link else ''
        derived = {
            'id': value.id,
            'workspace_id': value.workspace_id,
            'from_account_id': value.from_account_id,
            'from_account_name': link_name if sent is not value else value.from_name,
            'from_currency_code': from_account.currency.code,
            'from_amount': sent.from_amount,
            'to_account_id': value.to_account_id,
            'to_account_name': link_name if received is not value else value.to_name,
            'to_currency_code': to_account.currency.code,
            'to_amount': received.to_amount,
            'counterparty': value.counterparty,
            'is_cross_workspace': value.is_cross_workspace,
            'other_account_id': link.own_account.id if link else None,
            'locked': value.locked,
            'planned_id': value.planned_id,
            'planned_name': value.planned_name,
            'date': value.date,
            'description': value.description,
            'created_at': value.created_at,
            'rate': None,
        }
        if from_account.currency_id != to_account.currency_id:
            derived['rate'] = str((received.to_amount / sent.from_amount).quantize(Decimal('0.000001')))
        return derived

    @field_validator('rate', mode='before')
    @classmethod
    def rate_to_str(cls, v):
        if v is None:
            return None
        return str(v)
