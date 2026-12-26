from datetime import date, datetime, time
from decimal import Decimal
from zoneinfo import available_timezones

from django.utils.translation import gettext as _
from pydantic import BaseModel, Field, field_validator, model_validator

from notifications.rules import RULE_SPECS, NotificationKind, clean_steps


class NotificationRule(BaseModel):
    """One kind's settings. `steps` holds hours, percents or days: the kind decides."""

    in_app: bool
    email: bool
    steps: list[int]


class NotificationSettingsIn(BaseModel):
    """Every field is optional: an omitted one keeps its stored value."""

    timezone: str | None = Field(None, max_length=64)
    remind_at: time | None = None
    rules: dict[NotificationKind, NotificationRule] | None = None
    muted_workspace_ids: list[int] | None = None

    @field_validator('timezone')
    @classmethod
    def timezone_exists(cls, value):
        if value is not None and value not in available_timezones():
            raise ValueError(_('Unknown time zone'))
        return value

    @model_validator(mode='after')
    def steps_fit_their_kind(self):
        for kind, rule in (self.rules or {}).items():
            steps = clean_steps(kind, rule.steps)
            if steps is None:
                spec = RULE_SPECS[kind]
                raise ValueError(
                    _('Choose 1 to %(count)s values between %(min)s and %(max)s')
                    % {'count': spec.max_steps, 'min': spec.minimum, 'max': spec.maximum}
                )
            rule.steps = steps
        return self


class NotificationLimits(BaseModel):
    unit: str
    minimum: int
    maximum: int
    max_steps: int


class NotificationSettingsOut(BaseModel):
    timezone: str
    remind_at: time
    rules: dict[NotificationKind, NotificationRule]
    limits: dict[NotificationKind, NotificationLimits]
    muted_workspace_ids: list[int]
    # False while the address is not verified: no reminder leaves by email.
    can_email: bool


class NotificationOut(BaseModel):
    id: int
    kind: NotificationKind
    workspace_id: int
    workspace_name: str
    event_date: date
    is_read: bool
    created_at: datetime
    # The planned payment's name, the category's or the account's.
    name: str
    amount: Decimal
    currency_code: str
    # expense | income | transfer for planned kinds.
    planned_type: str | None = None
    planned_id: int | None = None
    account_id: int | None = None
    budget_id: int | None = None
    # Budget limit only: the share of the plan that is spent, and the plan.
    percent: int | None = None
    planned_amount: Decimal | None = None


class NotificationListOut(BaseModel):
    items: list[NotificationOut]
    unread_count: int


class NotificationCountOut(BaseModel):
    unread_count: int


class NotificationReadIn(BaseModel):
    """`ids` left out marks everything as read."""

    ids: list[int] | None = Field(None, max_length=200)
