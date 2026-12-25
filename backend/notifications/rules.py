"""What the app can remind about, and how each reminder may be configured.

One entry per kind. `steps` is the list of moments a kind fires at; its unit is
the kind's own (see `unit`). Adding a kind means one entry here, one check in
services.py and its texts in the frontend catalog - no migration.
"""

from dataclasses import dataclass

from django.db import models


class NotificationKind(models.TextChoices):
    PAYMENT_DUE = 'payment_due', 'Payment due'
    INCOME_DUE = 'income_due', 'Income expected'
    OVERDUE = 'overdue', 'Overdue'
    BUDGET_LIMIT = 'budget_limit', 'Budget limit'
    LOW_BALANCE = 'low_balance', 'Low balance'


@dataclass(frozen=True)
class RuleSpec:
    # hours_before | hours_after | percent | days_ahead
    unit: str
    minimum: int
    maximum: int
    max_steps: int
    default_steps: tuple[int, ...]
    default_in_app: bool = True


MAX_LEAD_HOURS = 60 * 24

RULE_SPECS: dict[str, RuleSpec] = {
    NotificationKind.PAYMENT_DUE: RuleSpec('hours_before', 0, MAX_LEAD_HOURS, 5, (72, 24, 0)),
    NotificationKind.INCOME_DUE: RuleSpec('hours_before', 0, MAX_LEAD_HOURS, 5, (0,), default_in_app=False),
    NotificationKind.OVERDUE: RuleSpec('hours_after', 1, MAX_LEAD_HOURS, 5, (24, 168)),
    NotificationKind.BUDGET_LIMIT: RuleSpec('percent', 1, 200, 5, (80, 100)),
    NotificationKind.LOW_BALANCE: RuleSpec('days_ahead', 1, 60, 1, (7,)),
}


def default_rules() -> dict[str, dict]:
    """The rules of a user who never opened the settings: in the app only, no email."""
    return {
        kind: {'in_app': spec.default_in_app, 'email': False, 'steps': list(spec.default_steps)}
        for kind, spec in RULE_SPECS.items()
    }


def clean_steps(kind: str, steps: object) -> list[int] | None:
    """The steps sorted and without repeats, or None when they break the kind's limits."""
    spec = RULE_SPECS[kind]
    if not isinstance(steps, list) or not 1 <= len(steps) <= spec.max_steps:
        return None
    if any(isinstance(step, bool) or not isinstance(step, int) for step in steps):
        return None
    if any(not spec.minimum <= step <= spec.maximum for step in steps):
        return None
    return sorted(set(steps), reverse=spec.unit == 'hours_before')


def normalize_rules(stored: object) -> dict[str, dict]:
    """Stored rules laid over the defaults, so every kind is always present.

    Tolerates anything a stored blob or a hand-edited import can hold: an
    unknown kind is dropped and a broken value falls back to its default.
    """
    rules = default_rules()
    if not isinstance(stored, dict):
        return rules
    for kind, rule in rules.items():
        saved = stored.get(kind)
        if not isinstance(saved, dict):
            continue
        for channel in ('in_app', 'email'):
            if isinstance(saved.get(channel), bool):
                rule[channel] = saved[channel]
        rule['steps'] = clean_steps(kind, saved.get('steps')) or rule['steps']
    return rules
