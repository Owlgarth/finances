"""Domain exceptions for the accounts app."""

from django.utils.translation import gettext_lazy

from common.exceptions import NotFoundError, ValidationError


class AccountNotFoundError(NotFoundError):
    default_message = gettext_lazy('Account not found')
    default_code = 'account_not_found'


class AccountDuplicateNameError(ValidationError):
    default_message = gettext_lazy('Account with this name already exists')
    default_code = 'account_duplicate_name'


class AccountCurrencyImmutableError(ValidationError):
    default_message = gettext_lazy('Account currency cannot be changed after creation')
    default_code = 'account_currency_immutable'


class AccountArchivedDefaultError(ValidationError):
    default_message = gettext_lazy('An archived account cannot be the default. Unarchive it first.')
    default_code = 'account_archived_default'


class AccountInUseError(ValidationError):
    default_message = gettext_lazy(
        'This account has transactions, transfers, planned items or recurring rules. Archive it instead.'
    )
    default_code = 'account_in_use'


class AccountOrderMismatchError(ValidationError):
    default_message = gettext_lazy("The submitted order must contain exactly the workspace's active accounts")
    default_code = 'account_order_mismatch'
