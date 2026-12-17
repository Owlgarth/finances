"""Domain exceptions for the currencies app."""

from django.utils.translation import gettext_lazy, ngettext

from common.exceptions import NotFoundError, ValidationError


class UnknownCurrencyError(NotFoundError):
    default_code = 'unknown_currency'

    def __init__(self, code: str):
        super().__init__(gettext_lazy('Currency %(code)s not found in the catalog') % {'code': code})


class CurrencyNotEnabledError(NotFoundError):
    default_code = 'currency_not_enabled'

    def __init__(self, code: str):
        super().__init__(gettext_lazy('Currency %(code)s is not enabled for this workspace') % {'code': code})


class DuplicateCurrencyError(ValidationError):
    default_code = 'duplicate_currency'

    def __init__(self, code: str):
        super().__init__(gettext_lazy('Currency %(code)s already exists') % {'code': code})


class LastCurrencyError(ValidationError):
    default_message = gettext_lazy('Cannot disable the only enabled currency of a workspace')
    default_code = 'last_currency'


class CurrencyOrderMismatchError(ValidationError):
    default_message = gettext_lazy(
        "The currency order must list exactly the workspace's enabled currencies "
        '(same set, no duplicates, none missing, none extra)'
    )
    default_code = 'currency_order_mismatch'


class MainCurrencyHiddenError(ValidationError):
    default_message = gettext_lazy('The workspace main currency cannot be hidden')
    default_code = 'main_currency_hidden'


def _reference_label(kind: str, count: int) -> str:
    """Locale-correct plural label for a reference kind (literal msgid pairs
    so xgettext collects them; unknown kinds fall back to the raw key).

    Iteration order of the dict passed to CurrencyInUseError drives the
    sentence order, so a new reference kind appends its branch LAST.
    There is deliberately no budget_currencies branch: disable() deletes
    the budget currency-set rows itself when the caller passes
    remove_from_budgets, so they never block that removal, and the usage
    endpoint reports them as budget names instead of a count label - the
    error summary excludes the kind entirely.
    """
    if kind == 'accounts':
        return ngettext('account', 'accounts', count)
    if kind == 'category_budgets':
        return ngettext('planned amount', 'planned amounts', count)
    if kind == 'planned_transactions':
        return ngettext('planned transaction', 'planned transactions', count)
    if kind == 'transactions':
        return ngettext('transaction', 'transactions', count)
    if kind == 'recurring_rules':
        return ngettext('recurring rule', 'recurring rules', count)
    return kind


class CurrencyInUseError(ValidationError):
    default_code = 'currency_in_use'

    def __init__(self, code: str, breakdown: dict[str, int]):
        parts = [
            f'{count} {_reference_label(kind, count)}'
            for kind, count in breakdown.items()
            if count and kind != 'budget_currencies'
        ]
        if not parts:
            summary = str(gettext_lazy('other records'))
        elif len(parts) == 1:
            summary = parts[0]
        else:
            summary = ', '.join(parts[:-1]) + f' {gettext_lazy("and")} ' + parts[-1]
        super().__init__(
            gettext_lazy('Currency %(code)s is used by %(summary)s.') % {'code': code, 'summary': summary},
        )
